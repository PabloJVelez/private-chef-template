/** A menu's per-person prices, from apps/medusa/src/api/admin/menus/[id]/pricing/route.ts. */
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { parseQuery } from "../../../../../lib/chef-workspace/query"
import { menuPricingSchema } from "../../../../../lib/menu-input"
import { MENU_MODULE } from "../../../../../modules/menu"
import type MenuModuleService from "../../../../../modules/menu/service"
import { saveMenuPricingWorkflow } from "../../../../../workflows/save-menu-pricing"

export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  const menus = req.scope.resolve<MenuModuleService>(MENU_MODULE)
  const menu = await menus.retrieveMenu(req.params.id)
  const prices = await menus.listMenuExperiencePrices({ menu_id: menu.id }, { order: { created_at: "ASC" } })
  res.json({ prices, allow_tbd_pricing: Boolean(menu.allow_tbd_pricing) })
}

/** The body is the complete price list: see MenuModuleService.saveMenuPricing. */
export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  const input = parseQuery(menuPricingSchema, req.body)
  const { result } = await saveMenuPricingWorkflow(req.scope).run({ input: { ...input, menu_id: req.params.id } })
  res.json({ prices: result.prices, allow_tbd_pricing: input.allow_tbd_pricing })
}
