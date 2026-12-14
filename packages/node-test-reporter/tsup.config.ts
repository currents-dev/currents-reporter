import { execFileSync } from 'child_process';
import { defineConfig } from 'tsup';

export default defineConfig({
  target: 'node22',
  entry: ['src/index.ts'],
  esbuildOptions: (options) => {
    options.legalComments = 'linked';
  },
  // Bundled CommonJS packages call require('tty') and other built-ins, which
  // throws "Dynamic require of "tty" is not supported" in an ESM bundle.
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  metafile: true,
  onSuccess: async () => {
    execFileSync(process.execPath, ['../../scripts/bundle-licenses.js'], {
      stdio: 'inherit',
    });
  },
  clean: true,
  minify: true,
  dts: true,
  format: ['esm'],
});
