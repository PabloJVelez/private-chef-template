/**
 * Builds the chef storefront Worker. `react-router build` (vite.workers.config.ts) into
 * build-workers/, then bundles workers/app.ts with that server build into build-workers/worker.mjs, the module the
 * Worker runs (Node built-ins stay imports; workerd's nodejs_compat provides them).
 */
import { execFileSync } from 'node:child_process';
import { builtinModules, createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// A full monorepo install can place the CLI in the storefront workspace; a focused
// install can hoist it. Resolve the bin from this app's declared dependency in either case.
const require = createRequire(import.meta.url);
const routerPackage = require.resolve('@react-router/dev/package.json');
const routerBin = path.resolve(path.dirname(routerPackage), require(routerPackage).bin['react-router']);
execFileSync(process.execPath, [routerBin, 'build', '--config', 'vite.workers.config.ts'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, STOREFRONT_BUILD_DIR: 'build-workers' },
});
await build({
  entryPoints: [path.join(root, 'workers/app.ts')],
  outfile: path.join(root, 'build-workers/worker.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  mainFields: ['module', 'main'],
  conditions: ['workerd', 'worker', 'import'],
  external: [...builtinModules, ...builtinModules.map((m) => `node:${m}`)],
  logLevel: 'warning',
});
console.log('built build-workers/worker.mjs');
