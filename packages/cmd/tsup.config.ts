import { execFileSync } from 'child_process';
import fs from 'fs';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/bin/index.ts',
    'src/services/upload/discovery/jest/reporter.ts',
  ],
  esbuildOptions: (options) => {
    options.legalComments = 'linked';
  },
  // tsup strips node: from bundled code by default, which turns undici's
  // require("node:sqlite") into require("sqlite"), an npm package.
  removeNodeProtocol: false,
  metafile: true,
  splitting: false,
  shims: true,
  clean: true,
  sourcemap: true,
  platform: 'node',
  tsconfig: 'tsconfig.build.json',
  target: 'esnext',
  onSuccess: async () => {
    // `currents skill` reads the skill from dist/skills. The repository keeps
    // the only copy in skills/ at its root, where `npx skills add` finds it.
    fs.cpSync('../../skills', 'dist/skills', { recursive: true });
    execFileSync(process.execPath, ['../../scripts/bundle-licenses.js'], {
      stdio: 'inherit',
    });
  },
});
