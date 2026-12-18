/**
 * Two-chef pilot: builds the chef storefront Worker. `react-router build` (vite.workers.config.ts) into
 * build-workers/, then bundles workers/app.ts with that server build into build-workers/worker.mjs, the module the
 * Worker runs (Node built-ins stay imports; workerd's nodejs_compat provides them). Local only.
 */
import { execFileSync } from 'node:child_process';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = (name) => path.resolve(root, '../../node_modules/.bin', name);
execFileSync(bin('react-router'), ['build', '--config', 'vite.workers.config.ts'], {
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
