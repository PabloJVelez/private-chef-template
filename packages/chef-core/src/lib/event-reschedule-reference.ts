/**
 * The signed reference of a reschedule preview, from apps/medusa/src/lib/private-event-schedule/contract.ts: what the
 * chef reviewed is what can be confirmed, by that administrator, for five minutes. Nothing is stored for a preview.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from '@medusajs/framework/zod';
import { MedusaError } from '@medusajs/framework/utils';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const previewBody = z.strictObject({
  eventId: z.string().min(1).max(200),
  date,
  /** The offered arrival time's own instant: a wall-clock time can happen twice on one date. */
  slotStart: z.string().datetime(),
});
export const referenceBody = z.strictObject({ reference: z.string().min(1).max(4096) });

const command = z.strictObject({
  actorId: z.string().min(1),
  eventId: z.string().min(1),
  expectedRevision: z.string().regex(/^[a-f0-9]{32}$/),
  date,
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  timezone: z.string().min(1),
  instant: z.string().datetime(),
  expiresAt: z.number().int().positive(),
});
export type RescheduleCommand = z.infer<typeof command>;

const signature = (payload: string, secret: string) =>
  createHmac('sha256', secret).update('private-event-schedule-v1:' + payload).digest();

export function signPreview(input: Omit<RescheduleCommand, 'expiresAt'>, secret: string) {
  const expiresAt = Date.now() + 5 * 60_000;
  const payload = Buffer.from(JSON.stringify({ ...input, expiresAt })).toString('base64url');
  return { reference: `${payload}.${signature(payload, secret).toString('base64url')}`, expiresAt };
}

/** Expiry is not checked here: it only stops a change that was never saved (event-reschedule.ts). */
export function verifyReference(reference: string, actorId: string, secret: string): RescheduleCommand {
  const refused = () => new MedusaError(MedusaError.Types.NOT_ALLOWED, 'This preview is not valid for your login. Preview the new time again.');
  const [payload, signed, ...rest] = reference.split('.');
  if (!payload || !signed || rest.length) throw refused();
  const actual = Buffer.from(signed, 'base64url');
  const expected = signature(payload, secret);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw refused();
  const value = command.parse(JSON.parse(Buffer.from(payload, 'base64url').toString()));
  if (value.actorId !== actorId) throw refused();
  return value;
}
