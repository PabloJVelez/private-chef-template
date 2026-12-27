/**
 * The store's payment settings, set by the app as `projectConfig.chefPayments` from server-only values and passed
 * unchanged to the provider. Absent: this store has no payment provider.
 */
export type FeeRule =
  | { mode: 'none' }
  /** Basis points of the whole charge: 500 is 5%. */
  | { mode: 'percent'; bps: number }
  /** Minor units (cents) for each ticket. */
  | { mode: 'per_unit'; minor: number };

export type ChefPaymentSettings = {
  /** Absent for the isolated legacy fixture. */
  mode?: 'test' | 'live';
  publicKey?: string;
  /** Written on every payment: another store's payment is never acted on. */
  store: string;
  /** The one connected account this store charges on. */
  account: string;
  apiKey: string;
  webhookSecret: string;
  captureMethod: 'automatic' | 'manual';
  fee: FeeRule;
  refundApplicationFee: boolean;
  /** Local decision only. No email credentials or delivery work belong in the provider. */
  ticketReceipts?: boolean;
};

export type Container = { resolve: (key: string) => any };

export const paymentSettings = (container: Container): ChefPaymentSettings | null =>
  container.resolve('configModule').projectConfig.chefPayments ?? null;

/** `pp_<identifier>_<id>`, as Medusa names a provider. The app registers it with this id. */
export const PROVIDER_IDENTIFIER = 'stripe-connect';
export const PROVIDER_ID = `pp_${PROVIDER_IDENTIFIER}_${PROVIDER_IDENTIFIER}`;
