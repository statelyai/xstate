#!/usr/bin/env node
// Lightweight `xstate` CLI. Heavy commands are delegated to dedicated
// packages fetched on demand so the core package stays dependency-free.
const { spawnSync } = require('child_process');
const { version } = require('../package.json');

function getCodemodPackageSpec(xstateVersion = version) {
  const match =
    typeof xstateVersion === 'string'
      ? xstateVersion.match(/^\d+\.\d+\.\d+-([a-z][a-z0-9-]*)(?:[.+]|$)/i)
      : null;
  return match ? `@xstate/codemod@${match[1]}` : '@xstate/codemod';
}

function getCodemodArgs(command, rest = [], xstateVersion = version) {
  return ['-y', getCodemodPackageSpec(xstateVersion), command, ...rest];
}

function getLauncher(platform, executable, args) {
  if (platform !== 'win32') return ['npx', args];
  // Run the npm script bundled with Node without passing user paths to cmd.exe.
  const path = require('node:path').win32;
  const script = path.join(
    path.dirname(executable),
    'node_modules',
    'npm',
    'bin',
    'npx-cli.js'
  );
  return [executable, [script, ...args]];
}

function main(argv = process.argv.slice(2)) {
  const [command, ...rest] = argv;

  switch (command) {
    case 'docs':
    case 'inspect':
    case 'validate':
    case 'simulate':
    case 'test':
    case 'replay':
    case 'diff':
      require('./agent.js')(command, rest);
      break;
    case 'migrate':
    case 'baseline':
    case 'verify': {
      // Delegates to @xstate/codemod (ts-morph based v5 → v6 codemods plus the
      // baseline/verify trace-equivalence loop).
      const [program, args] = getLauncher(
        process.platform,
        process.execPath,
        getCodemodArgs(command, rest)
      );
      const result = spawnSync(program, args, { stdio: 'inherit' });
      if (result.error) console.error(result.error.message);
      process.exit(result.status ?? 1);
      break;
    }
    case '--help':
    case 'help':
    case undefined:
      console.log(
        [
          'Usage: xstate <command>',
          '',
          'Commands:',
          '  docs                       Installed docs and export stability (JSON)',
          '  inspect <machine.json>      Definition and graph completeness (JSON)',
          '  validate <machine.json>     Validate a data-only definition (JSON)',
          '  simulate <machine> <events> Calculate transitions without effects (JSON)',
          '  test <machine> <options>    Check sampled stable-state properties (JSON)',
          '  replay <machine> <fixture>  Replay a matching counterexample (JSON)',
          '  diff <before> <after>       Structural definition changes (JSON)',
          '  migrate [globs...] [--dry]   Migrate source files to the current XState version',
          '                               (delegates to @xstate/codemod)',
          '  baseline <v5-file>           Record a v5 behavior baseline before migrating',
          '  verify --baseline <json> <v6-file>',
          '                               Replay the baseline against the migrated module'
        ].join('\n')
      );
      process.exit(command ? 0 : 1);
      break;
    default:
      console.error(`Unknown command: ${command}`);
      process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { getLauncher, getCodemodPackageSpec, getCodemodArgs };
