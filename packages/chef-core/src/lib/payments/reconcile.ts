/**
 * Compares every payment stored here with Stripe's own record, and repairs the local side through Medusa's own payment
 * module and workflow. The outbox cannot answer this: an event that ran out of tries is no longer pending, and a
 * later one may have settled the same payment.
 *
 * It never charges, captures or refunds. The one thing it may write at Stripe is to cancel an unpaid payment whose
 * client secret was never stored, so nobody could have paid it.
 */
import { processPaymentWorkflowId } from '@medusajs/medusa/core-flows';
import { MathBN, Modules, PaymentActions } from '@medusajs/framework/utils';
import { PROVIDER_ID, paymentSettings, type ChefPaymentSettings, type Container } from './config';
import { fromMinor, toMinor } from './money';
import { assertOwned, assertSession, EXTERNAL_REFUND, isLiveRefund, isRefundRecord, refundRecord, type PaymentData } from './record';
import { recoverPrice } from './price-change';
import { Refused, StripeApi, type Intent, type StripeRefund } from './stripe-api';

/** Longer than the provider's own calls can take: after this, a session without a Stripe record is not still starting. */
const STARTING_MS = 60_000;
const matchesMode = (settings: ChefPaymentSettings, pi: Intent) =>
  pi.livemode === (settings.mode === 'live') && pi.metadata?.chef_mode === settings.mode;
const UNPAID = ['requires_payment_method', 'requires_confirmation', 'requires_action'];

/** In minor units, from Stripe. `net` counts only refunds that have reached the guest. */
export type Funds = { currency: string; authorized: number; captured: number; refunded: number; refundPending: number; refundFailed: number; net: number };
export type PaymentReport = { session: string | null; payment: string | null; intent: string | null; state: string; problems: string[]; funds: Funds | null };

function fundsOf(pi: Intent, refunds: StripeRefund[]): Funds {
  const sum = (...statuses: string[]) => refunds.filter((r) => statuses.includes(r.status)).reduce((total, r) => total + r.amount, 0);
  const captured = pi.status === 'succeeded' ? pi.amount_received : 0;
  const refunded = sum('succeeded');
  return {
    currency: pi.currency, authorized: pi.status === 'requires_capture' ? pi.amount_capturable : 0, captured, refunded,
    refundPending: sum('pending', 'requires_action'), refundFailed: sum('failed', 'canceled'), net: captured - refunded,
  };
}

const payments = (container: Container) => container.resolve(Modules.PAYMENT);
const refundKey = (r: StripeRefund) => r.metadata?.chef_operation ?? `${EXTERNAL_REFUND}${r.id}`;
const localRefunds = (container: Container, paymentId: string): Promise<any[]> => payments(container).listRefunds({ payment_id: paymentId }, { take: null, withDeleted: true });

async function storedSessions(container: Container): Promise<any[]> {
  const found: any[] = [];
  for (;;) {
    const page = await payments(container).listPaymentSessions(
      { provider_id: PROVIDER_ID }, { take: 200, skip: found.length, order: { id: 'ASC' }, relations: ['payment', 'payment.captures'] });
    found.push(...page);
    if (page.length < 200) return found;
  }
}

/** Where this payment's refunds here and at Stripe differ. */
function refundProblems(stripe: StripeRefund[], local: any[], data: PaymentData | undefined, currency: string): string[] {
  const problems = new Set<string>();
  const live = local.filter((r) => !r.deleted_at);
  for (const r of stripe) {
    const row = local.find((l) => l.idempotency_key === refundKey(r));
    const recorded = !!row && !row.deleted_at && row.status === 'succeeded' && toMinor(row.amount, currency) === r.amount;
    if (isLiveRefund(r.status) !== recorded) problems.add(isLiveRefund(r.status) ? 'refund_not_recorded' : 'failed_refund_recorded');
    if (r.status === 'pending' || r.status === 'requires_action') problems.add('refund_pending');
    if (data?.refunds?.find((known) => known.id === r.id)?.status !== r.status) problems.add('refund_status_stale');
  }
  if (live.some((row) => !stripe.some((r) => refundKey(r) === row.idempotency_key))) problems.add('refund_missing_at_stripe');
  return [...problems];
}

/** Records what Stripe did with a payment's refunds. Sends no refund: the provider finds each one already made. */
export async function reconcileRefunds(container: Container, settings: ChefPaymentSettings, paymentId: string): Promise<void> {
  const service = payments(container);
  const payment = await service.retrievePayment(paymentId);
  const stripe = await new StripeApi(settings).refunds(payment.data.id);
  let failed = false;
  for (const r of stripe) {
    const row = (await localRefunds(container, paymentId)).find((l) => l.idempotency_key === refundKey(r));
    if (isLiveRefund(r.status)) {
      if (row && !row.deleted_at && row.status === 'succeeded') continue;
      await service.refundPayment({ payment_id: paymentId, amount: fromMinor(r.amount, r.currency), idempotency_key: refundKey(r) });
    } else if (row && !row.deleted_at) {
      // as Medusa leaves a refund that failed at once: kept, marked failed, and out of every total
      await service.updateRefunds({ id: row.id, status: 'failed' });
      await service.softDeleteRefunds([row.id]);
      failed = true;
    }
  }
  const now = await service.retrievePayment(paymentId);
  const history = (now.data as PaymentData).refunds;
  if (!Array.isArray(history) || !history.every(isRefundRecord)) throw new Error('The stored refund history could not be verified.');
  const previous = new Map(history.map((r) => [r.id, r]));
  const refunds = stripe.map((r) => refundRecord(r, settings, previous.get(r.id)));
  await service.updatePayment({ id: paymentId, data: { ...now.data, refunds } });
  if (failed) {
    const { payments: all } = await service.retrievePaymentCollection(payment.payment_collection_id, { relations: ['payments', 'payments.refunds'] });
    const total = all.flatMap((p: any) => p.refunds ?? []).reduce((sum: any, r: any) => MathBN.add(sum, r.amount), MathBN.convert(0));
    await service.updatePaymentCollections(payment.payment_collection_id, { refunded_amount: total });
  }
}

async function inspect(container: Container, settings: ChefPaymentSettings, api: StripeApi, session: any, intents: Intent[]): Promise<PaymentReport & { pi?: Intent }> {
  const payment = session.payment ?? null;
  const data = (payment?.data ?? session.data) as PaymentData | undefined;
  const pi = intents.find((i) => (data?.id ? i.id === data.id : i.metadata.session_id === session.id));
  const report = { session: session.id, payment: payment?.id ?? null, intent: pi?.id ?? data?.id ?? null, problems: [] as string[], funds: null as Funds | null, pi };
  if (!pi) {
    if (data?.id) return { ...report, state: 'unknown', problems: ['missing_at_stripe'] };
    const starting = Date.now() - new Date(session.created_at).getTime() < STARTING_MS;
    return { ...report, state: starting ? 'starting' : 'never_started', problems: starting ? ['starting'] : [] };
  }
  if (!matchesMode(settings, pi)) return { ...report, state: pi.status, problems: ['mismatch'] };
  const refunds = pi.status === 'succeeded' ? await api.refunds(pi.id) : [];
  report.funds = fundsOf(pi, refunds);
  if (!data?.id) return { ...report, state: pi.status, problems: pi.status === 'canceled' ? [] : ['not_recorded'] };
  try {
    assertSession(settings, pi, session);
    if (payment) assertOwned(settings, pi, data);
  } catch {
    return { ...report, state: pi.status, problems: ['mismatch'] };
  }
  const { problems } = report;
  if (pi.status === 'canceled') {
    if (payment && !payment.canceled_at) problems.push('cancellation_not_recorded');
  } else if (pi.status === 'requires_capture') {
    problems.push(payment ? 'awaiting_capture' : 'authorization_not_recorded');
    if (payment?.captures?.length) problems.push('capture_interrupted');
  } else if (pi.status === 'succeeded') {
    const captured = (payment?.captures ?? []).reduce((sum: number, c: any) => sum + toMinor(c.amount, pi.currency), 0);
    if (!payment?.captured_at || captured !== pi.amount_received || pi.amount_received !== pi.amount) problems.push('capture_not_recorded');
    if (payment?.canceled_at) problems.push('mismatch');
    if (payment) problems.push(...refundProblems(refunds, await localRefunds(container, payment.id), payment.data, pi.currency));
    else if (refunds.length) problems.push('refund_not_recorded');
  } else {
    problems.push(pi.status === 'processing' ? 'processing' : 'open');
  }
  // One Stripe payment recorded as two: never repaired here, because someone has to say which one is right
  if ((await payments(container).listPayments({ payment_session_id: session.id }, { take: 2, select: ['id'] })).length > 1) problems.push('recorded_twice');
  return { ...report, state: pi.status };
}

async function repair(container: Container, api: StripeApi, settings: ChefPaymentSettings, session: any, report: PaymentReport & { pi?: Intent }) {
  const { pi } = report;
  if (!pi || !matchesMode(settings, pi)) return;
  let { problems } = report;
  if (problems.includes('mismatch') && !session.payment) {
    // Validate the repaired session again before the usual payment workflow can run.
    if (!(await recoverPrice(payments(container), session, pi))) return;
    session = await payments(container).retrievePaymentSession(session.id, { relations: ['payment', 'payment.captures'] });
    problems = (await inspect(container, settings, api, session, [pi])).problems;
  }
  if (problems.includes('mismatch') || problems.includes('recorded_twice')) return;
  if (problems.includes('not_recorded')) {
    if (UNPAID.includes(pi.status)) await api.cancel(pi.id);
    return;
  }
  if (problems.includes('cancellation_not_recorded')) await payments(container).cancelPayment(session.payment.id);
  if (problems.includes('authorization_not_recorded') || problems.includes('capture_not_recorded')) {
    // Killed while Stripe was capturing: Medusa's capture row is there without its date, and every retry would be
    // refused as a second capture. The row is right, so only the date is missing; the workflow then updates the totals.
    if (pi.status === 'succeeded' && session.payment?.captures?.length && !session.payment.captured_at) {
      await payments(container).updatePayment({ id: session.payment.id, captured_at: new Date() });
    }
    // the workflow a delivered event runs, asked with the state Stripe has now
    const action = pi.status === 'succeeded' ? PaymentActions.SUCCESSFUL : PaymentActions.AUTHORIZED;
    await container.resolve(Modules.WORKFLOW_ENGINE).run(processPaymentWorkflowId, { input: { action, data: { session_id: session.id, amount: fromMinor(pi.amount, pi.currency) } } });
  }
  if (problems.includes('capture_interrupted')) {
    // Stripe took nothing. As Medusa does when a capture fails, once no call can still be waiting for its answer
    const stale = session.payment.captures.filter((c: any) => Date.now() - new Date(c.created_at).getTime() > STARTING_MS);
    if (stale.length) await payments(container).deleteCaptures(stale.map((c: any) => c.id));
  }
  if (pi.status === 'succeeded') {
    const { payment } = await payments(container).retrievePaymentSession(session.id, { relations: ['payment'] });
    if (payment) await reconcileRefunds(container, settings, payment.id);
  }
}

/** What an older build could not finish. Throws when Stripe or the settings cannot be read: never "all clear".
 * Scoped checks supply each session's expected creation operation. Even if all the local links agree,
 * the original provider operation must match before repair or a caller can rely on this report. */
export async function checkPayments(container: Container, apply = false, only?: ReadonlyMap<string, string>): Promise<{ unresolved: number; payments: PaymentReport[] }> {
  const settings = paymentSettings(container);
  const sessions = (await storedSessions(container)).filter((s) => !only || only.has(s.id));
  if (!settings) {
    if (sessions.length) throw new Error('This store has payments but no payment settings to check them with.');
    return { unresolved: 0, payments: [] };
  }
  const api = new StripeApi(settings);
  const intents = await api.intents();
  // An intent ID can be accounted for only by that intent. Multiple provider records
  // naming the same session are not interchangeable and must not trigger automatic writes.
  const sessionIds = new Set(sessions.map((s) => s.id));
  const references = new Map<string, number>();
  for (const pi of intents) {
    const id = pi.metadata.session_id;
    references.set(id, (references.get(id) ?? 0) + 1);
  }
  const reports: PaymentReport[] = [];
  const add = ({ pi: _, ...report }: PaymentReport & { pi?: Intent }) => reports.push(report);
  for (const session of sessions) {
    const report = await inspect(container, settings, api, session, intents);
    const matchesOperation = (pi?: Intent) => !only || (!!pi?.metadata.chef_operation && pi.metadata.chef_operation === only.get(session.id));
    if (!matchesOperation(report.pi) || (references.get(session.id) ?? 0) > 1) {
      if (!report.problems.includes('mismatch')) report.problems.push('mismatch');
      add(report);
      continue;
    }
    if (!apply || !report.problems.length) {
      add(report);
      continue;
    }
    // One payment that cannot be repaired must not hide the others: it stays in the list with its problem
    await repair(container, api, settings, session, report).catch((err) => container.resolve('logger').warn(`[payments] ${session.id} was not reconciled: ${(err as Error)?.message}`));
    const [again] = await payments(container).listPaymentSessions({ id: session.id }, { relations: ['payment', 'payment.captures'] });
    const pi = report.intent ? await api.retrieve(report.intent).catch((err) => {
      if (err instanceof Refused && err.status === 404) return undefined; // still missing, which is what is reported
      throw err;
    }) : undefined;
    const refreshed = await inspect(container, settings, api, again, pi ? [pi] : []);
    if (!matchesOperation(pi) && !refreshed.problems.includes('mismatch')) refreshed.problems.push('mismatch');
    add(refreshed);
  }
  if (only) return { unresolved: reports.filter((r) => r.problems.length).length, payments: reports };
  // Money at Stripe with no session left here to explain it
  const claimed = new Set(reports.map((r) => r.intent));
  for (const pi of intents) {
    if (claimed.has(pi.id)) continue;
    const id = pi.metadata.session_id;
    const mismatch = !matchesMode(settings, pi) || sessionIds.has(id) || (references.get(id) ?? 0) > 1;
    const money = ['succeeded', 'requires_capture', 'processing'].includes(pi.status);
    if (mismatch || money) {
      reports.push({
        session: null, payment: null, intent: pi.id, state: pi.status,
        problems: [mismatch ? 'mismatch' : 'no_session'],
        funds: fundsOf(pi, pi.status === 'succeeded' ? await api.refunds(pi.id) : []),
      });
    } else if (apply && UNPAID.includes(pi.status)) {
      await api.cancel(pi.id).catch(() => undefined);
    }
  }
  return { unresolved: reports.filter((r) => r.problems.length).length, payments: reports };
}
