# @xstate/scxml

## 1.0.0-beta.4

### Patch Changes

- e60512d: Inline SCXML scripts now run code inside CDATA sections and after XML comments. The importer also keeps all the text in `<donedata><content>`.
  
  ```xml
  <script><![CDATA[if (count < 1 && ready) { count = 2; }]]></script>
  ```
  
  With `count` set to `0` and `ready` set to `true`, the script used to leave `count` at `0`. It now sets `count` to `2`.
- 491a684: Parallel states keep each region's output until the last region finishes, including nested parallel regions.
  
  ```ts
  // The upload region finishes first with 'saved'. Validation finishes later.
  onDone: ({ event }) => {
    // Before, event.output.upload could be undefined.
    // Now, event.output.upload is 'saved'.
    return { target: 'ready' };
  }
  ```
  
  Graph traversal distinguishes snapshots with different region outputs. Existing Effect schemas preserve JSON region outputs.
  
  Imported SCXML parallel completion events leave `_event.data` undefined. Compound state completion still carries `<donedata>`.

## 1.0.0-beta.3

### Patch Changes

- ebc75cc: Fixed imported SCXML conditions that combine several `In(...)` calls, or that check a state entered earlier in the same step.
  
  ```xml
  <parallel id="checkout">
    <transition cond="In('paid') &amp;&amp; In('reserved')" target="shipping"/>
    <!-- ... -->
  </parallel>
  ```

## 1.0.0-beta.2

### Patch Changes

- fda13f0: Reduced bundle sizes for XState machines, SCXML imports, and Effect actors. Machine transitions that leave child actors unchanged allocate less memory.

## 1.0.0-beta.1

### Patch Changes

- 337d346: Reject seconds duration strings without a number, such as `s` and `.s`, instead of treating them as zero milliseconds. Async actors reject unparseable timeouts without starting work. Configured delays with those names still work, including zero-valued delays loaded from JSON or SCXML configuration.

## 1.0.0-beta.0

### Patch Changes

- 6cf6982: XState v6 enters beta. No further breaking changes are planned for APIs tagged `@public`; any that are needed will be called out with a migration path. APIs tagged `@experimental` may still change.

## 1.0.0-alpha.4

### Patch Changes

- 29ead0b: Clarify how imported SCXML machines differ from native XState v6 machines, including transition domains, event matching, error handling, and the supported execution profile.
  
  Fix SCXML executable content ordering: all state exits finish before selected transition content runs, and all transition content finishes before state entry. Scripts can mutate declared arrays and plain objects while preserving previous snapshots.

## 1.0.0-alpha.3

### Patch Changes

- 5b6df81: SCXML `done.invoke.<id>` and `done.state.<id>` transitions now match `xstate.done.actor` and `xstate.done.state` events by their `actorId` and `stateId`. Behavior is unchanged for SCXML documents.
- ceeebb0: An SCXML document without a `name` creates a machine without an `id` (`machine.id` is `''`) instead of one named `(machine)`, matching `createMachine`. The `_name` system variable is `''` for such documents.

## 1.0.0-alpha.2

### Minor Changes

- d2c518b: `In(...)` and `!In(...)` conditions convert to the `@xstate.stateIn` and `@xstate.not` guard types (previously `xstate.stateIn` and `xstate.not`).

## 1.0.0-alpha.1

### Minor Changes

- aa49aee: Add `@xstate/scxml`, which provides `createMachineFromSCXML(...)` (previously the `xstate/scxml` entry point).
  
  ```ts
  import { createMachineFromSCXML } from '@xstate/scxml';
  
  const machine = createMachineFromSCXML(scxmlString);
  ```
