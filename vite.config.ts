import preact from '@preact/preset-vite'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  base: './',
  plugins: [preact()],
  optimizeDeps: { exclude: ['@tik-choco/mistlib', '@tik-choco/mistlib-web'] },
  build: {
    target: 'esnext',
    // The pinned Three.js WebGPU entry is about 611 kB minified on its own.
    chunkSizeWarningLimit: 650,
    rolldownOptions: {
      input: ['index.html', 'src/net/mist-peer.html'],
      output: {
        codeSplitting: {
          groups: [
            { name: 'three-core', test: /[/\\]three[/\\]build[/\\]three\.core\.js$/ },
            { name: 'three-webgpu', test: /[/\\]three[/\\]build[/\\]three\.webgpu\.js$/ },
          ],
        },
      },
    },
  },
  test: { environment: 'node', exclude: ['**/.claude/**', '**/node_modules/**', '**/dist/**', '**/test-results/**'] },
})
