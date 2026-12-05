import { defineConfig } from 'vite-plus';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  build: { target: 'es2023' },
  test: {
    include: ['src/**/*.test.ts', 'library/**/*.test.ts'],
    environment: 'node',
  },
  lint: {
    ignorePatterns: ['engine/**', 'dist/**', 'dist-host/**', 'prototypes/**'],
  },
  fmt: {
    singleQuote: true,
    ignorePatterns: ['engine/**', 'dist/**', 'dist-host/**', 'docs/**', '**/*.md', 'prototypes/**'],
  },
});
