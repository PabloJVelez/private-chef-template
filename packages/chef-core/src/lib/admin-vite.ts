/**
 * The chef Admin, for the dashboard build of an app that uses this plugin (cf-medusa apps/chef-api/scripts):
 *
 *   const admin = chefAdmin()
 *   await build({ ..., sources: [admin.source], vite: admin.vite })   // @medusajs/admin-bundler
 *
 * `src/admin` is built from source, as the template's own Admin is, and not from the compiled plugin: its
 * dashboard overrides only exist as source, and a compiled plugin's stylesheet is not loaded by the dashboard.
 */
import path from 'node:path';
import { unlock } from '@unlockable/vite-plugin-unlock';
import { privateChefAdminPreset } from './admin-main-sidebar';

const PACKAGE_DIR = path.dirname(require.resolve('@pabs/chef-core/package.json'));

/** State or React context lives in these, so the chef pages must use the very copy the dashboard uses. */
const SHARED =
  /^(react|react-dom|react-router|react-router-dom|react-hook-form|@hookform\/resolvers|react-i18next|i18next|@tanstack\/react-(query|table)|@medusajs\/(ui|icons|js-sdk|admin-sdk))(\/|$)/;

type ResolveContext = {
  resolve(source: string, importer: string, options: object): Promise<{ id: string } | null>;
};

export function chefAdmin() {
  const source = path.join(PACKAGE_DIR, 'src/admin');
  const dashboard = require.resolve('@medusajs/dashboard/package.json', { paths: [process.cwd()] });
  return {
    source,
    vite: () => ({
      plugins: [
        unlock(privateChefAdminPreset({ overrides: path.join(source, 'overrides') })),
        {
          name: 'chef-core:dashboard-dependencies',
          enforce: 'pre' as const,
          async resolveId(this: ResolveContext, id: string, importer: string | undefined, options: object) {
            if (!importer?.startsWith(source + path.sep) || !SHARED.test(id)) return null;
            return this.resolve(id, dashboard, { ...options, skipSelf: true });
          },
        },
      ],
    }),
  };
}
