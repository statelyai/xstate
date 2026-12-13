"""Prefect

Use Prefect when a worker must schedule Python functions, persist task results and retry failures. Use XState when the application must decide whether an event is legal in the current state or replay an interaction without running the underlying tasks.

Prefect distinguishes the name and type of a run state (https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/docs/v3/concepts/states.mdx#L27-L59). Both `Running` and `Retrying` have type `RUNNING`. In XState the author chooses the state names. An XState final state named `Failed` gives the actor status `done` because the model finished. Inspect the state value or output to determine the business result.

What changes in a port

- Prefect waits for upstream futures (https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/docs/v3/how-to-guides/workflows/run-work-concurrently.mdx#L326-L359) and schedules dependent tasks. In `task-dependencies`, two parallel regions wait for completion events. A host must still submit the work.
- Prefect can decide whether to retry from the exception (https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/docs/v3/how-to-guides/workflows/retries.mdx#L101-L137). In `http-retry`, the event carries the failure category. The retry decision and remaining budget are visible in a snapshot.
- Prefect records commits by key (https://github.com/PrefectHQ/prefect/blob/d205e38bcb0603b0e3e78f6da060bacfd5d2aace/docs/v3/advanced/transactions.mdx#L262-L304). A context flag in `transaction-key` demonstrates the decision to skip a repeated write. A production workflow needs shared storage and coordination across workers.

The 18 cases translate seven upstream example flows and eleven documented scenarios. They replay control decisions and selected data updates with supplied outcomes. They do not execute Prefect, start workers, persist results, or reproduce distributed scheduling.
"""
