import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const cli = fileURLToPath(
  new URL('../packages/core/bin/xstate.js', import.meta.url)
);
const corePackagePath = fileURLToPath(
  new URL('../packages/core/package.json', import.meta.url)
);

function expectedCodemodSpecFromCorePackage() {
  const { version } = JSON.parse(readFileSync(corePackagePath, 'utf8'));
  const prerelease = version.split('+')[0].split('-').slice(1).join('-');
  const firstIdentifier = prerelease.split('.')[0];
  return firstIdentifier && /^[a-z][a-z0-9-]*$/i.test(firstIdentifier)
    ? `@xstate/codemod@${firstIdentifier}`
    : '@xstate/codemod';
}
const machine = {
  id: 'review',
  initial: 'pending',
  states: {
    pending: {
      on: { APPROVE: { target: 'approved' }, REJECT: { target: 'rejected' } }
    },
    approved: { type: 'final' },
    rejected: { type: 'final' }
  }
};

function fixture(run, { generators = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'xstate-agent-'));
  const write = (name, value) => {
    const path = join(directory, `${name}.json`);
    writeFileSync(path, JSON.stringify(value));
    return path;
  };
  const invoke = (command, ...args) => {
    const result = spawnSync(
      process.execPath,
      [cli, command, ...args, '--json'],
      { cwd: directory, encoding: 'utf8', timeout: 10000 }
    );
    if (result.error) throw result.error;
    assert.equal(result.stderr, '');
    return { status: result.status, ...JSON.parse(result.stdout) };
  };
  try {
    if (generators) {
      // 'legacy' installs only the deprecated `@xstate/test` re-export.
      const legacyPackage = fileURLToPath(
        new URL('../packages/xstate-test', import.meta.url)
      );
      const [scope, testPackage] =
        generators === 'legacy'
          ? ['@xstate', legacyPackage]
          : ['@statelyai', join(legacyPackage, 'node_modules/@statelyai/test')];
      const modules = join(directory, 'node_modules');
      mkdirSync(join(modules, scope), { recursive: true });
      symlinkSync(testPackage, join(modules, scope, 'test'), 'junction');
      for (const name of ['effect', 'fast-check']) {
        symlinkSync(
          join(legacyPackage, 'node_modules', name),
          join(modules, name),
          'junction'
        );
      }
    }
    run({ write, invoke });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('agent CLI reads the installed version and stable graph structure', () =>
  fixture(({ write, invoke }) => {
    const file = write('machine', machine);
    const inspection = invoke('inspect', file);
    assert.equal(inspection.ok, true);
    assert.equal(inspection.schemaVersion, 1);
    assert.equal(
      inspection.result.graph.analysis.transitionTargetsComplete,
      true
    );
    assert.equal(
      invoke('validate', file).result.runtimePayloadValidation,
      false
    );
    const docs = invoke('docs');
    assert.equal(docs.result.stability.xstateVersion, docs.xstateVersion);
    assert.ok(
      docs.result.stability.entries.some((entry) =>
        entry.exports.some((item) => item.name === 'createMachine')
      )
    );
  }));

test('agent CLI refuses code expressions and illegal definitions with structured errors', () =>
  fixture(({ write, invoke }) => {
    const code = write('code', {
      ...machine,
      context: { '@code': 'process.exit(42)', '@lang': 'js' }
    });
    const result = invoke('simulate', code, write('events', []));
    assert.equal(result.status, 1);
    assert.equal(result.error.code, 'EVALUATOR_REQUIRED');
    assert.deepEqual(result.error.details.paths, ['/context']);
    const invalid = write('invalid', {
      initial: 'missing',
      states: { idle: {} }
    });
    assert.equal(invoke('validate', invalid).error.code, 'INVALID_MACHINE');
    for (const value of [null, [], 42, 'machine']) {
      assert.equal(
        invoke('validate', write('invalid-root', value)).error.code,
        'INVALID_MACHINE'
      );
    }
  }));

test('simulation describes effects without executing them', () =>
  fixture(({ write, invoke }) => {
    const file = write('machine', {
      ...machine,
      states: {
        ...machine.states,
        pending: {
          ...machine.states.pending,
          entry: [{ type: '@xstate.log', args: ['must not print'] }]
        }
      }
    });
    const result = invoke(
      'simulate',
      file,
      write('events', [{ type: 'APPROVE' }])
    );
    assert.equal(result.ok, true);
    assert.equal(result.result.effectsExecuted, false);
    assert.equal(result.result.trace[0].effects.length, 1);
    assert.equal(result.result.trace[1].snapshot.value, 'approved');
  }));

test('model checks emit replayable counterexamples tied to the definition and version', () =>
  fixture(({ write, invoke }) => {
    const file = write('machine', machine);
    const checks = write('checks', {
      events: { APPROVE: [{}], REJECT: [{}] },
      never: ['#review.rejected']
    });
    const result = invoke('test', file, checks);
    assert.equal(result.status, 1);
    assert.equal(result.error.code, 'PROPERTY_VIOLATION');
    const counterexample = result.error.details.fixture;
    assert.deepEqual(counterexample.events, [{ type: 'REJECT' }]);
    const replay = invoke('replay', file, write('fixture', counterexample));
    assert.equal(replay.error.code, 'PROPERTY_VIOLATION');
    const changed = write('changed', {
      ...machine,
      description: 'changed model'
    });
    assert.equal(
      invoke('replay', changed, write('fixture', counterexample)).error.code,
      'FIXTURE_MISMATCH'
    );
    const passing = invoke(
      'test',
      file,
      write('passing', {
        events: [{ type: 'APPROVE' }],
        never: ['#review.rejected'],
        reachable: ['#review.approved']
      })
    );
    assert.equal(passing.result.proof, false);
    assert.equal(passing.result.passed, true);
    assert.equal(passing.result.eventMode, 'replaceDefaults');
    assert.equal(
      invoke(
        'test',
        file,
        write('limit', { never: ['#review.rejected'], limit: 0 })
      ).error.code,
      'INVALID_LIMIT'
    );
    assert.equal(
      invoke('test', file, write('typo', { never: ['#review.typo'] })).error
        .code,
      'INVALID_ASSERTION'
    );
  }));

test('schema generation supplies seeded event examples and a replayable input', () =>
  fixture(
    ({ write, invoke }) => {
      const file = write('machine', {
        ...machine,
        schemas: {
          input: { const: 'account' },
          events: {
            APPROVE: {
              required: ['level', 'token'],
              properties: {
                level: { const: 2 },
                token: { type: 'string', minLength: 32 }
              }
            },
            REJECT: { type: 'object', additionalProperties: false }
          }
        },
        states: {
          ...machine.states,
          pending: {
            on: {
              APPROVE: { matches: { level: 2 }, target: 'approved' },
              REJECT: { target: 'rejected' }
            }
          }
        }
      });
      const generate = { seed: 42, samplesPerEvent: 4 };
      const checks = write('checks', {
        generate,
        reachable: ['#review.approved']
      });
      const result = invoke('test', file, checks);
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.result.proof, false);
      assert.equal(result.result.input, 'account');
      assert.deepEqual(result.result.generation, {
        ...generate,
        eventTypes: ['APPROVE', 'REJECT'],
        inputGenerated: true
      });
      assert.ok(
        result.result.representativeEvents.APPROVE.every(
          ({ level, token }) => level === 2 && Array.from(token).length >= 32
        )
      );
      assert.deepEqual(invoke('test', file, checks), result);

      const failure = invoke(
        'test',
        file,
        write('never', { generate, never: ['#review.approved'] })
      );
      assert.equal(failure.error.code, 'PROPERTY_VIOLATION');
      assert.equal(failure.error.details.fixture.events[0].level, 2);
      assert.equal(failure.error.details.fixture.input, 'account');
      fixture(({ write, invoke }) => {
        assert.equal(
          invoke(
            'replay',
            file,
            write('counterexample', failure.error.details.fixture)
          ).error.code,
          'PROPERTY_VIOLATION'
        );
      });
    },
    { generators: true }
  ));

const explicitCasesOverrideGeneratedCases = ({ write, invoke }) => {
  const file = write('machine', {
    ...machine,
    schemas: {
      input: { not: {} },
      events: {
        APPROVE: { type: 'string', pattern: 'unsupported' },
        'review.*': {
          $schema: 'https://json-schema.org/draft/2020-12/schema#',
          type: 'object',
          properties: {
            level: { const: 2 },
            pair: {
              type: 'array',
              prefixItems: [{ const: 'a' }, { const: 'b' }],
              minItems: 2,
              items: false
            }
          },
          required: ['level', 'pair'],
          additionalProperties: false
        }
      }
    },
    states: {
      ...machine.states,
      pending: {
        on: {
          APPROVE: { matches: { level: 1 }, target: 'approved' },
          'review.reject': { matches: { level: 2 }, target: 'rejected' },
          'review.*': { target: 'bypassed' }
        }
      },
      bypassed: { type: 'final' }
    }
  });
  const result = invoke(
    'test',
    file,
    write('checks', {
      generate: {},
      input: 'fixed',
      events: { APPROVE: [{ level: 1 }] },
      reachable: ['#review.approved', '#review.rejected'],
      never: ['#review.bypassed']
    })
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.result.input, 'fixed');
  assert.deepEqual(result.result.generation.eventTypes, ['review.reject']);
  assert.deepEqual(result.result.representativeEvents, {
    'review.reject': [{ level: 2, pair: ['a', 'b'] }],
    APPROVE: [{ level: 1 }]
  });
};

test('explicit cases override generated cases and wildcard schemas fill concrete events', () =>
  fixture(explicitCasesOverrideGeneratedCases, { generators: true }));

test('schema generation falls back to the deprecated @xstate/test package', () =>
  fixture(explicitCasesOverrideGeneratedCases, { generators: 'legacy' }));

test('schema generation reports invalid options and missing project dependencies', () =>
  fixture(({ write, invoke }) => {
    const file = write('machine', machine);
    for (const options of [
      { generate: null },
      { generate: { samplesPerEvent: 101 } },
      { generate: { seed: 2147483648 } },
      { generate: {}, events: [] },
      { generate: {}, events: { 'review.*': [{}] } }
    ]) {
      const checks = write('checks', {
        ...options,
        reachable: ['#review.approved']
      });
      assert.equal(
        invoke('test', file, checks).error.code,
        'INVALID_GENERATION'
      );
    }
    const checks = write('checks', {
      generate: {},
      reachable: ['#review.approved']
    });
    assert.equal(
      invoke('test', file, checks).error.code,
      'SCHEMA_GENERATORS_REQUIRED'
    );
  }));

test('schema generation refuses unsupported constraints with the event path', () =>
  fixture(
    ({ write, invoke }) => {
      const file = write('machine', {
        ...machine,
        schemas: {
          events: {
            APPROVE: {
              type: 'object',
              properties: { reason: { type: 'string', pattern: 'a+' } }
            }
          }
        }
      });
      const checks = write('checks', {
        generate: {},
        reachable: ['#review.approved']
      });
      const result = invoke('test', file, checks);
      assert.equal(result.error.code, 'SCHEMA_GENERATION_FAILED');
      assert.deepEqual(result.error.details, {
        path: 'schemas.events.APPROVE'
      });
    },
    { generators: true }
  ));

test('structural diff explicitly leaves compatibility unchecked', () =>
  fixture(({ write, invoke }) => {
    const result = invoke(
      'diff',
      write('before', machine),
      write('after', { ...machine, description: 'Approval required' })
    );
    assert.deepEqual(result.result, {
      changed: true,
      compatibility: 'notChecked',
      changes: [{ op: 'add', path: '/description', after: 'Approval required' }]
    });
  }));

test(
  'delegates migrate, baseline, and verify to @xstate/codemod with the xstate dist-tag',
  { skip: process.platform === 'win32' },
  () => {
    const directory = mkdtempSync(join(tmpdir(), 'xstate-codemod-stub-'));
    try {
      const stubPath = join(directory, 'npx');
      writeFileSync(
        stubPath,
        '#!/bin/sh\nexec "$XSTATE_TEST_NODE" -e \'process.stdout.write(JSON.stringify(process.argv.slice(1)))\' -- "$@"\n'
      );
      chmodSync(stubPath, 0o755);

      const expectedSpec = expectedCodemodSpecFromCorePackage();
      const cases = [
        ['migrate', 'src/a.ts', '--dry'],
        ['baseline', 'src/a.ts', '--out', 'baseline.json'],
        ['verify', '--baseline', 'baseline.json', 'src/a.ts']
      ];

      for (const [command, ...args] of cases) {
        const result = spawnSync(process.execPath, [cli, command, ...args], {
          cwd: directory,
          encoding: 'utf8',
          timeout: 10000,
          env: {
            ...process.env,
            PATH: `${directory}${delimiter}${process.env.PATH ?? ''}`,
            XSTATE_TEST_NODE: process.execPath
          }
        });
        if (result.error) throw result.error;
        assert.equal(result.status, 0);
        assert.equal(result.stderr, '');
        assert.deepEqual(JSON.parse(result.stdout), [
          '-y',
          expectedSpec,
          command,
          ...args
        ]);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
);

test('derives @xstate/codemod dist-tag from xstate version', () => {
  const require = createRequire(import.meta.url);
  const { getCodemodPackageSpec, getCodemodArgs } = require(cli);

  assert.equal(getCodemodPackageSpec('6.0.0-beta.16'), '@xstate/codemod@beta');
  assert.equal(getCodemodPackageSpec('6.0.0-rc.1'), '@xstate/codemod@rc');
  assert.equal(getCodemodPackageSpec('6.0.0-alpha.3'), '@xstate/codemod@alpha');
  assert.equal(
    getCodemodPackageSpec('6.0.0-beta.16+build.1'),
    '@xstate/codemod@beta'
  );
  assert.equal(
    getCodemodPackageSpec('6.0.0-beta+build.1'),
    '@xstate/codemod@beta'
  );
  assert.equal(getCodemodPackageSpec('6.0.0-beta'), '@xstate/codemod@beta');
  assert.equal(getCodemodPackageSpec('6.0.0'), '@xstate/codemod');
  assert.equal(getCodemodPackageSpec('6.0.0+meta'), '@xstate/codemod');
  assert.equal(getCodemodPackageSpec('6.0.0+build-beta.1'), '@xstate/codemod');
  assert.equal(getCodemodPackageSpec('6.0.0-0'), '@xstate/codemod');
  assert.equal(getCodemodPackageSpec(), expectedCodemodSpecFromCorePackage());

  assert.deepEqual(
    getCodemodArgs('migrate', ['src/**/*.ts', '--dry'], '6.0.0-beta.16'),
    ['-y', '@xstate/codemod@beta', 'migrate', 'src/**/*.ts', '--dry']
  );
  assert.deepEqual(getCodemodArgs('baseline', ['src/a.ts'], '6.0.0'), [
    '-y',
    '@xstate/codemod',
    'baseline',
    'src/a.ts'
  ]);
  assert.deepEqual(
    getCodemodArgs(
      'verify',
      ['--baseline', 'out.json', 'src/a.ts'],
      '6.0.0-rc.1'
    ),
    ['-y', '@xstate/codemod@rc', 'verify', '--baseline', 'out.json', 'src/a.ts']
  );
});

test('Windows delegates to npx through Node without a command shell', () => {
  const { getLauncher } = createRequire(import.meta.url)(cli);
  const node = String.raw`C:\Program Files\nodejs\node.exe`;
  const args = ['-y', '@xstate/codemod@beta', 'migrate', 'src/a & b.ts'];
  assert.deepEqual(getLauncher('win32', node, args), [
    node,
    [
      String.raw`C:\Program Files\nodejs\node_modules\npm\bin\npx-cli.js`,
      ...args
    ]
  ]);
});
