import { createRequire } from 'module';

type JestCli = typeof import('jest-cli');
type Yargs = typeof import('yargs');
type YargsHelpers = typeof import('yargs/helpers');

// jest-cli is not a dependency of @currents/jest, and pnpm with hoist=false
// and Yarn PnP refuse to load an undeclared package. So jest-cli is loaded
// from the jest peer, and yargs from jest-cli, which parses Jest's own options
// with it.
function getJestCliRequire(fromPath: string) {
  const ownRequire = createRequire(fromPath);
  let jestPath: string;
  try {
    jestPath = ownRequire.resolve('jest');
  } catch {
    // projects that depend on jest-cli instead of jest
    return createRequire(ownRequire.resolve('jest-cli'));
  }
  return createRequire(createRequire(jestPath).resolve('jest-cli'));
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
