import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';

type JestCli = typeof import('jest-cli');
type Yargs = typeof import('yargs');
type YargsHelpers = typeof import('yargs/helpers');

// jest-cli is not a dependency of @currents/jest, and pnpm with hoist=false
// and Yarn PnP refuse to load an undeclared package. So jest-cli is loaded
// through the nearest jest or jest-cli, and yargs from that jest-cli, which
// parses Jest's own options with it.
function getJestCliRequire(fromPath: string) {
  const ownRequire = createRequire(fromPath);
  // With jest-cli 29 next to @currents/jest under a monorepo root with jest 30,
  // resolving jest first would drop 29's --testPathPattern from cliArgs.
  if (getNearestJestPackage(ownRequire) === 'jest-cli') {
    return createRequire(ownRequire.resolve('jest-cli'));
  }
  let jestPath: string;
  try {
    jestPath = ownRequire.resolve('jest');
  } catch {
    // Yarn PnP finds jest-cli here only if the root workspace declares it
    return createRequire(ownRequire.resolve('jest-cli'));
  }
  return createRequire(createRequire(jestPath).resolve('jest-cli'));
}

// Returns which of jest and jest-cli is in the nearest node_modules above
// @currents/jest, or null without node_modules (Yarn PnP). `currents run
// upload` runs the same check from the project folder, so with @currents/jest
// hoisted or in pnpm's .pnpm folder, the reporter and upload discovery can
// pick different Jests.
function getNearestJestPackage(ownRequire: NodeJS.Require) {
  for (const dir of ownRequire.resolve.paths('jest') ?? []) {
    if (fs.existsSync(path.join(dir, 'jest', 'package.json'))) {
      return 'jest';
    }
    if (fs.existsSync(path.join(dir, 'jest-cli', 'package.json'))) {
      return 'jest-cli';
    }
  }
  return null;
}

export function getJestArgv(processArgv = process.argv, fromPath = __filename) {
  const jestCliRequire = getJestCliRequire(fromPath);
  const { yargsOptions } = jestCliRequire('jest-cli') as JestCli;
  const yargs = jestCliRequire('yargs') as Yargs;
  const { hideBin } = jestCliRequire('yargs/helpers') as YargsHelpers;

  const argv = yargs(hideBin(processArgv))
    .options(yargsOptions)
    .parse() as Record<string, unknown>;

  const options = Object.keys(argv)
    .filter((key) => key in yargsOptions)
    .reduce<Record<string, unknown>>((acc, key) => {
      acc[key] = argv[key];

      return acc;
    }, {});

  return {
    ...options,
    _: argv._,
    $0: argv.$0,
  };
}
