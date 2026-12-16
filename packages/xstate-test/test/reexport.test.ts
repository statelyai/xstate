import * as renamed from '@statelyai/test';
import * as renamedEffectSchema from '@statelyai/test/effect-schema';
import * as renamedPaths from '@statelyai/test/paths';
import * as renamedPlaywright from '@statelyai/test/playwright';
import * as renamedSchema from '@statelyai/test/schema';
import * as renamedVitest from '@statelyai/test/vitest';
import * as deprecated from '@xstate/test';
import * as deprecatedEffectSchema from '@xstate/test/effect-schema';
import * as deprecatedPaths from '@xstate/test/paths';
import * as deprecatedPlaywright from '@xstate/test/playwright';
import * as deprecatedSchema from '@xstate/test/schema';
import * as deprecatedVitest from '@xstate/test/vitest';

const entryPoints = [
  ['.', deprecated, renamed],
  ['./paths', deprecatedPaths, renamedPaths],
  ['./schema', deprecatedSchema, renamedSchema],
  ['./effect-schema', deprecatedEffectSchema, renamedEffectSchema],
  ['./vitest', deprecatedVitest, renamedVitest],
  ['./playwright', deprecatedPlaywright, renamedPlaywright]
] as const;

describe('@xstate/test re-exports @statelyai/test', () => {
  it.each(entryPoints)('%s', (_, from, to) => {
    expect(Object.keys(from).sort()).toEqual(Object.keys(to).sort());
    expect(Object.keys(from).length).toBeGreaterThan(0);
    for (const key of Object.keys(to)) {
      expect((from as any)[key]).toBe((to as any)[key]);
    }
  });
});
