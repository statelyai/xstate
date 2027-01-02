/**
 * What a durable host should do next, as chosen by `selectNextDelivery()`.
 *
 * @experimental
 */
export type NextDelivery<TCommand, TTimer> =
  | { type: 'command'; command: TCommand }
  | { type: 'timer'; timer: TTimer }
  | {
      type: 'wait';
      /** When to select again. `undefined` when nothing is pending. */
      wakeAt: number | undefined;
    };

/**
 * Selects the next delivery for a durable host from the commands it has
 * accepted and the timers that are still pending.
 *
 * The earliest `acceptedAt` or `dueAt` goes first. A timer wins an exact tie
 * with a command. Commands that share a timestamp, and timers that share a
 * deadline, keep their input order. When the earliest entry is later than `now`,
 * the result is the time to wake up.
 *
 * All times are absolute milliseconds from the same clock. Start timers that a
 * delivery schedules from its own `acceptedAt` or `dueAt`, so that a late wakeup
 * does not move their deadlines.
 *
 * @experimental
 */
export function selectNextDelivery<
  TCommand extends { acceptedAt: number },
  TTimer extends { dueAt: number }
>({
  commands,
  timers,
  now
}: {
  /** Accepted commands that have not been delivered yet. */
  commands: Iterable<TCommand>;
  /** Timers that are still pending, without cancelled or replaced ones. */
  timers: Iterable<TTimer>;
  now: number;
}): NextDelivery<TCommand, TTimer> {
  assertTime('now', now);

  let next: NextDelivery<TCommand, TTimer> = {
    type: 'wait',
    wakeAt: undefined
  };
  let nextAt = Infinity;

  // Timers come first and only an earlier time replaces the selection, so a
  // timer wins an exact tie.
  for (const timer of timers) {
    const dueAt = timer.dueAt;
    assertTime('dueAt', dueAt);
    if (dueAt < nextAt) {
      next = { type: 'timer', timer };
      nextAt = dueAt;
    }
  }
  for (const command of commands) {
    const acceptedAt = command.acceptedAt;
    assertTime('acceptedAt', acceptedAt);
    if (acceptedAt < nextAt) {
      next = { type: 'command', command };
      nextAt = acceptedAt;
    }
  }

  return next.type !== 'wait' && nextAt > now
    ? { type: 'wait', wakeAt: nextAt }
    : next;
}

// `NaN` compares false with everything, so it would silently lose its entry.
function assertTime(name: string, time: number): void {
  if (!Number.isFinite(time)) {
    throw new TypeError(
      `selectNextDelivery() expects a finite \`${name}\`, received ${time}`
    );
  }
}
