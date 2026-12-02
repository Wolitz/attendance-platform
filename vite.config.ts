import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { join } from 'node:path';

const web = join(import.meta.dirname, 'web');
export default defineConfig({
  root: web,
  publicDir: join(web, 'public'),
  plugins: [react()],
  build: {
    outDir: join(import.meta.dirname, 'dist'), emptyOutDir: true, manifest: 'app-manifest.json', target: 'es2022', sourcemap: false,
    assetsInlineLimit: 0, // the CSP forbids data: fonts
    modulePreload: { polyfill: false },
    rollupOptions: { input: { app: join(web, 'app/index.html'), admin: join(web, 'admin/index.html') } },
  },
});
