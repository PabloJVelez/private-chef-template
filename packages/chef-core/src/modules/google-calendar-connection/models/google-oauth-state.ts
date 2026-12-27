import { model } from '@medusajs/framework/utils';

/** One attempt to sign in with Google: works once, for the admin, origin and connection that started it. */
export const GoogleOauthState = model.define('chef_google_oauth_state', {
  id: model.id().primaryKey(),
  /** SHA-256 of the state sent to Google. The state itself is never stored. */
  state_hash: model.text().unique(),
  admin_user_id: model.text(),
  origin: model.text(),
  /** The connection's generation when the attempt began; `none` before the first connection. */
  expected_generation: model.text(),
  code_verifier_enc: model.text(),
  expires_at: model.dateTime(),
  consumed_at: model.dateTime().nullable(),
});
