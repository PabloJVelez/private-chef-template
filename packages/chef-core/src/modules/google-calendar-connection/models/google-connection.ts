import { model } from '@medusajs/framework/utils';

/** At most one row, `google-primary`. A disconnected row keeps only its generation, so late work cannot match it. */
export const GoogleConnection = model.define('chef_google_connection', {
  id: model.id().primaryKey(),
  /** Random, never reused: changes on connect, reconnect, disconnect and after a restore; not on refresh. */
  generation: model.text(),
  /** active | needs_attention | disconnected (enforced by the service). */
  status: model.text(),
  calendar_id: model.text().default('primary'),
  scope: model.text().nullable(),
  admin_user_id: model.text().nullable(),
  access_token_enc: model.text().nullable(),
  access_token_expires_at: model.dateTime().nullable(),
  refresh_token_enc: model.text().nullable(),
  /** Our reason code, never Google's text. */
  last_error_code: model.text().nullable(),
});
