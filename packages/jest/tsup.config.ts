import { execFileSync } from 'child_process';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  esbuildOptions: (options) => {
    options.legalComments = 'linked';
  },
  // Loaded from the customer's project. args.ts loads jest-cli and yargs with
  // createRequire, which esbuild doesn't follow; listing them keeps a plain
  // import of either from bundling a second copy, as tsup bundles every package
  // that isn't in dependencies or peerDependencies.
  external: ['jest-cli', 'yargs', 'detox'],
  metafile: true,
  onSuccess: async () => {
    execFileSync(process.execPath, ['../../scripts/bundle-licenses.js'], {
      stdio: 'inherit',
    });
  },
  splitting: false,
  shims: true,
  clean: true,
  sourcemap: true,
  platform: 'node',
  target: 'esnext',
});
