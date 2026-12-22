/** What Admin may send to change a pending request. Shared by the routes and the form. */
import { z } from '@medusajs/framework/zod';

const required = (label: string) => z.string().trim().min(1, `${label} is required`);
const guests = 'Party size must be between 2 and 50';

/** The editable fields. Not here, so refused: status, date and time (reschedule), duration, event name, charges. */
export const eventChanges = z.strictObject({
  partySize: z.number({ error: guests }).int(guests).min(2, guests).max(50, guests),
  experience_type_id: required('Experience'),
  templateProductId: required('Menu'),
  locationType: z.enum(['customer_location', 'chef_location']),
  locationAddress: required('Location address'),
  firstName: required('First name'),
  lastName: required('Last name'),
  email: z.string().trim().email('Invalid email address'),
  phone: z.string(),
  notes: z.string(),
  specialRequirements: z.string(),
  depositPaid: z.boolean(),
  /** Dollars, as stored. 0 is "to be confirmed". Only ever what the chef typed. */
  totalPrice: z
    .number({ error: 'Enter an amount in dollars, or leave it empty' })
    .min(0, 'The total cannot be negative')
    .max(1_000_000, 'The total is too large')
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Use at most two decimals'),
}).partial();
export type EventChanges = z.infer<typeof eventChanges>;

const revision = z.string().regex(/^[a-f0-9]{32}$/, 'Invalid revision');
export const updateEventBody = eventChanges.extend({ expectedRevision: revision });
export const cancelEventBody = z.strictObject({ expectedRevision: revision });
/** Cancelling a confirmed booking (Phase 4.5): the revision the chef was looking at, nothing else. */
export const cancelBookingBody = z.strictObject({ expectedRevision: revision });
export const rejectEventBody = z.strictObject({
  expectedRevision: revision,
  /** The guest reads this. */
  rejectionReason: required('Rejection reason').max(2000, 'Keep the reason under 2000 characters'),
  /** Private: never in an email. */
  chefNotes: z.string().trim().max(5000).optional(),
});

export const acceptEventBody = z.strictObject({
  expectedRevision: revision,
  /** The total shown to the chef, in dollars: accepting confirms this amount. */
  expectedTotalPrice: z.number().min(0),
  /** Clients from before tickets can only start a non-ticketed booking. */
  expectedTicketsEnabled: z.boolean().optional(),
  expectedDurationMinutes: z.number().int().min(1).max(1440).optional(),
  /** Made by the browser for one Accept click and sent again with every retry of it. */
  requestKey: z.string().regex(/^[A-Za-z0-9-]{16,64}$/, 'Invalid request key'),
  /** Private: never in an email. */
  chefNotes: z.string().trim().max(5000).optional(),
  /** Email the guest that the request is accepted (only while the store's email is on). */
  emailGuest: z.boolean(),
});
