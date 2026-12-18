/**
 * Read-only Admin menu list for the two-chef pilot.
 *
 * Derived from apps/medusa/src/api/admin/menus/route.ts (GET only). The template's POST (create menu) is
 * deliberately not part of chef-core: menu writes are deferred in the pilot and seeded by a test-only entry.
 */
import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { MENU_MODULE } from "../../../modules/menu"
import { MENU_STATUS_VALUES } from "../../../modules/menu/constants"

const listMenusSchema = z.object({
  limit: z.string().transform((val) => parseInt(val)).optional(),
  offset: z.string().transform((val) => parseInt(val)).optional(),
  q: z.string().optional(),
  status: z.enum(MENU_STATUS_VALUES).optional(),
})

export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  const logger = req.scope.resolve<import("@medusajs/framework/types").Logger>("logger")

  try {
    const query = listMenusSchema.parse(req.query)
    const menuModuleService = req.scope.resolve(MENU_MODULE) as any

    const [menus, count] = await menuModuleService.listAndCountMenus(
      {
        ...(query.q ? { name: { $ilike: `%${query.q}%` } } : {}),
        ...(query.status ? { status: query.status } : {}),
      },
      {
        take: query.limit || 10,
        skip: query.offset || 0,
        relations: ["courses", "images", "menu_experience_prices"],
      }
    )

    res.status(200).json({ menus, count, offset: query.offset || 0, limit: query.limit || 10 })
  } catch (error) {
    logger.error(`Error listing menus: ${error instanceof Error ? error.message : String(error)}`)
    res.status(500).json({
      message: "Internal server error",
      error: error instanceof Error ? error.message : "Unknown error",
    })
  }
}
