import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath, URL } from 'node:url';

const api = process.env.API_URL ?? 'http://127.0.0.1:4000';

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@shared': fileURLToPath(new URL('../../packages/shared', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': api,
      '/socket.io': { target: api, ws: true },
    },
  },
  // Old builds' files stay (pruned after a week by scripts/prune-assets.mjs) so an
  // open app from an earlier release can still load its screens.
  build: { target: 'es2022', sourcemap: false, emptyOutDir: false },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
