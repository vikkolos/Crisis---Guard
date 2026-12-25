import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Prevent ECONNABORTED by keeping proxy connections alive
    proxy: {
      '/api/cameras/proxy-stream': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        secure: false,
        timeout: 0,
        proxyTimeout: 0,
      },
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        secure: false,
        timeout: 30000,
        proxyTimeout: 30000,
      },
      '/evacuation-api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
        secure: false,
        rewrite: (path) => path.replace(/^\/evacuation-api/, '/api'),
        timeout: 120000,
        proxyTimeout: 120000,
      },
      '/socket.io': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        secure: false,
        ws: true,
        // Keep WebSocket connections alive
        timeout: 0,
        proxyTimeout: 0,
      },
    },
    // Prevent HMR from closing connections
    hmr: {
      overlay: true,
    },
  },
})
