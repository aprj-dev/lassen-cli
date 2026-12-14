import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import manifest from '../packages/lassen-cli/package.json';

const pkg = '@aprj.dev/lassen-cli';
const repo = 'aprj-dev/lassen-cli';
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function assertManifest(value) {
  assert.equal(value.name, pkg);
  assert.match(value.version, versionPattern);
  assert.deepEqual(value.repository, {
    type: 'git',
    url: 'git+https://github.com/' + repo + '.git',
    directory: 'packages/lassen-cli',
  });
  assert.deepEqual(value.publishConfig, {
    access: 'public',
    registry: 'https://registry.npmjs.org/',
    provenance: true,
  });
  assert.deepEqual(value.engines, { bun: '1.4.5' });
  assert.equal(value.type, 'module');
  assert.deepEqual(value.bin, { lassen: 'lassen.mjs' });
  assert.deepEqual(value.files, ['lassen.mjs', 'README.md']);
  for (const key of ['private', 'scripts', 'dependencies', 'optionalDependencies', 'bundledDependencies']) {
    assert.ok(!Object.hasOwn(value, key), 'Unexpected package field: ' + key);
  }
}

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

// Read members without extracting the archive into the checkout.
export function checkArchive(bytes, expected, bundleHash) {
  const tar = (...args) => execFileSync('tar', args, { input: bytes, maxBuffer: 8 * 1024 * 1024 });
  const members = tar('-tzf', '-').toString().trimEnd().split('\n').sort();
  assert.deepEqual(members, ['package/README.md', 'package/lassen.mjs', 'package/package.json']);
  const readme = readFileSync(new URL('../packages/lassen-cli/README.md', import.meta.url));
  assert.ok(readme.length && tar('-xOzf', '-', 'package/README.md').equals(readme),
    'The packaged README must match the reviewed package guide.');
  const metadata = JSON.parse(tar('-xOzf', '-', 'package/package.json'));
  assertManifest(metadata);
  assert.deepEqual(metadata, expected);
  const bundle = tar('-xOzf', '-', 'package/lassen.mjs');
  assert.equal(bundle.subarray(0, 19).toString(), '#!/usr/bin/env bun\n');
  if (bundleHash) assert.equal(sha256(bundle), bundleHash);
  return sha256(bytes);
}

export function stageRequested({ repo: source, ref, event, request }, version, previous) {
  if (source !== repo || ref !== 'refs/heads/main') return false;
  if (event === 'workflow_dispatch') {
    assert.equal(request, version, 'Requested version must match the checked-out package version.');
    return true;
  }
  if (event !== 'push' || !previous || version === previous) return false;
  assert.ok(Bun.semver.order(version, previous) > 0, 'The release version must increase.');
  return true;
}

if (import.meta.main) {
  const { GITHUB_REPOSITORY: repo, GITHUB_REF: ref, GITHUB_EVENT_NAME: event,
    REQUESTED_VERSION: request, GITHUB_OUTPUT: output } = process.env;
  const archive = readFileSync('dist/lassen-cli.tgz');
  const sha = checkArchive(archive, manifest);
  let previous;
  if (event === 'push' && ref === 'refs/heads/main') {
    // The first release is dispatched once the maintainer has connected npm.
    const path = 'packages/lassen-cli/package.json';
    const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
    if (git('ls-tree', '--name-only', 'HEAD^', '--', path).trim() === path) {
      previous = JSON.parse(git('show', 'HEAD^:' + path)).version;
    }
  }
  const stage = stageRequested({ repo, ref, event, request }, manifest.version, previous);
  if (stage) {
    const r = await fetch('https://registry.npmjs.org/@aprj.dev%2flassen-cli', {
      redirect: 'error', signal: AbortSignal.timeout(15000), headers: { 'Cache-Control': 'no-cache' },
    });
    assert.equal(r.status, 200, 'Cannot check the public release');
    const info = await r.json();
    assert.equal(info.name, pkg);
    assert.ok(!Object.hasOwn(info.versions, manifest.version), 'This version is already published');
    assert.ok(Bun.semver.order(manifest.version, info['dist-tags'].latest) > 0, 'Refusing to roll back latest');
  }
  appendFileSync(output, 'stage=' + stage + '\nversion=' + manifest.version + '\nsha256=' + sha + '\n');
  console.log(pkg, manifest.version, 'SHA-256', sha);
}
