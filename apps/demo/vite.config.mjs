import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// Each page loads only its own packages, so the workflow editor ships no rules code.
export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('index.html', import.meta.url)),
        rules: fileURLToPath(new URL('rules.html', import.meta.url)),
        automation: fileURLToPath(new URL('automation.html', import.meta.url)),
      },
    },
  },
});
