import nodeFs from 'fs';
import fs from 'fs-extra';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';
import { getJestArgv } from '../args';

// yargs is not a dependency of @currents/jest, so the tests take the one
// jest-cli uses, resolved the same way args.ts resolves it.
const jestCliRequire = createRequire(
  createRequire(require.resolve('jest')).resolve('jest-cli')
);
const yargsPath = jestCliRequire.resolve('yargs');
const yargsHelpersPath = jestCliRequire.resolve('yargs/helpers');

const jestDir = path.dirname(require.resolve('jest/package.json'));

// A project folder, inside a root folder, with @currents/jest in node_modules
// and stubs of jest-cli and yargs:
// - the stub jest-cli's options are --stub and --stubYargs, so a parsed --stub
//   shows that this jest-cli was loaded;
// - the stub yargs, in the stub jest-cli's own node_modules, adds --stubYargs
//   to the command line, so a parsed --stubYargs shows that yargs was loaded
//   from jest-cli and not from @currents/jest.
describe('getJestArgv', () => {
  let rootDir: string;
  let projectDir: string;
  let reporterPath: string;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'currents-jest-args-'));
    projectDir = path.join(rootDir, 'project');
    const nodeModules = path.join(projectDir, 'node_modules');
    reporterPath = path.join(nodeModules, '@currents/jest/dist/index.js');
    await fs.outputFile(reporterPath, '');

    const stubJestCli = path.join(nodeModules, 'jest-cli');
    await fs.outputJson(path.join(stubJestCli, 'package.json'), {
      name: 'jest-cli',
    });
    await fs.outputFile(
      path.join(stubJestCli, 'index.js'),
      "exports.yargsOptions = { stub: { type: 'boolean' }, stubYargs: { type: 'boolean' } };"
    );

    const stubYargs = path.join(stubJestCli, 'node_modules/yargs');
    await fs.outputFile(
      path.join(stubYargs, 'index.js'),
      `const yargs = require(${JSON.stringify(yargsPath)});
module.exports = (args) => yargs([...args, '--stubYargs']);`
    );
    await fs.outputFile(
      path.join(stubYargs, 'helpers.js'),
      `module.exports = require(${JSON.stringify(yargsHelpersPath)});`
    );
  });

  afterEach(async () => {
    await fs.remove(rootDir);
  });

  it('loads the jest-cli of jest when jest is installed', async () => {
    await fs.symlink(jestDir, path.join(projectDir, 'node_modules/jest'));

    const argv = getJestArgv(['node', 'jest', '--ci', '--stub'], reporterPath);

    expect(argv).toHaveProperty('ci', true);
    expect(argv).not.toHaveProperty('stub');
  });

  it('loads jest-cli next to @currents/jest, and yargs from that jest-cli, when jest is not installed', () => {
    const argv = getJestArgv(['node', 'jest', '--ci', '--stub'], reporterPath);

    expect(argv).toHaveProperty('stub', true);
    expect(argv).toHaveProperty('stubYargs', true);
    expect(argv).not.toHaveProperty('ci');
  });

  // Yarn PnP has no node_modules folders to find jest or jest-cli in.
  it('loads jest-cli next to @currents/jest when the node_modules lookup finds neither package and jest does not resolve', () => {
    const existsSync = jest.spyOn(nodeFs, 'existsSync').mockReturnValue(false);
    let argv: Record<string, unknown>;
    try {
      argv = getJestArgv(['node', 'jest', '--ci', '--stub'], reporterPath);
    } finally {
      existsSync.mockRestore();
    }

    expect(argv).toHaveProperty('stub', true);
    expect(argv).toHaveProperty('stubYargs', true);
    expect(argv).not.toHaveProperty('ci');
  });

  // A monorepo whose root has jest and whose project depends on jest-cli:
  // `npx jest` in the project runs the project's jest-cli.
  it('loads the jest-cli next to @currents/jest when only a folder above it has jest', async () => {
    await fs.ensureDir(path.join(rootDir, 'node_modules'));
    await fs.symlink(jestDir, path.join(rootDir, 'node_modules/jest'));

    const argv = getJestArgv(['node', 'jest', '--ci', '--stub'], reporterPath);

    expect(argv).toHaveProperty('stub', true);
    expect(argv).toHaveProperty('stubYargs', true);
    expect(argv).not.toHaveProperty('ci');
  });
});
