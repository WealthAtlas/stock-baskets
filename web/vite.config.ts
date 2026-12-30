/// <reference types="vitest" />
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// Served by the app (`baskets serve`) at http://127.0.0.1:8770/.
export default defineConfig({
  base: '/',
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
    // BASKETS_URL: an app with a copy of the data, to develop against
    proxy: {
      '/api': { target: process.env.BASKETS_URL ?? 'http://127.0.0.1:8770', changeOrigin: false },
    },
  },
});
