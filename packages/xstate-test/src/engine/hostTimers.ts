/**
 * The host's timer functions, captured when `@xstate/test` loads. A system
 * under test may install fake timers (`vi.useFakeTimers()`,
 * `@sinonjs/fake-timers`) or run on a deterministic simulation runtime after
 * that; the runner's own settling and deadlines keep using these, so a frozen
 * application clock can't stall the runner.
 *
 * @internal
 */
export const hostSetTimeout: typeof setTimeout = globalThis.setTimeout;
/** @internal */
export const hostClearTimeout: typeof clearTimeout = globalThis.clearTimeout;
/** @internal */
export const hostSetImmediate: typeof setImmediate | undefined =
  typeof globalThis.setImmediate === 'function'
    ? globalThis.setImmediate
    : undefined;
