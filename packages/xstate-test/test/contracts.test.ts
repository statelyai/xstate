import { ContractViolationError, createMachine, types } from 'xstate';
import { TestContractViolationError, testPaths } from '../src/index.ts';
import { testPaths as testPathsWithoutGenerators } from '../src/paths.ts';

it('reports the wrong debit and keeps exploring the audit-only withdrawal', async () => {
  const debitsExactAmount = vi.fn(
    (before: number, after: number, amount: number) => after === before - amount
  );
  const queuedEffect = vi.fn();
  const account = createMachine({
    id: 'account',
    type: 'parallel',
    schemas: {
      context: types<{ balance: number; attempts: number }>(),
      events: {
        withdraw: types<{ amount: number }>(),
        auditFailed: types<{}>()
      },
      rejections: { insufficientFunds: types<void>() }
    },
    context: { balance: 100, attempts: 0 },
    invariants: {
      nonNegativeBalance: ({ snapshot }) => snapshot.context.balance >= 0,
      auditHealthy: ({ snapshot }) => snapshot.context.attempts >= 0
    },
    states: {
      ledger: {
        on: {
          withdraw: ({ context, event, reject }, enq) => {
            if (event.amount > context.balance) {
              return reject([{ type: 'insufficientFunds' }]);
            }
            enq(queuedEffect);
            return {
              context: { balance: context.balance - event.amount - 1 },
              ensures: {
                debitsExactAmount: ({ before, after, event }) =>
                  debitsExactAmount(
                    before.context.balance,
                    after.context.balance,
                    event.amount
                  )
              }
            };
          }
        }
      },
      audit: {
        on: {
          withdraw: ({ context }, enq) => {
            enq(queuedEffect);
            return { context: { attempts: context.attempts + 1 } };
          },
          auditFailed: () => ({ context: { attempts: -1 } })
        }
      }
    }
  });

  await expect(
    testPaths(account, {
      cases: {
        withdraw: ({ context }) =>
          context.attempts === 0 ? [{ amount: 30 }, { amount: 110 }] : [],
        auditFailed: ({ context }) => (context.attempts === 1 ? [{}] : [])
      }
    })
  ).rejects.toMatchObject({
    name: 'TestContractViolationError',
    message: expect.stringContaining('withdraw {"amount":30}'),
    violations: [
      {
        error: {
          kind: 'ensures',
          assertion: 'debitsExactAmount',
          sourceId: 'account.ledger',
          eventType: 'withdraw'
        },
        events: [{ type: 'withdraw', amount: 30 }]
      },
      {
        error: { kind: 'invariant', assertion: 'auditHealthy' },
        events: [{ type: 'withdraw', amount: 110 }, { type: 'auditFailed' }]
      }
    ]
  });
  expect(debitsExactAmount).toHaveBeenCalledExactlyOnceWith(100, 69, 30);
  expect(queuedEffect).not.toHaveBeenCalled();
});

it('reports an initialization invariant with an empty trace', async () => {
  const machine = createMachine({
    invariants: { ready: () => false }
  });
  const result = testPathsWithoutGenerators(machine, {
    pathGenerator: 'edges'
  });

  await expect(result).rejects.toBeInstanceOf(TestContractViolationError);
  await expect(result).rejects.toMatchObject({
    violations: [
      { error: { kind: 'invariant', assertion: 'ready' }, events: [] }
    ]
  });
  await expect(testPathsWithoutGenerators(machine)).rejects.toBeInstanceOf(
    ContractViolationError
  );
});

it('records the external trace and identifies the failing raised event', async () => {
  const machine = createMachine({
    schemas: {
      events: { withdraw: types<{}>() },
      internalEvents: { debit: types<{}>() }
    },
    on: {
      withdraw: (_, enq) => {
        enq.raise({ type: 'debit' });
      },
      debit: () => ({ ensures: { debitsExactAmount: () => false } })
    }
  });

  await expect(
    testPaths(machine, { pathGenerator: 'edges' })
  ).rejects.toMatchObject({
    violations: [
      {
        error: { assertion: 'debitsExactAmount', eventType: 'debit' },
        events: [{ type: 'withdraw' }]
      }
    ]
  });
});

it('propagates unrelated traversal errors', async () => {
  const error = new Error('transition failed');
  const machine = createMachine({
    on: {
      next: () => {
        throw error;
      }
    }
  });

  await expect(testPaths(machine, { pathGenerator: 'edges' })).rejects.toBe(
    error
  );
});

it('preserves collected contract violations when edge traversal reaches its limit', async () => {
  const machine = createMachine({
    schemas: { events: { bad: types<{}>(), good: types<{}>() } },
    context: { count: 0 },
    on: {
      bad: () => ({ ensures: { staysValid: () => false } }),
      good: () => ({ context: { count: 1 } })
    }
  });

  const truncated = testPaths(machine, {
    cases: { bad: [{}], good: [{}] },
    limit: 2
  });
  await expect(truncated).rejects.toBeInstanceOf(TestContractViolationError);
  await expect(truncated).rejects.toMatchObject({
    message: expect.stringMatching(/staysValid[\s\S]+Path generation exceeded/),
    cause: expect.objectContaining({
      message: expect.stringContaining('Path generation exceeded')
    }),
    violations: [
      { error: { assertion: 'staysValid' }, events: [{ type: 'bad' }] }
    ]
  });

  const limitOnly = testPaths(machine, {
    cases: { bad: [], good: [{}] },
    limit: 1
  });
  await expect(limitOnly).rejects.toThrow('Path generation exceeded');
  await expect(limitOnly).rejects.not.toBeInstanceOf(
    TestContractViolationError
  );
});
