import { describe, it, expect } from 'vitest';
import { createMachine, initialTransition, transition } from 'xstate';
import { createMachineFromSCXML } from '../src/index.ts';
import { compileSCXML } from '../src/scxml.ts';

function toPortableJSON<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

describe('SCXML to XState conversion', () => {
  describe('compileSCXML - basic state machine', () => {
    it('should convert a simple state machine with initial state', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="idle">
          <state id="idle">
            <transition event="START" target="running"/>
          </state>
          <state id="running">
            <transition event="STOP" target="idle"/>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(json._scxmlInitial?.targets).toEqual(['#idle']);
      expect(toPortableJSON(json.states)).toMatchInlineSnapshot(`
        {
          "idle": {
            "id": "idle",
            "on": {
              "*": {
                "_scxml": {
                  "eventDescriptors": [
                    "START",
                  ],
                  "type": "external",
                },
                "reenter": true,
                "target": [
                  "#running",
                ],
              },
            },
          },
          "running": {
            "id": "running",
            "on": {
              "*": {
                "_scxml": {
                  "eventDescriptors": [
                    "STOP",
                  ],
                  "type": "external",
                },
                "reenter": true,
                "target": [
                  "#idle",
                ],
              },
            },
          },
        }
      `);
    });

    it('should handle implicit initial state (first child)', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0">
          <state id="first"/>
          <state id="second"/>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(json.initial).toBe('first');
    });

    it('should handle final states', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="active">
          <state id="active">
            <transition event="FINISH" target="done"/>
          </state>
          <final id="done"/>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.done)).toMatchInlineSnapshot(`
        {
          "id": "done",
          "type": "final",
        }
      `);
    });
  });

  describe('compileSCXML - nested states', () => {
    it('should convert nested compound states', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="parent">
          <state id="parent" initial="child1">
            <state id="child1">
              <transition event="NEXT" target="child2"/>
            </state>
            <state id="child2">
              <transition event="EXIT" target="outside"/>
            </state>
          </state>
          <state id="outside"/>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(json.states!.parent._scxmlInitial?.targets).toEqual(['#child1']);
      expect(toPortableJSON(json.states!.parent.states)).toMatchInlineSnapshot(`
        {
          "child1": {
            "id": "child1",
            "on": {
              "*": {
                "_scxml": {
                  "eventDescriptors": [
                    "NEXT",
                  ],
                  "type": "external",
                },
                "reenter": true,
                "target": [
                  "#child2",
                ],
              },
            },
          },
          "child2": {
            "id": "child2",
            "on": {
              "*": {
                "_scxml": {
                  "eventDescriptors": [
                    "EXIT",
                  ],
                  "type": "external",
                },
                "reenter": true,
                "target": [
                  "#outside",
                ],
              },
            },
          },
        }
      `);
    });
  });

  describe('compileSCXML - parallel states', () => {
    it('should convert parallel states', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="parallel">
          <parallel id="parallel">
            <state id="region1" initial="a">
              <state id="a">
                <transition event="TO_B" target="b"/>
              </state>
              <state id="b"/>
            </state>
            <state id="region2" initial="x">
              <state id="x">
                <transition event="TO_Y" target="y"/>
              </state>
              <state id="y"/>
            </state>
          </parallel>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.parallel)).toMatchInlineSnapshot(`
        {
          "id": "parallel",
          "initial": "region1",
          "states": {
            "region1": {
              "_scxmlInitial": {
                "targets": [
                  "#a",
                ],
              },
              "id": "region1",
              "states": {
                "a": {
                  "id": "a",
                  "on": {
                    "*": {
                      "_scxml": {
                        "eventDescriptors": [
                          "TO_B",
                        ],
                        "type": "external",
                      },
                      "reenter": true,
                      "target": [
                        "#b",
                      ],
                    },
                  },
                },
                "b": {
                  "id": "b",
                },
              },
            },
            "region2": {
              "_scxmlInitial": {
                "targets": [
                  "#x",
                ],
              },
              "id": "region2",
              "states": {
                "x": {
                  "id": "x",
                  "on": {
                    "*": {
                      "_scxml": {
                        "eventDescriptors": [
                          "TO_Y",
                        ],
                        "type": "external",
                      },
                      "reenter": true,
                      "target": [
                        "#y",
                      ],
                    },
                  },
                },
                "y": {
                  "id": "y",
                },
              },
            },
          },
          "type": "parallel",
        }
      `);
    });
  });

  describe('compileSCXML - datamodel (context)', () => {
    it('should convert datamodel to context', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="idle">
          <datamodel>
            <data id="count" expr="0"/>
            <data id="name" expr="'test'"/>
            <data id="items" expr="[1, 2, 3]"/>
          </datamodel>
          <state id="idle"/>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json._scxmlData)).toMatchInlineSnapshot(`
        [
          {
            "expr": "0",
            "id": "count",
          },
          {
            "expr": "'test'",
            "id": "name",
          },
          {
            "expr": "[1, 2, 3]",
            "id": "items",
          },
        ]
      `);
    });
  });

  describe('compileSCXML - transitions', () => {
    it('should convert transitions with targets', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="a">
          <state id="a">
            <transition event="GO" target="b"/>
          </state>
          <state id="b"/>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      // SCXML events get .* suffix for prefix matching
      expect(toPortableJSON(json.states!.a.on!['*'])).toMatchInlineSnapshot(`
        {
          "_scxml": {
            "eventDescriptors": [
              "GO",
            ],
            "type": "external",
          },
          "reenter": true,
          "target": [
            "#b",
          ],
        }
      `);
    });

    it('should convert guarded transitions', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="idle">
          <state id="idle">
            <transition event="CHECK" cond="count > 3" target="high"/>
            <transition event="CHECK" target="low"/>
          </state>
          <state id="high"/>
          <state id="low"/>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.idle.on!['*'])).toMatchInlineSnapshot(`
          [
            {
              "_scxml": {
                "eventDescriptors": [
                  "CHECK",
                ],
                "type": "external",
              },
              "guard": {
                "params": {
                  "expr": "count > 3",
                },
                "type": "scxml.cond",
              },
              "reenter": true,
              "target": [
                "#high",
              ],
            },
            {
              "_scxml": {
                "eventDescriptors": [
                  "CHECK",
                ],
                "type": "external",
              },
              "reenter": true,
              "target": [
                "#low",
              ],
            },
          ]
        `);
    });

    it('should convert In() guards', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="a">
          <state id="a">
            <transition event="GO" cond="In('b')" target="c"/>
          </state>
          <state id="b"/>
          <state id="c"/>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.a.on!['*'])).toMatchInlineSnapshot(`
        {
          "_scxml": {
            "eventDescriptors": [
              "GO",
            ],
            "type": "external",
          },
          "guard": {
            "params": {
              "stateId": "#b",
            },
            "type": "@xstate.stateIn",
          },
          "reenter": true,
          "target": [
            "#c",
          ],
        }
      `);
    });
  });

  describe('compileSCXML - actions', () => {
    it('should convert raise actions', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="a">
          <state id="a">
            <transition event="TRIGGER" target="b">
              <raise event="RAISED"/>
            </transition>
          </state>
          <state id="b"/>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.a.on!['*'])).toMatchInlineSnapshot(`
          {
            "_scxml": {
              "eventDescriptors": [
                "TRIGGER",
              ],
              "type": "external",
            },
            "actions": [
              {
                "event": {
                  "type": "RAISED",
                },
                "type": "@xstate.raise",
              },
            ],
            "reenter": true,
            "target": [
              "#b",
            ],
          }
        `);
    });

    it('should convert log actions', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="a">
          <state id="a">
            <onentry>
              <log expr="'entered state a'" label="info"/>
            </onentry>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.a.entry)).toMatchInlineSnapshot(`
        [
          {
            "actions": [
              {
                "expr": "'entered state a'",
                "label": "info",
                "type": "scxml.log",
              },
            ],
            "type": "scxml.block",
          },
        ]
      `);
    });

    it('should convert cancel actions', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="a">
          <state id="a">
            <transition event="CANCEL">
              <cancel sendid="delayed1"/>
            </transition>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.a.on!['*'])).toMatchInlineSnapshot(`
          {
            "_scxml": {
              "eventDescriptors": [
                "CANCEL",
              ],
            },
            "actions": [
              {
                "id": "delayed1",
                "type": "@xstate.cancel",
              },
            ],
          }
        `);
    });
  });

  describe('compileSCXML - entry and exit actions', () => {
    it('should convert onentry actions', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="a">
          <state id="a">
            <onentry>
              <log expr="'entering a'"/>
            </onentry>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.a.entry)).toMatchInlineSnapshot(`
        [
          {
            "actions": [
              {
                "expr": "'entering a'",
                "type": "scxml.log",
              },
            ],
            "type": "scxml.block",
          },
        ]
      `);
    });

    it('should convert onexit actions', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="a">
          <state id="a">
            <onexit>
              <log expr="'exiting a'"/>
            </onexit>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.a.exit)).toMatchInlineSnapshot(`
        [
          {
            "actions": [
              {
                "expr": "'exiting a'",
                "type": "scxml.log",
              },
            ],
            "type": "scxml.block",
          },
        ]
      `);
    });
  });

  describe('compileSCXML - eventless transitions (always)', () => {
    it('should convert eventless transitions to always', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="a">
          <state id="a">
            <transition target="b"/>
          </state>
          <state id="b"/>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.a.always)).toMatchInlineSnapshot(`
        [
          {
            "_scxml": {
              "type": "external",
            },
            "reenter": true,
            "target": [
              "#b",
            ],
          },
        ]
      `);
    });
  });

  describe('compileSCXML - internal vs external transitions', () => {
    it('should mark external transitions with reenter: true', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="parent">
          <state id="parent">
            <transition event="EXTERNAL" type="external" target="parent"/>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.parent.on!['*']))
        .toMatchInlineSnapshot(`
          {
            "_scxml": {
              "eventDescriptors": [
                "EXTERNAL",
              ],
              "type": "external",
            },
            "reenter": true,
            "target": [
              "#parent",
            ],
          }
        `);
    });

    it('should not mark internal transitions with reenter', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="parent">
          <state id="parent">
            <transition event="INTERNAL" type="internal"/>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.parent.on!['*']))
        .toMatchInlineSnapshot(`
        {
          "_scxml": {
            "eventDescriptors": [
              "INTERNAL",
            ],
          },
        }
      `);
    });
  });

  describe('compileSCXML - send actions', () => {
    it('should convert send with target="#_internal" as raise', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="a">
          <state id="a">
            <transition event="TRIGGER">
              <send event="INTERNAL_EVENT" target="#_internal"/>
            </transition>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.a.on!['*'])).toMatchInlineSnapshot(`
          {
            "_scxml": {
              "eventDescriptors": [
                "TRIGGER",
              ],
            },
            "actions": [
              {
                "event": "INTERNAL_EVENT",
                "target": "#_internal",
                "type": "scxml.raise",
              },
            ],
          }
        `);
    });

    it('should convert send with delay', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="a">
          <state id="a">
            <transition event="TRIGGER">
              <send event="DELAYED" delay="500ms"/>
            </transition>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.a.on!['*'])).toMatchInlineSnapshot(`
          {
            "_scxml": {
              "eventDescriptors": [
                "TRIGGER",
              ],
            },
            "actions": [
              {
                "delay": 500,
                "event": "DELAYED",
                "type": "scxml.raise",
              },
            ],
          }
        `);
    });
  });

  describe('compileSCXML - multiple events per transition', () => {
    it('should handle multiple events on a single transition', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="idle">
          <state id="idle">
            <transition event="START RESUME" target="active"/>
          </state>
          <state id="active"/>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.idle.on)).toMatchInlineSnapshot(`
        {
          "*": {
            "_scxml": {
              "eventDescriptors": [
                "START",
                "RESUME",
              ],
              "type": "external",
            },
            "reenter": true,
            "target": [
              "#active",
            ],
          },
        }
      `);
    });
  });

  describe('compileSCXML - history states', () => {
    it('should convert shallow history states', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="parent">
          <state id="parent" initial="child1">
            <history id="hist" type="shallow">
              <transition target="child1"/>
            </history>
            <state id="child1"/>
            <state id="child2"/>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.parent.states!.hist))
        .toMatchInlineSnapshot(`
        {
          "history": "shallow",
          "id": "hist",
          "target": "#child1",
          "type": "history",
        }
      `);
    });

    it('should convert deep history states', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="parent">
          <state id="parent" initial="child1">
            <history id="deepHist" type="deep"/>
            <state id="child1"/>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.parent.states!.deepHist))
        .toMatchInlineSnapshot(`
        {
          "history": "deep",
          "id": "deepHist",
          "type": "history",
        }
      `);
    });
  });

  describe('compileSCXML - delay parsing', () => {
    it('should parse millisecond delays', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="a">
          <state id="a">
            <transition event="GO">
              <send event="DELAYED" delay="100ms"/>
            </transition>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.a.on!['*'])).toMatchInlineSnapshot(`
        {
          "_scxml": {
            "eventDescriptors": [
              "GO",
            ],
          },
          "actions": [
            {
              "delay": 100,
              "event": "DELAYED",
              "type": "scxml.raise",
            },
          ],
        }
      `);
    });

    it('should parse second delays', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="a">
          <state id="a">
            <transition event="GO">
              <send event="DELAYED" delay="2s"/>
            </transition>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.a.on!['*'])).toMatchInlineSnapshot(`
        {
          "_scxml": {
            "eventDescriptors": [
              "GO",
            ],
          },
          "actions": [
            {
              "delay": 2000,
              "event": "DELAYED",
              "type": "scxml.raise",
            },
          ],
        }
      `);
    });

    it('should parse decimal second delays', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="a">
          <state id="a">
            <transition event="GO">
              <send event="DELAYED" delay="1.5s"/>
            </transition>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.a.on!['*'])).toMatchInlineSnapshot(`
        {
          "_scxml": {
            "eventDescriptors": [
              "GO",
            ],
          },
          "actions": [
            {
              "delay": 1500,
              "event": "DELAYED",
              "type": "scxml.raise",
            },
          ],
        }
      `);
    });

    it('should parse ISO8601 delays', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="a">
          <state id="a">
            <transition event="GO">
              <send event="DELAYED" delay="PT1.5S"/>
            </transition>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(toPortableJSON(json.states!.a.on!['*'])).toMatchInlineSnapshot(`
        {
          "_scxml": {
            "eventDescriptors": [
              "GO",
            ],
          },
          "actions": [
            {
              "delay": 1500,
              "event": "DELAYED",
              "type": "scxml.raise",
            },
          ],
        }
      `);
    });
  });

  describe('compileSCXML - state ID sanitization', () => {
    it('should sanitize state IDs with dots', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="state.one">
          <state id="state.one">
            <transition event="GO" target="state.two"/>
          </state>
          <state id="state.two"/>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      // Dots are replaced with $
      expect(json._scxmlInitial?.targets).toEqual(['#state$one']);
      expect(toPortableJSON(json.states)).toMatchInlineSnapshot(`
        {
          "state$one": {
            "id": "state$one",
            "on": {
              "*": {
                "_scxml": {
                  "eventDescriptors": [
                    "GO",
                  ],
                  "type": "external",
                },
                "reenter": true,
                "target": [
                  "#state$two",
                ],
              },
            },
          },
          "state$two": {
            "id": "state$two",
          },
        }
      `);
    });

    it('should sanitize nested state IDs with dots (foo.bar.baz → foo$bar$baz)', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="foo.bar">
          <state id="foo.bar" initial="baz.qux">
            <state id="baz.qux"/>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(json._scxmlInitial?.targets).toEqual(['#foo$bar']);
      expect(toPortableJSON(json.states)).toMatchInlineSnapshot(`
        {
          "foo$bar": {
            "_scxmlInitial": {
              "targets": [
                "#baz$qux",
              ],
            },
            "id": "foo$bar",
            "states": {
              "baz$qux": {
                "id": "baz$qux",
              },
            },
          },
        }
      `);
    });
  });

  describe('compileSCXML - state IDs', () => {
    it('should set id on root state', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" name="myMachine" initial="idle">
          <state id="idle"/>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(json.id).toBe('myMachine');
    });

    it('should set id on child states', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="a">
          <state id="a">
            <transition event="GO" target="b"/>
          </state>
          <state id="b"/>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(json.states!.a.id).toBe('a');
      expect(json.states!.b.id).toBe('b');
    });

    it('should set id on nested states (using direct id, not path)', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="parent">
          <state id="parent" initial="child">
            <state id="child"/>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(json.states!.parent.id).toBe('parent');
      expect(json.states!.parent.states!.child.id).toBe('child');
    });

    it('should set id on history states', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="parent">
          <state id="parent" initial="child1">
            <history id="hist"/>
            <state id="child1"/>
          </state>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(json.states!.parent.states!.hist.id).toBe('hist');
    });

    it('should set id on final states', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="active">
          <state id="active">
            <transition event="DONE" target="complete"/>
          </state>
          <final id="complete"/>
        </scxml>
      `;

      const json = compileSCXML(scxml);

      expect(json.states!.complete.id).toBe('complete');
    });
  });

  describe('createMachineFromSCXML', () => {
    it('should create a machine with correct structure', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="idle">
          <state id="idle">
            <transition event="START" target="running"/>
          </state>
          <state id="running"/>
        </scxml>
      `;

      const machine = createMachineFromSCXML(scxml);

      expect(machine.root).toBeDefined();
      expect(machine.root.states.idle).toBeDefined();
      expect(machine.root.states.running).toBeDefined();
    });

    it('should create a machine with context from datamodel', () => {
      const scxml = `
        <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="idle">
          <datamodel>
            <data id="count" expr="42"/>
          </datamodel>
          <state id="idle"/>
        </scxml>
      `;

      const machine = createMachineFromSCXML(scxml);

      const [snapshot] = initialTransition(machine);

      expect(snapshot.context).toEqual({ count: 42 });
    });
  });
});

describe('SCXML done event descriptors', () => {
  it('compiles done.invoke.<id> and done.state.<id> to category types with matches', () => {
    const json = compileSCXML(`
      <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="a">
        <state id="a">
          <transition event="done.invoke.child done.state.a done.invoke" target="b"/>
        </state>
        <final id="b"/>
      </scxml>
    `);

    expect(
      toPortableJSON((json.states!.a.on!['*'] as any)._scxml.eventDescriptors)
    ).toEqual([
      { type: 'xstate.done.actor', matches: { actorId: 'child' } },
      { type: 'xstate.done.state', matches: { stateId: 'a' } },
      'xstate.done.actor'
    ]);
  });

  it('matches done.state.<id> for dotted state ids', () => {
    const machine = createMachineFromSCXML(`
      <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="p.q">
        <state id="p.q" initial="p1">
          <state id="p1">
            <transition event="go" target="p2"/>
          </state>
          <final id="p2"/>
          <transition event="done.state.p.q" target="right"/>
        </state>
        <final id="right"/>
      </scxml>
    `);
    const [initial] = initialTransition(machine);
    const [next] = transition(machine, initial, { type: 'go' });
    expect(next.value).toBe('right');
  });

  it('matches done.state.<id> by stateId', () => {
    const machine = createMachineFromSCXML(`
      <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="p">
        <state id="p" initial="p1">
          <state id="p1">
            <transition event="go" target="p2"/>
          </state>
          <final id="p2"/>
          <transition event="done.state.other" target="wrong"/>
          <transition event="done.state.p" target="right"/>
        </state>
        <final id="wrong"/>
        <final id="right"/>
      </scxml>
    `);
    const [initial] = initialTransition(machine);
    const [next] = transition(machine, initial, { type: 'go' });
    expect(next.value).toBe('right');
  });
});

describe('SCXML In() conditions', () => {
  it.each([
    "In('a.done')",
    "(In('a.done'))",
    "In('a.done') &amp;&amp; In('b-done')",
    "(In('a.done') &amp;&amp; In('b-done'))",
    "In('b-done') &amp;&amp; !In('a.start')",
    "!In('a.start') &amp;&amp; !In('b-start')",
    "In('a.done') // comment",
    "!In('a.start') // comment"
  ])('evaluates the condition %s against the active states', (cond) => {
    const machine = createMachineFromSCXML(`
      <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="p">
        <parallel id="p">
          <transition cond="${cond}" target="joined"/>
          <state id="a">
            <state id="a.start"><transition event="A" target="a.done"/></state>
            <state id="a.done"/>
          </state>
          <state id="b">
            <state id="b-start"><transition event="B" target="b-done"/></state>
            <state id="b-done"/>
          </state>
        </parallel>
        <state id="joined"/>
      </scxml>
    `);
    const [initial] = initialTransition(machine);
    const [afterB] = transition(machine, initial, { type: 'B' });
    expect(afterB.value).not.toBe('joined');
    const [afterA] = transition(machine, afterB, { type: 'A' });
    expect(afterA.value).toBe('joined');
  });
});
