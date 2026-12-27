/** One Admin menu, from apps/medusa/src/api/admin/menus/[id]/route.ts. Errors go to Medusa's error handler. */
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { parseQuery } from "../../../../lib/chef-workspace/query"
import { updateMenuSchema } from "../../../../lib/menu-input"
import { MENU_MODULE } from "../../../../modules/menu"
import type MenuModuleService from "../../../../modules/menu/service"
import { deleteMenuWorkflow } from "../../../../workflows/delete-menu"
import { updateMenuWorkflow } from "../../../../workflows/update-menu"

export async function GET(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  const menu = await req.scope.resolve<MenuModuleService>(MENU_MODULE).retrieveMenu(req.params.id, {
    relations: ["courses", "courses.dishes", "courses.dishes.ingredients", "images"],
  })
  res.json(menu)
}

export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  const { result } = await updateMenuWorkflow(req.scope).run({
    input: { ...parseQuery(updateMenuSchema, req.body), id: req.params.id },
  })
  res.json(result.menu)
}

export async function DELETE(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  const { result } = await deleteMenuWorkflow(req.scope).run({ input: { id: req.params.id } })
  res.json(result.result)
}
