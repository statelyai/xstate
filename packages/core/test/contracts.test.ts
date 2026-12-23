import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  ContractViolationError,
  createActor,
  createCallbackLogic,
  createMachine,
  createSystem,
  getMachineSerializationDiagnostics,
  initialSystemTransition,
  initialTransition,
  machineFromJSON,
  machineToJSON,
  setup,
  SimulatedClock,
  systemTransition,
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
  it.each(['stop', 'spawn', 'replace', 'restart'] as const)(
    'keeps a candidate child %s private until contracts pass',
    (operation) => {
      const start = vi.fn();
      const worker = createCallbackLogic(start);
      const duringCheck = vi.fn();
      const checkRegistry = vi.fn();
      const inspected = vi.fn();
      const invoke = { id: 'worker', src: worker, registryKey: 'worker' };
      const machine = createMachine({
        schemas: {
          events: {
            update: types<{ failure: 'ensures' | 'invariant' | undefined }>()
          }
        },
        context: { valid: true },
        ...((operation === 'stop' || operation === 'restart') && { invoke }),
        invariants: {
          valid: ({ snapshot }) => {
            if (!snapshot.context.valid) {
              checkRegistry();
            }
            return snapshot.context.valid;
          }
        },
        initial: 'active',
        states: {
          active: {
            ...(operation === 'replace' && { invoke }),
            on: {
              update: ({ children, event }, enq) => {
                if (operation === 'stop' || operation === 'restart') {
                  enq.stop(children.worker);
                }
                if (operation === 'spawn' || operation === 'restart') {
                  enq.spawn(worker, { id: 'worker', registryKey: 'worker' });
                }
                return {
                  ...(operation === 'replace' && {
                    target: 'active',
                    reenter: true
                  }),
                  context: { valid: event.failure !== 'invariant' },
                  ensures: {
                    checked: () => {
                      checkRegistry();
                      return event.failure !== 'ensures';
                    }
                  }
                };
              }
            }
          }
        }
      });

      for (const failure of ['ensures', 'invariant', undefined] as const) {
        const error = vi.fn();
        const system = createSystem({ registry: { worker } });
        const actor = system.createActor(machine, {
          inspect: (event) => {
            if (event.type === '@xstate.actor' && event.id === 'worker') {
              inspected(system.get('worker'));
            }
          }
        });
        actor.subscribe({ error });
        actor.start();
        const original = actor.system.get('worker');
        inspected.mockClear();
        checkRegistry.mockImplementation(() =>
          duringCheck(actor.system.get('worker'))
        );
        actor.send({ type: 'update', failure });
        expect(duringCheck.mock.calls).toEqual(
          failure === 'invariant' ? [[original], [original]] : [[original]]
        );
        duringCheck.mockClear();

        expect(inspected.mock.calls).toEqual(
          operation === 'stop' ? [] : [[original]]
        );

        if (!failure) {
          expect(error).not.toHaveBeenCalled();
          const current = actor.system.get('worker');
          if (operation === 'stop') {
            expect(current).toBeUndefined();
          } else {
            expect(current).toBe(actor.getSnapshot().children.worker);
            expect(current).toBeDefined();
            expect(current).not.toBe(original);
          }
          actor.stop();
        } else {
          expect(error).toHaveBeenCalledWith(
            expect.objectContaining({
              kind: failure,
              assertion: failure === 'invariant' ? 'valid' : 'checked'
            })
          );
          expect(actor.getSnapshot().context.valid).toBe(true);
          expect(start).toHaveBeenCalledTimes(operation === 'spawn' ? 0 : 1);
          expect(actor.system.get('worker')).toBeUndefined();
        }
        start.mockClear();
      }
    }
  );

  it('keeps failed initialization private and lets another actor take its registry key', () => {
    const start = vi.fn();
    const registryAtCheck = vi.fn();
    const worker = createCallbackLogic(start);
    const machine = createMachine({
      schemas: { input: types<{ valid: boolean }>() },
      invoke: { id: 'worker', src: worker, registryKey: 'worker' },
      context: ({ input }) => ({ valid: input.valid }),
      invariants: {
        valid: ({ snapshot }) => {
          registryAtCheck(system.getAll());
          return snapshot.context.valid;
        }
      }
    });
    const system = createSystem({ registry: { owner: machine, worker } });

    const failed = system.createActor(machine, {
      registryKey: 'owner',
      input: { valid: false }
    });
    expect(registryAtCheck).toHaveBeenCalledExactlyOnceWith({});
    expect(system.getAll()).toEqual({});
    const replacement = system.createActor(machine, {
      registryKey: 'owner',
      input: { valid: true }
    });
    const error = vi.fn();
    failed.subscribe({ error });
    failed.start();
    expect(error).toHaveBeenCalledExactlyOnceWith(
      expect.any(ContractViolationError)
    );
    expect(system.get('owner')).toBe(replacement);
    expect(start).not.toHaveBeenCalled();
    replacement.start().stop();
  });

  it.each(['conflict', 'parallel'] as const)(
    'checks only transitions taken in a %s microstep',
    (selection) => {
      const first = vi.fn(() => true);
      const second = vi.fn(() => true);
      const machine = createMachine({
        context: { a: 0, b: 0 },
        initial: 'working',
        states: {
          outside: { id: 'outside' },
          working: {
            type: 'parallel',
            states: {
              a: {
                initial: 'idle',
                states: {
                  idle: {
                    on: {
                      go: () => ({
                        target: selection === 'conflict' ? '#outside' : 'done',
                        context: { a: 1 },
                        ensures: { first }
                      })
                    }
                  },
                  done: {}
                }
              },
              b: {
                initial: 'idle',
                states: {
                  idle: {
                    on: {
                      go: () => ({
                        target: 'done',
                        context: { b: 1 },
                        ensures: { second }
                      })
                    }
                  },
                  done: {}
                }
              }
            }
          }
        }
      });

      const event = { type: 'go' } as const;
      const [before] = initialTransition(machine);
      const [after] = transition(machine, before, event);
      expect(first).toHaveBeenCalledExactlyOnceWith({ before, after, event });

      if (selection === 'conflict') {
        expect(after.value).toBe('outside');
        expect(after.context).toEqual({ a: 1, b: 0 });
        expect(second).not.toHaveBeenCalled();
      } else {
        expect(after.context).toEqual({ a: 1, b: 1 });
        expect(second).toHaveBeenCalledExactlyOnceWith({
          before,
          after,
          event
        });
      }
    }
  );

  it('detects an unrelated change alongside a correct immutable debit', () => {
    const machine = createMachine({
      context: { ledger: { balance: 100 }, audit: { count: 1 } },
      on: {
        withdraw: () => ({
          context: { ledger: { balance: 80 }, audit: { count: 0 } },
          ensures: {
            debitIsCorrect: ({ before, after }) =>
              after.context.ledger.balance ===
              before.context.ledger.balance - 20,
            preservesAudit: ({ before, after }) =>
              after.context.audit.count === before.context.audit.count
          }
        })
      }
    });
    const [before] = initialTransition(machine);
    expect(() => transition(machine, before, { type: 'withdraw' })).toThrow(
      expect.objectContaining({ assertion: 'preservesAudit' })
    );
    expect(before.context).toEqual({
      ledger: { balance: 100 },
      audit: { count: 1 }
    });
  });

  it.each(['handler', 'predicate', 'effect'] as const)(
    'preserves the error and commit boundary when the %s throws',
    (phase) => {
      const cause = new Error(phase);
      const check = vi.fn(() => {
        if (phase === 'predicate') {
          throw cause;
        }
        return true;
      });
      const effect = vi.fn(() => {
        if (phase === 'effect') {
          throw cause;
        }
      });
      const machine = createMachine({
        context: { count: 0 },
        on: {
          increment: (_, enq) => {
            enq(effect);
            if (phase === 'handler') {
              throw cause;
            }
            return { context: { count: 1 }, ensures: { check } };
          }
        }
      });
      const actor = createActor(machine);
      const error = vi.fn();
      actor.subscribe({ error });
      actor.start();
      actor.send({ type: 'increment' });

      if (phase === 'predicate') {
        expect(error).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            kind: 'ensures',
            assertion: 'check',
            cause
          })
        );
      } else {
        expect(error).toHaveBeenCalledExactlyOnceWith(cause);
      }
      expect(check).toHaveBeenCalledTimes(phase === 'handler' ? 0 : 1);
      expect(effect).toHaveBeenCalledTimes(phase === 'effect' ? 1 : 0);
      expect(actor.getSnapshot().context.count).toBe(
        phase === 'effect' ? 1 : 0
      );
    }
  );

  it('validates migrated context before restored children or timers start', () => {
    const start = vi.fn();
    const clock = new SimulatedClock();
    const schedule = vi.spyOn(clock, 'setTimeout');
    const worker = createCallbackLogic(start);
    const previous = createMachine({
      id: 'migrating',
      version: '1',
      actors: { worker },
      context: { balance: -1 },
      invoke: { id: 'worker', src: 'worker', registryKey: 'worker' },
      after: { 100: () => ({}) }
    });
    const actor = createActor(previous).start();
    const persisted = actor.getPersistedSnapshot();
    actor.stop();
    start.mockClear();

    for (const balance of [-2, 1]) {
      const system = createSystem({ registry: { worker } });
      const registryAtCheck = vi.fn();
      const current = createMachine({
        id: 'migrating',
        version: '2',
        actors: { worker },
        context: { balance: 0 },
        invoke: { id: 'worker', src: 'worker', registryKey: 'worker' },
        after: { 100: () => ({}) },
        migrate: () => ({ ...persisted, context: { balance } }),
        invariants: {
          nonNegativeBalance: ({ snapshot }) => {
            registryAtCheck(system.get('worker'));
            return snapshot.context.balance >= 0;
          }
        }
      });
      const restored = restoreActor(current, persisted, { clock, system });
      expect(registryAtCheck).toHaveBeenCalledExactlyOnceWith(undefined);
      const error = vi.fn();
      restored.subscribe({ error });
      restored.start();

      if (balance < 0) {
        expect(error).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            kind: 'invariant',
            assertion: 'nonNegativeBalance'
          })
        );
        expect(restored.system.get('worker')).toBeUndefined();
        expect(start).not.toHaveBeenCalled();
        expect(schedule).not.toHaveBeenCalled();
      } else {
        expect(error).not.toHaveBeenCalled();
        expect(restored.getSnapshot().context.balance).toBe(balance);
        expect(restored.system.get('worker')).toBeDefined();
        expect(start).toHaveBeenCalledOnce();
        expect(schedule).toHaveBeenCalledOnce();
        restored.stop();
      }
    }
  });

  it('validates the final snapshot before completion effects', () => {
    const effect = vi.fn();
    const checkedDone = vi.fn();
    const machine = createMachine({
      context: { valid: true },
      invariants: {
        valid: ({ snapshot }) => {
          if (snapshot.status === 'done') {
            checkedDone();
          }
          return snapshot.context.valid;
        }
      },
      initial: 'active',
      states: {
        active: {
          on: { finish: () => ({ target: 'done', context: { valid: false } }) }
        },
        done: {
          type: 'final',
          entry: (_, enq) => enq(effect)
        }
      }
    });
    const [before] = initialTransition(machine);
    const failure = expect.objectContaining({
      kind: 'invariant',
      assertion: 'valid',
      eventType: 'finish'
    });
    expect(() => transition(machine, before, { type: 'finish' })).toThrow(
      failure
    );

    const actor = createActor(machine);
    const error = vi.fn();
    const complete = vi.fn();
    actor.subscribe({ error, complete });
    actor.start();
    actor.send({ type: 'finish' });
    expect(checkedDone).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledExactlyOnceWith(failure);
    expect(actor.getSnapshot()).toMatchObject({
      status: 'error',
      value: 'active',
      context: { valid: true }
    });
    expect(effect).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it('shows the committed key to predicates across live and pure replacement', () => {
    const worker = createMachine({});
    const machine = createMachine({
      id: 'root',
      initial: 'active',
      states: {
        active: {
          invoke: { id: 'worker', src: worker, registryKey: 'worker' },
          on: {
            replace: ({ system }) => {
              const previous = system.get('worker');
              return {
                target: 'active',
                reenter: true,
                ensures: {
                  keepsCommittedWorker: () =>
                    !!previous &&
                    system.get('worker') === previous &&
                    system.getAll().worker === previous
                }
              };
            }
          }
        }
      }
    });
    const event = { type: 'replace' };
    const [before] = initialTransition(machine);
    const [after] = transition(machine, before, event);
    expect(after.children.worker).not.toBe(before.children.worker);

    const actor = createActor(machine).start();
    const original = actor.system.get('worker');
    actor.send(event);
    expect(actor.getSnapshot().status).toBe('active');
    expect(actor.system.get('worker')).not.toBe(original);
    actor.stop();

    const logic = { root: machine };
    const [initial] = initialSystemTransition(logic);
    const [next] = systemTransition(logic, initial, 'root', event);
    expect(next.registry.worker).toBeDefined();
    expect(next.registry.worker).not.toEqual(initial.registry.worker);
  });

  it('discards every candidate when an inspector claims a staged key', () => {
    const start = vi.fn();
    const worker = createCallbackLogic(start);
    const system = createSystem({
      registry: { first: worker, second: worker }
    });
    const candidates = vi.fn();
    let fallback: ReturnType<typeof system.createActor> | undefined;
    const machine = createMachine({
      initial: 'idle',
      states: {
        idle: { on: { enter: { target: 'working' } } },
        working: {
          invoke: [
            { id: 'first', src: worker, registryKey: 'first' },
            { id: 'second', src: worker, registryKey: 'second' }
          ]
        }
      }
    });
    const actor = system.createActor(machine, {
      inspect: (event) => {
        if (
          event.type !== '@xstate.actor' ||
          (event.id !== 'first' && event.id !== 'second')
        ) {
          return;
        }
        candidates(event.actorRef);
        if (event.id === 'second') {
          fallback = system.createActor(worker, {
            id: 'fallback',
            registryKey: 'second'
          });
        }
      }
    });
    const error = vi.fn();
    actor.subscribe({ error });
    actor.start();
    actor.send({ type: 'enter' });
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('second') })
    );
    expect(system.get('first')).toBeUndefined();
    expect(fallback).toBeDefined();
    expect(system.get('second')).toBe(fallback);
    expect(candidates).toHaveBeenCalledTimes(2);
    for (const [candidate] of candidates.mock.calls) {
      expect(() => candidate.start()).toThrow(/was stopped/);
    }
    expect(start).not.toHaveBeenCalled();
    fallback?.stop();
  });

  it('reports the contract failure raised by an error recovery transition', () => {
    const machine = createMachine({
      context: { balance: 1 },
      invariants: {
        nonNegative: ({ snapshot }) => snapshot.context.balance >= 0
      },
      on: {
        crash: () => {
          throw new Error('offline');
        }
      },
      onError: () => ({ context: { balance: -1 } })
    });
    const actor = createActor(machine);
    const error = vi.fn();
    actor.subscribe({ error });
    actor.start();
    actor.send({ type: 'crash' });
    expect(error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ kind: 'invariant', assertion: 'nonNegative' })
    );
    expect(actor.getSnapshot().context.balance).toBe(1);
  });

  it('stops an actor whose invariant requires an active machine', () => {
    const cleanup = vi.fn();
    const machine = createMachine({
      invariants: { active: ({ snapshot }) => snapshot.status === 'active' },
      invoke: { src: createCallbackLogic(() => cleanup) }
    });
    const actor = createActor(machine).start();
    actor.stop();
    expect(actor.getSnapshot().status).toBe('stopped');
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it('discards children allocated by a context factory that fails its invariant', () => {
    const start = vi.fn();
    const worker = createCallbackLogic(start);
    const capture = vi.fn();
    const actor = createActor(
      createMachine({
        context: ({ spawn }) => {
          capture(spawn(worker, { registryKey: 'worker' }));
          return {};
        },
        invariants: { invalid: () => false }
      })
    );
    expect(actor.getSnapshot()).toMatchObject({ status: 'error' });
    expect(actor.system.get('worker')).toBeUndefined();
    const [[child]] = capture.mock.calls;
    expect(() => child.start()).toThrow(/was stopped/);
    expect(start).not.toHaveBeenCalled();
  });

  it('rejects restoration when a persisted child newly violates its invariant', () => {
    const worker = (checked: boolean) =>
      createMachine({
        id: 'worker',
        schemas: { context: types<{ balance: number }>() },
        context: { balance: -1 },
        invariants: {
          nonNegative: ({ snapshot }) =>
            !checked || snapshot.context.balance >= 0
        }
      });
    const parent = (checked: boolean) =>
      createMachine({
        id: 'parent',
        actors: { worker: worker(checked) },
        invoke: { id: 'worker', src: 'worker', registryKey: 'worker' }
      });
    const previous = createActor(parent(false)).start();
    const saved = previous.getPersistedSnapshot();
    previous.stop();

    const restored = restoreActor(parent(true), saved);
    const error = vi.fn();
    restored.subscribe({ error });
    restored.start();
    expect(error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ machineId: 'worker', assertion: 'nonNegative' })
    );
    expect(restored.system.get('worker')).toBeUndefined();
  });

  it('preserves a restore contract failure while discarding remote descendants', () => {
    const remote = createMachine({});
    const local = createMachine({
      actors: { remote },
      invoke: { id: 'remote', src: 'remote', registryKey: 'remote' }
    });
    const parent = (checked: boolean) => {
      const child = createMachine({
        id: 'worker',
        invoke: { id: 'local', src: local, registryKey: 'local' },
        invariants: { valid: () => !checked }
      });
      return createMachine({
        id: 'parent',
        invoke: { id: 'worker', src: child, registryKey: 'worker' }
      });
    };
    const previous = createActor(parent(false)).start();
    const saved = JSON.parse(JSON.stringify(previous.getPersistedSnapshot()));
    const localSnapshot =
      saved.children.worker.snapshot.children.local.snapshot;
    localSnapshot.children.remote = {
      remote: true,
      address: 'parent/worker/local/remote',
      src: 'remote',
      registryKey: 'remote'
    };
    previous.stop();

    const actor = restoreActor(parent(true), saved);
    const error = vi.fn();
    actor.subscribe({ error });
    actor.start();
    expect(error).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        name: 'ContractViolationError',
        machineId: 'worker',
        assertion: 'valid'
      })
    );
    expect(actor.system.getAll()).toEqual({});
  });

  it('rejects invariant declarations in imported JSON definitions', () => {
    const definition = {
      initial: 'ready',
      states: { ready: {} },
      invariants: { valid: false }
    };
    expect(() => machineFromJSON(definition)).toThrow(
      /Unknown key "invariants"/
    );
  });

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
    // The audit action, then the refused region's `xstate.rejection` effect.
    expect(effects.map((effect) => effect.type)).toEqual([
      effects[0]!.type,
      'xstate.rejection'
    ]);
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
    const predicateEvent = vi.fn();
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
            debitsExactAmount: ({ before, after, event }) => {
              predicateEvent(event);
              return (
                after.context.balance === before.context.balance - event.amount
              );
            }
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
    expect(predicateEvent.mock.calls).toEqual([
      [{ type: 'debit', amount: 20 }],
      [{ type: 'debit', amount: 20 }]
    ]);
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
