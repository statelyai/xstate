import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, posix } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { npmViewCommand, releaseTagMismatches } from './check-release-tags.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const scriptPath = fileURLToPath(
  new URL('./check-release-tags.mjs', import.meta.url)
);

const npmStubSource = `import { readFileSync } from 'node:fs';

const [command, spec, field, ...flags] = process.argv.slice(2);
const at = spec ? spec.lastIndexOf('@') : -1;
const name = at > 0 ? spec.slice(0, at) : '';
const tag = at > 0 ? spec.slice(at + 1) : '';
const validFlags =
  flags.length === 2 &&
  flags[0] === '--json' &&
  flags[1] === '--prefer-online';

if (
  command !== 'view' ||
  !name ||
  tag !== 'beta' ||
  field !== 'version' ||
  !validFlags
) {
  process.exit(1);
}

const versions = JSON.parse(readFileSync(process.env.NPM_STUB_VERSIONS, 'utf8'));
if (!Object.hasOwn(versions, name)) {
  process.exit(1);
}

process.stdout.write(JSON.stringify(versions[name]));
`;

function coordinatedBetaVersions() {
  const { ignore = [] } = JSON.parse(
    readFileSync(join(root, '.changeset/config.json'), 'utf8')
  );
  const packagesDir = join(root, 'packages');
  const versions = {};

  for (const entry of readdirSync(packagesDir, { withFileTypes: true }).sort(
    (a, b) => a.name.localeCompare(b.name)
  )) {
    if (!entry.isDirectory()) continue;
    const manifestPath = join(packagesDir, entry.name, 'package.json');
    if (!existsSync(manifestPath)) continue;
    const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (pkg.private || !pkg.name || !pkg.version) continue;
    if (ignore.some((pattern) => posix.matchesGlob(pkg.name, pattern))) {
      continue;
    }
    versions[pkg.name] = pkg.version;
  }

  return versions;
}

test('release gate rejects missing, stale and wrong-major tags', () => {
  assert.deepEqual(
    releaseTagMismatches(
      {
        xstate: '6.0.0-beta.0',
        '@xstate/test': '2.0.0-beta.0',
        '@xstate/react': '7.0.0-beta.0'
      },
      { xstate: '5.0.0-beta.54', '@xstate/test': '1.0.0-beta.5' }
    ),
    [
      { name: 'xstate', expected: '6.0.0-beta.0', observed: '5.0.0-beta.54' },
      {
        name: '@xstate/test',
        expected: '2.0.0-beta.0',
        observed: '1.0.0-beta.5'
      },
      { name: '@xstate/react', expected: '7.0.0-beta.0', observed: null }
    ]
  );
});

test('release gate accepts exactly the coordinated versions', () => {
  assert.deepEqual(
    releaseTagMismatches(
      { xstate: '6.0.0-beta.0' },
      { xstate: '6.0.0-beta.0' }
    ),
    []
  );
});

test('release gate checks all coordinated beta packages including @xstate/webmcp', async (t) => {
  const expected = coordinatedBetaVersions();
  assert.equal(typeof expected['@xstate/webmcp'], 'string');
  assert.equal(Object.hasOwn(expected, '@xstate/store'), false);
  assert.equal(
    Object.keys(expected).some((name) => name.startsWith('@xstate/store-')),
    false
  );

  const binDir = await mkdtemp(join(tmpdir(), 'xstate-release-tags-'));
  t.after(() => rm(binDir, { recursive: true, force: true }));

  const versionsFile = join(binDir, 'versions.json');
  const stubScript = join(binDir, 'npm-stub.mjs');
  const npmBin = join(binDir, 'npm');
  const npmCmd = join(binDir, 'npm.cmd');

  await Promise.all([
    writeFile(versionsFile, JSON.stringify(expected)),
    writeFile(stubScript, npmStubSource),
    writeFile(
      npmBin,
      '#!/bin/sh\nexec "$NPM_STUB_NODE" "$NPM_STUB_SCRIPT" "$@"\n'
    ),
    writeFile(
      npmCmd,
      '@echo off\r\n"%NPM_STUB_NODE%" "%NPM_STUB_SCRIPT%" %*\r\n'
    )
  ]);
  await chmod(npmBin, 0o755);

  const pathKey =
    Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ??
    'PATH';
  const run = spawnSync(process.execPath, [scriptPath, '--tag', 'beta'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15000,
    env: {
      ...process.env,
      [pathKey]: `${binDir}${delimiter}${process.env[pathKey] ?? ''}`,
      NPM_STUB_NODE: process.execPath,
      NPM_STUB_SCRIPT: stubScript,
      NPM_STUB_VERSIONS: versionsFile
    }
  });

  assert.equal(run.error, undefined);
  assert.equal(run.status, 0);
  assert.equal(run.stderr, '');
  const result = JSON.parse(run.stdout);
  assert.equal(result.ok, true);
  assert.equal(result.tag, 'beta');
  assert.deepEqual(result.versions, expected);
});

test('release gate reports stale and missing @xstate/webmcp tags', () => {
  const expected = coordinatedBetaVersions();
  const webmcpVersion = expected['@xstate/webmcp'];
  assert.equal(typeof webmcpVersion, 'string');
  assert.notEqual(webmcpVersion, '0.0.0-beta.0');

  assert.deepEqual(
    releaseTagMismatches(expected, {
      ...expected,
      '@xstate/webmcp': '0.0.0-beta.0'
    }),
    [
      {
        name: '@xstate/webmcp',
        expected: webmcpVersion,
        observed: '0.0.0-beta.0'
      }
    ]
  );

  const withoutWebmcp = Object.fromEntries(
    Object.entries(expected).filter(([name]) => name !== '@xstate/webmcp')
  );
  assert.deepEqual(releaseTagMismatches(expected, withoutWebmcp), [
    {
      name: '@xstate/webmcp',
      expected: webmcpVersion,
      observed: null
    }
  ]);
});

test('release gate invokes npm.cmd via cmd.exe on Windows and npm elsewhere', () => {
  const viewArgs = [
    'view',
    '@xstate/webmcp@beta',
    'version',
    '--json',
    '--prefer-online'
  ];

  assert.deepEqual(
    npmViewCommand(
      '@xstate/webmcp',
      'beta',
      'win32',
      'C:\\Windows\\System32\\cmd.exe'
    ),
    {
      command: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/c', 'npm.cmd', ...viewArgs]
    }
  );

  assert.deepEqual(
    npmViewCommand('@xstate/webmcp', 'beta', 'win32', undefined),
    {
      command: 'cmd.exe',
      args: ['/d', '/c', 'npm.cmd', ...viewArgs]
    }
  );

  assert.deepEqual(npmViewCommand('@xstate/webmcp', 'beta', 'win32', ''), {
    command: 'cmd.exe',
    args: ['/d', '/c', 'npm.cmd', ...viewArgs]
  });

  assert.deepEqual(npmViewCommand('@xstate/webmcp', 'beta', 'linux'), {
    command: 'npm',
    args: viewArgs
  });
});
