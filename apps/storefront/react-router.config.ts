import type { Config } from '@react-router/dev/config';

// Defaults as before; the Workers pilot build (vite.workers.config.ts) writes to build-workers/ instead.
export default {
  ssr: true,
  buildDirectory: process.env.STOREFRONT_BUILD_DIR ?? 'build',
} satisfies Config;
