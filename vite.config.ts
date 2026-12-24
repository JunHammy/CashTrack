import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

const base = process.env.VITE_BASE_PATH || '/'
const publicAsset = (path: string) => `${base.endsWith('/') ? base : `${base}/`}${path}`

export default defineConfig({
  base,
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['icon.svg', 'icon-180.png'],
      manifest: {
        name: 'CashTrack',
        short_name: 'CashTrack',
        description: 'Offline-first personal expense and cash-flow tracker',
        theme_color: '#0a0d14',
        background_color: '#0a0d14',
        display: 'standalone',
        start_url: base,
        scope: base,
        icons: [
          { src: publicAsset('icon.svg'), sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' },
          { src: publicAsset('icon-180.png'), sizes: '180x180', type: 'image/png', purpose: 'any' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
        navigateFallbackDenylist: [/\/oauth-callback\.html/],
      },
    }),
  ],
})
