const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const script = path.join(__dirname, 'bundle-licenses.js');
const roots = [];
test.after(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

// Lays out <tmp>/pkg/dist/metafile-cjs.json and <tmp>/node_modules/... so the
// metafile inputs look like the ones tsup writes from a workspace folder, then
// runs the script from <tmp>/pkg.
function runOnFixture(packages) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-licenses-'));
  roots.push(root);
  const inputs = { 'src/index.ts': {} };
  for (const { dir, packageJson, files = {} } of packages) {
    const packageDir = path.join(root, dir);
    fs.mkdirSync(packageDir, { recursive: true });
    fs.writeFileSync(
      path.join(packageDir, 'package.json'),
      JSON.stringify(packageJson)
    );
    for (const [name, content] of Object.entries(files)) {
      if (content === null) {
        fs.mkdirSync(path.join(packageDir, name));
      } else {
        fs.writeFileSync(path.join(packageDir, name), content);
      }
    }
    inputs[`../${dir}/index.js`] = {};
  }
  const dist = path.join(root, 'pkg', 'dist');
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(
    path.join(dist, 'metafile-cjs.json'),
    JSON.stringify({ inputs })
  );
  const result = spawnSync(process.execPath, [script], {
    cwd: path.join(root, 'pkg'),
    encoding: 'utf8',
  });
  return { dist, result };
}

function readLicenses(dist) {
  return fs.readFileSync(path.join(dist, 'THIRD_PARTY_LICENSES.txt'), 'utf8');
}

test('writes the license file of scoped and nested packages', () => {
  const { dist, result } = runOnFixture([
    {
      dir: 'node_modules/@babel/code-frame',
      packageJson: { version: '7.0.0', license: 'MIT' },
      files: { LICENSE: 'babel license text' },
    },
    {
      dir: 'node_modules/debug/node_modules/ms',
      packageJson: { version: '2.1.3', license: 'MIT' },
      files: { 'license.md': 'ms license text' },
    },
  ]);

  assert.strictEqual(result.status, 0, result.stderr);
  const licenses = readLicenses(dist);
  assert.match(licenses, /@babel\/code-frame@7\.0\.0\n\nbabel license text/);
  assert.match(licenses, /ms@2\.1\.3\n\nms license text/);
  assert.match(result.stdout, /@babel\/code-frame@7\.0\.0, ms@2\.1\.3/);
  assert.deepStrictEqual(fs.readdirSync(dist), ['THIRD_PARTY_LICENSES.txt']);
});

test('falls back to the license field, also in the legacy licenses array', () => {
  const { dist, result } = runOnFixture([
    {
      dir: 'node_modules/a',
      packageJson: { version: '1.0.0', license: 'ISC' },
      // A folder whose name starts with "license" isn't a license file
      files: { licenses: null },
    },
    {
      dir: 'node_modules/b',
      packageJson: { version: '1.0.0', licenses: [{ type: 'MIT' }] },
    },
  ]);

  assert.strictEqual(result.status, 0, result.stderr);
  const licenses = readLicenses(dist);
  assert.match(licenses, /a@1\.0\.0\n\nLicense: ISC/);
  assert.match(licenses, /b@1\.0\.0\n\nLicense: MIT/);
});

test('fails and keeps the metafile when a package has no license', () => {
  const { dist, result } = runOnFixture([
    { dir: 'node_modules/c', packageJson: { version: '1.0.0' } },
  ]);

  assert.strictEqual(result.status, 1);
  assert.match(result.stderr, /no license file or license field in c@1\.0\.0/);
  assert.deepStrictEqual(fs.readdirSync(dist), ['metafile-cjs.json']);
});
