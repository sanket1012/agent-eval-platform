import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

// In dev, `/api/*` is proxied to the NestJS API on localhost:3000. In docker, nginx does the same (ui/nginx.conf).
export default defineConfig({
  plugins: [vue()],
  server: { port: 5173, proxy: { '/api': { target: 'http://localhost:3000', rewrite: (p) => p.replace(/^\/api/, '') } } },
  test: { environment: 'jsdom', include: ['src/**/*.test.ts'] },
});
