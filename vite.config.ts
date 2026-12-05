import { defineConfig } from 'vite-plus';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [vue()],
  // Use 'kit' for the skill API and relative paths for modules bundled in the same skill folder.
  // Skills cannot import external packages.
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
