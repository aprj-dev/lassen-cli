import { test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import manifest from '../packages/lassen-cli/package.json';
import { assertManifest, checkArchive, stageRequested } from '../scripts/release.mjs';

const main = { repo: 'aprj-dev/lassen-cli', ref: 'refs/heads/main', event: 'push' };

test('only a version change on main or an explicit matching dispatch starts staging', () => {
  const current = '1.2.3';
  assert.equal(stageRequested(main, current, '1.2.2'), true);
  assert.equal(stageRequested(main, current, current), false);
  assert.equal(stageRequested(main, current, undefined), false);
  const manual = { ...main, event: 'workflow_dispatch', request: current };
  assert.equal(stageRequested(manual, current), true);
  assert.throws(() => stageRequested({ ...manual, request: '1.2.4' }, current), /version/);
  assert.throws(() => stageRequested(main, current, '2.0.0'), /increase/);
  for (const unsafe of [
    { ...manual, repo: 'elsewhere/lassen-cli' },
    { ...manual, ref: 'refs/heads/experiment' },
    { ...manual, ref: 'refs/tags/main' },
    { ...main, event: 'pull_request' },
  ]) assert.equal(stageRequested(unsafe, current, '1.2.2'), false);
});

test('refuse a different source, install hooks, unexpected files and missing provenance', () => {
  assertManifest(manifest);
  for (const invalid of [
    { name: 'wrong-package' },
    { version: '0.2.1+metadata' },
    { version: '1.0.0\n' },
    { bin: { lassen: 'something-else' } },
    { scripts: { postinstall: 'unexpected' } },
    { files: ['.env', 'lassen.mjs'] },
    { repository: { ...manifest.repository, url: 'git+https://github.com/unrelated/project.git' } },
    { publishConfig: { ...manifest.publishConfig, registry: 'https://example.org/' } },
    { publishConfig: { ...manifest.publishConfig, provenance: false } },
  ]) assert.throws(() => assertManifest({ ...manifest, ...invalid }));
});

test('review the contents of the actual tarball, including duplicates and changed bytes', async () => {
  const tar = await Bun.file('dist/lassen-cli.tgz').arrayBuffer();
  const readme = execFileSync('tar', ['-xOzf', '-', 'package/README.md'], { input: new Uint8Array(tar), encoding: 'utf8' });
  assert.equal(readme, await Bun.file('packages/lassen-cli/README.md').text());
  assert.match(readme, /bun install -g @aprj\.dev\/lassen-cli/);
  assert.match(readme, /lassen login --read-only/);
  assert.match(readme, /lassen mcp/);
  const hash = checkArchive(new Uint8Array(tar), manifest);
  assert.match(hash, /^[a-f0-9]{64}$/);
  const root = mkdtempSync(join(tmpdir(), 'lassen-archive-'));
  try {
    mkdirSync(join(root, 'package'));
    const members = ['package/package.json', 'package/lassen.mjs', 'package/README.md'];
    writeFileSync(join(root, members[0]), JSON.stringify(manifest));
    writeFileSync(join(root, members[1]), '#!/usr/bin/env bun\n');
    writeFileSync(join(root, 'package/.env'), 'example');
    const pack = files => execFileSync('tar', ['-czf', '-', '-C', root, ...files]);
    assert.throws(() => checkArchive(pack(members.slice(0, 2)), manifest), assert.AssertionError);
    writeFileSync(join(root, members[2]), 'Replaced guide');
    assert.throws(() => checkArchive(pack(members), manifest), /README/);
    writeFileSync(join(root, members[2]), readme);
    assert.doesNotThrow(() => checkArchive(pack(members), manifest));
    for (const extra of ['package/.env', members[0], members[2]]) {
      const archive = execFileSync('tar', ['-czf', '-', '-C', root, ...members, extra]);
      assert.throws(() => checkArchive(archive, manifest), assert.AssertionError);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  assert.throws(() => checkArchive(new Uint8Array(tar), { ...manifest, version: '0.0.1' }));
  assert.throws(() => checkArchive(new Uint8Array(tar), manifest, '0'.repeat(64)));
});
