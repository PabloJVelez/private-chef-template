/**
 * The emails of a request: the guest's acknowledgment and one alert per address the chef's deployment lists when it is
 * new, and the guest's notice when it is rejected. Each is its own durable event, recorded with the request's own
 * write (modules/chef-event/service.ts), so each is retried on its own (subscribers/).
 */
import { createHash } from 'node:crypto';
import { Modules } from '@medusajs/framework/utils';
import { EXPERIENCE_TYPE_MODULE } from '../modules/experience-type';
import { MENU_MODULE } from '../modules/menu';
import type { ChefEventAcceptedEmailProps } from '../emails/chef-event-accepted';
import type { ChefEventRejectedEmailProps } from '../emails/chef-event-rejected';
import type { ChefEventRequestedEmailProps } from '../emails/chef-event-requested';
import type { TicketPaymentEmailProps } from '../emails/ticket-payment';
import { requestedStartInEventZone, resolveChefEventDisplayZone } from './chef-event-datetime-display';
import { ACCEPTANCE_EMAIL_EVENT, REJECTION_EMAIL_EVENT, REQUEST_EMAIL_EVENT, type RequestEmail } from '../modules/chef-event/emails';
import { CHEF_PROFILE_METADATA } from './provisioning/constants';
import type { ChefProfile } from './provisioning/schema';
import { fromMinor } from './payments/money';
import type { MailEvidence } from './ticket-checkout';
import { TICKET_MAIL_EVENT, type TicketMail } from './ticket-mail';

type Container = { resolve: (key: string) => any };

/**
 * The store's email settings, set by the app as `projectConfig.chefEmail` (the part of the
 * config where Medusa keeps keys it does not know). Without them email is off: no email
 * is recorded, so turning it on later sends nothing for earlier requests.
 */
export type ChefEmailSettings = {
  /** The sending address. The name beside it is the chef's. */
  from: string;
  /** Who hears about a new request. */
  recipients: string[];
  /** The origin of this store's Admin. */
  adminUrl: string;
};

export function chefEmailSettings(container: Container): ChefEmailSettings | null {
  return container.resolve('configModule').projectConfig.chefEmail ?? null;
}

/**
 * One key per request, kind and recipient: every attempt at one email carries the same one. The address is hashed,
 * as keys are kept in logs.
 */
const addressKey = (to: string) => createHash('sha256').update(to.toLowerCase()).digest('hex').slice(0, 32);
export const requestEmailKey = (chefEventId: string, { kind, to }: RequestEmail) => `chef-event-requested/${chefEventId}/${kind}/${addressKey(to)}`;
/** One acceptance notice per attempt and address: a later acceptance (after one that did not go through) is its own. */
export const acceptanceEmailKey = (chefEventId: string, attemptId: string, to: string) => `chef-event-accepted/${chefEventId}/${attemptId}/${addressKey(to)}`;
export const rejectionEmailKey = (chefEventId: string, to: string) => `chef-event-rejected/${chefEventId}/guest/${addressKey(to)}`;

const usd = (value: number) => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const header = (value: string) => value.replace(/[\r\n"<>\\]+/g, ' ').trim();

const LOCATIONS: Record<string, string> = {
  customer_location: "at Customer's Location",
  chef_location: "at Chef's Location",
};

/** What every email of this store says about itself. */
async function storeBrand(container: Container) {
  const [store] = await container.resolve(Modules.STORE).listStores({}, { take: 1 });
  const profile = store?.metadata?.[CHEF_PROFILE_METADATA] as ChefProfile | undefined;
  return {
    name: profile?.display_name ?? store?.name ?? '',
    email: profile?.contact?.email ?? '',
    phone: profile?.contact?.phone ?? '',
    response_time: profile?.contact?.response_time ?? '',
  };
}

const eventTypeOf = async (container: Container, request: Record<string, any>): Promise<string> => {
  // the name on the request's own experience, even if the chef removed it a moment later
  const [experience] = await container.resolve(EXPERIENCE_TYPE_MODULE).listExperienceTypes({ id: request.experience_type_id }, { take: 1, withDeleted: true });
  // requests from before the catalog store a type such as `plated_dinner`
  return experience?.name ?? (/^[a-z]+(_[a-z]+)+$/.test(request.eventType) ? request.eventType.split('_').map((w: string) => w[0]!.toUpperCase() + w.slice(1)).join(' ') : request.eventType);
};

const customerOf = (request: Record<string, any>) => ({
  first_name: request.firstName,
  last_name: request.lastName,
  email: request.email,
  phone: request.phone || 'Not provided',
});

/** When and where, as the event's own time zone shows it. */
const bookingOf = (request: Record<string, any>, eventType: string) => {
  const start = requestedStartInEventZone(request).setLocale('en-US');
  return {
    date: start.toFormat('cccc, LLLL d, yyyy'),
    time: `${start.toFormat('h:mm a ZZZZ')} (${resolveChefEventDisplayZone(request)})`,
    event_type: eventType,
    location_type: LOCATIONS[request.locationType] ?? request.locationType,
    location_address: request.locationAddress || 'Not provided',
    party_size: request.partySize,
  };
};

/** The notification for one of a stored request's emails. */
export async function composeRequestEmail(container: Container, settings: ChefEmailSettings, request: Record<string, any>, email: RequestEmail) {
  const [brand, eventType, [menu]] = await Promise.all([
    storeBrand(container),
    eventTypeOf(container, request),
    container.resolve(MENU_MODULE).listMenus({ id: request.templateProductId }, { take: 1, withDeleted: true }),
  ]);

  const start = requestedStartInEventZone(request).setLocale('en-US');
  const total = Number(request.totalPrice);
  const guest = email.kind === 'guest';
  const props: ChefEventRequestedEmailProps = {
    emailType: guest ? 'customer_confirmation' : 'chef_notification',
    customer: customerOf(request),
    booking: {
      ...bookingOf(request, eventType),
      menu: menu?.name ?? 'Not available',
      notes: request.notes ?? '',
      special_requirements: request.specialRequirements ?? '',
    },
    // 0 is stored for a menu whose price the chef gives on request
    event: { total_price: total > 0 ? usd(total) : 'To be confirmed' },
    requestReference: request.id.slice(-8).toUpperCase(),
    brand,
    year: new Date().getFullYear(),
    ...(guest ? {} : { adminUrl: `${settings.adminUrl}/app/chef-events/${request.id}` }),
  };
  const replyTo = guest ? brand.email : request.email;
  return {
    to: email.to,
    from: `"${header(brand.name)}" <${settings.from}>`,
    channel: 'email',
    template: 'chef-event-requested',
    data: {
      ...props,
      subject: header(
        guest ? `We received your request: ${eventType}` : `New request: ${eventType}, ${start.toFormat('LLL d')}, ${request.partySize} guests`,
      ),
      ...(replyTo ? { reply_to: replyTo } : {}),
    },
    trigger_type: REQUEST_EMAIL_EVENT,
    resource_type: 'chef_event',
    resource_id: request.id,
    idempotency_key: requestEmailKey(request.id, email),
  };
}

/**
 * The notification that tells the guest their request was rejected, and why. Built from named fields: the chef's private
 * notes, the request's Notes and its Special Requirements are never passed to it.
 */
export async function composeRejectionEmail(container: Container, settings: ChefEmailSettings, request: Record<string, any>, to: string) {
  const [{ response_time: _, ...brand }, eventType] = await Promise.all([storeBrand(container), eventTypeOf(container, request)]);
  const rejected = new Date(request.updated_at);
  const props: ChefEventRejectedEmailProps = {
    customer: customerOf(request),
    booking: bookingOf(request, eventType),
    rejection: { reason: request.rejectionReason },
    requestReference: request.id.slice(-8).toUpperCase(),
    rejectionDate: rejected.toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: resolveChefEventDisplayZone(request) }),
    brand,
    year: rejected.getFullYear(),
  };
  return {
    to,
    from: `"${header(brand.name)}" <${settings.from}>`,
    channel: 'email',
    template: 'chef-event-rejected',
    data: { ...props, subject: header(`Update on your request: ${eventType}`), ...(brand.email ? { reply_to: brand.email } : {}) },
    trigger_type: REJECTION_EMAIL_EVENT,
    resource_type: 'chef_event',
    resource_id: request.id,
    idempotency_key: rejectionEmailKey(request.id, to),
  };
}

/**
 * The notification that tells the guest their request was accepted. Built from named fields: the chef's private notes,
 * the request's Notes and its Special Requirements are never passed to it.
 */
export async function composeAcceptanceEmail(container: Container, settings: ChefEmailSettings, request: Record<string, any>, attemptId: string, to: string) {
  const [{ response_time: _, ...brand }, eventType, [menu]] = await Promise.all([
    storeBrand(container),
    eventTypeOf(container, request),
    container.resolve(MENU_MODULE).listMenus({ id: request.templateProductId }, { take: 1, withDeleted: true }),
  ]);
  const accepted = new Date(request.acceptedAt ?? request.updated_at);
  const props: ChefEventAcceptedEmailProps = {
    customer: customerOf(request),
    booking: { ...bookingOf(request, eventType), menu: menu?.name ?? 'Not available' },
    event: { total_price: usd(Number(request.totalPrice)) },
    requestReference: request.id.slice(-8).toUpperCase(),
    acceptanceDate: accepted.toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: resolveChefEventDisplayZone(request) }),
    brand,
    year: accepted.getFullYear(),
  };
  return {
    to,
    from: `"${header(brand.name)}" <${settings.from}>`,
    channel: 'email',
    template: 'chef-event-accepted',
    data: { ...props, subject: header(`Your event is confirmed: ${eventType}`), ...(brand.email ? { reply_to: brand.email } : {}) },
    trigger_type: ACCEPTANCE_EMAIL_EVENT,
    resource_type: 'chef_event',
    resource_id: request.id,
    idempotency_key: acceptanceEmailKey(request.id, attemptId, to),
  };
}

/**
 * The receipt for one captured ticket payment, or the notice of one refund, to the buyer of that order. Built from named
 * fields: nothing of the booking's organizer, its address, its notes or its other buyers is passed to it.
 */
export async function composeTicketMail(container: Container, settings: ChefEmailSettings, mail: TicketMail, { stripeMode, event, sale, currency, recordedAt }: MailEvidence) {
  const [{ response_time: _, ...brand }, eventType] = await Promise.all([storeBrand(container), eventTypeOf(container, event)]);
  const money = (minor: number) => Number(fromMinor(minor, currency).numeric).toLocaleString('en-US', { style: 'currency', currency: currency.toUpperCase() });
  const { date, time } = bookingOf(event, eventType);
  const reference = `#${sale.displayId}`;
  const label = stripeMode === 'live' ? (mail.kind === 'refund' ? 'Refund notice' : 'Receipt')
    : (mail.kind === 'refund' ? 'Test refund notice' : 'Test receipt');
  const props: TicketPaymentEmailProps = {
    stripeMode,
    kind: mail.kind,
    to: mail.to,
    order: { reference, tickets: sale.seats },
    event: { type: eventType, date, time },
    amount: money(mail.cents),
    charged: money(sale.cents),
    recorded: recordedAt.toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: resolveChefEventDisplayZone(event) }),
    brand,
    year: recordedAt.getFullYear(),
  };
  return {
    to: mail.to,
    from: `"${header(brand.name)}" <${settings.from}>`,
    channel: 'email',
    template: 'ticket-payment',
    data: { ...props, subject: header(`${label}: ${eventType}, order ${reference}`), ...(brand.email ? { reply_to: brand.email } : {}) },
    trigger_type: TICKET_MAIL_EVENT,
    resource_type: 'order',
    resource_id: sale.orderId,
    idempotency_key: mail.key,
  };
}
