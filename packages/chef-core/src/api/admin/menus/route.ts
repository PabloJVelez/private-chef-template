/** Admin menus, from apps/medusa/src/api/admin/menus/route.ts. Errors go to Medusa's error handler. */
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { containsText, parseQuery } from "../../../lib/chef-workspace/query"
import { createMenuSchema } from "../../../lib/menu-input"
import { MENU_MODULE } from "../../../modules/menu"
import { MENU_STATUS_VALUES } from "../../../modules/menu/constants"
import type MenuModuleService from "../../../modules/menu/service"
import { createMenuWorkflow } from "../../../workflows/create-menu"

const listMenusSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(10),
  offset: z.coerce.number().int().min(0).default(0),
  q: z.string().trim().max(200).optional(),
  status: z.enum(MENU_STATUS_VALUES).optional(),
})

export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  const { limit, offset, q, status } = parseQuery(listMenusSchema, req.query)
  const [menus, count] = await req.scope.resolve<MenuModuleService>(MENU_MODULE).listAndCountMenus(
    { ...(q ? { name: { $ilike: containsText(q) } } : {}), ...(status ? { status } : {}) },
    { take: limit, skip: offset, relations: ["courses", "images", "menu_experience_prices"] }
  )
  res.json({ menus, count, offset, limit })
}

export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  const { result } = await createMenuWorkflow(req.scope).run({ input: parseQuery(createMenuSchema, req.body) })
  res.status(201).json(result.menu)
}
