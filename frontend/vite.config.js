import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  cacheDir: process.env.PARKSHARE_VITE_CACHE || '.vite-cache',
  plugins: [react()],
})
