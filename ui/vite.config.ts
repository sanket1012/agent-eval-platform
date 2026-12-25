import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

// In dev, `/api/*` is proxied to the NestJS API on localhost:3000. In docker, nginx does the same (ui/nginx.conf).
export default defineConfig({
  plugins: [vue()],
  define: { __BUILD__: JSON.stringify(new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC') },   // shown in the sidebar: which copy of the app a tab is running
  server: { port: 5173, proxy: { '/api': { target: 'http://localhost:3000', rewrite: (p) => p.replace(/^\/api/, '') } } },
  test: { environment: 'jsdom', include: ['src/**/*.test.ts'] },
});
