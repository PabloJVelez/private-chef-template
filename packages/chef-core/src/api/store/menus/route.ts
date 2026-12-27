import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { containsText } from "../../../lib/chef-workspace/query"
import { MENU_MODULE } from "../../../modules/menu"
import { STOREFRONT_VISIBLE_MENU_STATUSES } from "../../../modules/menu/constants"

// Validation schema for store menu listing
const listStoreMenusSchema = z.object({
  limit: z.string().transform(val => parseInt(val)).optional().default(20),
  offset: z.string().transform(val => parseInt(val)).optional().default(0),
  q: z.string().optional()
})

export async function GET(
  req: MedusaRequest,
  res: MedusaResponse
): Promise<void> {
  const logger = req.scope.resolve<import("@medusajs/framework/types").Logger>("logger")
  
  try {
    const query = listStoreMenusSchema.parse(req.query)
    const menuModuleService = req.scope.resolve(MENU_MODULE) as any
    
    const [menus, count] = await menuModuleService.listAndCountMenus(
      {
        status: {
          $in: STOREFRONT_VISIBLE_MENU_STATUSES,
        },
        ...(query.q ? {
          name: {
            $ilike: containsText(query.q)
          }
        } : {})
      },
      {
        take: query.limit,
        skip: query.offset,
        relations: ["courses", "courses.dishes", "courses.dishes.ingredients", "images", "menu_experience_prices"]
      }
    )

    res.status(200).json({
      menus,
      count,
      offset: query.offset,
      limit: query.limit
    })
  } catch (error) {
    logger.error(`Error listing store menus: ${error instanceof Error ? error.message : String(error)}`)
    res.status(500).json({
      message: "Internal server error",
      error: error instanceof Error ? error.message : "Unknown error"
    })
  }
} 