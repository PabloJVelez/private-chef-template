/**
 * Medusa notification provider for the Resend API, from apps/medusa/src/modules/resend/service.ts, for Workers: it
 * calls the API with `fetch`, and a refused or unanswered email throws (the template's provider logged the error and
 * answered as if it had been sent, so nothing tried again).
 *
 * The notification's `idempotency_key` goes with every attempt. A retry after a lost answer is then the same email
 * to the API, which accepts it once.
 */
import { AbstractNotificationProviderService, MedusaError } from '@medusajs/framework/utils';
import type { ProviderSendNotificationDTO, ProviderSendNotificationResultsDTO } from '@medusajs/framework/types';
import { renderEmail } from '../../emails/render';

type ResendOptions = {
  /** The API's origin. Always set by the app: there is no default, so an unfinished configuration reaches nobody. */
  api_url: string;
  api_key?: string;
};

/** Other emails wait while one is being sent: an API that does not answer holds them for this long at most. */
const TIMEOUT_MS = 10_000;

export class ResendNotificationProviderService extends AbstractNotificationProviderService {
  static identifier = 'notification-resend';

  constructor(_: unknown, private readonly options: ResendOptions) {
    super();
  }

  static validateOptions(options: Record<string, unknown>) {
    if (!options.api_url) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, 'Option `api_url` is required by the Resend provider.');
    }
  }

  async send(notification: ProviderSendNotificationDTO): Promise<ProviderSendNotificationResultsDTO> {
    const { to, from, template, data, idempotency_key: key } = notification as ProviderSendNotificationDTO & {
      idempotency_key?: string | null;
    };
    const { subject, reply_to, ...props } = (data ?? {}) as Record<string, unknown>;
    if (!from || !subject) throw new MedusaError(MedusaError.Types.INVALID_DATA, 'An email needs a sender and a subject');

    const res = await fetch(new URL('/emails', this.options.api_url), {
      method: 'POST',
      // a redirect is an unexpected answer, and is refused below (Workers have no `error` mode)
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        'content-type': 'application/json',
        ...(this.options.api_key ? { authorization: `Bearer ${this.options.api_key}` } : {}),
        ...(key ? { 'idempotency-key': key } : {}),
      },
      body: JSON.stringify({ from, to: [to], subject, html: renderEmail(template, props), ...(reply_to ? { reply_to } : {}) }),
    });
    // The answer's text can repeat the address: only its status is kept with the failed delivery
    if (!res.ok) {
      await res.body?.cancel();
      throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, `The email API answered ${res.status}`);
    }
    const { id } = (await res.json()) as { id?: string };
    if (!id) throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, 'The email API did not confirm the email');
    return { id };
  }
}
