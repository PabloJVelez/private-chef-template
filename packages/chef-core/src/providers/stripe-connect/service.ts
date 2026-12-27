/**
 * Medusa payment provider for Stripe Connect direct charges, from apps/medusa/src/modules/stripe-connect. Rewritten,
 * not ported: the reasons are in the README ("Payments").
 *
 * - The connected account comes from the store's settings, never from stored data; data that names another is refused.
 * - Stripe's own record decides every result. Each write is preceded by a read, and an unanswered write is settled by
 *   another read, or stops with an error. It is never reported as done because it was asked for.
 */
import { AbstractPaymentProvider, MedusaError, PaymentActions, PaymentSessionStatus } from '@medusajs/framework/utils';
import type {
  AuthorizePaymentInput, AuthorizePaymentOutput, CancelPaymentInput, CancelPaymentOutput, CapturePaymentInput, CapturePaymentOutput,
  DeletePaymentInput, DeletePaymentOutput, GetPaymentStatusInput, GetPaymentStatusOutput, InitiatePaymentInput, InitiatePaymentOutput,
  IPaymentModuleService, ProviderWebhookPayload, RefundPaymentInput, RefundPaymentOutput, RetrievePaymentInput, RetrievePaymentOutput, UpdatePaymentInput,
  UpdatePaymentOutput, WebhookActionResult,
} from '@medusajs/framework/types';
import { PROVIDER_ID, PROVIDER_IDENTIFIER, type ChefPaymentSettings } from '../../lib/payments/config';
import { assertOwned, assertSession, EXTERNAL_REFUND, isLiveRefund, refundRecord, snapshot, type PaymentData, type RefundRecord } from '../../lib/payments/record';
import { feeAfterUpdate, feeFor, fromMinor, toMinor, type SaleLines } from '../../lib/payments/money';
import { matchesPriceChange, priceDiffers, recoverPrice, rememberPrice, type PriceService } from '../../lib/payments/price-change';
import { parseEvent, rawBytes, validSignature } from '../../lib/payments/signature';
import { Refused, StripeApi, UnknownOutcome, type Intent, type StripeRefund } from '../../lib/payments/stripe-api';

const { Types } = MedusaError;
const conflict = (message: string) => new MedusaError(Types.CONFLICT, message);
/** Longer than Medusa needs to write a payment it was just given. */
const RECORDING_MS = 30_000;
const UNPAID = ['requires_payment_method', 'requires_confirmation', 'requires_action'];

/** What Medusa's caller sees. A refusal keeps Stripe's code; an unknown outcome says that it is unknown. */
function failure(err: unknown, action: string): Error {
  if (err instanceof MedusaError) return err;
  if (err instanceof UnknownOutcome) return conflict(`It is not known whether Stripe ${action}. Nothing is assumed: check again before retrying.`);
  if (err instanceof Refused) return new MedusaError(Types.NOT_ALLOWED, `${err.message}. It was not ${action}.`);
  return err as Error;
}

const statusOf = (pi: Intent) => {
  if (pi.status === 'succeeded') return PaymentSessionStatus.CAPTURED;
  if (pi.status === 'requires_capture') return PaymentSessionStatus.AUTHORIZED;
  if (pi.status === 'processing') return PaymentSessionStatus.PENDING_AUTHORIZATION;
  if (pi.status === 'canceled') return PaymentSessionStatus.CANCELED;
  return PaymentSessionStatus.REQUIRES_MORE;
};

export class StripeConnectProviderService extends AbstractPaymentProvider<ChefPaymentSettings> {
  static identifier = PROVIDER_IDENTIFIER;
  private readonly settings: ChefPaymentSettings;
  private readonly stripe: StripeApi;
  // Resolve lazily from this provider's own payment module, never from another tenant or a global container.
  private readonly payments: () => PriceService;
  /** One write at a time per operation or payment in this store: its Worker object is the only writer. */
  private readonly running = new Set<string>();
  /**
   * Payments just handed to Medusa to record, and until when. Two calls at once would each record one: Medusa's unique
   * index on a payment's session comes from a Postgres migration and does not exist here. Once recorded, Medusa answers
   * from its own row and never asks again; if recording fails it calls `cancelPayment` without a key, which frees it.
   */
  private readonly recording = new Map<string, number>();

  constructor(cradle: Record<string, unknown>, options: ChefPaymentSettings) {
    super(cradle, options);
    this.settings = options;
    this.stripe = new StripeApi(options);
    this.payments = () => cradle.paymentModuleService as IPaymentModuleService;
  }

  static validateOptions(options: Record<string, unknown>) {
    for (const name of ['store', 'account', 'apiKey', 'webhookSecret']) {
      if (typeof options[name] !== 'string' || !options[name]) throw new MedusaError(Types.INVALID_DATA, `Option \`${name}\` is required by the Stripe Connect provider.`);
    }
  }

  private async alone<T>(key: string, run: () => Promise<T>): Promise<T> {
    if (this.running.has(key)) throw conflict('This payment is already being changed. Try again in a moment.');
    this.running.add(key);
    try {
      return await run();
    } finally {
      this.running.delete(key);
    }
  }

  /** The payment as Stripe has it now, proven to be the one this data describes. */
  private async read(data: Record<string, unknown> | undefined, action = 'has this payment'): Promise<{ pi: Intent; data: PaymentData }> {
    const own = data as PaymentData;
    if (typeof own?.id !== 'string' || !own.id) throw new MedusaError(Types.INVALID_DATA, 'This payment has no Stripe record.');
    try {
      const pi = await this.stripe.retrieve(own.id);
      assertOwned(this.settings, pi, own);
      return { pi, data: own };
    } catch (err) {
      throw failure(err, action);
    }
  }

  private async session(id: string) {
    const [session] = await this.payments().listPaymentSessions({ id }, { take: 1 });
    return session;
  }

  /** A lost create can leave no session, or an empty shell if workerd stopped before saving the result. */
  private async recoverCreate(pi: Intent, sessionId: string, collection: string): Promise<Intent> {
    const oldId = pi.metadata.session_id;
    if (!oldId || pi.livemode !== (this.settings.mode === 'live') || pi.metadata?.chef_mode !== this.settings.mode || pi.metadata.chef_store !== this.settings.store ||
        pi.metadata.chef_collection !== collection || pi.status !== 'requires_payment_method' ||
        pi.amount_received !== 0 || pi.amount_capturable !== 0) {
      throw conflict('This payment already belongs to another session or cannot be safely resumed.');
    }
    const previous = await this.session(oldId);
    const unfinished = !previous || (
      previous.payment_collection_id === collection && previous.provider_id === PROVIDER_ID &&
      !previous.data?.id && !previous.authorized_at && previous.status === PaymentSessionStatus.PENDING
    );
    if (!unfinished || (await this.payments().listPayments({ payment_session_id: oldId }, { take: 1 })).length) {
      throw conflict('This payment already belongs to another session. Use the original session.');
    }
    return this.stripe.update(pi.id, { metadata: { session_id: sessionId } });
  }

  async initiatePayment(input: InitiatePaymentInput): Promise<InitiatePaymentOutput> {
    const currency = String(input.currency_code).toLowerCase();
    const amount = toMinor(input.amount, currency);
    const sessionId = (input.data as any)?.session_id;
    if (typeof sessionId !== 'string' || !sessionId) throw new MedusaError(Types.INVALID_DATA, 'A payment needs its session.');
    const context = (input.context ?? {}) as { idempotency_key?: string; chef_lines?: SaleLines };
    const { fee, basis } = feeFor(this.settings.fee, amount, currency, context.chef_lines);
    // Without a caller's key Medusa sends the new session's ID, which cannot have been used before
    const operation = context.idempotency_key || sessionId;
    const find = async () => {
      const matches = (await this.stripe.intents()).filter((pi) => pi.metadata.chef_operation === operation);
      if (matches.length > 1) throw conflict('More than one payment has this operation. Check the payments before retrying.');
      return matches[0];
    };

    return this.alone(`create:${operation}`, async () => {
      try {
        const session = await this.session(sessionId);
        if (!session?.payment_collection_id || session.provider_id !== PROVIDER_ID) throw conflict('The payment session could not be verified.');
        const collection = session.payment_collection_id;
        let pi = operation === sessionId ? undefined : await find();
        if (!pi) {
          try {
            pi = await this.stripe.create(operation, {
              amount, currency, capture_method: this.settings.captureMethod, ...(this.settings.mode ? { payment_method_types: ['card'] } : { automatic_payment_methods: { enabled: true } }),
              ...(fee ? { application_fee_amount: fee } : {}),
              metadata: { chef_mode: this.settings.mode, chef_store: this.settings.store, chef_collection: collection, chef_operation: operation, session_id: sessionId, fee_basis: basis },
            });
          } catch (err) {
            // Unanswered, or this key already made a payment for an earlier session: Stripe's list settles which
            if (!(err instanceof UnknownOutcome) && !(err instanceof Refused && err.code === 'idempotency_error')) throw err;
            pi = await find();
            if (!pi) throw err instanceof Refused ? new UnknownOutcome() : err;
          }
        }
        if (pi.status === 'canceled') throw conflict('This payment attempt was cancelled. Start a new one.');
        const same = pi.amount === amount && pi.currency === currency && (pi.application_fee_amount ?? 0) === fee && pi.metadata.fee_basis === basis;
        if (!same) throw conflict('This operation already started a payment with different terms.');
        if (pi.metadata.session_id !== sessionId) pi = await this.recoverCreate(pi, sessionId, collection);
        if (pi.metadata.chef_collection !== collection) throw conflict('This payment belongs to another collection.');
        const data = snapshot(this.settings, pi);
        assertOwned(this.settings, pi, { ...data, session_id: sessionId });
        return { id: pi.id, data: data as unknown as Record<string, unknown> };
      } catch (err) {
        throw failure(err, 'created the payment');
      }
    });
  }

  async updatePayment(input: UpdatePaymentInput): Promise<UpdatePaymentOutput> {
    const data = input.data as PaymentData;
    if (!data?.id || !data.session_id) throw conflict('This payment does not match its session.');
    const currency = String(input.currency_code).toLowerCase();
    const amount = toMinor(input.amount, currency);
    const context = input.context as { chef_lines?: SaleLines; chef_recover_price?: string } | undefined;
    return this.alone(data.id, async () => {
      const pi = await this.stripe.retrieve(data.id).catch((err) => { throw failure(err, 'has this payment'); });
      const session = await this.session(data.session_id);
      if (!session) throw conflict('This payment does not match its session.');
      // Only the three mutable price fields may differ. Verify the full previous snapshot
      // against Medusa, including the collection, store, account, intent and currency.
      const before = session.data as PaymentData;
      const previous = { ...pi, amount: before.amount, application_fee_amount: before.application_fee_amount,
        metadata: { ...pi.metadata, fee_basis: before.fee_basis } };
      assertSession(this.settings, previous, session);
      assertOwned(this.settings, previous, data);
      if (currency !== pi.currency) throw new MedusaError(Types.NOT_ALLOWED, 'The currency of a payment cannot be changed.');
      const changed = priceDiffers(before, pi);
      const terms = () => feeAfterUpdate(before.fee_basis, { amount: before.amount, fee: before.application_fee_amount }, amount, currency, context?.chef_lines);
      if (changed || context?.chef_recover_price) {
        if (!changed || amount !== pi.amount || !(await matchesPriceChange(this.payments(), session, pi))) {
          throw conflict('This payment does not match a recorded price change.');
        }
        if (context?.chef_recover_price) {
          if (context.chef_recover_price !== pi.metadata.chef_price_change) throw conflict('The price change has been replaced.');
        } else {
          const { fee, basis } = terms();
          if (fee !== (pi.application_fee_amount ?? 0) || basis !== pi.metadata.fee_basis) throw conflict('The fee does not match this price change.');
        }
        const claims = (await this.stripe.intents()).filter((i) => i.metadata.session_id === session.id);
        const rows = await this.payments().listPayments({ payment_session_id: session.id }, { take: 1 });
        if (rows.length || claims.length !== 1 || claims[0].id !== pi.id) throw conflict('This payment cannot be safely recovered.');
        return { data: snapshot(this.settings, pi, before) as any };
      }

      if (!UNPAID.includes(pi.status)) throw new MedusaError(Types.NOT_ALLOWED, `A payment that is ${pi.status} cannot be changed.`);
      const { fee, basis } = terms();
      const done = (now: Intent) => now.amount === amount && (now.application_fee_amount ?? 0) === fee && now.metadata.fee_basis === basis;
      if (done(pi)) return { data: snapshot(this.settings, pi, before) as any };
      const ref = await rememberPrice(this.payments(), session, { amount, fee, basis });
      let now: Intent;
      try {
        now = await this.stripe.update(pi.id, { amount, ...(fee || before.application_fee_amount ? { application_fee_amount: fee } : {}),
          metadata: { fee_basis: basis, chef_price_change: ref } });
      } catch (err) {
        if (!(err instanceof UnknownOutcome)) throw failure(err, 'changed');
        now = await this.stripe.retrieve(pi.id).catch((again) => { throw failure(again, 'changed the payment'); });
      }
      if (!done(now) || now.metadata.chef_price_change !== ref) throw failure(new UnknownOutcome(), 'changed the payment');
      assertOwned(this.settings, now, { ...before, amount, application_fee_amount: fee, fee_basis: basis });
      if (now.metadata.chef_collection !== session.payment_collection_id) throw conflict('The payment collection changed.');
      return { data: snapshot(this.settings, now, before) as any };
    });
  }

  async authorizePayment(input: AuthorizePaymentInput): Promise<AuthorizePaymentOutput> {
    const { pi, data } = await this.read(input.data);
    if (pi.status === 'succeeded' && pi.amount_received !== pi.amount) throw conflict('Stripe received a different amount than was agreed.');
    if (pi.status === 'requires_capture' && pi.amount_capturable !== pi.amount) throw conflict('Stripe authorized a different amount than was agreed.');
    if (pi.status === 'succeeded' || pi.status === 'requires_capture') {
      const now = Date.now();
      for (const [id, until] of this.recording) if (until <= now) this.recording.delete(id);
      if (this.recording.has(pi.id)) throw conflict('This payment is already being recorded. Try again in a moment.');
      this.recording.set(pi.id, now + RECORDING_MS);
    }
    return { status: statusOf(pi), data: snapshot(this.settings, pi, data) as any };
  }

  async capturePayment(input: CapturePaymentInput): Promise<CapturePaymentOutput> {
    const { pi, data } = await this.read(input.data);
    const captured = (now: Intent) => {
      if (now.status !== 'succeeded') return null;
      if (now.amount_received !== now.amount) throw conflict('Stripe received a different amount than was agreed.');
      return { data: snapshot(this.settings, now, data) as any };
    };
    const already = captured(pi);
    if (already) return already;
    if (pi.status !== 'requires_capture' || pi.amount_capturable !== pi.amount) {
      throw new MedusaError(Types.NOT_ALLOWED, `Stripe has this payment as ${pi.status}: there is nothing to capture.`);
    }
    return this.alone(pi.id, async () => {
      const now = await this.settle(pi.id, () => this.stripe.capture(pi.id, pi.amount), 'captured the payment', (p) => p.status === 'succeeded');
      return captured(now)!;
    });
  }

  /** Writes once. Without a clear answer, the payment itself says whether it happened. */
  private async settle(id: string, write: () => Promise<Intent>, action: string, done: (pi: Intent) => boolean): Promise<Intent> {
    let error: unknown = new UnknownOutcome();
    let pi = await write().catch((err) => { error = err; return null; });
    if (!pi || !done(pi)) pi = await this.stripe.retrieve(id).catch(() => null);
    if (pi && done(pi)) return pi;
    if (pi && error instanceof Refused) throw conflict(`Stripe has this payment as ${pi.status}, so it was not changed.`);
    throw failure(error, action);
  }

  async cancelPayment(input: CancelPaymentInput): Promise<CancelPaymentOutput> {
    // Medusa's failed-authorization cleanup sends no key. It can run while another call records the same payment.
    if (!input.context?.idempotency_key) {
      this.recording.delete(String(input.data?.id));
      throw conflict('The payment could not be recorded and was left as it is at Stripe. Check it again.');
    }
    const { pi, data } = await this.read(input.data);
    return { data: (await this.cancelUnpaid(pi, data, true)) as any };
  }

  private async cancelUnpaid(pi: Intent, data: PaymentData, releaseHold: boolean): Promise<PaymentData> {
    if (pi.status === 'canceled') return snapshot(this.settings, pi, data);
    if (![...UNPAID, ...(releaseHold ? ['requires_capture'] : [])].includes(pi.status)) {
      throw conflict(`Stripe has this payment as ${pi.status}, so it was not cancelled.`);
    }
    return this.alone(pi.id, async () => {
      const now = await this.settle(pi.id, () => this.stripe.cancel(pi.id), 'cancelled the payment', (p) => p.status === 'canceled');
      return snapshot(this.settings, now, data);
    });
  }

  /** Medusa then deletes the session. A payment that holds or took money must keep its record, so that is refused. */
  async deletePayment(input: DeletePaymentInput): Promise<DeletePaymentOutput> {
    // no Stripe record was ever stored: the client secret was never given out, so nobody can pay it
    if (!input.data?.id) return { data: {} };
    const { pi, data } = await this.read(input.data);
    return { data: (await this.cancelUnpaid(pi, data, false)) as any };
  }

  async refundPayment(input: RefundPaymentInput): Promise<RefundPaymentOutput> {
    const operation = String(input.context?.idempotency_key ?? '');
    // Medusa falls back to the ID of the refund row it just made, which is different on every retry
    if (!operation || operation.startsWith('ref_')) {
      throw new MedusaError(Types.INVALID_DATA, 'A refund needs an idempotency_key that stays the same when it is retried.');
    }
    const { pi, data } = await this.read(input.data);
    if (pi.status !== 'succeeded') throw conflict(`Stripe has this payment as ${pi.status}: there is nothing to refund.`);
    const amount = toMinor(input.amount, pi.currency);
    const known = new Set((data.refunds ?? []).map((r) => r.id));

    return this.alone(pi.id, async () => {
      try {
        const isThis = (r: StripeRefund) => (operation.startsWith(EXTERNAL_REFUND) ? r.id === operation.slice(EXTERNAL_REFUND.length) : r.metadata?.chef_operation === operation);
        const before = await this.stripe.refunds(pi.id);
        let refund = before.find(isThis);
        if (!refund) {
          if (operation.startsWith(EXTERNAL_REFUND)) throw conflict('Stripe has no such refund.');
          // An earlier refund whose answer was lost: sending another could return the money twice
          if (before.some((r) => isLiveRefund(r.status) && !known.has(r.id))) {
            throw conflict('Stripe has an earlier refund that is not recorded here yet. Reconcile this payment first.');
          }
          try {
            refund = await this.stripe.refund(pi.id, operation, {
              amount, metadata: { chef_store: this.settings.store, chef_operation: operation },
              ...(pi.application_fee_amount ? { refund_application_fee: this.settings.refundApplicationFee } : {}),
            });
          } catch (err) {
            if (!(err instanceof UnknownOutcome)) throw err;
            refund = (await this.stripe.refunds(pi.id)).find(isThis);
            if (!refund) throw err;
          }
        }
        if (refund.payment_intent !== pi.id || refund.currency !== pi.currency || refund.amount !== amount) {
          throw conflict('Stripe has this refund with a different amount.');
        }
        if (!isLiveRefund(refund.status)) throw conflict('That refund failed at Stripe and no money was returned. Start a new refund.');
        const previous = data.refunds?.find((r) => r.id === refund!.id);
        const refunds: RefundRecord[] = [...(data.refunds ?? []).filter((r) => r.id !== refund!.id), refundRecord(refund, this.settings, previous)];
        return { data: { ...snapshot(this.settings, pi, data), refunds } as any };
      } catch (err) {
        throw failure(err, 'refunded the payment');
      }
    });
  }

  async retrievePayment(input: RetrievePaymentInput): Promise<RetrievePaymentOutput> {
    const { pi, data } = await this.read(input.data);
    return { data: snapshot(this.settings, pi, data) as any };
  }

  async getPaymentStatus(input: GetPaymentStatusInput): Promise<GetPaymentStatusOutput> {
    const { pi, data } = await this.read(input.data);
    return { status: statusOf(pi), data: snapshot(this.settings, pi, data) as any };
  }

  /**
   * An event only says that something changed. What Medusa is told to do comes from reading the payment now, so a late,
   * repeated or reordered event asks for the current state and nothing older. Throwing makes the outbox try again.
   */
  async getWebhookActionAndData(payload: ProviderWebhookPayload['payload']): Promise<WebhookActionResult> {
    const raw = rawBytes(payload.rawData);
    if (!raw || !validSignature(raw, payload.headers?.['stripe-signature'], this.settings.webhookSecret)) {
      throw new MedusaError(Types.UNAUTHORIZED, 'The payment event is not signed by Stripe.');
    }
    const ignore: WebhookActionResult = { action: PaymentActions.NOT_SUPPORTED };
    const event = parseEvent(raw);
    if (!event || event.account !== this.settings.account || event.livemode !== (this.settings.mode === 'live') || !event.type.startsWith('payment_intent.')) return ignore;
    let pi: Intent;
    try {
      pi = await this.stripe.retrieve(String(event.data.object.id));
    } catch (err) {
      throw failure(err, 'has this payment');
    }
    const session_id = pi.metadata?.session_id;
    if (pi.livemode !== (this.settings.mode === 'live') || pi.metadata?.chef_mode !== this.settings.mode || pi.metadata?.chef_store !== this.settings.store || !session_id) return ignore;
    // Medusa's process-payment workflow selects by session alone. Validate both local records
    // before handing it an action: otherwise a stale reference can capture a different payment.
    const session = await this.session(session_id);
    if (pi.id !== event.data.object.id) throw conflict('The payment event has no matching intent.');
    const rows = await this.payments().listPayments({ payment_session_id: session_id }, { take: 2 });
    if (!session) {
      // Medusa deletes an unpaid session after we cancel it. A later cancellation notice is final.
      if (event.type === 'payment_intent.canceled' && pi.status === 'canceled' && pi.amount_received === 0 &&
          pi.amount_capturable === 0 && !rows.length) return ignore;
      throw conflict('The payment event has no matching session.');
    }
    const recovered = !rows.length && await recoverPrice(this.payments(), session, pi);
    assertSession(this.settings, pi, recovered || session);
    if (rows.length > 1) throw conflict('The payment is recorded more than once.');
    if (rows[0]) assertOwned(this.settings, pi, rows[0].data as PaymentData);
    const action = {
      succeeded: PaymentActions.SUCCESSFUL, requires_capture: PaymentActions.AUTHORIZED, processing: PaymentActions.PENDING_AUTHORIZATION, canceled: PaymentActions.CANCELED,
    }[pi.status as string] ?? PaymentActions.REQUIRES_MORE;
    return { action, data: { session_id, amount: fromMinor(pi.amount, pi.currency) } };
  }
}

export default StripeConnectProviderService;
