import isDevelopment from '#is-development';
import { defaultClock } from './createActor.ts';
import { xstateError } from './xstateError.ts';
import { AnyActorRef, SnapshotFrom, Subscription } from './types.ts';

interface WaitForOptions {
  /**
   * How long to wait before rejecting, if no emitted state satisfies the
   * predicate.
   *
   * @defaultValue Infinity
   */
  timeout: number;

  /** A signal which stops waiting when aborted. */
  signal?: AbortSignal;
}

const defaultWaitForOptions: WaitForOptions = {
  timeout: Infinity // much more than 10 seconds
};

/**
 * Subscribes to an actor ref and waits for its emitted value to satisfy a
 * predicate, and then resolves with that value. Will throw if the desired state
 * is not reached after an optional timeout. (defaults to Infinity).
 *
 * @example
 *
 * ```js
 * const state = await waitFor(someService, (state) => {
 *   return state.hasTag('loaded');
 * });
 *
 * state.hasTag('loaded'); // true
 * ```
 *
 * @param actorRef The actor ref to subscribe to
 * @param predicate Determines if a value matches the condition to wait for
 * @param options
 * @returns A promise that eventually resolves to the emitted value that matches
 *   the condition
 * @public
 */
export function waitFor<TActorRef extends AnyActorRef>(
  actorRef: TActorRef,
  predicate: (emitted: SnapshotFrom<TActorRef>) => boolean,
  options?: Partial<WaitForOptions>
): Promise<SnapshotFrom<TActorRef>> {
  const resolvedOptions: WaitForOptions = {
    ...defaultWaitForOptions,
    ...options
  };
  return new Promise((res, rej) => {
    const { signal } = resolvedOptions;
    if (signal?.aborted) {
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      rej(signal.reason);
      return;
    }
    let done = false;
    if (isDevelopment && resolvedOptions.timeout < 0) {
      console.error(
        '`timeout` passed to `waitFor` is negative and it will reject its internal promise immediately.'
      );
    }
    const handle =
      resolvedOptions.timeout === Infinity
        ? undefined
        : defaultClock.setTimeout(() => {
            dispose();
            rej(
              new Error(
                isDevelopment
                  ? `Timeout of ${resolvedOptions.timeout} ms exceeded`
                  : xstateError(75, resolvedOptions.timeout)
              )
            );
          }, resolvedOptions.timeout);

    const dispose = () => {
      defaultClock.clearTimeout(handle);
      done = true;
      sub?.unsubscribe();
      if (abortListener) {
        signal!.removeEventListener('abort', abortListener);
      }
    };

    function rejectWithDisposal(err: unknown) {
      dispose();
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      rej(err);
    }

    function checkEmitted(emitted: SnapshotFrom<TActorRef>) {
      try {
        if (predicate(emitted)) {
          dispose();
          res(emitted);
        }
      } catch (error) {
        rejectWithDisposal(error);
      }
    }

    /**
     * If the `signal` option is provided, this will be the listener for its
     * `abort` event
     */
    let abortListener: () => void | undefined;
    // oxlint-disable-next-line prefer-const
    let sub: Subscription | undefined; // avoid TDZ when disposing synchronously

    // See if the current snapshot already matches the predicate
    checkEmitted(actorRef.getSnapshot());
    if (done) {
      return;
    }

    // only define the `abortListener` if the `signal` option is provided
    if (signal) {
      abortListener = () => {
        dispose();
        // XState does not "own" the signal, so we should reject with its reason (if any)
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        rej(signal.reason);
      };
      signal.addEventListener('abort', abortListener);
    }

    sub = actorRef.subscribe({
      next: checkEmitted,
      error: rejectWithDisposal,
      complete: () => {
        dispose();
        rej(
          new Error(
            isDevelopment
              ? `Actor terminated without satisfying predicate`
              : xstateError(76)
          )
        );
      }
    });
    if (done) {
      sub.unsubscribe();
    }
  });
}
