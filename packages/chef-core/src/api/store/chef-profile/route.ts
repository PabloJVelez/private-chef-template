/**
 * The chef's public profile (name, biography, location, images) for the storefront: one storefront build serves every
 * chef, each reading its own store's profile. Provisioning writes it to the store's metadata; only that key is
 * returned. `null` for a store without one.
 */
import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { IStoreModuleService } from "@medusajs/framework/types"
import { Modules } from "@medusajs/framework/utils"
import { CHEF_PROFILE_METADATA } from "../../../lib/provisioning/constants"

export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const [store] = await req.scope.resolve<IStoreModuleService>(Modules.STORE).listStores({}, { take: 1 })
  res.json({ chef_profile: store?.metadata?.[CHEF_PROFILE_METADATA] ?? null })
}
