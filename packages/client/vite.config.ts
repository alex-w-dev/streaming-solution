import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: 'localhost',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api/streaming': 'http://127.0.0.1:3000',
      '/api/game': 'http://127.0.0.1:3000',
    },
  },
  resolve: {
    alias: {
      '@streaming/shared': path.resolve(__dirname, '../shared/src'),
    },
  },
})
