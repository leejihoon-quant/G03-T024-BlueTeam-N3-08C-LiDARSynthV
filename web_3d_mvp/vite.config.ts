import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // wrangler (`dev:api`) keeps writing .wrangler/ (local D1) and dist/: without this Vite sees
    // those writes as source changes and full-reloads the page in a loop.
    watch: { ignored: ['**/.wrangler/**', '**/dist/**'] },
    // Auth API runs in `npm run dev:api` (wrangler dev + local D1).
    proxy: {
      '/api': 'http://127.0.0.1:8787',
    },
  },
})
