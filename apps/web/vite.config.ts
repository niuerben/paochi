import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@paochi/contracts': resolve(import.meta.dirname, '../../packages/contracts/src/index.ts'),
      '@paochi/sdk': resolve(import.meta.dirname, '../../packages/sdk/src/index.ts'),
    },
  },
  server: {
    port: 5173,
    strictPort: false,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3210',
        changeOrigin: true,
      },
    },
  },
});
