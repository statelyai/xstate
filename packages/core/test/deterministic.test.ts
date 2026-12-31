import {
  createActor,
  transition,
  createMachine,
  initialTransition,
  createCallbackLogic
} from '../src/index.ts';

describe('deterministic machine', () => {
  const lightMachine = createMachine({
    initial: 'green',
    states: {
      green: {
        on: {
          TIMER: { target: 'yellow' },
          POWER_OUTAGE: { target: 'red' }
        }
      },
      yellow: {
        on: {
          TIMER: { target: 'red' },
          POWER_OUTAGE: { target: 'red' }
        }
      },
      red: {
        on: {
          TIMER: { target: 'green' },
          POWER_OUTAGE: { target: 'red' }
        },
        initial: 'walk',
        states: {
          walk: {
            on: {
              PED_COUNTDOWN: { target: 'wait' },
              TIMER: undefined // forbidden event
            }
          },
          wait: {
            on: {
              PED_COUNTDOWN: { target: 'stop' },
              TIMER: undefined // forbidden event
            }
          },
          stop: {}
        }
      }
    }
  });

  const testMachine = createMachine({
    initial: 'a',
    states: {
      a: {
        on: {
          T: { target: 'b.b1' },
          F: { target: 'c' }
        }
      },
      b: {
        initial: 'b1',
        states: {
          b1: {}
        }
      },
      c: {}
    }
  });

  describe('machine transitions', () => {
    it('should properly transition states based on event-like object', () => {
      expect(
        transition(
          lightMachine,
          lightMachine.resolveState({ value: 'green' }),
          {
            type: 'TIMER'
          }
        )[0].value
      ).toEqual('yellow');
    });

    it('should not transition states for illegal transitions', () => {
      const machine = createMachine({
        initial: 'a',
        states: {
          a: {
            on: { NEXT: { target: 'b' } }
          },
          b: {}
        }
      });

      const actor = createActor(machine).start();

      const previousSnapshot = actor.getSnapshot();

      actor.send({
        type: 'FAKE'
      });

      expect(actor.getSnapshot().value).toBe('a');
      expect(actor.getSnapshot()).toBe(previousSnapshot);
    });

    it('should throw an error if not given an event', () => {
      expect(() =>
        transition(
          lightMachine,
          testMachine.resolveState({ value: 'red' }) as any,
          undefined as any
        )
      ).toThrow();
    });

    it('should transition to nested states as target', () => {
      expect(
        transition(testMachine, testMachine.resolveState({ value: 'a' }), {
          type: 'T'
        })[0].value
      ).toEqual({
        b: 'b1'
      });
    });

    it('should throw an error for transitions from invalid states', () => {
      expect(() =>
        transition(testMachine, testMachine.resolveState({ value: 'fake' }), {
          type: 'T'
        })
      ).toThrow();
    });

    it('should throw an error when resolving an inherited property name as a state', () => {
      expect(() => testMachine.resolveState({ value: 'toString' })).toThrow(
        "State 'toString' does not exist"
      );
      expect(() =>
        testMachine.resolveState({ value: { a: 'constructor' } as any })
      ).toThrow("State 'constructor' does not exist");
    });

    it('should throw an error for transitions from invalid substates', () => {
      expect(() =>
        transition(testMachine, testMachine.resolveState({ value: 'a.fake' }), {
          type: 'T'
        })
      ).toThrow();
    });

    it('should use the machine.initialState when an undefined state is given', () => {
      const [init] = initialTransition(lightMachine, undefined);
      expect(
        transition(lightMachine, init, { type: 'TIMER' })[0].value
      ).toEqual('yellow');
    });

    it('should use the machine.initialState when an undefined state is given (unhandled event)', () => {
      const [init] = initialTransition(lightMachine, undefined);
      expect(
        transition(lightMachine, init, { type: 'TIMER' })[0].value
      ).toEqual('yellow');
    });
  });

  describe('machine transition with nested states', () => {
    it('should properly transition a nested state', () => {
      expect(
        transition(
          lightMachine,
          lightMachine.resolveState({ value: { red: 'walk' } }),
          { type: 'PED_COUNTDOWN' }
        )[0].value
      ).toEqual({ red: 'wait' });
    });

    it('should transition from initial nested states', () => {
      expect(
        transition(lightMachine, lightMachine.resolveState({ value: 'red' }), {
          type: 'PED_COUNTDOWN'
        })[0].value
      ).toEqual({
        red: 'wait'
      });
    });

    it('should transition from deep initial nested states', () => {
      expect(
        transition(lightMachine, lightMachine.resolveState({ value: 'red' }), {
          type: 'PED_COUNTDOWN'
        })[0].value
      ).toEqual({
        red: 'wait'
      });
    });

    it('should bubble up events that nested states cannot handle', () => {
      expect(
        transition(
          lightMachine,
          lightMachine.resolveState({ value: { red: 'stop' } }),
          { type: 'TIMER' }
        )[0].value
      ).toEqual('green');
    });

    it('should not transition from illegal events', () => {
      const machine = createMachine({
        initial: 'a',
        states: {
          a: {
            initial: 'b',
            states: {
              b: {
                on: { NEXT: { target: 'c' } }
              },
              c: {}
            }
          }
        }
      });

      const actor = createActor(machine).start();

      const previousSnapshot = actor.getSnapshot();

      actor.send({
        type: 'FAKE'
      });

      expect(actor.getSnapshot().value).toEqual({ a: 'b' });
      expect(actor.getSnapshot()).toBe(previousSnapshot);
    });

    it('should transition to the deepest initial state', () => {
      expect(
        transition(
          lightMachine,
          lightMachine.resolveState({ value: 'yellow' }),
          {
            type: 'TIMER'
          }
        )[0].value
      ).toEqual({
        red: 'walk'
      });
    });

    it('should return the same state if no transition occurs', () => {
      const [init] = initialTransition(lightMachine, undefined);
      const [initialState] = transition(lightMachine, init, {
        type: 'NOTHING'
      });
      const [nextState] = transition(lightMachine, initialState, {
        type: 'NOTHING'
      });

      expect(initialState.value).toEqual(nextState.value);
      expect(nextState).toBe(initialState);
    });
  });

  describe('state key names', () => {
    const activity = createCallbackLogic(() => () => {});
    const machine = createMachine(
      {
        initial: 'test',
        states: {
          test: {
            invoke: { src: activity },
            entry: () => {},
            on: {
              NEXT: { target: 'test' }
            },
            exit: () => {}
          }
        }
      }
      // {
      //   actors: {
      //     activity: createCallbackLogic(() => () => {})
      //   }
      // }
    );

    it('should work with substate nodes that have the same key', () => {
      const [init] = initialTransition(machine, undefined);
      expect(transition(machine, init, { type: 'NEXT' })[0].value).toEqual(
        'test'
      );
    });
  });

  describe('forbidden events', () => {
    it('undefined transitions should forbid events', () => {
      const [walkState] = transition(
        lightMachine,
        lightMachine.resolveState({ value: { red: 'walk' } }),
        { type: 'TIMER' }
      );

      expect(walkState.value).toEqual({ red: 'walk' });
    });
  });
});
