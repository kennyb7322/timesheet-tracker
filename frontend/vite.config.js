import fs from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// demo.html (side-by-side demo page) is an extra entry only when the file exists.
const input = { main: 'index.html' }
if (fs.existsSync('demo.html')) input.demo = 'demo.html'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'icons/apple-touch-icon.png'],
      manifest: {
        name: 'RideshareB',
        short_name: 'RideshareB',
        description: 'Ride. Hire by the hour. Hand off deliveries.',
        lang: 'en',
        start_url: '/',
        scope: '/',
        id: '/',
        display: 'standalone',
        orientation: 'portrait',
        theme_color: '#0A0E14',
        background_color: '#0A0E14',
        categories: ['travel', 'business', 'productivity'],
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        shortcuts: [
          { name: 'Book a ride', short_name: 'Ride', url: '/?go=ride', icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }] },
          { name: 'Send a delivery', short_name: 'Deliver', url: '/?go=deliver', icons: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }] },
        ],
      },
      workbox: {
        // App shell only. The API is never cached: no runtime caching rules, and navigations to /api are not rewritten.
        globPatterns: ['**/*.{js,css,html,svg,png,webmanifest}'],
        globIgnores: ['**/demo.html'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /demo\.html$/],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
      },
    }),
  ],
  build: { rollupOptions: { input } },
  server: {
    host: '127.0.0.1',
    proxy: {
      '/api': { target: process.env.RB_API_ORIGIN || 'http://127.0.0.1:8100', changeOrigin: true },
    },
  },
})
