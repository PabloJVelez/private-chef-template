import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { z } from "@medusajs/framework/zod"
import { parseQuery } from "../../../../../lib/chef-workspace/query"
import { duplicateMenuWorkflow } from "../../../../../workflows/duplicate-menu"

const duplicateMenuSchema = z.object({ name: z.string().min(1).optional() })

export async function POST(req: MedusaRequest, res: MedusaResponse): Promise<void> {
  const { name } = parseQuery(duplicateMenuSchema, req.body ?? {})
  const { result } = await duplicateMenuWorkflow(req.scope).run({ input: { id: req.params.id, name } })
  res.status(201).json(result.menu)
}
