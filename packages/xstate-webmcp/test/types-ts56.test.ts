import { fileURLToPath } from 'node:url';
import ts from 'typescript-5.6';

it('contextually types tool callbacks on TypeScript 5.6', () => {
  const file = fileURLToPath(
    new URL('./fixtures/tool-context-ts56.ts', import.meta.url)
  );
  const program = ts.createProgram([file], {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    allowImportingTsExtensions: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: []
  });
  const fixture = program.getSourceFile(file);
  expect(fixture).toBeDefined();
  // The fixture is a consumer. The workspace separately checks its own
  // implementation with the compiler versions it builds with.
  const diagnostics = ts.getPreEmitDiagnostics(program, fixture);
  expect(
    ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCurrentDirectory: ts.sys.getCurrentDirectory,
      getCanonicalFileName: (name) => name,
      getNewLine: () => ts.sys.newLine
    })
  ).toBe('');
}, 30_000);
