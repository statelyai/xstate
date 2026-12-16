import type { ActorLogic, EventObject, Snapshot } from 'xstate';
import type { PropertyGeneratorKind } from './engine/propertyTest.ts';
import {
  testPaths as baseTestPaths,
  type SeededGeneratorKind,
  type TestPathsOptions as BaseTestPathsOptions,
  type TestPathsResult
} from './engine/testPaths.ts';
import { resolveFailuresOption, type FailuresOption } from './failures.ts';

export {
  TestContractViolationError,
  type TestContractViolation,
  type TestCoverOptions,
  type TestCoverStep,
  type TestPathRunResult,
  type TestPathsResult
} from './engine/testPaths.ts';
export {
  type FailuresOption,
  type TestFailureStoreOptions
} from './failures.ts';

type SnapshotFromSource<T> =
  T extends ActorLogic<infer TSnapshot, any, any> ? TSnapshot : never;
type EventFromSource<T> =
  T extends ActorLogic<any, infer TEvent, any> ? TEvent : never;
type InputFromSource<T> =
  T extends ActorLogic<any, any, infer TInput> ? TInput : never;

/**
 * Options for `testPaths()`. `failures` accepts `true`, the options of the
 * file-system failure store, or a custom store.
 *
 * @experimental
 */
export type TestPathsOptions<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject,
  TInput,
  TKind extends PropertyGeneratorKind = SeededGeneratorKind
> = Omit<BaseTestPathsOptions<TSnapshot, TEvent, TInput, TKind>, 'failures'> & {
  readonly failures?: FailuresOption;
};

/**
 * Executes model paths against a system under test.
 *
 * @experimental
 */
export function testPaths<TSource extends ActorLogic<any, any, any>>(
  source: TSource,
  options: TestPathsOptions<
    SnapshotFromSource<TSource>,
    EventFromSource<TSource>,
    InputFromSource<TSource>
  > = {} as never
): Promise<
  TestPathsResult<SnapshotFromSource<TSource>, EventFromSource<TSource>>
> {
  const { failures, ...rest } = options;
  const failureStore = resolveFailuresOption(failures);
  return baseTestPaths(source, {
    ...rest,
    ...(failureStore ? { failures: failureStore } : {})
  } as never);
}
export {
  ModelTestFailureError,
  ReplayNotReproducedError,
  formatTestTrace,
  replayTest,
  serializeTestTrace,
  type TestFixture,
  type TestSut,
  type TestSutSession,
  type TestTrace
} from './engine/propertyTest.ts';
export {
  assertTestCoverage,
  formatTestCoverage,
  testCoverageToJSON
} from './engine/report.ts';
export type { TestCoverage } from './engine/coverage.ts';
export type { TestGenerator } from './engine/eventDescriptors.ts';
export {
  createTestModel,
  type TestModel,
  type TestModelDriver
} from './model.ts';

export { createSut } from './createSut.ts';
