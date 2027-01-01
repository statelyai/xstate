# @xstate/svelte

This package contains utilities for using [XState](https://github.com/statelyai/xstate) with [Svelte](https://github.com/sveltejs/svelte).

- [Read the full documentation in the XState docs](https://stately.ai/docs/xstate/v6/svelte/use-machine).
- [Read our contribution guidelines](https://github.com/statelyai/xstate/blob/next/CONTRIBUTING.md).

## Quick Start

1. Install `xstate` and `@xstate/svelte`:

```bash
npm i xstate@beta @xstate/svelte@beta
```

2. Import `useMachine`

```svelte
<script>
  import { useMachine } from '@xstate/svelte';
  import { createMachine } from 'xstate';

  const toggleMachine = createMachine({
    id: 'toggle',
    initial: 'inactive',
    states: {
      inactive: {
        on: { TOGGLE: { target: 'active' } }
      },
      active: {
        on: { TOGGLE: { target: 'inactive' } }
      }
    }
  });

  const { snapshot, send } = useMachine(toggleMachine);
</script>

<button on:click={() => send({ type: 'TOGGLE' })}>
  {$snapshot.value === 'inactive'
    ? 'Click to activate'
    : 'Active! Click to deactivate'}
</button>
```
