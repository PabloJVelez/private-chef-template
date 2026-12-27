import { model } from '@medusajs/framework/utils';

/** Registration only. The payment provider always uses a separately pinned account. No OAuth tokens. */
export const StripeRegistration = model.define('chef_stripe_registration', {
  id: model.id().primaryKey(),
  attempt: model.text(),
  kind: model.text(),
  state_hash: model.text().nullable(),
  expires_at: model.dateTime(),
  account_id: model.text().nullable(),
});
