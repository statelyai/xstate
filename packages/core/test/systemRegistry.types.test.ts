import { z } from 'zod';
import {
  createActor,
  createMachine,
  createSystem,
  setup,
  type SystemRegistry
} from '../src/index.ts';

const model = createMachine({
  schemas: { context: z.object({ total: z.number() }) },
  context: { total: 0 }
});
const otherModel = createMachine({
  schemas: { context: z.object({ name: z.string() }) },
  context: { name: '' }
});

// Declares what the machine needs, without the system it will run in.
const step = createSystem<{ model: typeof model }>()
  .setup()
  .createMachine({
    on: {
      NEXT: ({ system }) => {
        system.get('model')?.getSnapshot().context.total satisfies
          | number
          | undefined;
      }
    }
  });

describe('running a machine in a system with a declared registry', () => {
  it('accepts a system that has every actor the machine declares', () => {
    createSystem({ registry: { model } }).createActor(step);
    createSystem({ registry: { model, extra: otherModel } }).createActor(step);
    createSystem({ registry: { model } }).createActor(step, {
      id: 'step'
    });
  });

  it('rejects a system that is missing a declared actor', () => {
    const system = createSystem({ registry: { extra: otherModel } });
    // @ts-expect-error `model` is not in the registry
    system.createActor(step);
  });

  it('rejects a system with a different actor under a declared key', () => {
    const system = createSystem({ registry: { model: otherModel } });
    // @ts-expect-error `model` is another machine
    system.createActor(step);
    // @ts-expect-error `provide(...)` keeps the declared registry
    system.createActor(step.provide({}));
  });

  it('checks machines registered in `actors`', () => {
    const parent = setup({ actors: { step } }).createMachine({
      invoke: { src: 'step' }
    });
    const grandparent = setup({ actors: { parent } }).createMachine({});
    createSystem({ registry: { model } }).createActor(grandparent);
    const system = createSystem({ registry: { model: otherModel } });
    // @ts-expect-error `step` needs another `model`
    system.createActor(parent);
    // @ts-expect-error `step` needs another `model`
    system.createActor(grandparent);
  });

  it('keeps the registry declared before `extend(...)`', () => {
    const extended = createSystem<{ model: typeof model }>()
      .setup()
      .extend({ guards: { yes: () => true } })
      .createMachine({});
    // @ts-expect-error `model` is another machine
    createSystem({ registry: { model: otherModel } }).createActor(extended);
  });

  it('does not check without a registry on both sides', () => {
    createSystem().createActor(step);
    createActor(step);
    createSystem({ registry: { model } }).createActor(createMachine({}));
    createSystem({ registry: { model } }).createActor(
      setup().createMachine({})
    );
    createSystem({ registry: { model } as SystemRegistry }).createActor(step);
  });

  it('still checks required input', () => {
    const needsInput = createSystem<{ model: typeof model }>()
      .setup()
      .createMachine({ schemas: { input: z.object({ id: z.string() }) } });
    const system = createSystem({ registry: { model } });
    system.createActor(needsInput, { input: { id: '1' } });
    // @ts-expect-error input is required
    system.createActor(needsInput);
  });
});
