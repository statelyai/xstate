import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { selectReleaseMode } from './select-release-mode.mjs';

const pending = [
  [{ kind: 'publish', name: '@example/runtime', version: '1.0.0-beta.9' }]
];

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'xstate-release-mode-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const writeJson = (file, value) =>
    writeFile(join(root, file), JSON.stringify(value));
  await Promise.all([
    mkdir(join(root, '.changeset')),
    mkdir(join(root, 'packages/runtime'), { recursive: true }),
    mkdir(join(root, 'packages/store'), { recursive: true })
  ]);
  await Promise.all([
    writeJson('package.json', {
      name: 'release-mode-fixture',
      private: true
    }),
    writeFile(
      join(root, 'pnpm-workspace.yaml'),
      "packages:\n  - 'packages/*'\n"
    ),
    writeJson('packages/runtime/package.json', {
      name: '@example/runtime',
      version: '1.0.0-beta.9'
    }),
    writeJson('packages/store/package.json', {
      name: '@example/store-core',
      version: '1.0.0-alpha.1'
    }),
    writeJson('.changeset/config.json', {
      ignore: ['@example/store-*']
    }),
    writeJson('.changeset/pre.json', {
      mode: 'pre',
      tag: 'beta',
      initialVersions: {
        '@example/runtime': '1.0.0',
        '@example/store-core': '1.0.0'
      }
    }),
    writeFile(
      join(root, '.changeset/store.md'),
      '---\n"@example/store-core": patch\n---\n\nStore release.\n'
    )
  ]);
  return root;
}

test('ignored changesets do not block an already-versioned beta', async (t) => {
  const root = await fixture(t);
  assert.equal(await selectReleaseMode(root, pending), 'publish');
  assert.equal(await selectReleaseMode(root, []), 'none');
});

test('ordinary runs version eligible changesets and recovery can publish pending betas', async (t) => {
  const root = await fixture(t);
  await writeFile(
    join(root, '.changeset/runtime.md'),
    '---\n"@example/runtime": patch\n---\n\nRuntime release.\n'
  );
  assert.equal(await selectReleaseMode(root, pending), 'version');
  assert.equal(await selectReleaseMode(root, []), 'version');
  assert.equal(
    await selectReleaseMode(root, pending, { publishPending: true }),
    'publish'
  );
  assert.equal(
    await selectReleaseMode(root, [], { publishPending: true }),
    'none'
  );
});
