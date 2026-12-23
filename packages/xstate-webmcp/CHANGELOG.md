# @xstate/webmcp

## 0.1.0-beta.4

### Patch Changes

- 4ba87a6: The `get_state` tool now rejects already-aborted calls before reading state. Errors thrown by `output` reject the tool promise.

## 0.1.0-beta.3

### Minor Changes

- c157b36: Event tools for events declared in a machine's `schemas.replies` now use `actor.ask(...)` and return the machine's reply. The tool call's `signal` cancels the wait. Other event tools are unchanged.

## 0.1.0-beta.2

### Patch Changes

- f0830c5: Custom tools whose `execute` function declares the context parameter no longer fail to typecheck with "Type instantiation is excessively deep and possibly infinite" on TypeScript 5.4 to 5.6 when the target is a large machine actor.
  
  ```ts
  createWebMCP(appActor, {
    events: [],
    tools: ({ tool }) => ({
      search_notes: tool({
        description: 'Search notes by keyword.',
        input: z.object({ value: z.string() }),
        execute: async ({ value }, { send, waitFor }) => {
          send({ type: 'search', value });
          return (await waitFor((s) => !s.hasTag('loading'))).context.notes;
        }
      })
    })
  });
  ```

## 0.1.0-beta.1

### Minor Changes

- 374005a: The `toolName` option now receives the event schema as its second argument, so a tool name can depend on the schema.
  
  ```ts
  createWebMCP(todoStore, {
    events: ['todo.*'],
    toolName: (eventType, schema) =>
      schema === todoStore.schemas?.events?.['todo.add']
        ? 'add_todo'
        : toToolName(eventType)
  });
  ```

## 0.1.0-beta.0

### Minor Changes

- 765220e: Add `@xstate/webmcp`, which exposes XState actors and `@xstate/store` stores as [WebMCP](https://webmachinelearning.github.io/webmcp/) tools. Each exposed event becomes a tool whose input schema comes from the event schema. Tool names are derived from event types (`checkout.confirm` becomes `checkout_confirm`), and the `toolName` option changes the mapping. For machine actors, tools are registered only while the current state handles their event. Custom tools can send several events and wait for a state.
  
  ```ts
  import { createWebMCP } from '@xstate/webmcp';
  
  const registration = createWebMCP(actor, {
    events: ['cart.*'],
    tools: ({ tool }) => ({
      quickCheckout: tool({
        description: 'Add the given items and start checkout.',
        input: z.object({ skus: z.array(z.string()) }),
        async execute({ skus }, { send, waitFor }) {
          for (const sku of skus) send({ type: 'cart.add', sku });
          send({ type: 'checkout.start' });
          await waitFor((s) => s.matches('checkout'));
          return { ok: true };
        }
      })
    })
  }).register();
  ```
