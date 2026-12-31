import z from 'zod';
import {
  createActor,
  createCallbackLogic,
  createMachine,
  initialSystemTransition,
  initialTransition,
  StateValue,
  systemTransition,
  transition,
  types
} from '../src/index.ts';
import { restoreActor } from '../src/persist/index.ts';

import { testMultiTransition, trackEntries } from './utils.ts';

const selectNone = () => {};
const redraw = () => {};
const emptyClipboard = () => {};
const selectActivity = () => {};
const selectLink = () => {};

const composerMachine = createMachine({
  initial: 'ReadOnly',
  states: {
    ReadOnly: {
      id: 'ReadOnly',
      initial: 'StructureEdit',
      entry: (args, enq) => {
        enq(selectNone);
      },
      states: {
        StructureEdit: {
          id: 'StructureEditRO',
          type: 'parallel',
          on: {
            switchToProjectManagement: { target: 'ProjectManagement' }
          },
          states: {
            SelectionStatus: {
              initial: 'SelectedNone',
              on: {
                singleClickActivity: (_, enq) => {
                  enq(selectActivity);
                  return { target: '.SelectedActivity' };
                },
                singleClickLink: (_, enq) => {
                  enq(selectLink);
                  return { target: '.SelectedLink' };
                }
              },
              states: {
                SelectedNone: {
                  entry: (args, enq) => {
                    enq(redraw);
                  }
                },
                SelectedActivity: {
                  entry: (args, enq) => {
                    enq(redraw);
                  },
                  on: {
                    singleClickCanvas: (_, enq) => {
                      enq(selectNone);
                      return { target: 'SelectedNone' };
                    }
                  }
                },
                SelectedLink: {
                  entry: (args, enq) => {
                    enq(redraw);
                  },
                  on: {
                    singleClickCanvas: (_, enq) => {
                      enq(selectNone);
                      return { target: 'SelectedNone' };
                    }
                  }
                }
              }
            },
            ClipboardStatus: {
              initial: 'Empty',
              states: {
                Empty: {
                  entry: (args, enq) => {
                    enq(emptyClipboard);
                  },
                  on: {
                    cutInClipboardSuccess: { target: 'FilledByCut' },
                    copyInClipboardSuccess: { target: 'FilledByCopy' }
                  }
                },
                FilledByCopy: {
                  on: {
                    cutInClipboardSuccess: { target: 'FilledByCut' },
                    copyInClipboardSuccess: { target: 'FilledByCopy' },
                    pasteFromClipboardSuccess: { target: 'FilledByCopy' }
                  }
                },
                FilledByCut: {
                  on: {
                    cutInClipboardSuccess: { target: 'FilledByCut' },
                    copyInClipboardSuccess: { target: 'FilledByCopy' },
                    pasteFromClipboardSuccess: { target: 'Empty' }
                  }
                }
              }
            }
          }
        },
        ProjectManagement: {
          id: 'ProjectManagementRO',
          type: 'parallel',
          on: {
            switchToStructureEdit: { target: 'StructureEdit' }
          },
          states: {
            SelectionStatus: {
              initial: 'SelectedNone',
              on: {
                singleClickActivity: (_, enq) => {
                  enq(selectActivity);
                  return { target: '.SelectedActivity' };
                },
                singleClickLink: (_, enq) => {
                  enq(selectLink);
                  return { target: '.SelectedLink' };
                }
              },
              states: {
                SelectedNone: {
                  entry: (args, enq) => {
                    enq(redraw);
                  }
                },
                SelectedActivity: {
                  entry: (args, enq) => {
                    enq(redraw);
                  },
                  on: {
                    singleClickCanvas: { target: 'SelectedNone' }
                  }
                },
                SelectedLink: {
                  entry: (args, enq) => {
                    enq(redraw);
                  },
                  on: {
                    singleClickCanvas: (_, enq) => {
                      enq(selectNone);
                      return { target: 'SelectedNone' };
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
});

const wak1sonAenter = () => {};
const wak1sonAexit = () => {};
const wak1sonBenter = () => {};
const wak1sonBexit = () => {};
const wak1enter = () => {};
const wak1exit = () => {};

const wak2sonAenter = () => {};
const wak2sonAexit = () => {};
const wak2sonBenter = () => {};
const wak2sonBexit = () => {};
const wak2enter = () => {};
const wak2exit = () => {};

const wakMachine = createMachine({
  id: 'wakMachine',
  type: 'parallel',

  states: {
    wak1: {
      initial: 'wak1sonA',
      states: {
        wak1sonA: {
          entry: (args, enq) => {
            enq(wak1sonAenter);
          },
          exit: (args, enq) => {
            enq(wak1sonAexit);
          }
        },
        wak1sonB: {
          entry: (args, enq) => {
            enq(wak1sonBenter);
          },
          exit: (args, enq) => {
            enq(wak1sonBexit);
          }
        }
      },
      on: {
        WAK1: { target: '.wak1sonB' }
      },
      entry: (args, enq) => {
        enq(wak1enter);
      },
      exit: (args, enq) => {
        enq(wak1exit);
      }
    },
    wak2: {
      initial: 'wak2sonA',
      states: {
        wak2sonA: {
          entry: (args, enq) => {
            enq(wak2sonAenter);
          },
          exit: (args, enq) => {
            enq(wak2sonAexit);
          }
        },
        wak2sonB: {
          entry: (args, enq) => {
            enq(wak2sonBenter);
          },
          exit: (args, enq) => {
            enq(wak2sonBexit);
          }
        }
      },
      on: {
        WAK2: { target: '.wak2sonB' }
      },
      entry: (args, enq) => {
        enq(wak2enter);
      },
      exit: (args, enq) => {
        enq(wak2exit);
      }
    }
  }
});

const wordMachine = createMachine({
  id: 'word',
  type: 'parallel',
  states: {
    bold: {
      initial: 'off',
      states: {
        on: {
          on: { TOGGLE_BOLD: { target: 'off' } }
        },
        off: {
          on: { TOGGLE_BOLD: { target: 'on' } }
        }
      }
    },
    underline: {
      initial: 'off',
      states: {
        on: {
          on: { TOGGLE_UNDERLINE: { target: 'off' } }
        },
        off: {
          on: { TOGGLE_UNDERLINE: { target: 'on' } }
        }
      }
    },
    italics: {
      initial: 'off',
      states: {
        on: {
          on: { TOGGLE_ITALICS: { target: 'off' } }
        },
        off: {
          on: { TOGGLE_ITALICS: { target: 'on' } }
        }
      }
    },
    list: {
      initial: 'none',
      states: {
        none: {
          on: { BULLETS: { target: 'bullets' }, NUMBERS: { target: 'numbers' } }
        },
        bullets: {
          on: { NONE: { target: 'none' }, NUMBERS: { target: 'numbers' } }
        },
        numbers: {
          on: { BULLETS: { target: 'bullets' }, NONE: { target: 'none' } }
        }
      }
    }
  },
  on: {
    RESET: { target: '#word' } // TODO: this should be 'word' or [{ internal: false }]
  }
});

const flatParallelMachine = createMachine({
  type: 'parallel',
  states: {
    foo: {},
    bar: {},
    baz: {
      initial: 'one',
      states: {
        one: { on: { E: { target: 'two' } } },
        two: {}
      }
    }
  }
});

const raisingParallelMachine = createMachine({
  type: 'parallel',
  states: {
    OUTER1: {
      initial: 'C',
      states: {
        A: {
          // entry: [raise({ type: 'TURN_OFF' })],
          entry: (_, enq) => {
            enq.raise({ type: 'TURN_OFF' });
          },
          on: {
            EVENT_OUTER1_B: { target: 'B' },
            EVENT_OUTER1_C: { target: 'C' }
          }
        },
        B: {
          entry: (_, enq) => {
            enq.raise({ type: 'TURN_ON' });
          },
          on: {
            EVENT_OUTER1_A: { target: 'A' },
            EVENT_OUTER1_C: { target: 'C' }
          }
        },
        C: {
          entry: (_, enq) => {
            enq.raise({ type: 'CLEAR' });
          },
          on: {
            EVENT_OUTER1_A: { target: 'A' },
            EVENT_OUTER1_B: { target: 'B' }
          }
        }
      }
    },
    OUTER2: {
      type: 'parallel',
      states: {
        INNER1: {
          initial: 'ON',
          states: {
            OFF: {
              on: {
                TURN_ON: { target: 'ON' }
              }
            },
            ON: {
              on: {
                CLEAR: { target: 'OFF' }
              }
            }
          }
        },
        INNER2: {
          initial: 'OFF',
          states: {
            OFF: {
              on: {
                TURN_ON: { target: 'ON' }
              }
            },
            ON: {
              on: {
                TURN_OFF: { target: 'OFF' }
              }
            }
          }
        }
      }
    }
  }
});

const nestedParallelState = createMachine({
  type: 'parallel',
  states: {
    OUTER1: {
      initial: 'STATE_OFF',
      states: {
        STATE_OFF: {
          on: {
            EVENT_COMPLEX: { target: 'STATE_ON' },
            EVENT_SIMPLE: { target: 'STATE_ON' }
          }
        },
        STATE_ON: {
          type: 'parallel',
          states: {
            STATE_NTJ0: {
              initial: 'STATE_IDLE_0',
              states: {
                STATE_IDLE_0: {
                  on: {
                    EVENT_STATE_NTJ0_WORK: { target: 'STATE_WORKING_0' }
                  }
                },
                STATE_WORKING_0: {
                  on: {
                    EVENT_STATE_NTJ0_IDLE: { target: 'STATE_IDLE_0' }
                  }
                }
              }
            },
            STATE_NTJ1: {
              initial: 'STATE_IDLE_1',
              states: {
                STATE_IDLE_1: {
                  on: {
                    EVENT_STATE_NTJ1_WORK: { target: 'STATE_WORKING_1' }
                  }
                },
                STATE_WORKING_1: {
                  on: {
                    EVENT_STATE_NTJ1_IDLE: { target: 'STATE_IDLE_1' }
                  }
                }
              }
            }
          }
        }
      }
    },
    OUTER2: {
      initial: 'STATE_OFF',
      states: {
        STATE_OFF: {
          on: {
            EVENT_COMPLEX: { target: 'STATE_ON_COMPLEX' },
            EVENT_SIMPLE: { target: 'STATE_ON_SIMPLE' }
          }
        },
        STATE_ON_SIMPLE: {},
        STATE_ON_COMPLEX: {
          type: 'parallel',
          states: {
            STATE_INNER1: {
              initial: 'STATE_OFF',
              states: {
                STATE_OFF: {},
                STATE_ON: {}
              }
            },
            STATE_INNER2: {
              initial: 'STATE_OFF',
              states: {
                STATE_OFF: {},
                STATE_ON: {}
              }
            }
          }
        }
      }
    }
  }
});

const deepFlatParallelMachine = createMachine({
  type: 'parallel',
  states: {
    X: {},
    V: {
      initial: 'A',
      on: {
        a: {
          target: 'V.A'
        },
        b: {
          target: 'V.B'
        },
        c: {
          target: 'V.C'
        }
      },
      states: {
        A: {},
        B: {
          initial: 'BB',
          states: {
            BB: {
              type: 'parallel',
              states: {
                BBB_A: {},
                BBB_B: {}
              }
            }
          }
        },
        C: {}
      }
    }
  }
});

describe('parallel states', () => {
  it('selects a parallel ancestor transition once for regions without a matching transition', () => {
    const calls: string[] = [];
    const record = (name: string) => {
      calls.push(name);
    };
    const machine = createMachine({
      type: 'parallel',
      on: {
        EV: (_, enq) => enq(record, 'parent EV')
      },
      always: (_, enq) => enq(record, 'parent always'),
      states: {
        first: {},
        second: {},
        third: {
          initial: 'active',
          states: {
            active: {
              on: { EV: (_, enq) => enq(record, 'child EV') },
              always: (_, enq) => enq(record, 'child always')
            }
          }
        }
      }
    });
    const actor = createActor(machine).start();

    expect(calls.splice(0)).toEqual(['parent always', 'child always']);

    actor.send({ type: 'EV' });

    expect(calls).toEqual([
      'parent EV',
      'child EV',
      'parent always',
      'child always'
    ]);
  });

  it('runs a targetless region handler when a parallel ancestor exits the parallel state', () => {
    const record = vi.fn();
    const machine = createMachine({
      initial: 'active',
      states: {
        active: {
          type: 'parallel',
          on: { EV: { target: 'finished' } },
          states: {
            first: {},
            second: { on: { EV: (_, enq) => enq(record) } }
          }
        },
        finished: {}
      }
    });
    const actor = createActor(machine).start();

    actor.send({ type: 'EV' });

    expect(record).toHaveBeenCalledTimes(1);
    expect(actor.getSnapshot().value).toBe('finished');
  });

  it('limits a forbidden event to its own parallel branch', () => {
    const machine = createMachine({
      initial: 'active',
      states: {
        active: {
          type: 'parallel',
          on: { STOP: { target: 'halted' } },
          states: {
            blocked: { on: { STOP: undefined } },
            other: {}
          }
        },
        halted: {}
      }
    });
    const actor = createActor(machine).start();

    expect(actor.getSnapshot().can({ type: 'STOP' })).toBe(true);
    actor.send({ type: 'STOP' });
    expect(actor.getSnapshot().value).toBe('halted');
  });

  it.each(['event', 'always'] as const)(
    'uses document order for conflicting %s transitions after a leaf changes',
    (trigger) => {
      const machine = createMachine({
        context: { armed: false },
        initial: 'active',
        states: {
          active: {
            type: 'parallel',
            states: {
              first: {
                initial: 'idle',
                states: {
                  idle: {
                    on: { ARM: { target: 'armed', context: { armed: true } } }
                  },
                  armed: {
                    on: { GO: { target: '#firstWon' } },
                    always: ({ context }) =>
                      trigger === 'always' && context.armed
                        ? { target: '#firstWon' }
                        : undefined
                  }
                }
              },
              second: {
                on: { GO: { target: '#secondWon' } },
                always: ({ context }) =>
                  trigger === 'always' && context.armed
                    ? { target: '#secondWon' }
                    : undefined
              }
            }
          },
          firstWon: { id: 'firstWon' },
          secondWon: { id: 'secondWon' }
        }
      });
      const actor = createActor(machine).start();

      actor.send({ type: 'ARM' });
      if (trigger === 'event') {
        actor.send({ type: 'GO' });
      }

      expect(actor.getSnapshot().value).toBe('firstWon');
    }
  );

  it('prefers a descendant transition when the parallel ancestor would exit its region', () => {
    const machine = createMachine({
      initial: 'active',
      states: {
        active: {
          type: 'parallel',
          on: { EV: { target: 'finished' } },
          states: {
            first: {},
            second: {
              initial: 'idle',
              states: {
                idle: { on: { EV: { target: 'running' } } },
                running: {}
              }
            }
          }
        },
        finished: {}
      }
    });
    const actor = createActor(machine).start();

    actor.send({ type: 'EV' });

    expect(actor.getSnapshot().value).toEqual({
      active: { first: {}, second: 'running' }
    });
  });

  it('should have initial parallel states', () => {
    const initialState = createActor(wordMachine).getSnapshot();

    expect(initialState.value).toEqual({
      bold: 'off',
      italics: 'off',
      underline: 'off',
      list: 'none'
    });
  });

  const expected: Record<string, Record<string, StateValue>> = {
    '{"bold": "off"}': {
      TOGGLE_BOLD: {
        bold: 'on',
        italics: 'off',
        underline: 'off',
        list: 'none'
      }
    },
    '{"bold": "on"}': {
      TOGGLE_BOLD: {
        bold: 'off',
        italics: 'off',
        underline: 'off',
        list: 'none'
      }
    },
    [JSON.stringify({
      bold: 'off',
      italics: 'off',
      underline: 'on',
      list: 'bullets'
    })]: {
      'TOGGLE_BOLD, TOGGLE_ITALICS': {
        bold: 'on',
        italics: 'on',
        underline: 'on',
        list: 'bullets'
      },
      RESET: {
        bold: 'off',
        italics: 'off',
        underline: 'off',
        list: 'none'
      }
    }
  };

  Object.keys(expected).forEach((fromState) => {
    Object.keys(expected[fromState]).forEach((eventTypes) => {
      const toState = expected[fromState][eventTypes];

      it(`should go from ${fromState} to ${JSON.stringify(
        toState
      )} on ${eventTypes}`, () => {
        const resultState = testMultiTransition(
          wordMachine,
          fromState,
          eventTypes
        );

        expect(resultState.value).toEqual(toState);
      });
    });
  });

  it('should have all parallel states represented in the state value', () => {
    const machine = createMachine({
      type: 'parallel',
      states: {
        wak1: {
          initial: 'wak1sonA',
          states: {
            wak1sonA: {},
            wak1sonB: {}
          },
          on: {
            WAK1: { target: '.wak1sonB' }
          }
        },
        wak2: {
          initial: 'wak2sonA',
          states: {
            wak2sonA: {}
          }
        }
      }
    });
    const actorRef = createActor(machine).start();
    actorRef.send({ type: 'WAK1' });

    expect(actorRef.getSnapshot().value).toEqual({
      wak1: 'wak1sonB',
      wak2: 'wak2sonA'
    });
  });

  it('should have all parallel states represented in the state value (2)', () => {
    const actorRef = createActor(wakMachine).start();
    actorRef.send({ type: 'WAK2' });

    expect(actorRef.getSnapshot().value).toEqual({
      wak1: 'wak1sonA',
      wak2: 'wak2sonB'
    });
  });

  it('should work with regions without states', () => {
    expect(createActor(flatParallelMachine).getSnapshot().value).toEqual({
      foo: {},
      bar: {},
      baz: 'one'
    });
  });

  it('should work with regions without states', () => {
    const actorRef = createActor(flatParallelMachine).start();
    actorRef.send({ type: 'E' });
    expect(actorRef.getSnapshot().value).toEqual({
      foo: {},
      bar: {},
      baz: 'two'
    });
  });

  it('should properly transition to relative substate', () => {
    const actorRef = createActor(composerMachine).start();
    actorRef.send({
      type: 'singleClickActivity'
    });

    expect(actorRef.getSnapshot().value).toEqual({
      ReadOnly: {
        StructureEdit: {
          SelectionStatus: 'SelectedActivity',
          ClipboardStatus: 'Empty'
        }
      }
    });
  });

  it('should properly transition according to entry events on an initial state', () => {
    const machine = createMachine({
      type: 'parallel',
      states: {
        OUTER1: {
          initial: 'B',
          states: {
            A: {},
            B: {
              // entry: raise({ type: 'CLEAR' })
              entry: (_, enq) => {
                enq.raise({ type: 'CLEAR' });
              }
            }
          }
        },
        OUTER2: {
          type: 'parallel',
          states: {
            INNER1: {
              initial: 'ON',
              states: {
                OFF: {},
                ON: {
                  on: {
                    CLEAR: { target: 'OFF' }
                  }
                }
              }
            },
            INNER2: {
              initial: 'OFF',
              states: {
                OFF: {},
                ON: {}
              }
            }
          }
        }
      }
    });
    expect(createActor(machine).getSnapshot().value).toEqual({
      OUTER1: 'B',
      OUTER2: {
        INNER1: 'OFF',
        INNER2: 'OFF'
      }
    });
  });

  it('should properly transition when raising events for a parallel state', () => {
    const actorRef = createActor(raisingParallelMachine).start();
    actorRef.send({
      type: 'EVENT_OUTER1_B'
    });

    expect(actorRef.getSnapshot().value).toEqual({
      OUTER1: 'B',
      OUTER2: {
        INNER1: 'ON',
        INNER2: 'ON'
      }
    });
  });

  it('should handle simultaneous orthogonal transitions', () => {
    const simultaneousMachine = createMachine({
      schemas: {
        context: z.object({
          value: z.string()
        }),
        events: {
          CHANGE: z.object({ value: z.string() }),
          SAVE: z.object({})
        }
      },
      id: 'yamlEditor',
      type: 'parallel',
      context: {
        value: ''
      },
      states: {
        editing: {
          on: {
            CHANGE: ({ event }) => ({
              context: {
                value: event.value
              }
            })
          }
        },
        status: {
          initial: 'unsaved',
          states: {
            unsaved: {
              on: {
                SAVE: {
                  target: 'saved'
                }
              }
            },
            saved: {
              on: {
                CHANGE: { target: 'unsaved' }
              }
            }
          }
        }
      }
    });

    const actorRef = createActor(simultaneousMachine).start();
    actorRef.send({
      type: 'SAVE'
    });
    actorRef.send({
      type: 'CHANGE',
      value: 'something'
    });

    expect(actorRef.getSnapshot().value).toEqual({
      editing: {},
      status: 'unsaved'
    });

    expect(actorRef.getSnapshot().context).toEqual({
      value: 'something'
    });
  });

  // TODO: skip (initial actions)
  it('should execute actions of the initial transition of a parallel region when entering the initial state nodes of a machine', () => {
    const spy = vi.fn();

    const machine = createMachine({
      type: 'parallel',
      states: {
        a: {
          entry: (_, enq) => enq(spy),
          initial: 'a1',
          states: {
            a1: {}
          }
        }
      }
    });

    createActor(machine).start();

    expect(spy).toHaveBeenCalledTimes(1);
  });

  // TODO: fix (initial actions)
  it('should execute actions of the initial transition of a parallel region when the parallel state is targeted with an explicit transition', () => {
    const spy = vi.fn();

    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          on: {
            NEXT: { target: 'b' }
          }
        },
        b: {
          entry: () => {
            // ...
          },
          type: 'parallel',
          states: {
            c: {
              entry: (_, enq) => enq(spy),
              initial: 'c1',
              states: {
                c1: {}
              }
            }
          }
        }
      }
    });

    const actorRef = createActor(machine, {
      inspect: (ev) => {
        ev;
      }
    }).start();

    actorRef.send({ type: 'NEXT' });

    expect(spy).toHaveBeenCalledTimes(1);
  });

  describe('transitions with nested parallel states', () => {
    it('should properly transition when in a simple nested state', () => {
      const actorRef = createActor(nestedParallelState).start();
      actorRef.send({
        type: 'EVENT_SIMPLE'
      });
      actorRef.send({
        type: 'EVENT_STATE_NTJ0_WORK'
      });

      expect(actorRef.getSnapshot().value).toEqual({
        OUTER1: {
          STATE_ON: {
            STATE_NTJ0: 'STATE_WORKING_0',
            STATE_NTJ1: 'STATE_IDLE_1'
          }
        },
        OUTER2: 'STATE_ON_SIMPLE'
      });
    });

    it('should properly transition when in a complex nested state', () => {
      const actorRef = createActor(nestedParallelState).start();
      actorRef.send({
        type: 'EVENT_COMPLEX'
      });
      actorRef.send({
        type: 'EVENT_STATE_NTJ0_WORK'
      });

      expect(actorRef.getSnapshot().value).toEqual({
        OUTER1: {
          STATE_ON: {
            STATE_NTJ0: 'STATE_WORKING_0',
            STATE_NTJ1: 'STATE_IDLE_1'
          }
        },
        OUTER2: {
          STATE_ON_COMPLEX: {
            STATE_INNER1: 'STATE_OFF',
            STATE_INNER2: 'STATE_OFF'
          }
        }
      });
    });
  });

  describe('conflicting transitions', () => {
    const createConflictMachine = (handledIn: 'a' | 'b') =>
      createMachine({
        initial: 'p',
        states: {
          p: {
            type: 'parallel',
            on: { go: { target: 'elsewhere' } },
            states: {
              a: {
                initial: 'a1',
                states: {
                  a1: handledIn === 'a' ? { on: { go: { target: 'a2' } } } : {},
                  a2: {}
                }
              },
              b: {
                initial: 'b1',
                states: {
                  b1: handledIn === 'b' ? { on: { go: { target: 'b2' } } } : {},
                  b2: {}
                }
              }
            }
          },
          elsewhere: {}
        }
      });

    it('prefers a descendant transition found later over its ancestor transition', () => {
      const actor = createActor(createConflictMachine('b')).start();
      actor.send({ type: 'go' });

      expect(actor.getSnapshot().value).toEqual({
        p: { a: 'a1', b: 'b2' }
      });
    });

    it('prefers a descendant transition found first over its ancestor transition', () => {
      const actor = createActor(createConflictMachine('a')).start();
      actor.send({ type: 'go' });

      expect(actor.getSnapshot().value).toEqual({
        p: { a: 'a2', b: 'b1' }
      });
    });

    it('drops an ancestor transition without blocking unrelated regions', () => {
      const calls: string[] = [];
      const go = (name: string, target: string) => ({
        to: () => (calls.push(name), { target })
      });
      const machine = createMachine({
        type: 'parallel',
        states: {
          P: {
            type: 'parallel',
            on: { go: go('P', '#out') },
            states: {
              a: { initial: 'a1', states: { a1: {} } },
              b: {
                initial: 'b1',
                states: { b1: { on: { go: go('b', 'b2') } }, b2: {} }
              }
            }
          },
          Q: {
            initial: 'q1',
            states: {
              q1: { on: { go: go('q', 'q2') } },
              q2: {},
              out: { id: 'out' }
            }
          }
        }
      } as any);
      const actor = createActor(machine).start();
      actor.send({ type: 'go' });

      expect(actor.getSnapshot().value).toEqual({
        P: { a: 'a1', b: 'b2' },
        Q: 'q2'
      });
      expect(calls).toEqual(['P', 'b', 'q']);
    });

    it('takes the transitions of all regions that do not conflict', () => {
      const machine = createMachine({
        type: 'parallel',
        states: Object.fromEntries(
          ['a', 'b', 'c'].map((key) => [
            key,
            {
              initial: 'one',
              states: {
                one: { on: { go: { target: 'two' } } },
                two: {}
              }
            }
          ])
        )
      });
      const actor = createActor(machine).start();
      actor.send({ type: 'go' });

      expect(actor.getSnapshot().value).toEqual({
        a: 'two',
        b: 'two',
        c: 'two'
      });
    });

    it('should exit and enter only active states among many inactive siblings', () => {
      const log: string[] = [];
      const idle = Object.fromEntries(
        Array.from({ length: 200 }, (_, i) => [`idle${i}`, {}])
      );
      const machine = createMachine({
        type: 'parallel',
        states: {
          wide: {
            initial: 'a',
            states: {
              a: {
                exit: () => void log.push('exit a'),
                on: { go: { target: 'b' } }
              },
              b: {
                entry: () => void log.push('enter b'),
                exit: () => void log.push('exit b'),
                on: { go: { target: 'a' } }
              },
              ...idle
            }
          },
          other: {
            initial: 'x',
            states: { x: { exit: () => void log.push('exit x') } }
          }
        }
      });

      const actor = createActor(machine);
      actor.start();
      actor.send({ type: 'go' });
      actor.send({ type: 'go' });

      expect(log).toEqual(['exit a', 'enter b', 'exit b']);
      expect(actor.getSnapshot().value).toEqual({ wide: 'a', other: 'x' });
    });
  });

  // https://github.com/statelyai/xstate/issues/191
  describe('nested flat parallel states', () => {
    const machine = createMachine({
      initial: 'A',
      states: {
        A: {
          on: {
            'to-B': { target: 'B' }
          }
        },
        B: {
          type: 'parallel',
          states: {
            C: {},
            D: {}
          }
        }
      },
      on: {
        'to-A': { target: '.A' }
      }
    });

    it('should represent the flat nested parallel states in the state value', () => {
      const actorRef = createActor(machine).start();
      actorRef.send({
        type: 'to-B'
      });

      expect(actorRef.getSnapshot().value).toEqual({
        B: {
          C: {},
          D: {}
        }
      });
    });
  });

  describe('deep flat parallel states', () => {
    it('should properly evaluate deep flat parallel states', () => {
      const actorRef = createActor(deepFlatParallelMachine).start();

      actorRef.send({ type: 'a' });
      actorRef.send({ type: 'c' });
      actorRef.send({ type: 'b' });

      expect(actorRef.getSnapshot().value).toEqual({
        V: {
          B: {
            BB: {
              BBB_A: {},
              BBB_B: {}
            }
          }
        },
        X: {}
      });
    });

    it('should not overlap resolved state nodes in state resolution', () => {
      const machine = createMachine({
        id: 'pipeline',
        type: 'parallel',
        states: {
          foo: {
            on: {
              UPDATE: () => {}
            }
          },
          bar: {
            on: {
              UPDATE: { target: '.baz' }
            },
            initial: 'idle',
            states: {
              idle: {},
              baz: {}
            }
          }
        }
      });

      const actorRef = createActor(machine).start();
      expect(() => {
        actorRef.send({
          type: 'UPDATE'
        });
      }).not.toThrow();
    });
  });

  describe('other', () => {
    // https://github.com/statelyai/xstate/issues/518
    it('regions should be able to transition to orthogonal regions', () => {
      const testMachine = createMachine({
        type: 'parallel',
        states: {
          Pages: {
            initial: 'About',
            states: {
              About: {
                id: 'About'
              },
              Dashboard: {
                id: 'Dashboard'
              }
            }
          },
          Menu: {
            initial: 'Closed',
            states: {
              Closed: {
                id: 'Closed',
                on: {
                  toggle: { target: '#Opened' }
                }
              },
              Opened: {
                id: 'Opened',
                on: {
                  toggle: { target: '#Closed' },
                  'go to dashboard': {
                    target: ['#Dashboard', '#Opened']
                  }
                }
              }
            }
          }
        }
      });

      const actorRef = createActor(testMachine).start();

      actorRef.send({ type: 'toggle' });
      actorRef.send({ type: 'go to dashboard' });

      expect(
        actorRef.getSnapshot().matches({ Menu: 'Opened', Pages: 'Dashboard' })
      ).toBe(true);
    });

    // https://github.com/statelyai/xstate/issues/531
    it('should calculate the entry set for reentering transitions in parallel states', () => {
      const testMachine = createMachine({
        id: 'test',
        schemas: {
          context: z.object({
            log: z.array(z.string())
          })
        },
        context: { log: [] },
        type: 'parallel',
        states: {
          foo: {
            initial: 'foobar',
            states: {
              foobar: {
                on: {
                  GOTO_FOOBAZ: { target: 'foobaz' }
                }
              },
              foobaz: {
                entry: ({ context }) => ({
                  context: {
                    log: [...context.log, 'entered foobaz']
                  }
                }),
                on: {
                  GOTO_FOOBAZ: {
                    target: 'foobaz',
                    reenter: true
                  }
                }
              }
            }
          },
          bar: {}
        }
      });

      const actorRef = createActor(testMachine).start();

      actorRef.send({
        type: 'GOTO_FOOBAZ'
      });
      actorRef.send({
        type: 'GOTO_FOOBAZ'
      });

      expect(actorRef.getSnapshot().context.log.length).toBe(2);
    });
  });

  it('should raise a "xstate.done.state.*" event when all child states reach final state', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const machine = createMachine({
      id: 'test',
      initial: 'p',
      states: {
        p: {
          type: 'parallel',
          states: {
            a: {
              initial: 'idle',
              states: {
                idle: {
                  on: {
                    FINISH: { target: 'finished' }
                  }
                },
                finished: {
                  type: 'final'
                }
              }
            },
            b: {
              initial: 'idle',
              states: {
                idle: {
                  on: {
                    FINISH: { target: 'finished' }
                  }
                },
                finished: {
                  type: 'final'
                }
              }
            },
            c: {
              initial: 'idle',
              states: {
                idle: {
                  on: {
                    FINISH: { target: 'finished' }
                  }
                },
                finished: {
                  type: 'final'
                }
              }
            }
          },
          onDone: { target: 'success' }
        },
        success: {
          type: 'final'
        }
      }
    });

    const service = createActor(machine);
    service.subscribe({
      complete: () => {
        resolve();
      }
    });
    service.start();

    service.send({ type: 'FINISH' });

    await promise;
  });

  it('should raise a "xstate.done.state.*" event when a pseudostate of a history type is directly on a parallel state', () => {
    const machine = createMachine({
      initial: 'parallelSteps',
      states: {
        parallelSteps: {
          type: 'parallel',
          states: {
            hist: {
              type: 'history',
              target: ['one', 'two']
            },
            one: {
              initial: 'wait_one',
              states: {
                wait_one: {
                  on: {
                    finish_one: {
                      target: 'done'
                    }
                  }
                },
                done: {
                  type: 'final'
                }
              }
            },
            two: {
              initial: 'wait_two',
              states: {
                wait_two: {
                  on: {
                    finish_two: {
                      target: 'done'
                    }
                  }
                },
                done: {
                  type: 'final'
                }
              }
            }
          },
          onDone: { target: 'finished' }
        },
        finished: {}
      }
    });

    const service = createActor(machine).start();

    service.send({ type: 'finish_one' });
    service.send({ type: 'finish_two' });

    expect(service.getSnapshot().value).toBe('finished');
  });

  it('reenters the parallel root when a transition crosses regions', () => {
    const machine = createMachine({
      type: 'parallel',
      states: {
        Operation: {
          initial: 'Waiting',
          states: {
            Waiting: {
              on: {
                TOGGLE_MODE: {
                  target: '#Demo'
                }
              }
            },
            Fetching: {}
          }
        },
        Mode: {
          initial: 'Normal',
          states: {
            Normal: {},
            Demo: {
              id: 'Demo'
            }
          }
        }
      }
    });

    const flushTracked = trackEntries(machine);

    const actor = createActor(machine);
    actor.start();
    flushTracked();

    actor.send({ type: 'TOGGLE_MODE' });

    expect(flushTracked()).toEqual([
      'exit: Mode.Normal',
      'exit: Mode',
      'exit: Operation.Waiting',
      'exit: Operation',
      'exit: __root__',
      'enter: __root__',
      'enter: Operation',
      'enter: Operation.Waiting',
      'enter: Mode',
      'enter: Mode.Demo'
    ]);
  });

  it('reenters a nested parallel state when a transition crosses regions', () => {
    const machine = createMachine({
      initial: 'a',
      states: {
        a: {
          type: 'parallel',
          states: {
            Operation: {
              initial: 'Waiting',
              states: {
                Waiting: {
                  on: {
                    TOGGLE_MODE: {
                      target: '#Demo'
                    }
                  }
                },
                Fetching: {}
              }
            },
            Mode: {
              initial: 'Normal',
              states: {
                Normal: {},
                Demo: {
                  id: 'Demo'
                }
              }
            }
          }
        }
      }
    });

    const flushTracked = trackEntries(machine);

    const actor = createActor(machine);
    actor.start();
    flushTracked();

    actor.send({ type: 'TOGGLE_MODE' });

    expect(flushTracked()).toEqual([
      'exit: a.Mode.Normal',
      'exit: a.Mode',
      'exit: a.Operation.Waiting',
      'exit: a.Operation',
      'exit: a',
      'enter: a',
      'enter: a.Operation',
      'enter: a.Operation.Waiting',
      'enter: a.Mode',
      'enter: a.Mode.Demo'
    ]);
  });

  it('preserves sibling regions when targeting the source region root', () => {
    const machine = createMachine({
      type: 'parallel',
      states: {
        left: {
          id: 'left',
          initial: 'a',
          states: {
            a: { on: { ADVANCE: { target: 'b' } } },
            b: { on: { RESET: { target: '#left' } } }
          }
        },
        right: {
          initial: 'x',
          states: {
            x: { on: { ADVANCE: { target: 'y' } } },
            y: {}
          }
        }
      }
    });
    const actor = createActor(machine).start();

    actor.send({ type: 'ADVANCE' });
    actor.send({ type: 'RESET' });

    expect(actor.getSnapshot().value).toEqual({ left: 'a', right: 'y' });
  });

  it.each(['RESET', 'RESET_FROM_PARENT'])(
    'keeps an active region active when %s targets it',
    (eventType) => {
      const machine = createMachine({
        type: 'parallel',
        on: { RESET_FROM_PARENT: { target: '#left' } },
        states: {
          left: {
            id: 'left',
            initial: 'a',
            states: {
              a: { on: { ADVANCE: { target: 'b' } } },
              b: { on: { RESET: { target: '#left' } } }
            }
          },
          right: {
            initial: 'x',
            states: {
              x: { on: { ADVANCE: { target: 'y' } } },
              y: {}
            }
          }
        }
      });

      const flushTracked = trackEntries(machine);
      const actor = createActor(machine).start();
      actor.send({ type: 'ADVANCE' });
      flushTracked();

      actor.send({ type: eventType });

      expect(actor.getSnapshot().value).toEqual({ left: 'a', right: 'y' });
      expect(flushTracked()).toEqual(['exit: left.b', 'enter: left.a']);
    }
  );

  it.each(['RESET', 'RESET_FROM_PARENT'])(
    'keeps an active nested region active when %s targets it',
    (eventType) => {
      const machine = createMachine({
        initial: 'work',
        states: {
          work: {
            type: 'parallel',
            on: { RESET_FROM_PARENT: { target: '#left' } },
            states: {
              left: {
                id: 'left',
                initial: 'a',
                states: {
                  a: { on: { ADVANCE: { target: 'b' } } },
                  b: { on: { RESET: { target: '#left' } } }
                }
              },
              right: {
                initial: 'x',
                states: {
                  x: { on: { ADVANCE: { target: 'y' } } },
                  y: {}
                }
              }
            }
          }
        }
      });

      const flushTracked = trackEntries(machine);
      const actor = createActor(machine).start();
      actor.send({ type: 'ADVANCE' });
      flushTracked();

      actor.send({ type: eventType });

      expect(actor.getSnapshot().value).toEqual({
        work: { left: 'a', right: 'y' }
      });
      expect(flushTracked()).toEqual([
        'exit: work.left.b',
        'enter: work.left.a'
      ]);
    }
  );

  it('still exits and reenters a region targeted with reenter: true', () => {
    const machine = createMachine({
      type: 'parallel',
      states: {
        left: {
          id: 'left',
          initial: 'a',
          states: {
            a: { on: { ADVANCE: { target: 'b' } } },
            b: { on: { RESET: { target: '#left', reenter: true } } }
          }
        },
        right: {
          initial: 'x',
          states: {
            x: { on: { ADVANCE: { target: 'y' } } },
            y: {}
          }
        }
      }
    });

    const flushTracked = trackEntries(machine);
    const actor = createActor(machine).start();
    actor.send({ type: 'ADVANCE' });
    flushTracked();

    actor.send({ type: 'RESET' });

    expect(actor.getSnapshot().value).toEqual({ left: 'a', right: 'x' });
    expect(flushTracked()).toEqual([
      'exit: right.y',
      'exit: right',
      'exit: left.b',
      'exit: left',
      'enter: left',
      'enter: left.a',
      'enter: right',
      'enter: right.x'
    ]);
  });

  it.each([false, true])(
    'only restarts region invocations with explicit reentry, reenter=%s',
    (reenter) => {
      let starts = 0;
      let stops = 0;
      const machine = createMachine({
        type: 'parallel',
        states: {
          left: {
            id: 'left',
            invoke: {
              id: 'leftSvc',
              src: createCallbackLogic(() => {
                starts++;
                return () => {
                  stops++;
                };
              })
            },
            initial: 'a',
            states: { a: { on: { RESET: { target: '#left', reenter } } } }
          },
          right: { initial: 'x', states: { x: {} } }
        }
      });

      const [initial] = initialTransition(machine);
      expect(() =>
        transition(machine, initial, { type: 'RESET' })
      ).not.toThrow();

      const actor = createActor(machine).start();
      try {
        actor.send({ type: 'RESET' });
        expect(actor.getSnapshot().status).toBe('active');
        expect(actor.getSnapshot().children.leftSvc).toBeDefined();
        expect(starts).toBe(reenter ? 2 : 1);
        expect(stops).toBe(reenter ? 1 : 0);
      } finally {
        actor.stop();
      }
      expect(stops).toBe(starts);
    }
  );

  it('reapplies region initial input when an active region is targeted', () => {
    const inputs: unknown[] = [];
    const machine = createMachine({
      type: 'parallel',
      states: {
        left: {
          id: 'left',
          initial: { target: 'a', input: { userId: 'u1' } },
          states: {
            a: {
              entry: ({ input }) => {
                inputs.push(input);
              },
              on: { RESET: { target: '#left' } }
            }
          }
        },
        right: {}
      }
    });

    const actor = createActor(machine).start();
    try {
      actor.send({ type: 'RESET' });
      expect(inputs).toEqual([{ userId: 'u1' }, { userId: 'u1' }]);
    } finally {
      actor.stop();
    }
  });

  it('reapplies region initial input when a region targets itself', () => {
    const inputs: unknown[] = [];
    const machine = createMachine({
      type: 'parallel',
      states: {
        left: {
          initial: { target: 'a', input: { userId: 'u1' } },
          on: { RESET: () => ({ target: 'left' }) },
          states: {
            a: {
              entry: ({ input }) => {
                inputs.push(input);
              }
            }
          }
        },
        right: {}
      }
    });

    const actor = createActor(machine).start();
    try {
      actor.send({ type: 'RESET' });
      expect(inputs).toEqual([{ userId: 'u1' }, { userId: 'u1' }]);
    } finally {
      actor.stop();
    }
  });

  it('does not complete a parallel state again when its active final region is targeted', () => {
    const onDone = vi.fn();
    const machine = createMachine({
      initial: 'work',
      states: {
        work: {
          type: 'parallel',
          on: { RETARGET: { target: '.done' } },
          onDone: (_, enq) => {
            enq(onDone);
          },
          states: {
            done: { type: 'final' },
            other: {
              initial: 'x',
              states: {
                x: { on: { FINISH: { target: 'y' } } },
                y: { type: 'final' }
              }
            }
          }
        }
      }
    });

    const actor = createActor(machine).start();
    actor.send({ type: 'FINISH' });
    expect(onDone).toHaveBeenCalledTimes(1);

    actor.send({ type: 'RETARGET' });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('enters only the history recorded by a cross-region transition', () => {
    const enteredFirst = vi.fn();
    const machine = createMachine({
      type: 'parallel',
      states: {
        left: { on: { RESTORE: { target: '#rightHistory' } } },
        right: {
          initial: 'first',
          states: {
            first: {
              entry: (_, enq) => enq(enteredFirst),
              initial: 'leaf',
              states: { leaf: {} },
              on: { ADVANCE: { target: 'second' } }
            },
            second: {},
            history: {
              id: 'rightHistory',
              type: 'history',
              history: 'deep',
              target: 'first.leaf'
            }
          }
        }
      }
    });
    const actor = createActor(machine).start();
    actor.send({ type: 'ADVANCE' });
    enteredFirst.mockClear();

    actor.send({ type: 'RESTORE' });

    expect(actor.getSnapshot().value).toEqual({ left: {}, right: 'second' });
    expect(enteredFirst).not.toHaveBeenCalled();
  });

  it('targetless transition on a parallel state should not enter nor exit any states', () => {
    const machine = createMachine({
      id: 'test',
      type: 'parallel',
      states: {
        first: {
          initial: 'disabled',
          states: {
            disabled: {},
            enabled: {}
          }
        },
        second: {}
      },
      on: {
        MY_EVENT: (_, enq) => {
          enq(() => {});
        }
      }
    });

    const flushTracked = trackEntries(machine);

    const actor = createActor(machine);
    actor.start();
    flushTracked();

    actor.send({ type: 'MY_EVENT' });

    expect(flushTracked()).toEqual([]);
  });

  it('targetless transition in one of the parallel regions should not enter nor exit any states', () => {
    const machine = createMachine({
      id: 'test',
      type: 'parallel',
      states: {
        first: {
          initial: 'disabled',
          states: {
            disabled: {},
            enabled: {}
          },
          on: {
            MY_EVENT: (_, enq) => {
              enq(() => {});
            }
          }
        },
        second: {}
      }
    });

    const flushTracked = trackEntries(machine);

    const actor = createActor(machine);
    actor.start();
    flushTracked();

    actor.send({ type: 'MY_EVENT' });

    expect(flushTracked()).toEqual([]);
  });

  it('preempts a parallel transition targeting an atomic region when a descendant exits the parallel state', () => {
    const machine = createMachine({
      id: 'm',
      initial: 'P',
      states: {
        P: {
          type: 'parallel',
          on: { E: { target: '#m.P.B' } },
          states: {
            A: {
              initial: 'a1',
              states: {
                a1: { on: { E: { target: '#m.X' } } }
              }
            },
            B: {}
          }
        },
        X: {}
      }
    });

    const flushTracked = trackEntries(machine);
    const actor = createActor(machine).start();
    flushTracked();

    actor.send({ type: 'E' });

    expect(flushTracked()).toEqual([
      'exit: P.B',
      'exit: P.A.a1',
      'exit: P.A',
      'exit: P',
      'enter: X'
    ]);
    expect(actor.getSnapshot().value).toBe('X');
    expect(actor.getSnapshot().nodes.map((n) => n.id)).toEqual(['m', 'm.X']);
  });

  it('preempts a parallel transition targeting an earlier atomic region when a later region descendant exits the parallel state', () => {
    const machine = createMachine({
      id: 'm',
      initial: 'P',
      states: {
        P: {
          type: 'parallel',
          on: { E: { target: '#m.P.B' } },
          states: {
            B: {},
            A: {
              initial: 'a1',
              states: {
                a1: { on: { E: { target: '#m.X' } } }
              }
            }
          }
        },
        X: {}
      }
    });

    const flushTracked = trackEntries(machine);
    const actor = createActor(machine).start();
    flushTracked();

    actor.send({ type: 'E' });

    expect(flushTracked()).toEqual([
      'exit: P.A.a1',
      'exit: P.A',
      'exit: P.B',
      'exit: P',
      'enter: X'
    ]);
    expect(actor.getSnapshot().value).toBe('X');
    expect(actor.getSnapshot().nodes.map((n) => n.id)).toEqual(['m', 'm.X']);
  });

  it('preempts a nested parallel transition targeting an atomic region when a descendant exits the outer parallel state', () => {
    const machine = createMachine({
      id: 'm',
      initial: 'P1',
      states: {
        P1: {
          type: 'parallel',
          on: { E: { target: '#m.P1.P2.B' } },
          states: {
            P2: {
              type: 'parallel',
              states: {
                B: {},
                C: {}
              }
            },
            A: {
              initial: 'a1',
              states: {
                a1: { on: { E: { target: '#m.X' } } }
              }
            }
          }
        },
        X: {}
      }
    });

    const actor = createActor(machine).start();
    actor.send({ type: 'E' });

    expect(actor.getSnapshot().value).toBe('X');
    expect(actor.getSnapshot().nodes.map((n) => n.id)).toEqual(['m', 'm.X']);
  });

  it('still takes a parallel transition targeting an atomic region alongside a sibling region transition', () => {
    const parallelAction = vi.fn();
    const machine = createMachine({
      id: 'm',
      initial: 'P',
      states: {
        P: {
          type: 'parallel',
          on: {
            E: (_, enq) => {
              enq(parallelAction);
              return { target: '#m.P.B' };
            }
          },
          states: {
            A: {
              initial: 'a1',
              states: {
                a1: { on: { E: { target: 'a2' } } },
                a2: {}
              }
            },
            B: {}
          }
        }
      }
    });

    const flushTracked = trackEntries(machine);
    const actor = createActor(machine).start();
    flushTracked();

    actor.send({ type: 'E' });

    expect(parallelAction).toHaveBeenCalledTimes(1);
    expect(flushTracked()).toEqual(['exit: P.A.a1', 'enter: P.A.a2']);
    expect(actor.getSnapshot().value).toEqual({ P: { A: 'a2', B: {} } });
    expect(
      actor
        .getSnapshot()
        .nodes.map((n) => n.id)
        .sort()
    ).toEqual(['m', 'm.P', 'm.P.A', 'm.P.A.a2', 'm.P.B']);
  });

  it('does not let a non-reentering atomic leaf self-target block a later sibling transition exiting the parallel state', () => {
    const leafAction = vi.fn();
    const machine = createMachine({
      id: 'm',
      initial: 'P',
      states: {
        P: {
          type: 'parallel',
          states: {
            A: {
              initial: 'a1',
              states: {
                a1: {
                  on: {
                    CANCEL: (_, enq) => {
                      enq(leafAction);
                      return { target: 'a1' };
                    }
                  }
                }
              }
            },
            B: {
              on: { CANCEL: { target: '#m.X' } }
            }
          }
        },
        X: {}
      }
    });

    const flushTracked = trackEntries(machine);
    const actor = createActor(machine).start();
    flushTracked();

    actor.send({ type: 'CANCEL' });

    expect(leafAction).toHaveBeenCalledTimes(1);
    expect(flushTracked()).toEqual([
      'exit: P.B',
      'exit: P.A.a1',
      'exit: P.A',
      'exit: P',
      'enter: X'
    ]);
    expect(actor.getSnapshot().value).toBe('X');
    expect(actor.getSnapshot().nodes.map((n) => n.id)).toEqual(['m', 'm.X']);
  });

  it('preempts a parallel transition targeting an atomic region when the atomic region reenters itself', () => {
    const parallelAction = vi.fn();
    const regionAction = vi.fn();
    const machine = createMachine({
      id: 'm',
      initial: 'P',
      states: {
        P: {
          type: 'parallel',
          on: {
            E: (_, enq) => {
              enq(parallelAction);
              return { target: '#m.P.B' };
            }
          },
          states: {
            C: {},
            B: {
              on: {
                E: (_, enq) => {
                  enq(regionAction);
                  return { target: '#m.P.B', reenter: true };
                }
              }
            }
          }
        }
      }
    });

    const flushTracked = trackEntries(machine);
    const actor = createActor(machine).start();
    flushTracked();

    actor.send({ type: 'E' });

    expect(regionAction).toHaveBeenCalledTimes(1);
    expect(parallelAction).not.toHaveBeenCalled();
    expect(flushTracked()).toEqual(['exit: P.B', 'enter: P.B']);
    expect(
      actor
        .getSnapshot()
        .nodes.map((n) => n.id)
        .sort()
    ).toEqual(['m', 'm.P', 'm.P.B', 'm.P.C']);
  });

  it('keeps a targetless parallel transition alongside a descendant transition that exits the parallel state', () => {
    const parallelAction = vi.fn();
    const machine = createMachine({
      id: 'm',
      initial: 'P',
      states: {
        P: {
          type: 'parallel',
          on: {
            E: (_, enq) => {
              enq(parallelAction);
            }
          },
          states: {
            A: {
              initial: 'a1',
              states: {
                a1: { on: { E: { target: '#m.X' } } }
              }
            },
            B: {}
          }
        },
        X: {}
      }
    });

    const actor = createActor(machine).start();
    actor.send({ type: 'E' });

    expect(parallelAction).toHaveBeenCalledTimes(1);
    expect(actor.getSnapshot().value).toBe('X');
    expect(actor.getSnapshot().nodes.map((n) => n.id)).toEqual(['m', 'm.X']);
  });
});

describe('parallel onDone output aggregation', () => {
  it('captures nested parallel output after the last final state enters', () => {
    const machine = createMachine({
      type: 'parallel',
      context: { ready: false },
      output: ({ event }) => event.output,
      states: {
        nested: {
          type: 'parallel',
          states: {
            first: { type: 'final', output: 'first' },
            last: {
              type: 'final',
              entry: () => ({ context: { ready: true } }),
              output: ({ context }) => context.ready
            }
          }
        },
        slow: {
          initial: 'waiting',
          states: {
            waiting: { on: { FINISH: { target: 'done' } } },
            done: { type: 'final', output: 'slow' }
          }
        }
      }
    });

    const actor = createActor(machine).start();
    expect(actor.getSnapshot().status).toBe('active');

    actor.send({ type: 'FINISH' });

    expect(actor.getSnapshot().status).toBe('done');
    expect(actor.getSnapshot().output).toEqual({
      nested: { first: 'first', last: true },
      slow: 'slow'
    });
  });

  it.each(['live', 'restored', 'system'])(
    'uses each region’s original output across macrosteps (%s)',
    (mode) => {
      const transferOutput = vi.fn(
        ({ event }: { event: { type: string; url?: string } }) => event.url
      );
      const machine = createMachine({
        id: 'root',
        initial: 'outer',
        context: { output: null as unknown },
        states: {
          outer: {
            type: 'parallel',
            states: {
              transfer: {
                initial: 'sending',
                states: {
                  sending: { on: { UPLOADED: { target: 'sent' } } },
                  sent: { type: 'final', output: transferOutput }
                }
              },
              checks: {
                type: 'parallel',
                states: {
                  virus: {
                    initial: 'checking',
                    states: {
                      checking: { on: { CHECKED: { target: 'passed' } } },
                      passed: { type: 'final', output: 'clean' }
                    }
                  },
                  hash: {
                    initial: 'checking',
                    states: {
                      checking: { on: { CHECKED: { target: 'passed' } } },
                      passed: { type: 'final', output: 'verified' }
                    }
                  }
                }
              }
            },
            onDone: ({ event }) => ({
              target: 'complete',
              context: { output: event.output }
            })
          },
          complete: { type: 'final' }
        }
      });
      const uploaded = { type: 'UPLOADED', url: '/file.png' };
      const checked = { type: 'CHECKED' };

      for (const [first, second] of [
        [checked, uploaded],
        [uploaded, checked]
      ]) {
        let output: unknown;
        if (mode === 'system') {
          const logic = { root: machine };
          const [initial] = initialSystemTransition(logic);
          const [firstSnapshot] = systemTransition(
            logic,
            initial,
            'root',
            first
          );
          const [completed] = systemTransition(
            logic,
            JSON.parse(JSON.stringify(firstSnapshot)),
            'root',
            second
          );
          expect(completed.actors.root.snapshot.value).toBe('complete');
          output = completed.actors.root.snapshot.context.output;
        } else {
          let actor = createActor(machine).start();
          actor.send(first);
          if (mode === 'restored') {
            const snapshot = JSON.parse(
              JSON.stringify(actor.getPersistedSnapshot())
            );
            actor.stop();
            actor = restoreActor(machine, snapshot).start();
          }
          actor.send(second);
          expect(actor.getSnapshot().value).toBe('complete');
          output = actor.getSnapshot().context.output;
        }
        expect(output).toEqual({
          transfer: '/file.png',
          checks: { virus: 'clean', hash: 'verified' }
        });
      }
      expect(transferOutput).toHaveBeenCalledTimes(2);
    }
  );

  it('should aggregate region outputs into a keyed object', () => {
    const outputSpy = vi.fn();
    const machine = createMachine({
      initial: 'processing',
      states: {
        processing: {
          type: 'parallel',
          states: {
            upload: {
              initial: 'pending',
              states: {
                pending: { on: { UPLOADED: { target: 'done' } } },
                done: {
                  type: 'final',
                  output: { url: '/file.png' }
                }
              }
            },
            validate: {
              initial: 'checking',
              states: {
                checking: { on: { VALID: { target: 'done' } } },
                done: {
                  type: 'final',
                  output: { valid: true }
                }
              }
            }
          },
          onDone: ({ event }, enq) => {
            enq(() => {
              outputSpy(event.output);
            });
            return { target: 'success' };
          }
        },
        success: { type: 'final' }
      }
    });

    const actor = createActor(machine);
    actor.start();
    actor.send({ type: 'UPLOADED' });
    actor.send({ type: 'VALID' });

    expect(actor.getSnapshot().value).toBe('success');
    expect(outputSpy).toHaveBeenCalledWith({
      upload: { url: '/file.png' },
      validate: { valid: true }
    });
  });

  it('should include undefined for regions without output', () => {
    const outputSpy = vi.fn();
    const machine = createMachine({
      initial: 'processing',
      states: {
        processing: {
          type: 'parallel',
          states: {
            withOutput: {
              initial: 'active',
              states: {
                active: { on: { DONE_A: { target: 'done' } } },
                done: {
                  type: 'final',
                  output: { data: 42 }
                }
              }
            },
            withoutOutput: {
              initial: 'active',
              states: {
                active: { on: { DONE_B: { target: 'done' } } },
                done: { type: 'final' }
              }
            }
          },
          onDone: ({ event }, enq) => {
            enq(() => {
              outputSpy(event.output);
            });
            return { target: 'success' };
          }
        },
        success: { type: 'final' }
      }
    });

    const actor = createActor(machine);
    actor.start();
    actor.send({ type: 'DONE_A' });
    actor.send({ type: 'DONE_B' });

    expect(outputSpy).toHaveBeenCalledWith({
      withOutput: { data: 42 },
      withoutOutput: undefined
    });
  });

  it('should resolve dynamic output functions before aggregation', () => {
    const outputSpy = vi.fn();
    const machine = createMachine({
      schemas: { context: types<{ count: number }>() },
      context: { count: 10 },
      initial: 'processing',
      states: {
        processing: {
          type: 'parallel',
          states: {
            a: {
              initial: 'active',
              states: {
                active: { on: { DONE: { target: 'done' } } },
                done: {
                  type: 'final',
                  output: ({ context }) => ({ doubled: context.count * 2 })
                }
              }
            },
            b: {
              initial: 'active',
              states: {
                active: { on: { DONE: { target: 'done' } } },
                done: {
                  type: 'final',
                  output: 'static-value'
                }
              }
            }
          },
          onDone: ({ event }, enq) => {
            enq(() => {
              outputSpy(event.output);
            });
            return { target: 'success' };
          }
        },
        success: { type: 'final' }
      }
    });

    const actor = createActor(machine);
    actor.start();
    actor.send({ type: 'DONE' });

    expect(outputSpy).toHaveBeenCalledWith({
      a: { doubled: 20 },
      b: 'static-value'
    });
  });

  it('should aggregate nested parallel outputs', () => {
    const outputSpy = vi.fn();
    const machine = createMachine({
      initial: 'outer',
      states: {
        outer: {
          type: 'parallel',
          states: {
            branch1: {
              initial: 'active',
              states: {
                active: { on: { DONE: { target: 'done' } } },
                done: {
                  type: 'final',
                  output: { from: 'branch1' }
                }
              }
            },
            branch2: {
              type: 'parallel',
              states: {
                inner1: {
                  initial: 'active',
                  states: {
                    active: { on: { DONE: { target: 'done' } } },
                    done: {
                      type: 'final',
                      output: { from: 'inner1' }
                    }
                  }
                },
                inner2: {
                  initial: 'active',
                  states: {
                    active: { on: { DONE: { target: 'done' } } },
                    done: {
                      type: 'final',
                      output: { from: 'inner2' }
                    }
                  }
                }
              }
            }
          },
          onDone: ({ event }, enq) => {
            enq(() => {
              outputSpy(event.output);
            });
            return { target: 'success' };
          }
        },
        success: { type: 'final' }
      }
    });

    const actor = createActor(machine);
    actor.start();
    actor.send({ type: 'DONE' });

    expect(outputSpy).toHaveBeenCalledWith({
      branch1: { from: 'branch1' },
      branch2: {
        inner1: { from: 'inner1' },
        inner2: { from: 'inner2' }
      }
    });
  });

  it('should provide aggregated output to onDone guard', () => {
    const machine = createMachine({
      initial: 'processing',
      states: {
        processing: {
          type: 'parallel',
          states: {
            a: {
              initial: 'active',
              states: {
                active: { on: { DONE: { target: 'done' } } },
                done: {
                  type: 'final',
                  output: { ok: true }
                }
              }
            },
            b: {
              initial: 'active',
              states: {
                active: { on: { DONE: { target: 'done' } } },
                done: {
                  type: 'final',
                  output: { ok: false }
                }
              }
            }
          },
          onDone: ({ event }) => {
            if ((event.output as any).a.ok && (event.output as any).b.ok) {
              return { target: 'allOk' };
            }
            return { target: 'someNotOk' };
          }
        },
        allOk: { type: 'final' },
        someNotOk: { type: 'final' }
      }
    });

    const actor = createActor(machine);
    actor.start();
    actor.send({ type: 'DONE' });

    expect(actor.getSnapshot().value).toBe('someNotOk');
  });

  it('should provide aggregated output for root parallel machine', () => {
    const machine = createMachine({
      type: 'parallel',
      states: {
        a: {
          initial: 'active',
          states: {
            active: { on: { DONE: { target: 'final' } } },
            final: {
              type: 'final',
              output: { from: 'a' }
            }
          }
        },
        b: {
          initial: 'active',
          states: {
            active: { on: { DONE: { target: 'final' } } },
            final: {
              type: 'final',
              output: { from: 'b' }
            }
          }
        }
      },
      output: ({ event }) => ({
        aggregated: event.output
      })
    });

    const actor = createActor(machine);
    actor.start();
    actor.send({ type: 'DONE' });

    expect(actor.getSnapshot().output).toEqual({
      aggregated: {
        a: { from: 'a' },
        b: { from: 'b' }
      }
    });
  });
  it('should enter thousands of regions without cubic time', () => {
    const states: Record<string, any> = {};
    for (let i = 0; i < 2000; i++) {
      states[`region${i}`] = { initial: 'idle', states: { idle: {} } };
    }

    const actor = createActor(createMachine({ type: 'parallel', states }));
    actor.start();

    expect(Object.keys(actor.getSnapshot().value)).toHaveLength(2000);
  });
});
