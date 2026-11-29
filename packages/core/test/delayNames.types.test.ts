import { createMachine, setup } from '../src/index.ts';

describe('delay names in `after`', () => {
  it('rejects undeclared delay names when delays are declared', () => {
    if (false) {
      setup({ delays: { short: 100 } }).createMachine({
        initial: 'a',
        states: {
          a: {
            after: {
              // @ts-expect-error - `unknownDelay` is not a declared delay
              unknownDelay: { target: 'b' }
            }
          },
          b: {}
        }
      });

      createMachine({
        delays: { short: 100 },
        initial: 'a',
        states: {
          a: {
            after: {
              // @ts-expect-error - `unknownDelay` is not a declared delay
              unknownDelay: { target: 'b' }
            }
          },
          b: {}
        }
      });
    }

    expect(true).toBe(true);
  });

  it('accepts declared names, numbers and duration strings', () => {
    setup({ delays: { short: 100 } }).createMachine({
      initial: 'a',
      states: {
        a: {
          after: {
            short: { target: 'b' },
            1000: { target: 'b' },
            '250ms': { target: 'b' },
            '1.5s': { target: 'b' },
            '60m': { target: 'b' },
            '0.5h': { target: 'b' },
            '1h10m10s': { target: 'b' },
            '1h05m': { target: 'b' },
            '1h5m': { target: 'b' },
            '0.0005h': { target: 'b' },
            '00.00005h': { target: 'b' },
            '1m0.5s': { target: 'b' },
            '2s0.5ms': { target: 'b' },
            PT1M30S: { target: 'b' }
          }
        },
        b: {}
      }
    });

    createMachine({
      delays: { short: 100 },
      initial: 'a',
      states: {
        a: { after: { short: { target: 'b' }, '5s': { target: 'b' } } },
        b: {}
      }
    });

    setup({ delays: { short: 100 } })
      .extend({ delays: { long: 500 } })
      .createMachine({
        initial: 'a',
        states: {
          a: { after: { short: { target: 'b' }, long: { target: 'b' } } },
          b: {}
        }
      });

    expect(true).toBe(true);
  });

  it('stays permissive without declared delays', () => {
    setup({}).createMachine({
      initial: 'a',
      states: { a: { after: { anything: { target: 'b' } } }, b: {} }
    });
    createMachine({
      initial: 'a',
      states: { a: { after: { anything: { target: 'b' } } }, b: {} }
    });

    expect(true).toBe(true);
  });

  it('rejects malformed duration strings', () => {
    if (false) {
      setup({ delays: { short: 100 } }).createMachine({
        initial: 'a',
        states: {
          a: {
            after: {
              // @ts-expect-error - not an ISO 8601 duration
              Pfoo: { target: 'b' }
            }
          },
          b: {}
        }
      });

      setup({ delays: { short: 100 } }).createMachine({
        initial: 'a',
        states: {
          a: {
            after: {
              // @ts-expect-error - only the final segment may be fractional
              '1.5m1s': { target: 'b' }
            }
          },
          b: {}
        }
      });

      setup({ delays: { short: 100 } }).createMachine({
        initial: 'a',
        states: {
          a: {
            after: {
              // @ts-expect-error - exponents are not parsed
              '1e3s': { target: 'b' }
            }
          },
          b: {}
        }
      });
    }

    expect(true).toBe(true);
  });

  it('rejects signed shorthand unless it names a configured delay', () => {
    if (false) {
      setup({ delays: { short: 100 } }).createMachine({
        initial: 'a',
        states: {
          a: {
            after: {
              // @ts-expect-error - signs are not part of shorthand
              '-1h': { target: 'b' },
              // @ts-expect-error - compound components are unsigned
              '1h-5m': { target: 'b' },
              // @ts-expect-error - only decimal digits are allowed
              '1e3m': { target: 'b' },
              // @ts-expect-error - only decimal digits are allowed
              '0x1h': { target: 'b' }
            }
          },
          b: {}
        }
      });
    }

    createMachine({
      delays: { '-1h': 100 },
      initial: 'a',
      states: { a: { after: { '-1h': { target: 'b' } } }, b: {} }
    });
  });

  it('accepts the duration forms the runtime parses', () => {
    setup({ delays: { short: 100 } }).createMachine({
      initial: 'a',
      states: {
        a: {
          after: {
            '1000': { target: 'b' },
            '250MS': { target: 'b' },
            '1s': { target: 'b' },
            '1S': { target: 'b' },
            '1.05s': { target: 'b' },
            '.5s': { target: 'b' },
            PT1M30S: { target: 'b' },
            'PT0.5S': { target: 'b' },
            PT2H: { target: 'b' },
            P1D: { target: 'b' },
            P1W: { target: 'b' },
            P1DT12H: { target: 'b' },
            PT1H2M3S: { target: 'b' }
          }
        },
        b: {}
      }
    });

    expect(true).toBe(true);
  });
});
