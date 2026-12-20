import type { StoreExperienceTypeDTO } from '@libs/util/server/data/experience-types.server';
import type { StoreMenuDTO } from '@libs/util/server/data/menus.server';

/**
 * What a menu (or an experience) costs per person, from the chef's menu and experience price matrix:
 * - `fixed`: every option costs this; `from`: the lowest of several prices, or some options are still unpriced;
 * - `tbd`: the chef configured no price; `unavailable`: prices could not be read (never shown as `tbd` or $0).
 */
export type PriceDisplay = { kind: 'fixed' | 'from'; cents: number } | { kind: 'tbd' } | { kind: 'unavailable' };

export const PRICE_TBD = 'Pricing to be confirmed';
export const PRICE_UNAVAILABLE = 'Price unavailable right now';

type MenuPricing = Pick<StoreMenuDTO, 'menu_experience_prices' | 'allow_tbd_pricing'>;

/** Positive cents, null for an explicitly permitted quote, undefined for an option we cannot offer. */
function optionPrice(menu: MenuPricing, experienceTypeId: string): number | null | undefined {
  if (!Array.isArray(menu.menu_experience_prices)) return undefined;
  const row = menu.menu_experience_prices.find((p) => p.experience_type_id === experienceTypeId);
  const cents = Number(row?.price_per_person ?? 0);
  if (!Number.isFinite(cents) || cents < 0) return undefined;
  if (cents > 0) return cents;
  return menu.allow_tbd_pricing === true ? null : undefined;
}

export function menuOffersExperience(menu: MenuPricing, experienceTypeId: string): boolean {
  return optionPrice(menu, experienceTypeId) !== undefined;
}

/** A request link is useful only if an active experience has at least one eligible menu. */
export function requestableExperiences<T extends Pick<StoreExperienceTypeDTO, 'id' | 'is_active'>>(
  types: T[],
  menus: MenuPricing[],
): T[] {
  return types.filter((t) => t.is_active && menus.some((menu) => menuOffersExperience(menu, t.id)));
}

function summarize(options: (number | null | undefined)[]): PriceDisplay {
  const prices = options.filter((p): p is number | null => p !== undefined);
  if (!prices.length) return { kind: 'unavailable' };
  const known = prices.filter((p): p is number => p !== null);
  if (!known.length) return { kind: 'tbd' };
  const cents = Math.min(...known);
  return { kind: known.length === prices.length && known.every((p) => p === cents) ? 'fixed' : 'from', cents };
}

/** A menu's price for one experience. */
export function menuExperiencePrice(menu: MenuPricing, experienceTypeId: string): PriceDisplay {
  return summarize([optionPrice(menu, experienceTypeId)]);
}

/**
 * A menu's starting price over the experiences a customer can choose. `experienceTypes` is `null` when they could not
 * be read: the matrix may then hold prices for experiences no longer offered, so no price is claimed.
 */
export function menuStartingPrice(
  menu: MenuPricing,
  experienceTypes: Pick<StoreExperienceTypeDTO, 'id' | 'is_active'>[] | null,
): PriceDisplay {
  if (!experienceTypes || !Array.isArray(menu.menu_experience_prices)) return { kind: 'unavailable' };
  return summarize(experienceTypes.filter((t) => t.is_active).map((t) => optionPrice(menu, t.id)));
}

/** An experience's starting price over the menus on offer (`null` when they could not be read). */
export function experienceStartingPrice(
  experienceTypeId: string,
  menus: MenuPricing[] | null,
): PriceDisplay {
  if (!menus || menus.some((m) => !Array.isArray(m.menu_experience_prices))) return { kind: 'unavailable' };
  return summarize(menus.map((m) => optionPrice(m, experienceTypeId)));
}

export const formatCents = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** `$95.00 per person`, `From $95.00 per person`, or why there is no price. */
export function priceLabel(price: PriceDisplay): string {
  if (price.kind === 'tbd') return PRICE_TBD;
  if (price.kind === 'unavailable') return PRICE_UNAVAILABLE;
  return `${price.kind === 'from' ? 'From ' : ''}${formatCents(price.cents)} per person`;
}
