/** @jest-environment node */
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const readJson = (file: string) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));

it.each(['', 'app/', 'server/', 'functions/'])('%s lockfile applies security pins to every nested glob and minimatch', directory => {
  const manifest = readJson(`${directory}package.json`);
  const lock = readJson(`${directory}package-lock.json`);
  for (const name of ['glob', 'minimatch']) {
    const versions = Object.entries(lock.packages as Record<string, { version?: string }>)
      .filter(([location]) => location.endsWith(`node_modules/${name}`))
      .map(([, pkg]) => pkg.version);
    expect(versions.length).toBeGreaterThan(0);
    expect([...new Set(versions)]).toEqual([manifest.overrides[name]]);
  }
});
