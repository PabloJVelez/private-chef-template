import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http';

/**
 * This store's storefront origin, so the Admin can show images the storefront serves (`/assets/...`). It is read per
 * store, at run time: every chef runs the same Admin build, so a build-time storefront URL cannot be right.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const { projectConfig, admin } = req.scope.resolve('configModule');
  const configured = admin?.storefrontUrl || projectConfig.http.storeCors.split(',')[0].trim();
  res.json({ url: URL.canParse(configured) ? new URL(configured).origin : null });
}
