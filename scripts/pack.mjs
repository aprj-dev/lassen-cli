import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { assertManifest, checkArchive, sha256 } from './release.mjs';
import manifest from '../packages/lassen-cli/package.json';

assertManifest(manifest);
assert.equal(Bun.version, manifest.engines.bun);
const dest = join(import.meta.dir, '..', 'dist');
mkdirSync(dest, { recursive: true });
const staging = mkdtempSync(join(dest, 'build-'));
try {
  const work = join(staging, 'package');
  mkdirSync(work);
  for (const file of ['package.json', 'README.md']) {
    copyFileSync(join(import.meta.dir, '../packages/lassen-cli', file), join(work, file));
  }
  await Bun.build({
    entrypoints: [join(import.meta.dir, '../public/cli/lassen.mjs')],
    target: 'bun', outdir: work, naming: 'lassen.mjs', throw: true,
  });
  const executable = join(work, 'lassen.mjs');
  chmodSync(executable, 0o755);
  execFileSync(process.execPath, ['--no-env-file', 'pm', 'pack', '--ignore-scripts', '--destination', staging],
    { cwd: work, stdio: 'inherit' });
  const archive = join(staging, 'aprj.dev-lassen-cli-' + manifest.version + '.tgz');
  const digest = checkArchive(readFileSync(archive), manifest, sha256(readFileSync(executable)));
  renameSync(archive, join(dest, 'lassen-cli.tgz'));
  console.log('dist/lassen-cli.tgz  SHA-256 ' + digest);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
