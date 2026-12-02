import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  ContractViolationError,
  createActor,
  createMachine,
  getMachineSerializationDiagnostics,
  initialTransition,
  machineToJSON,
  setup,
  transition,
  types
} from '../src/index.ts';
import { restoreActor } from '../src/persist/index.ts';

function createAccount(debit: (amount: number) => number) {
  const debitEffect = vi.fn();
  const recoveryEffect = vi.fn();
  const auditEffect = vi.fn();
  const debitAssertion = vi.fn(
    (before: number, after: number, amount: number) => {
      return after === before - amount;
    }
  );
  const machine = createMachine({
    id: 'account',
    type: 'parallel',
    onError: (_, enq) => enq(recoveryEffect),
    schemas: {
      context: types<{ balance: number; attempts: number }>(),
      events: { withdraw: types<{ amount: number }>() },
      rejections: { insufficientFunds: types<void>() }
    },
    context: { balance: 100, attempts: 0 },
    invariants: {
      nonNegativeBalance: ({ snapshot }) => snapshot.context.balance >= 0
    },
    states: {
      ledger: {
        on: {
          withdraw: ({ context, event, reject }, enq) => {
            if (event.amount > context.balance) {
              return reject([{ type: 'insufficientFunds' }]);
            }
            enq(debitEffect);
            return {
              context: { balance: context.balance - debit(event.amount) },
              ensures: {
                debitsExactAmount: ({ before, after, event }) => {
                  expectTypeOf(event.amount).toEqualTypeOf<number>();
                  expectTypeOf(event.type).toEqualTypeOf<'withdraw'>();
                  expectTypeOf(before.context.balance).toEqualTypeOf<number>();
                  return debitAssertion(
                    before.context.balance,
                    after.context.balance,
                    event.amount
                  );
                }
              }
            };
          }
        }
      },
      audit: {
        on: {
          withdraw: ({ context }, enq) => {
            enq(auditEffect);
            return { context: { attempts: context.attempts + 1 } };
          }
        }
      }
    }
  });
  return { machine, debitAssertion, debitEffect, auditEffect, recoveryEffect };
}

describe('machine contracts', () => {
  it('only checks the ledger postcondition when its transition is taken', () => {
    const { machine, debitAssertion, debitEffect, auditEffect } = createAccount(
      (amount) => amount
    );
    const actor = createActor(machine).start();
    const snapshot = actor.getSnapshot();
    const declined = { type: 'withdraw', amount: 150 } as const;

    expect(snapshot.check(declined).status).toBe('partial');
    const [audited, effects] = transition(machine, snapshot, declined);
    expect(audited.context).toEqual({ balance: 100, attempts: 1 });
    expect(effects).toHaveLength(1);
    expect(auditEffect).not.toHaveBeenCalled();

    actor.send(declined);
    expect(actor.getSnapshot().context).toEqual(audited.context);
    expect(auditEffect).toHaveBeenCalledTimes(1);
    expect(debitAssertion).not.toHaveBeenCalled();
    expect(debitEffect).not.toHaveBeenCalled();

    const accepted = { type: 'withdraw', amount: 30 } as const;
    expect(actor.getSnapshot().check(accepted).status).toBe('accepted');
    expect(debitAssertion).not.toHaveBeenCalled();
    actor.send(accepted);
    expect(debitAssertion).toHaveBeenCalledExactlyOnceWith(100, 70, 30);
    expect(debitEffect).toHaveBeenCalledTimes(1);
    actor.stop();
  });

  it('fails a wrong but nonnegative debit before committing or running either effect', () => {
    const {
      machine,
      debitAssertion,
      debitEffect,
      auditEffect,
      recoveryEffect
    } = createAccount((amount) => amount + 1);
    const [before] = initialTransition(machine);
    const event = { type: 'withdraw', amount: 30 } as const;
    const failure = {
      name: 'ContractViolationError',
      kind: 'ensures',
      assertion: 'debitsExactAmount',
      machineId: 'account',
      sourceId: 'account.ledger',
      eventType: 'withdraw'
    };

    expect(() => transition(machine, before, event)).toThrow(
      expect.objectContaining(failure)
    );

    const actor = createActor(machine);
    const onError = vi.fn();
    actor.subscribe({ error: onError });
    actor.start();
    actor.send(event);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining(failure));
    expect(actor.getSnapshot()).toMatchObject({
      status: 'error',
      context: before.context
    });
    expect(debitAssertion).toHaveBeenNthCalledWith(1, 100, 69, 30);
    expect(debitAssertion).toHaveBeenNthCalledWith(2, 100, 69, 30);
    expect(debitEffect).not.toHaveBeenCalled();
    expect(auditEffect).not.toHaveBeenCalled();
    expect(recoveryEffect).not.toHaveBeenCalled();
  });

  it('checks postconditions on their microstep and invariants after settling', () => {
    const machine = setup({
      schemas: { context: types<{ balance: number }>() }
    }).createMachine({
      context: { balance: -1 },
      initial: 'settling',
      invariants: {
        nonNegativeBalance: ({ snapshot }) => snapshot.context.balance >= 0
      },
      states: {
        settling: {
          always: () => ({ target: 'ready', context: { balance: 100 } })
        },
        ready: {
          on: {
            adjust: () => ({
              target: 'repairing',
              context: { balance: -2 },
              ensures: {
                entersRepair: ({ before, after }) =>
                  before.value === 'ready' &&
                  before.context.balance === 100 &&
                  after.value === 'repairing' &&
                  after.context.balance === -2
              }
            })
          }
        },
        repairing: {
          always: () => ({ target: 'ready', context: { balance: 90 } })
        }
      }
    });
    const [before] = initialTransition(machine);
    expect(before.value).toBe('ready');
    const [after] = transition(machine, before, { type: 'adjust' });
    expect(after.value).toBe('ready');
    expect(after.context.balance).toBe(90);

    const actor = createActor(machine).start();
    actor.send({ type: 'adjust' });
    expect(actor.getSnapshot().context).toEqual(after.context);
    actor.stop();
  });

  it('uses the raised event and discards effects queued by earlier microsteps', () => {
    const effect = vi.fn();
    const machine = createMachine({
      schemas: {
        events: { start: types<void>() },
        internalEvents: { debit: types<{ amount: number }>() }
      },
      context: { balance: 100 },
      on: {
        start: (_, enq) => {
          enq(effect);
          enq.raise({ type: 'debit', amount: 20 });
          return { context: { balance: 90 } };
        },
        debit: ({ context }) => ({
          context: { balance: context.balance - 1 },
          ensures: {
            debitsExactAmount: ({ before, after, event }) =>
              after.context.balance === before.context.balance - event.amount
          }
        })
      }
    });
    const [before] = initialTransition(machine);
    const failure = expect.objectContaining({
      assertion: 'debitsExactAmount',
      eventType: 'debit'
    });
    expect(() => transition(machine, before, { type: 'start' })).toThrow(
      failure
    );

    const actor = createActor(machine);
    const onError = vi.fn();
    actor.subscribe({ error: onError });
    actor.start();
    actor.send({ type: 'start' });
    expect(onError).toHaveBeenCalledWith(failure);
    expect(actor.getSnapshot().context.balance).toBe(100);
    expect(effect).not.toHaveBeenCalled();
  });

  it('checks initialization, a fast transition, and restored snapshots', () => {
    const initEffect = vi.fn();
    const invalid = createMachine({
      context: { balance: -1 },
      entry: (_, enq) => enq(initEffect),
      invariants: {
        nonNegativeBalance: ({ snapshot }) => snapshot.context.balance >= 0
      }
    });
    expect(() => initialTransition(invalid)).toThrow(ContractViolationError);
    expect(createActor(invalid).getSnapshot()).toMatchObject({
      status: 'error'
    });

    const machine = createMachine({
      id: 'balance',
      context: { balance: 1 },
      invariants: {
        nonNegativeBalance: ({ snapshot }) => snapshot.context.balance >= 0
      },
      initial: 'ready',
      states: {
        ready: { on: { invalid: { context: { balance: -1 } } } }
      }
    });
    const [before] = initialTransition(machine);
    expect(() => transition(machine, before, { type: 'invalid' })).toThrow(
      expect.objectContaining({
        kind: 'invariant',
        assertion: 'nonNegativeBalance',
        eventType: 'invalid'
      })
    );

    const saved = createActor(machine).getPersistedSnapshot();
    expect(restoreActor(machine, saved).getSnapshot().context.balance).toBe(1);
    const previousMachine = createMachine({
      id: 'balance',
      context: { balance: -1 },
      initial: 'ready',
      states: { ready: {} }
    });
    const invalidSaved = createActor(previousMachine).getPersistedSnapshot();
    const restored = restoreActor(machine, invalidSaved).getSnapshot();
    expect(restored).toMatchObject({
      status: 'error',
      error: expect.objectContaining({
        kind: 'invariant',
        assertion: 'nonNegativeBalance'
      })
    });
  });

  it('reports that JSON definitions omit invariant callbacks', () => {
    const machine = createMachine({
      invariants: { alwaysValid: () => true }
    });
    expect(machineToJSON(machine)).not.toHaveProperty('invariants');
    expect(getMachineSerializationDiagnostics(machine)).toContainEqual(
      expect.objectContaining({ code: 'omitted-value', path: '/invariants' })
    );
  });
});
