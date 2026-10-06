import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ''), ...process.env };
  const host =
    env.HOST === '0.0.0.0' || !env.HOST
      ? '127.0.0.1'
      : env.HOST === '::'
        ? '[::1]'
        : env.HOST.includes(':')
          ? `[${env.HOST}]`
          : env.HOST;
  return {
    root: resolve('apps/web'),
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: Number(env.PAOCHI_DEV_WEB_PORT ?? 5173),
      strictPort: true,
      proxy: { '/api': `http://${host}:${env.PORT ?? 4317}` },
    },
    build: { outDir: resolve('dist/web'), emptyOutDir: true },
  };
});
