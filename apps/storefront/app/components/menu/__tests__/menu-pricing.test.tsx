import { estimatePricePerPersonForRequest } from '@libs/constants/pricing';
import { chefConfigFromProfile } from '@libs/config/chef/chef-profile';
import { experienceStartingPrice, menuExperiencePrice, menuOffersExperience, menuStartingPrice, priceLabel, requestableExperiences } from '@libs/util/menu-pricing';

const row = (experience_type_id: string, price_per_person: number) => ({ experience_type_id, price_per_person }) as never;
const menu = (...rows: never[]) => ({ menu_experience_prices: rows, allow_tbd_pricing: true });
const offered = (...ids: string[]) => ids.map((id) => ({ id, is_active: true }));

describe('menu prices', () => {
  it('one price is shown as it is; several show the lowest as "From"', () => {
    expect(priceLabel(menuStartingPrice(menu(row('a', 12000)), offered('a')))).toBe('$120.00 per person');
    expect(priceLabel(menuStartingPrice(menu(row('a', 12000), row('b', 9500)), offered('a', 'b')))).toBe('From $95.00 per person');
    expect(priceLabel(menuStartingPrice(menu(row('a', 12000)), offered('a', 'b')))).toBe('From $120.00 per person');
  });

  it('offers missing or zero prices only by explicit opt-in and never on a failed read', () => {
    const limited = { ...menu(row('a', 12500), row('b', 0)), allow_tbd_pricing: false };
    expect(menuOffersExperience(limited, 'a')).toBe(true);
    expect(menuOffersExperience(limited, 'b')).toBe(false);
    expect(menuOffersExperience(limited, 'c')).toBe(false);
    expect(menuOffersExperience({ menu_experience_prices: [] }, 'c')).toBe(false);
    expect(menuOffersExperience({ allow_tbd_pricing: true }, 'c')).toBe(false);
    expect(menuOffersExperience(menu(), 'c')).toBe(true);
    expect(menuOffersExperience(menu(row('b', 0)), 'b')).toBe(true);
    expect(menuExperiencePrice(limited, 'b').kind).toBe('unavailable');
    expect(priceLabel(menuStartingPrice(limited, offered('a', 'b', 'c')))).toBe('$125.00 per person');
    expect(priceLabel(experienceStartingPrice('c', [limited, menu(row('c', 5000))]))).toBe('$50.00 per person');
  });

  it('only advertises active experiences with a bookable menu, including intentional quotes', () => {
    const types = [...offered('a', 'b'), { id: 'old', is_active: false }];
    const dinner = { ...menu(row('a', 10000), row('b', 0)), allow_tbd_pricing: false };
    expect(requestableExperiences(types, [dinner])).toEqual(offered('a'));
    expect(requestableExperiences(types, [dinner, menu()])).toEqual(offered('a', 'b'));
    expect(requestableExperiences(types, [])).toEqual([]);
    expect(requestableExperiences(types, [{ allow_tbd_pricing: true }])).toEqual([]);
  });

  it('leaves out prices of experiences that are no longer offered', () => {
    const m = menu(row('old', 1000), row('a', 12000));
    expect(priceLabel(menuStartingPrice(m, offered('a')))).toBe('$120.00 per person');
    expect(priceLabel(menuStartingPrice(m, [{ id: 'old', is_active: false }, ...offered('a')]))).toBe('$120.00 per person');
  });

  it('no price, or a zero price, is "to be confirmed"; a failed read is not', () => {
    expect(priceLabel(menuStartingPrice(menu(), offered('a')))).toBe('Pricing to be confirmed');
    expect(priceLabel(menuExperiencePrice(menu(row('a', 0)), 'a'))).toBe('Pricing to be confirmed');
    expect(menuStartingPrice(menu(row('a', 12000)), null).kind).toBe('unavailable');
    expect(menuStartingPrice({}, offered('a')).kind).toBe('unavailable');
    expect(experienceStartingPrice('a', null).kind).toBe('unavailable');
  });

  it("an experience starts at its lowest menu's price", () => {
    expect(priceLabel(experienceStartingPrice('a', [menu(row('a', 12000)), menu(row('a', 8000)), menu()]))).toBe('From $80.00 per person');
  });

  it("on a chef's Worker a request without a menu is never quoted a legacy price", () => {
    const base = { eventType: 'Tasting', experienceTypeId: 'a', menus: [] };
    const types = (price_per_unit: number | null) => [{ id: 'a', slug: 'plated-dinner', price_per_unit }] as never;
    expect(estimatePricePerPersonForRequest({ ...base, experienceTypes: types(null), configuredOnly: true })).toBeNull();
    expect(estimatePricePerPersonForRequest({ ...base, experienceTypes: types(5000), configuredOnly: true })).toBe(50);
    expect(estimatePricePerPersonForRequest({ ...base, experienceTypes: types(null) })).toBe(149.99);
  });
});

describe('chef profile', () => {
  it('a store without a profile gets neutral copy under its name, never the demo chef', () => {
    const chef = chefConfigFromProfile(null, 'Chef Birch');
    expect(chef.displayName).toBe('Chef Birch');
    expect(JSON.stringify(chef)).not.toMatch(/elena|austin|texas/i);
  });
});
