import { MedusaError } from '@medusajs/framework/utils';
import { MENU_MODULE } from '../modules/menu';
import { STOREFRONT_VISIBLE_MENU_STATUSES } from '../modules/menu/constants';

export const MENU_OPTION_UNAVAILABLE = 'menu_option_unavailable';

const unavailable = (message: string) => new MedusaError(MedusaError.Types.INVALID_DATA, message, MENU_OPTION_UNAVAILABLE);

/**
 * A menu's price per person for an experience, in cents (0: the chef quotes it), and whether it is offered at all.
 * Refuses a menu that guests cannot choose, unless `anyStatus`.
 */
export async function menuOffer(
  container: { resolve: (key: string) => any },
  { menuId, experienceId, anyStatus = false }: { menuId: string; experienceId: string; anyStatus?: boolean },
): Promise<{ cents: number; offered: boolean }> {
  const menus = container.resolve(MENU_MODULE);
  const [menu] = await menus.listMenus(
    { id: menuId, ...(anyStatus ? {} : { status: { $in: STOREFRONT_VISIBLE_MENU_STATUSES } }) },
    { take: 1 },
  );
  if (!menu) throw unavailable('This menu is no longer available. Choose another menu.');
  const [price] = await menus.listMenuExperiencePrices({ menu_id: menu.id, experience_type_id: experienceId });
  const cents = Number(price?.price_per_person ?? 0);
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error('The configured price could not be read');
  return { cents, offered: cents > 0 || menu.allow_tbd_pricing === true };
}

export const notOffered = () => unavailable('This experience is not available for this menu. Choose a different menu or experience.');
