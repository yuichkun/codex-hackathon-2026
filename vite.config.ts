import { defineConfig } from 'vite-plus';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [vue()],
  // Skills import everything from 'kit' (src/skills/kit.ts).
  resolve: { alias: { kit: fileURLToPath(new URL('./src/skills/kit.ts', import.meta.url)) } },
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
