import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// Two pages: the workflow editor (index.html) and the Rule Designer (rules.html, R1c-07).
// Each loads only its own packages, so the editor page ships no rules code.
export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('index.html', import.meta.url)),
        rules: fileURLToPath(new URL('rules.html', import.meta.url)),
      },
    },
  },
});
