import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg'],
      manifest: {
        name: 'CF Notepad',
        short_name: 'Notepad',
        description: 'Private personal notepad',
        theme_color: '#f5f5f2',
        background_color: '#f5f5f2',
        display: 'standalone',
        start_url: '/',
        icons: [{ src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }]
      },
      workbox: {
        navigateFallback: '/index.html',
        runtimeCaching: [],
        cleanupOutdatedCaches: true
      }
    })
  ],
  server: {
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8787' }
  },
  build: { sourcemap: true }
});
