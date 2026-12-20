import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 生产环境由 Cloudflare Pages 托管静态文件，/api 由 Pages Functions 处理，
// base 用相对路径，方便放在根路径或子目录下。
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8788',
        changeOrigin: true,
      },
    },
  },
});
