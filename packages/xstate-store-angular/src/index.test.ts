import { describe, expect, it } from 'vitest';
import { Component, effect } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { createStore, createAtom, injectStore } from './index.ts';

describe('@xstate/store-angular', () => {
  describe('injectStore', () => {
    it('should select state using a selector', () => {
      const store = createStore({
        context: { count: 0, ignored: 1 },
        on: {}
      });

      @Component({
        template: `<p>Count: {{ count() }}</p>`,
        standalone: true
      })
      class TestComponent {
        count = injectStore(store, (state) => state.context.count);
      }

      const fixture = TestBed.createComponent(TestComponent);
      fixture.detectChanges();

      expect(fixture.nativeElement.textContent).toContain('Count: 0');
    });

    it('should update when store changes', () => {
      const store = createStore({
        context: { count: 0 },
        on: {
          inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
        }
      });

      @Component({
        template: `
          <p id="count">{{ count() }}</p>
          <button id="increment" (click)="increment()">+</button>
        `,
        standalone: true
      })
      class TestComponent {
        count = injectStore(store, (state) => state.context.count);

        increment() {
          store.send({ type: 'inc' });
        }
      }

      const fixture = TestBed.createComponent(TestComponent);
      fixture.detectChanges();

      const debugElement = fixture.debugElement;

      expect(
        debugElement.query(By.css('#count')).nativeElement.textContent
      ).toBe('0');

      debugElement
        .query(By.css('#increment'))
        .triggerEventHandler('click', null);

      fixture.detectChanges();
      expect(
        debugElement.query(By.css('#count')).nativeElement.textContent
      ).toBe('1');
    });

    it('should only re-render when selected state changes', () => {
      const store = createStore({
        context: { selected: 0, ignored: 1 },
        on: {
          updateSelected: (ctx) => ({ ...ctx, selected: 10 }),
          updateIgnored: (ctx) => ({ ...ctx, ignored: 10 })
        }
      });

      let effectCount = 0;

      @Component({
        template: `
          <p id="value">{{ value() }}</p>
          <button id="updateSelected" (click)="updateSelected()">
            Update selected
          </button>
          <button id="updateIgnored" (click)="updateIgnored()">
            Update ignored
          </button>
        `,
        standalone: true
      })
      class TestComponent {
        value = injectStore(store, (state) => state.context.selected);

        constructor() {
          effect(() => {
            console.log(this.value());
            effectCount++;
          });
        }

        updateSelected() {
          store.send({ type: 'updateSelected' });
        }

        updateIgnored() {
          store.send({ type: 'updateIgnored' });
        }
      }

      const fixture = TestBed.createComponent(TestComponent);
      fixture.detectChanges();

      const debugElement = fixture.debugElement;

      expect(fixture.nativeElement.textContent).toContain('0');
      expect(effectCount).toBe(1);

      debugElement
        .query(By.css('#updateSelected'))
        .triggerEventHandler('click', null);

      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('10');
      expect(effectCount).toBe(2);

      debugElement
        .query(By.css('#updateIgnored'))
        .triggerEventHandler('click', null);

      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('10');
      expect(effectCount).toBe(2); // No re-render for ignored field
    });

    it('should use custom comparison function', () => {
      const store = createStore({
        context: { items: [1, 2] },
        on: {
          same: (ctx) => ({ ...ctx, items: [1, 2] }),
          different: (ctx) => ({ ...ctx, items: [3, 4] })
        }
      });

      let effectCount = 0;

      @Component({
        template: `
          <p id="items">{{ items() }}</p>
          <button id="same" (click)="sendSame()">Same</button>
          <button id="different" (click)="sendDifferent()">Different</button>
        `,
        standalone: true
      })
      class TestComponent {
        items = injectStore(
          store,
          (state) => state.context.items,
          (a, b) => JSON.stringify(a) === JSON.stringify(b)
        );

        constructor() {
          effect(() => {
            console.log(this.items());
            effectCount++;
          });
        }

        sendSame() {
          store.send({ type: 'same' });
        }

        sendDifferent() {
          store.send({ type: 'different' });
        }
      }

      const fixture = TestBed.createComponent(TestComponent);
      fixture.detectChanges();

      const debugElement = fixture.debugElement;

      expect(effectCount).toBe(1); // Initial

      debugElement.query(By.css('#same')).triggerEventHandler('click', null);
      fixture.detectChanges();
      expect(effectCount).toBe(1); // Same content, should not trigger

      debugElement
        .query(By.css('#different'))
        .triggerEventHandler('click', null);
      fixture.detectChanges();
      expect(effectCount).toBe(2); // Different content
    });

    it('should select the full snapshot when no selector is provided', () => {
      const store = createStore({
        context: { count: 0 },
        on: {
          inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
        }
      });

      @Component({
        template: `<p id="count">{{ snapshot().context.count }}</p>`,
        standalone: true
      })
      class TestComponent {
        snapshot = injectStore(store);
      }

      const fixture = TestBed.createComponent(TestComponent);
      fixture.detectChanges();

      const snapshot = fixture.componentInstance.snapshot;
      snapshot().context.count satisfies number;
      // @ts-expect-error count is number, not string
      snapshot().context.count satisfies string;

      expect(
        fixture.debugElement.query(By.css('#count')).nativeElement.textContent
      ).toBe('0');

      store.send({ type: 'inc' });
      fixture.detectChanges();

      expect(
        fixture.debugElement.query(By.css('#count')).nativeElement.textContent
      ).toBe('1');
    });

    it('should support a custom comparison function without a selector', () => {
      const store = createStore({
        context: { count: 0, ignored: 0 },
        on: {
          updateIgnored: (ctx) => ({ ...ctx, ignored: ctx.ignored + 1 }),
          inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
        }
      });

      let effectCount = 0;

      @Component({
        template: `<p id="count">{{ snapshot().context.count }}</p>`,
        standalone: true
      })
      class TestComponent {
        snapshot = injectStore(store, undefined, (a, b) => {
          a.context.count satisfies number;
          b.context.count satisfies number;
          return a.context.count === b.context.count;
        });

        constructor() {
          effect(() => {
            this.snapshot();
            effectCount++;
          });
        }
      }

      const fixture = TestBed.createComponent(TestComponent);
      fixture.detectChanges();

      expect(effectCount).toBe(1);
      expect(
        fixture.debugElement.query(By.css('#count')).nativeElement.textContent
      ).toBe('0');

      store.send({ type: 'updateIgnored' });
      fixture.detectChanges();
      expect(effectCount).toBe(1);

      store.send({ type: 'inc' });
      fixture.detectChanges();
      expect(effectCount).toBe(2);
      expect(
        fixture.debugElement.query(By.css('#count')).nativeElement.textContent
      ).toBe('1');
    });

    it('should infer 2-arg selector, explicit generics, and reject union selectors', () => {
      const store = createStore({
        context: { count: 0 },
        on: {}
      });

      TestBed.runInInjectionContext(() => {
        const count = injectStore(store, (s) => s.context.count);
        count() satisfies number;
        expect(count()).toBe(0);

        const explicitCount = injectStore<typeof store, number>(
          store,
          (s) => s.context.count
        );
        explicitCount() satisfies number;
        expect(explicitCount()).toBe(0);

        const explicitSnapshot = injectStore<typeof store>(store);
        explicitSnapshot().context.count satisfies number;
        expect(explicitSnapshot().context.count).toBe(0);

        const checkUnionSelector = (
          maybeSelector:
            | ((s: ReturnType<typeof store.get>) => number)
            | undefined
        ) => {
          injectStore(store, maybeSelector);
        };
        checkUnionSelector(undefined);
      });
    });

    it('should support selectorless calls with two explicit type arguments', () => {
      const store = createStore({
        context: { count: 0, label: 'ready' },
        on: {
          inc: (ctx) => ({ ...ctx, count: ctx.count + 1 }),
          rename: (ctx) => ({ ...ctx, label: 'updated' })
        }
      });

      type Snapshot = ReturnType<typeof store.get>;
      type CountSnapshot = { context: { count: number } };

      TestBed.runInInjectionContext(() => {
        const explicitOneArgCompared = injectStore<typeof store>(
          store,
          undefined,
          (a, b) => {
            a.context.count satisfies number;
            b.context.count satisfies number;
            return a.context.count === b.context.count;
          }
        );
        explicitOneArgCompared().context.count satisfies number;
        expect(explicitOneArgCompared().context.count).toBe(0);

        const omittedSelector = injectStore<typeof store, Snapshot>(store);
        omittedSelector().context.count satisfies number;
        // @ts-expect-error count is number, not string
        omittedSelector().context.count satisfies string;
        expect(omittedSelector().context.count).toBe(0);

        const undefinedSelector = injectStore<typeof store, Snapshot>(
          store,
          undefined
        );
        undefinedSelector().context.count satisfies number;
        // @ts-expect-error count is number, not string
        undefinedSelector().context.count satisfies string;
        expect(undefinedSelector().context.count).toBe(0);

        const comparedSnapshot = injectStore<typeof store, Snapshot>(
          store,
          undefined,
          (a, b) => {
            a.context.count satisfies number;
            b.context.count satisfies number;
            return a.context.count === b.context.count;
          }
        );
        comparedSnapshot().context.count satisfies number;
        // @ts-expect-error count is number, not string
        comparedSnapshot().context.count satisfies string;
        expect(comparedSnapshot().context.count).toBe(0);

        const supertypeOmitted = injectStore<typeof store, CountSnapshot>(
          store
        );
        supertypeOmitted().context.count satisfies number;
        // @ts-expect-error count is number, not string
        supertypeOmitted().context.count satisfies string;
        // @ts-expect-error label is not on CountSnapshot
        supertypeOmitted().context.label;
        expect(supertypeOmitted().context.count).toBe(0);

        const supertypeUndefined = injectStore<typeof store, CountSnapshot>(
          store,
          undefined
        );
        supertypeUndefined().context.count satisfies number;
        // @ts-expect-error count is number, not string
        supertypeUndefined().context.count satisfies string;
        expect(supertypeUndefined().context.count).toBe(0);

        const supertypeCompared = injectStore<typeof store, CountSnapshot>(
          store,
          undefined,
          (a, b) => {
            a.context.count satisfies number;
            b.context.count satisfies number;
            return a.context.count === b.context.count;
          }
        );
        supertypeCompared().context.count satisfies number;
        expect(supertypeCompared().context.count).toBe(0);

        const unknownOmitted = injectStore<typeof store, unknown>(store);
        unknownOmitted() satisfies unknown;
        // @ts-expect-error unknown is not assignable to number
        unknownOmitted() satisfies number;
        expect(unknownOmitted()).toBe(store.get());

        const unknownUndefined = injectStore<typeof store, unknown>(
          store,
          undefined
        );
        unknownUndefined() satisfies unknown;
        // @ts-expect-error unknown is not assignable to number
        unknownUndefined() satisfies number;
        expect(unknownUndefined()).toBe(store.get());

        const unknownCompared = injectStore<typeof store, unknown>(
          store,
          undefined,
          (a, b) => {
            a satisfies unknown;
            b satisfies unknown;
            // @ts-expect-error a is unknown, not number
            a satisfies number;
            // @ts-expect-error b is unknown, not number
            b satisfies number;
            return a === b;
          }
        );
        unknownCompared() satisfies unknown;
        expect(unknownCompared()).toBe(store.get());

        store.send({ type: 'rename' });
        expect(omittedSelector().context.label).toBe('updated');
        expect(comparedSnapshot().context.label).toBe('ready');

        store.send({ type: 'inc' });
        expect(omittedSelector().context.count).toBe(1);
        expect(comparedSnapshot().context.count).toBe(1);
        expect(comparedSnapshot().context.label).toBe('updated');

        // @ts-expect-error number is not a snapshot supertype of store
        injectStore<typeof store, number>(store);

        // @ts-expect-error number is not a snapshot supertype of store
        injectStore<typeof store, number>(store, undefined);

        const checkExplicitUnionSelector = (
          maybeIdentity: ((s: Snapshot) => Snapshot) | undefined
        ) => {
          injectStore<typeof store, Snapshot>(store, maybeIdentity);
        };
        checkExplicitUnionSelector(undefined);
      });
    });
  });

  describe('re-exports', () => {
    it('should re-export createStore from @xstate/store', () => {
      expect(createStore).toBeDefined();
      const store = createStore({
        context: { value: 'test' },
        on: {}
      });
      expect(store.get().context.value).toBe('test');
    });

    it('should re-export createAtom from @xstate/store', () => {
      expect(createAtom).toBeDefined();
      const atom = createAtom(123);
      expect(atom.get()).toBe(123);
    });
  });
});

it('includes the full snapshot when the selector can be undefined', () => {
  const store = createStore({ context: { count: 0 }, on: {} });
  const check = (
    selector: ((snapshot: ReturnType<typeof store.get>) => number) | undefined
  ) => {
    const result = injectStore(store, selector)();
    result satisfies number | ReturnType<typeof store.get>;
    // @ts-expect-error The result can also be the full snapshot.
    result satisfies number;
  };
  void check;
});

it('keeps an explicitly selected function type without a selector', () => {
  type Fn = () => number;
  const check = (store: import('@xstate/store').Readable<Fn>) => {
    const value = injectStore<typeof store, Fn | undefined>(store, undefined)();
    value satisfies Fn | undefined;
  };
  void check;
});
