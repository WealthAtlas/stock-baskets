/// <reference types="vitest" />
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// Published at https://wealthatlas.github.io/stock-baskets/: .github/workflows/deploy.yml builds with that base.
export default defineConfig({
  base: '/',
  define: { __BUILT_AT__: JSON.stringify(new Date().toISOString()) },
  plugins: [react()],
  resolve: {
    alias: {
      '@': resolve(fileURLToPath(new URL('./', import.meta.url)), './src'),
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    execArgv: ['--no-experimental-webstorage'], // Node's own empty localStorage would hide jsdom's
  },
  server: {
    port: 5173,
    fs: { allow: ['..'] }, // the price scripts in configs/
  },
});
