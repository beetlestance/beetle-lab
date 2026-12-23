import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { browserValidation } from './scripts/browser-validation.js';
import { referenceAssets } from './scripts/reference-assets.js';

const { version } = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig({
  // The bundle's release for the update notice; the release commit bumps every workspace package together.
  define: { 'import.meta.env.BEETLE_VERSION': JSON.stringify(version) },
  root: new URL('.', import.meta.url).pathname,
  plugins: [browserValidation(), referenceAssets(), react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api/v2': { target: 'http://127.0.0.1:4311', changeOrigin: false },
      '/mcp': { target: 'http://127.0.0.1:4311', changeOrigin: false },
      '/oauth': { target: 'http://127.0.0.1:4311', changeOrigin: false },
      '/.well-known/oauth-': { target: 'http://127.0.0.1:4311', changeOrigin: false },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // The CSP allows fonts from 'self' only, so fonts ship as files, never data: URIs.
    assetsInlineLimit: (file) => (/\.(woff2?|ttf|otf)$/.test(file) ? false : undefined),
  },
});
