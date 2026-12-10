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

// A project folder with @currents/jest in node_modules and stubs of jest-cli
// and yargs:
// - the stub jest-cli's options are --stub and --stubYargs, so a parsed --stub
//   shows that this jest-cli was loaded;
// - the stub yargs, in the stub jest-cli's own node_modules, adds --stubYargs
//   to the command line, so a parsed --stubYargs shows that yargs was loaded
//   from jest-cli and not from @currents/jest.
describe('getJestArgv', () => {
  let projectDir: string;
  let reporterPath: string;

  beforeEach(async () => {
    projectDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'currents-jest-args-')
    );
    const nodeModules = path.join(projectDir, 'node_modules');
    reporterPath = path.join(nodeModules, '@currents/jest/dist/index.js');
    await fs.outputFile(reporterPath, '');

    const stubJestCli = path.join(nodeModules, 'jest-cli');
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
    await fs.remove(projectDir);
  });

  it('loads the jest-cli of jest when jest is installed', async () => {
    await fs.symlink(
      path.dirname(require.resolve('jest/package.json')),
      path.join(projectDir, 'node_modules/jest')
    );

    const argv = getJestArgv(['node', 'jest', '--ci', '--stub'], reporterPath);

    expect(argv).toHaveProperty('ci', true);
    expect(argv).not.toHaveProperty('stub');
  });

  it('loads jest-cli next to @currents/jest, and yargs from that jest-cli, when jest is not installed', () => {
    // NODE_PATH or a node_modules above the temp folder can provide a jest.
    expect(() => createRequire(reporterPath).resolve('jest')).toThrow();

    const argv = getJestArgv(['node', 'jest', '--ci', '--stub'], reporterPath);

    expect(argv).toHaveProperty('stub', true);
    expect(argv).toHaveProperty('stubYargs', true);
    expect(argv).not.toHaveProperty('ci');
  });
});
