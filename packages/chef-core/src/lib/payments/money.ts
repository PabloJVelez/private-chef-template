/**
 * Money in the provider's smallest unit. The currency always decides the scale, never the shape of the number: a
 * whole-dollar 145 is 14,500 cents. Anything that cannot be converted exactly is refused, not rounded.
 */
import { BigNumber, MathBN, MedusaError } from '@medusajs/framework/utils';
import type { FeeRule } from './config';

const DECIMALS: Record<string, number> = {
  usd: 2, cad: 2, eur: 2, gbp: 2, aud: 2, nzd: 2, chf: 2, mxn: 2, sgd: 2, hkd: 2, dkk: 2, nok: 2, sek: 2,
  jpy: 0, krw: 0,
};

const refuse = (message: string): never => {
  throw new MedusaError(MedusaError.Types.INVALID_DATA, message);
};

function decimals(currency: string): number {
  const code = String(currency ?? '').toLowerCase();
  return Object.hasOwn(DECIMALS, code) ? DECIMALS[code] : refuse(`Payments in "${code || 'an unknown currency'}" are not supported.`);
}

export function toMinor(amount: unknown, currency: string): number {
  const scaled = MathBN.mult(MathBN.convert(amount as any), 10 ** decimals(currency));
  const minor = scaled.toNumber();
  if (!Number.isSafeInteger(minor) || !MathBN.eq(scaled, minor)) refuse(`The amount is not a whole number of ${currency} units.`);
  if (minor <= 0 || minor > 99_999_999) refuse('The amount is outside what a payment can hold.');
  return minor;
}

export const fromMinor = (minor: number, currency: string) => new BigNumber(MathBN.div(minor, 10 ** decimals(currency)));

/** What the fee was calculated from, kept on the payment so a later update cannot quietly switch to another rule. */
export type FeeBasis = string;
/** Set by server code only (Medusa's session `context`, which the storefront cannot send). */
export type SaleLines = { quantity: number; unitAmount: unknown }[];

const percent = (amount: number, bps: number) => Number((BigInt(amount) * BigInt(bps) + 5_000n) / 10_000n);

function quantityOf(lines: SaleLines | undefined, amount: number, currency: string): number {
  if (!Array.isArray(lines) || !lines.length) return refuse('A per-ticket fee needs the ticket lines being paid for.');
  let total = 0;
  let quantity = 0;
  for (const line of lines) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) refuse('A ticket line has an invalid quantity.');
    quantity += line.quantity;
    total += toMinor(line.unitAmount, currency) * line.quantity;
  }
  if (total !== amount) refuse('The ticket lines do not add up to the amount being paid.');
  return quantity;
}

const checked = (fee: number, amount: number) => (fee >= 0 && fee < amount ? fee : refuse('The platform fee must be less than the payment.'));

export function feeFor(rule: FeeRule, amount: number, currency: string, lines?: SaleLines): { fee: number; basis: FeeBasis } {
  if (rule.mode === 'none') return { fee: 0, basis: 'none' };
  if (rule.mode === 'percent') return { fee: checked(percent(amount, rule.bps), amount), basis: `percent:${rule.bps}` };
  const quantity = quantityOf(lines, amount, currency);
  return { fee: checked(rule.minor * quantity, amount), basis: `per_unit:${rule.minor}:${quantity}` };
}

/** The fee of a changed total, by the rule the payment was created with, whatever the store's setting is now. */
export function feeAfterUpdate(basis: FeeBasis, before: { amount: number; fee: number }, amount: number, currency: string, lines?: SaleLines) {
  const [mode, value] = String(basis).split(':');
  if (mode === 'none') return { fee: 0, basis };
  if (mode === 'percent' && /^\d+$/.test(value)) return feeFor({ mode, bps: Number(value) }, amount, currency);
  if (mode === 'per_unit' && /^\d+$/.test(value)) {
    if (amount === before.amount && !lines) return { fee: before.fee, basis };
    return feeFor({ mode, minor: Number(value) }, amount, currency, lines);
  }
  return refuse('The basis of this payment\'s platform fee is not known, so its total cannot be changed.');
}
