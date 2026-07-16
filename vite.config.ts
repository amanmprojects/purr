import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  define: {
    // isomorphic-git / some deps check process.env
    'process.env': {},
  },
  resolve: {
    alias: {
      buffer: 'buffer/',
    },
  },
  optimizeDeps: {
    include: ['buffer', 'isomorphic-git', 'isomorphic-git/http/web'],
  },
  server: {
    proxy: {
      '/api/agent': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'esnext',
    commonjsOptions: {
      include: [/just-bash/, /isomorphic-git/, /buffer/, /node_modules/],
    },
  },
})
