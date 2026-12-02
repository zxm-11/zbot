import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath, URL } from 'node:url'

// 产物挂在 Go server 的 /(根)下,所以 base 用 '/'。
// 开发期 `npm run dev` 把后端 API 反代到 8080,避免 CORS。
export default defineConfig({
  base: '/',
  plugins: [react()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:8080', changeOrigin: true },
      '/stream': { target: 'http://localhost:8080', changeOrigin: true },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          // 只按 node_modules 分成单个 vendor chunk。maxSize 会把有循环依赖的
          // 包切到不同 chunk，加载顺序颠倒时 React 工厂函数尚未初始化，
          // 页面会白屏（Uncaught TypeError: n is not a function）。
          groups: [
            {
              name: 'vendor',
              test: /node_modules[\\/]/,
            },
          ],
        },
      },
    },
  },
})
