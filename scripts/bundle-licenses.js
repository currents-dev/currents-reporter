#!/usr/bin/env node
// Writes dist/THIRD_PARTY_LICENSES.txt with the license of every package that
// esbuild bundled into dist, then deletes the metafiles so they aren't
// published. Run from a workspace folder, from tsup's onSuccess with
// `metafile: true`. package.json can't give the list: the bundle also pulls in
// transitive and optional packages.
const fs = require('fs');
const path = require('path');

const dist = path.resolve('dist');
const metafiles = fs
  .readdirSync(dist)
  .filter((file) => /^metafile-.*\.json$/.test(file))
  .map((file) => path.join(dist, file));
if (metafiles.length === 0) {
  console.error('no metafile in dist: set metafile: true in tsup.config.ts');
  process.exit(1);
}

const marker = 'node_modules/';
const packageDirs = new Map();
for (const metafile of metafiles) {
  const { inputs } = JSON.parse(fs.readFileSync(metafile, 'utf8'));
  for (const input of Object.keys(inputs)) {
    const index = input.lastIndexOf(marker);
    if (index === -1) continue;
    const parts = input.slice(index + marker.length).split('/');
    const name = parts[0].startsWith('@')
      ? `${parts[0]}/${parts[1]}`
      : parts[0];
    const dir = path.resolve(input.slice(0, index + marker.length) + name);
    const { version, license, licenses } = JSON.parse(
      fs.readFileSync(path.join(dir, 'package.json'), 'utf8')
    );
    // Older packages give an object, or a `licenses` array of them
    const licenseNames = [license ?? licenses ?? []]
      .flat()
      .map((entry) => (typeof entry === 'string' ? entry : entry?.type))
      .filter(Boolean);
    packageDirs.set(`${name}@${version}`, { dir, licenseNames });
  }
}

const entries = [...packageDirs.entries()].sort(([a], [b]) =>
  a.localeCompare(b)
);
const sections = entries.map(([id, { dir, licenseNames }]) => {
  const licenseFile = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^licen[cs]e/i.test(entry.name))
    .map((entry) => entry.name)
    .sort()[0];
  if (!licenseFile && licenseNames.length === 0) {
    console.error(`no license file or license field in ${id}`);
    process.exit(1);
  }
  const text = licenseFile
    ? fs.readFileSync(path.join(dir, licenseFile), 'utf8').trim()
    : `License: ${licenseNames.join(', ')}`;
  return `${id}\n\n${text}\n`;
});

fs.writeFileSync(
  path.join(dist, 'THIRD_PARTY_LICENSES.txt'),
  sections.join('\n---\n\n')
);
for (const metafile of metafiles) fs.rmSync(metafile);
console.log(
  `THIRD_PARTY_LICENSES.txt: ${entries.map(([id]) => id).join(', ') || 'none'}`
);
