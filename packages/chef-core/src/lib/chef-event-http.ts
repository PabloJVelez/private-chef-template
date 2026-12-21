/** Answers shared by the Admin routes of one chef event. */
import type { MedusaResponse } from '@medusajs/framework/http';
import { MedusaError } from '@medusajs/framework/utils';
import { rejectionEmailQueued } from '../modules/chef-event/emails';

/** The request as Admin reads it, with the revision its next change has to name. */
export const revisedEvent = ({ event, revision }: { event: any; revision: string }) => ({ ...event, revision });

/** For a rejected request: `queued` is not `delivered`, and `off` means that nobody told the guest. */
export const guestEmail = (event: any) => (rejectionEmailQueued(event) ? ('queued' as const) : ('off' as const));

/** Medusa's generic 409 advises retrying with an Idempotency-Key. These conflicts need their own explanation. */
export async function explainConflicts(res: MedusaResponse, run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    if ((error as { type?: string } | null)?.type !== MedusaError.Types.CONFLICT) throw error;
    res.status(409).json({ type: MedusaError.Types.CONFLICT, message: (error as Error).message });
  }
}
