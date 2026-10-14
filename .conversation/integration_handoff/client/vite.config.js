import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In development the API runs on port 5000 and Vite proxies /api to it,
// so the browser sees a single origin and cookies work exactly as in production.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: process.env.VITE_API_TARGET || 'http://localhost:5000', changeOrigin: false },
    },
  },
  build: { outDir: 'dist', sourcemap: false },
});
