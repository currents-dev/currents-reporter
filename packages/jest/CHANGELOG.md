# Changelog

## [2.0.1](https://github.com/currents-dev/currents-reporter/compare/%40currents%2Fjest-v2.0.0...%40currents%2Fjest-v2.0.1) (2026-12-18)

The reporter loads under pnpm with `hoist=false`. It used to fail with `Cannot find module 'jest-cli'`, because it required `jest-cli` without declaring it and a strict `node_modules` layout does not expose it. It now resolves the `jest` peer from its own location and loads `jest-cli` and `yargs` through it, falling back to its own location for a project that has `jest-cli` without `jest`. The reporter also bundles its runtime dependencies, so it installs with no dependencies of its own; `jest` stays a peer dependency.

This is 2.0.1-beta.0 released as stable; the code is the same.

### Bug Fixes

* load jest-cli and yargs through the jest peer in @currents/jest ([32ef5db](https://github.com/currents-dev/currents-reporter/commit/32ef5db08a87986788e0ef93ce8dcbbb16c5b674))
* load the jest-cli nearest to @currents/jest before the jest peer ([ee902bb](https://github.com/currents-dev/currents-reporter/commit/ee902bb6b5c9eeebe8757f0c2f3450fff51cb93c))

## [2.0.1-beta.0](https://github.com/currents-dev/currents-reporter/compare/%40currents%2Fjest-v2.0.0...%40currents%2Fjest-v2.0.1-beta.0) (2026-12-18)

The reporter loads under pnpm with `hoist=false`. It used to fail with `Cannot find module 'jest-cli'`, because it required `jest-cli` without declaring it and a strict `node_modules` layout does not expose it. It now resolves the `jest` peer from its own location and loads `jest-cli` and `yargs` through it, falling back to its own location for a project that has `jest-cli` without `jest`. The reporter also bundles its runtime dependencies, so it installs with no dependencies of its own; `jest` stays a peer dependency.

### Bug Fixes

* load jest-cli and yargs through the jest peer in @currents/jest ([32ef5db](https://github.com/currents-dev/currents-reporter/commit/32ef5db08a87986788e0ef93ce8dcbbb16c5b674))
* load the jest-cli nearest to @currents/jest before the jest peer ([ee902bb](https://github.com/currents-dev/currents-reporter/commit/ee902bb6b5c9eeebe8757f0c2f3450fff51cb93c))

# [2.0.0](https://github.com/currents-dev/currents-reporter/compare/%40currents%2Fjest-v1.5.1...%40currents%2Fjest-v2.0.0) (2026-11-04)

The reporter requires Node.js 22.13 or later, and now runs on Node.js 26. On an older Node.js, Jest fails to load the reporter with a message that says to upgrade Node.js or to use `@currents/jest@1`. The colors of its output follow Node.js: `NO_COLOR` and `NODE_DISABLE_COLORS` turn them off, `FORCE_COLOR=4` and `FORCE_COLOR=yes` no longer turn them on, and Jest's `--color` and `--colors` are no longer read. The reporter installs fewer packages, and declares `stack-utils`, which it uses, so it works with strict installers such as pnpm.

### Bug Fixes

* declare stack-utils as a dependency, and replace uuid and lodash with Node.js built-ins ([#479](https://github.com/currents-dev/currents-reporter/issues/479)) ([ea0c07a](https://github.com/currents-dev/currents-reporter/commit/ea0c07acfe4d930996093a53991eea9dff8414b9))
* load yargs from its main entry so the reporter runs on Node.js 26 ([#477](https://github.com/currents-dev/currents-reporter/issues/477)) ([ea0c07a](https://github.com/currents-dev/currents-reporter/commit/ea0c07acfe4d930996093a53991eea9dff8414b9))
* remove unused dependencies ([#475](https://github.com/currents-dev/currents-reporter/issues/475)) ([7d8ec62](https://github.com/currents-dev/currents-reporter/commit/7d8ec6232f42469c5f6087dd9a8042a167497397))
* replace fs-extra with fs and fs/promises ([#480](https://github.com/currents-dev/currents-reporter/issues/480)) ([ea0c07a](https://github.com/currents-dev/currents-reporter/commit/ea0c07acfe4d930996093a53991eea9dff8414b9))

### Features

* require Node.js 22.13 or later ([#477](https://github.com/currents-dev/currents-reporter/issues/477)) ([ea0c07a](https://github.com/currents-dev/currents-reporter/commit/ea0c07acfe4d930996093a53991eea9dff8414b9))

### BREAKING CHANGES

* @currents/jest requires Node.js 22.13 or later. Upgrade Node.js, or stay on @currents/jest 1.x.

## [1.5.1](https://github.com/currents-dev/currents-reporter/compare/%40currents%2Fjest-v1.5.0...%40currents%2Fjest-v1.5.1) (2026-10-07)

The reporter writes `fullTestSuite.json` for every run that is not sharded. Runs filtered by test name, test path or project, and runs stopped by `--bail`, get the tests of the files that ran. Uploading those runs with `@currents/cmd` 2.0.1 or earlier no longer runs Jest again, which under Detox booted a device. A Detox rerun (`detox test --retries`) keeps the `config.json` of the first run of the session, so the upload of a sharded Detox run with retries sees the shard and lists every test of the suite.

### Bug Fixes

* write the test list unless the run is sharded, and keep the shard of a Detox session ([9096647](https://github.com/currents-dev/currents-reporter/commit/909664778cd9ccf5ea79c9f8b149f4f32cf6df1f))

# [1.5.0](https://github.com/currents-dev/currents-reporter/compare/%40currents%2Fjest-v1.4.0...%40currents%2Fjest-v1.5.0) (2026-10-06)

The reporter writes the list of every test of the suite (`fullTestSuite.json`) for every run of the whole suite, not only for Detox runs. `currents run upload` reads it and does not run Jest, so uploading these results does not need Jest installed where the upload runs.

Runs of part of the suite do not get the list, and upload runs Jest to list the tests: `--shard`, `--onlyFailures`, `--onlyChanged`, `--changedSince`, `--lastCommit`, `--findRelatedTests`, `--testNamePattern`, test path filters, `--selectProjects`, `--ignoreProjects`, and runs that `--bail` stopped. For Detox runs, 1.4.0 wrote a list with only the tests that ran when the run used a test path filter on Jest 30, `--onlyChanged`, `--changedSince`, `--lastCommit`, `--selectProjects` or `--ignoreProjects`, or was stopped by `--bail`. Uploading those runs now runs Jest, which under Detox boots a device.

### Bug Fixes

* remove an earlier run's test list, and skip empty suites ([7cb14f2](https://github.com/currents-dev/currents-reporter/commit/7cb14f25d6398684df2c70f59346921132aab5ff))

### Features

* write the full test suite for every run of the whole suite ([7083f49](https://github.com/currents-dev/currents-reporter/commit/7083f4944a32c50936ed1459c90626e09d5ffb41))

# [1.4.0](https://github.com/currents-dev/currents-reporter/compare/%40currents%2Fjest-v1.3.2...%40currents%2Fjest-v1.4.0) (2026-09-24)

### Bug Fixes

* bump turbo to 2.9.18 to patch GHSA-hcf7-66rw-9f5r and GHSA-3qcw-2rhx-2726 ([#410](https://github.com/currents-dev/currents-reporter/issues/410)) ([48a6a25](https://github.com/currents-dev/currents-reporter/commit/48a6a253ab2fbb10b86ab61acddceb58b4cb1396))
* count skipped tests once when merging a Detox rerun, omit an unknown Detox version ([40a619c](https://github.com/currents-dev/currents-reporter/commit/40a619cc7dc85df2217e37fd607f828a7ca44d15))
* ignore a Detox manifest without a list of tests ([6fb380c](https://github.com/currents-dev/currents-reporter/commit/6fb380c9ebc2a21764d081d1aab77f6527da30e3))
* keep the reruns of a Detox session in one report directory ([0c7e46c](https://github.com/currents-dev/currents-reporter/commit/0c7e46ca2a8689f67b29aaea6f7242206b3dad08))
* read the steps of tests with hooks from a Detox trace ([f2a0d1e](https://github.com/currents-dev/currents-reporter/commit/f2a0d1ea39fcd8516c1bb38f415e6ec0618a77a5))

### Features

* attach Detox artifacts to the results of a Jest run ([0758bde](https://github.com/currents-dev/currents-reporter/commit/0758bdec531fd54262dfd2bebd0af96d29aa9a22))
* merge Detox reruns and report its trace as steps ([7e49e86](https://github.com/currents-dev/currents-reporter/commit/7e49e863e5fb11be38c0da5f1cab6d24ca153c3e))
* upload detox.trace.json with the results of a Detox run ([498ee5a](https://github.com/currents-dev/currents-reporter/commit/498ee5a34cf58187bc6e449fa10e47cd36637b13))

# [1.4.0-beta.1](https://github.com/currents-dev/currents-reporter/compare/%40currents%2Fjest-v1.4.0-beta.0...%24%7Bnpm.name%7D-v1.4.0-beta.1) (2026-09-23)

### Bug Fixes

* count skipped tests once when merging a Detox rerun, omit an unknown Detox version ([40a619c](https://github.com/currents-dev/currents-reporter/commit/40a619cc7dc85df2217e37fd607f828a7ca44d15))
* ignore a Detox manifest without a list of tests ([6fb380c](https://github.com/currents-dev/currents-reporter/commit/6fb380c9ebc2a21764d081d1aab77f6527da30e3))
* read the steps of tests with hooks from a Detox trace ([f2a0d1e](https://github.com/currents-dev/currents-reporter/commit/f2a0d1ea39fcd8516c1bb38f415e6ec0618a77a5))

# [1.4.0-beta.0](https://github.com/currents-dev/currents-reporter/compare/%40currents%2Fjest-v1.3.2...%24%7Bnpm.name%7D-v1.4.0-beta.0) (2026-09-23)

### Bug Fixes

* bump turbo to 2.9.18 to patch GHSA-hcf7-66rw-9f5r and GHSA-3qcw-2rhx-2726 ([#410](https://github.com/currents-dev/currents-reporter/issues/410)) ([48a6a25](https://github.com/currents-dev/currents-reporter/commit/48a6a253ab2fbb10b86ab61acddceb58b4cb1396))
* keep the reruns of a Detox session in one report directory ([0c7e46c](https://github.com/currents-dev/currents-reporter/commit/0c7e46ca2a8689f67b29aaea6f7242206b3dad08))

### Features

* attach Detox artifacts to the results of a Jest run ([0758bde](https://github.com/currents-dev/currents-reporter/commit/0758bdec531fd54262dfd2bebd0af96d29aa9a22))
* merge Detox reruns and report its trace as steps ([7e49e86](https://github.com/currents-dev/currents-reporter/commit/7e49e863e5fb11be38c0da5f1cab6d24ca153c3e))
* upload detox.trace.json with the results of a Detox run ([498ee5a](https://github.com/currents-dev/currents-reporter/commit/498ee5a34cf58187bc6e449fa10e47cd36637b13))

## [1.3.2](https://github.com/currents-dev/currents-reporter/compare/@currents/jest-v1.3.1...${npm.name}-v1.3.2) (2026-07-30)


### Bug Fixes

* ai feedback ([aef0f44](https://github.com/currents-dev/currents-reporter/commit/aef0f443add2368414202ae7fe53d020829cff47))
* restore commonjs support for the cmd package ([042159b](https://github.com/currents-dev/currents-reporter/commit/042159b68e1a0ad29443828a91f35e5ea390a0dd))
* Update ci-provider variables ([#347](https://github.com/currents-dev/currents-reporter/issues/347)) ([9da1c73](https://github.com/currents-dev/currents-reporter/commit/9da1c736bd931c86504c77755dd03b485373974e))
* use .cjs extension for temp jest scanner config ([#362](https://github.com/currents-dev/currents-reporter/issues/362)) ([ee7082c](https://github.com/currents-dev/currents-reporter/commit/ee7082c74d6ec53368bada3b9e23a795982cc365))

# [1.3.1](https://github.com/currents-dev/currents-reporter/compare/@currents/jest-v1.2.3...jest-v1.3.1) (2026-03-06)


### Bug Fixes

* Run npm audit fix to get security fixes for glob (#314) 029ee51, closes #314
* test script for jest package 3073ab4

### Features

* jest currents report dir env [CSR-3872] (#320) c4413bf, closes #320

## [1.2.3](https://github.com/currents-dev/currents-reporter/compare/@currents/jest-v1.2.2...jest-v1.2.3) (2025-10-28)


### Bug Fixes

* use posix pathing to build last run file paths [CSR-3199] ([#292](https://github.com/currents-dev/currents-reporter/issues/292)) ([2ac7063](https://github.com/currents-dev/currents-reporter/commit/2ac7063fba53df8bbe80b2abd11ccee4f22aee74))


### Features

* add optional tags property to InstanceReportTest type and refactor handleCurrentsReport function for clarity ([0b1f494](https://github.com/currents-dev/currents-reporter/commit/0b1f4943986d002db8c0275395cb58532c90d7c1))

## [1.2.2](https://github.com/currents-dev/currents-reporter/compare/@currents/jest-v1.2.0...jest-v1.2.2) (2025-06-13)


### Bug Fixes

* .. ([e182cc7](https://github.com/currents-dev/currents-reporter/commit/e182cc7b66ae42ad3a0c32bc5fa8e343fd63069e))
* .. ([6b32d28](https://github.com/currents-dev/currents-reporter/commit/6b32d28a656bec8ede1db3a99167fa6b7b19ef66))
* add changelog changes ([e7322b6](https://github.com/currents-dev/currents-reporter/commit/e7322b61de24a5f47536a02920ab4311db36952b))
* add ensureArray to full test suite discovery, avoid creating testless instance files ([814ebdc](https://github.com/currents-dev/currents-reporter/commit/814ebdcad784a26a7c56bd264d8808392a0d1582))
* add groupId for filename hash to avoid overwritting ([cfe38da](https://github.com/currents-dev/currents-reporter/commit/cfe38da5324276a08f586184b48847bd9fe4cfaf))
* add missing dependency ([006cf16](https://github.com/currents-dev/currents-reporter/commit/006cf161e6952d257808eb58bb285b43a5536b7e))
* addressed feedback ([aaeb96a](https://github.com/currents-dev/currents-reporter/commit/aaeb96aa9d7722972975405771b12fee6affb8bb))
* api get-run: exit early if no right set of parameters provided ([96e69e6](https://github.com/currents-dev/currents-reporter/commit/96e69e606876dbb514d7e19e340d42990bb5a1f0))
* attempt status incorrect value ([aa9a4c7](https://github.com/currents-dev/currents-reporter/commit/aa9a4c7f5b815b0222304e5eb0fa98aa5a86df0d))
* broken test ([1c3e813](https://github.com/currents-dev/currents-reporter/commit/1c3e8132f66da8ae61174a973cd40b9c8a760438))
* cache get command, attach --last-failed flag only if pw was executed ([5cdad86](https://github.com/currents-dev/currents-reporter/commit/5cdad867e73b51bf720cad2660bbe499e4f143f4))
* Cache Run Attempts with GitLab ([#217](https://github.com/currents-dev/currents-reporter/issues/217)) ([a11d0ae](https://github.com/currents-dev/currents-reporter/commit/a11d0ae0687ee37b406c584624c89edb2edd41b2))
* change getSuiteName ([518d989](https://github.com/currents-dev/currents-reporter/commit/518d98926422a2c9738e875124a983d077d29b8f))
* display the correct baseURL in the http client debug logs ([b80b276](https://github.com/currents-dev/currents-reporter/commit/b80b2766066e77e349b8c2590e480db0a4694d5e))
* don't use reduce use glob instead ([2dd88ee](https://github.com/currents-dev/currents-reporter/commit/2dd88ee8f2bf11d8df25eb22639861a3e6df7424))
* ensure date values are properly handled ([4a819ca](https://github.com/currents-dev/currents-reporter/commit/4a819cab3995cf52e7ab278f08373d485b0dac6a))
* fixture status ([b1146da](https://github.com/currents-dev/currents-reporter/commit/b1146dad8f49c71cefd61771fe6b55a27fe02489))
* getFullTestSuiteFilePath, modify writeFileAsync ([34b6efc](https://github.com/currents-dev/currents-reporter/commit/34b6efcd55e828f704ce027dd47ed88681c6b4dc))
* http formatting for 404 errors ([c1170b2](https://github.com/currents-dev/currents-reporter/commit/c1170b2606e999af51bd57a3464b10c599dd9aec))
* Improve command descriptions for API and convert commands ([#194](https://github.com/currents-dev/currents-reporter/issues/194)) ([93599e8](https://github.com/currents-dev/currents-reporter/commit/93599e8f0c2b4b6206411fd4128ae4a69894a103))
* incorrect import path ([73199f4](https://github.com/currents-dev/currents-reporter/commit/73199f433a6e150dfe25002e69cc38664284f9a0))
* instance files withe duplicated testsuite names ([8eef041](https://github.com/currents-dev/currents-reporter/commit/8eef04119ba324bc77aac38c21949b3af5a08b13))
* mask sensitive data ([5985aed](https://github.com/currents-dev/currents-reporter/commit/5985aedb5abfafcaa18e9bc0da3cc3b2a1832570))
* omit ciBuildId from cache meta file when null ([#203](https://github.com/currents-dev/currents-reporter/issues/203)) ([72c2362](https://github.com/currents-dev/currents-reporter/commit/72c23625d1f4ad78a5ef4c4fc8386c2d6f985bbd))
* passes, failed, skipped tests counting ([#146](https://github.com/currents-dev/currents-reporter/issues/146)) ([ca0e246](https://github.com/currents-dev/currents-reporter/commit/ca0e2466bb6d11cf4b01b52337db5f84b8cdf5d7))
* reduce default max size to 1MB ([500c933](https://github.com/currents-dev/currents-reporter/commit/500c933a801ad1027331242da12c842275a77c94))
* remove combine files functionality ([eea7b2f](https://github.com/currents-dev/currents-reporter/commit/eea7b2f1512ce28b1de6e632b60d404b05430285))
* remove log ([ea22468](https://github.com/currents-dev/currents-reporter/commit/ea224680087f61d8054479bebd686f055f6abeaf))
* remove logs ([fb0bc58](https://github.com/currents-dev/currents-reporter/commit/fb0bc584bbd865d0ba167b39642ed8fc469a5f91))
* remove tsconfig.json, add commander to dev deps ([8e7e83c](https://github.com/currents-dev/currents-reporter/commit/8e7e83c986b4cc03c47dc8a779ea9b05fb555ae6))
* remove unrelated change ([c40d74d](https://github.com/currents-dev/currents-reporter/commit/c40d74d30aadf3e175aa8679f6b0fa29f6bc4da6))
* remove worker ([8c2e09e](https://github.com/currents-dev/currents-reporter/commit/8c2e09e61d9520810406a8194185bb173b6664ff))
* remove worker info from jest reporter ([f3e1e5d](https://github.com/currents-dev/currents-reporter/commit/f3e1e5d58fd50b13a10d20409993cf0f8054f57c))
* remove xml file generation ([67b7cf5](https://github.com/currents-dev/currents-reporter/commit/67b7cf5d843f85ea1464bdf3d5a8f8c92faf9e25))
* removed any and added types, refactor functions, relocate functions ([91c3878](https://github.com/currents-dev/currents-reporter/commit/91c3878d9e1ac1217a3cce591b7a576b4572d749))
* removed workerIndex, parallelIndex from attempt and cliArgs from config file as they're unnecessary ([4b520f9](https://github.com/currents-dev/currents-reporter/commit/4b520f96617bdc23200aec00c2dd04336cde0f8f))
* report correct test status for jest reporter ([50a59dd](https://github.com/currents-dev/currents-reporter/commit/50a59ddc7bed731f5fd766096a4de284e8c0284c))
* test for instance map ([d629c68](https://github.com/currents-dev/currents-reporter/commit/d629c685cb9e3b22a9217258e2c4096dc3df2510))
* update override to cmd ([#244](https://github.com/currents-dev/currents-reporter/issues/244)) ([958fe28](https://github.com/currents-dev/currents-reporter/commit/958fe2883255356d73587fd9b29f6a362422ea68))
* update snapshot ([3b05431](https://github.com/currents-dev/currents-reporter/commit/3b05431a25d3b5d5fc68ab9d4f264bd9b6860984))
* update test snapshot ([eac97e4](https://github.com/currents-dev/currents-reporter/commit/eac97e4dd1a1fabc70830119d2e130e06e0333a6))
* updated input file flag description ([e4e671d](https://github.com/currents-dev/currents-reporter/commit/e4e671d163d01266c1121d564325ddb0b8d1b97c))
* upload command options parsing ([1cb9dac](https://github.com/currents-dev/currents-reporter/commit/1cb9dac47ea67aff2dff024b5e553759a3b80c2f))
* use fs to write file, change create full test suite name, remove unneeded async ([1256d74](https://github.com/currents-dev/currents-reporter/commit/1256d743bf6980a8ce13786ee9ce259a4344fd52))


### Features

* add node reporter v2 ([dae78a9](https://github.com/currents-dev/currents-reporter/commit/dae78a9a15df18751e7e139a134abe492003a3e3))
* Add the continue flag to cache set ([2e02e5a](https://github.com/currents-dev/currents-reporter/commit/2e02e5a07b869e9cbc22c54b310ad1829a853afb))
* added full test suite generation for convert command ([dbf45b0](https://github.com/currents-dev/currents-reporter/commit/dbf45b0b0168776119e46d4de76dd4a965e896d2))
* added the option for adding multiple xml files in the convert command. it allows multiple groups ([7c74921](https://github.com/currents-dev/currents-reporter/commit/7c749219d9442c2316fd8674ea3f0a0a009ddd25))
* allow reporting instance results in different requests ([3a55883](https://github.com/currents-dev/currents-reporter/commit/3a55883315ff2d6db3ccc8bea5d71d46f9de343e))
* get full test suite from JSON file ([ed2a082](https://github.com/currents-dev/currents-reporter/commit/ed2a0825b8dc9dfbf54467f3a992cc1e544c37c8))
* refactor cache commands implementation ([#216](https://github.com/currents-dev/currents-reporter/issues/216)) ([3e21aab](https://github.com/currents-dev/currents-reporter/commit/3e21aab612a08ba556bc28517a3c581e91bbbae3))
* support wdio framework, separate each instance map framework ([f9940f0](https://github.com/currents-dev/currents-reporter/commit/f9940f0ff7d8016356b145b007fb6f9e55b811b7))


### Reverts

* Revert "Merge pull request #102 from currents-dev/dependabot/npm_and_yarn/pretty-ms-9.2.0" ([c71af0f](https://github.com/currents-dev/currents-reporter/commit/c71af0f628fa009458e18286748e33d97cbfcdd6)), closes [#102](https://github.com/currents-dev/currents-reporter/issues/102)
* Revert "[CSR-0] chore: Bump chalk from 4.1.2 to 5.4.1" ([ea4922a](https://github.com/currents-dev/currents-reporter/commit/ea4922a37ba2ec26fce1babf854d05b47d0c0d28))

## [1.2.1](https://github.com/currents-dev/currents-reporter/compare/@currents/jest-v1.2.0...${npm.name}-v1.2.1) (2025-02-05)


### Bug Fixes

* fix: use the rootDir on fs.realpathSync ([c2322a2](https://github.com/currents-dev/currents-reporter/commit/c2322a28790624bc113a6f09e7877f975fdaa976))
* remove worker info from jest reporter ([f3e1e5d](https://github.com/currents-dev/currents-reporter/commit/f3e1e5d58fd50b13a10d20409993cf0f8054f57c))


# [1.2.0](https://github.com/currents-dev/currents-reporter/compare/@currents/jest-v1.1.0...${npm.name}-v1.2.0) (2024-11-25)


### Bug Fixes

* allow globs for cache set --path and last run preset ([b102a26](https://github.com/currents-dev/currents-reporter/commit/b102a26c46fa48ecb15f7161e7f32a21e977e8ed))
* conversion script ([234bcd3](https://github.com/currents-dev/currents-reporter/commit/234bcd3124ec7d987f2d54a4fd5f81e813bd27ba))
* currents convert command ([a5c28a6](https://github.com/currents-dev/currents-reporter/commit/a5c28a696b9113e762eb03cb950fbf702d11e970))
* reuse types ([5c5585d](https://github.com/currents-dev/currents-reporter/commit/5c5585de93f0fc56a3285db14c06293467488469))
* small refactor ([db563f7](https://github.com/currents-dev/currents-reporter/commit/db563f75418ec6578d4d77b704aa8b6dcf013dcb))


### Features

* add convert command ([c73ea86](https://github.com/currents-dev/currents-reporter/commit/c73ea86f5e292a20c28368715d140d9df283a490))
* add enum for inputFormat option ([b6ed27d](https://github.com/currents-dev/currents-reporter/commit/b6ed27d06b418c9a9829581f1852302896e822ea))
* added generate instances ([6d61fbf](https://github.com/currents-dev/currents-reporter/commit/6d61fbf475d991b04b182d3160d36b62e259a8fc))
* added postman example ([4fb3de8](https://github.com/currents-dev/currents-reporter/commit/4fb3de8ad664b879f1964f2405f6c52ebe49815c))
* Change to MIT license ([7a4d944](https://github.com/currents-dev/currents-reporter/commit/7a4d944dc8f28be4cd63d4cf731060f669b5a0b9))
* use glob to parse --input-file option ([92098a9](https://github.com/currents-dev/currents-reporter/commit/92098a9e059b67db45c54cd8c9d6267f1e5f15ac))

# [1.1.0](https://github.com/currents-dev/currents-reporter/compare/@currents/jest-v1.0.2...${npm.name}-v1.1.0) (2024-11-22)


### Bug Fixes

* .. ([a55fe22](https://github.com/currents-dev/currents-reporter/commit/a55fe22b12a9364eb8884d66aae2a669869aec95))
* add --no-fail flag ([1ab94c1](https://github.com/currents-dev/currents-reporter/commit/1ab94c1d743bea11c3aac69806df59c51ce51487))
* added junit types, addressed feedback ([f028f64](https://github.com/currents-dev/currents-reporter/commit/f028f64d2ab59143940c778f0703e6b85c749334))
* cache command usage example [skip ci] ([3bb9415](https://github.com/currents-dev/currents-reporter/commit/3bb9415612f2d2e4f564596c8fc4a3e140cfd6be))
* display traces for errors only fo debug mode ([8f12eaf](https://github.com/currents-dev/currents-reporter/commit/8f12eafeb9dc06f56db5d5d3805c0ec4e2eea4f4))
* exit with code 1 when cache commands fail ([d08bd60](https://github.com/currents-dev/currents-reporter/commit/d08bd608978ff4c03d61d8e9f820df3d494b64f8))
* jest attempt fields ([2c2083c](https://github.com/currents-dev/currents-reporter/commit/2c2083cff46ad1edc8da9590f3b9302b79a86061))
* make missing config variables user-friendly ([2a2b7ab](https://github.com/currents-dev/currents-reporter/commit/2a2b7abb97cbf78546465538d7c48b97d6934bc4))
* optional framework config, specify framework config properties to be reported ([45cbc7a](https://github.com/currents-dev/currents-reporter/commit/45cbc7a99796ab59f0e2997722609f5c3ac171eb))
* remove --no-fail flag, add --continue flag ([a84b773](https://github.com/currents-dev/currents-reporter/commit/a84b7738e227175505df6711976f1b4d1b75c741))
* remove console.log [skip ci] ([a766e6f](https://github.com/currents-dev/currents-reporter/commit/a766e6f90f372a89ba577715823acf3c6e4f814d))
* rename from --paths to --path ([b995083](https://github.com/currents-dev/currents-reporter/commit/b99508354d2dbc4af77ed32852acc5d8ad7d8981))
* simplify the error handler ([0342c3d](https://github.com/currents-dev/currents-reporter/commit/0342c3d259a4ca7b8cbe2c9b5f259fea2d813015))
* use npm ([e1b2823](https://github.com/currents-dev/currents-reporter/commit/e1b28234cd17358f4e4cd39be0823318e88cdede))


### Features

* add previousCiBuildId to run creation ([dfbb32e](https://github.com/currents-dev/currents-reporter/commit/dfbb32e8dd79190116d7e30dbf9b9db4a298fa8e))
* add success messages ([7b7c1fa](https://github.com/currents-dev/currents-reporter/commit/7b7c1fa9faf96d5fdcd5e78f1200e7681ed746e5))
* added full test suite junit scanner ([e040f5e](https://github.com/currents-dev/currents-reporter/commit/e040f5eb075ce0431c3c259d341f46fcbb012ee7))
* added junit originFramework support ([a89a591](https://github.com/currents-dev/currents-reporter/commit/a89a5912375d39df98e76d17cd0f14c2a8b17da4))
* CircleCi cache ([db742e6](https://github.com/currents-dev/currents-reporter/commit/db742e61f7ecfb88a2be15369a565ef2af9807e8))

## [1.0.2](https://github.com/currents-dev/currents-reporter/compare/@currents/jest-v1.0.1...${npm.name}-v1.0.2) (2024-09-03)

## [1.0.1](https://github.com/currents-dev/currents-reporter/compare/@currents/jest-v1.0.0...${npm.name}-v1.0.1) (2024-07-23)

# [1.0.0](https://github.com/currents-dev/currents-reporter/compare/@currents/jest-v1.0.0-beta.5...${npm.name}-v1.0.0) (2024-07-16)

# [1.0.0-beta.5](https://github.com/currents-dev/currents-reporter/compare/@currents/jest-v1.0.0-beta.4...${npm.name}-v1.0.0-beta.5) (2024-07-16)

### Bug Fixes

- include test case location in the report, when available ([#3](https://github.com/currents-dev/currents-reporter/issues/3)) ([f074021](https://github.com/currents-dev/currents-reporter/commit/f074021627ba44d130abeea0d608edf71440840a))

# [1.0.0-beta.4](https://github.com/currents-dev/currents-reporter/compare/@currents/jest-v1.0.0-beta.3...${npm.name}-v1.0.0-beta.4) (2024-07-10)

# 1.0.0-beta.3 (2024-07-10)

# 1.0.0-beta.1 (2024-07-10)

### Bug Fixes

- command options ([8e9cd80](https://github.com/currents-dev/currents-reporter/commit/8e9cd8094ff5449f1431f8dd65da3a87daf32eaa))
- jest discovery issue ([e9a3a3a](https://github.com/currents-dev/currents-reporter/commit/e9a3a3aaf3031b0c8c0a98f824ffeb0abe3e8b41))
- remove unused deps ([cb6002f](https://github.com/currents-dev/currents-reporter/commit/cb6002f091b28769f105450b5c438add163c8d86))
- show tags related config options ([fef56db](https://github.com/currents-dev/currents-reporter/commit/fef56dbf67e9ecb82a508654eea059cf7c04c6f8))

### Features

- add reportDir option to jest-reporter ([887fae6](https://github.com/currents-dev/currents-reporter/commit/887fae637f5d08243323e30abedba919075939b6))
- add vitest ([2b25624](https://github.com/currents-dev/currents-reporter/commit/2b2562410adcce06de4e54abcc63c4a16603d27b))
