/**
 * Build of the chef storefront for Cloudflare Workers (two-chef local pilot): `react-router build --config
 * vite.workers.config.ts`. Same app as vite.config.ts; the server bundle targets workerd and uses
 * workers/entry.server.tsx in place of the Node-stream app/entry.server.tsx. Output: build-workers/.
 */
import path from 'node:path';
import { reactRouter } from '@react-router/dev/vite';
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin';
import { defineConfig } from 'vite';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
  resolve: {
    alias: [{ find: /^.*\/app\/entry\.server\.tsx$/, replacement: path.resolve(__dirname, 'workers/entry.server.tsx') }],
  },
  ssr: {
    // 'node' keeps Node built-ins (path, fs from dotenv, ...) as imports, which workerd's nodejs_compat provides;
    // every package is bundled (noExternal) and resolved with the workerd/worker conditions
    target: 'node',
    noExternal: true,
    resolve: { conditions: ['workerd', 'worker', 'browser'], externalConditions: ['workerd', 'worker'] },
  },
  plugins: [reactRouter(), tsconfigPaths({ root: './' }), vanillaExtractPlugin()],
  build: { outDir: 'build-workers' },
});
