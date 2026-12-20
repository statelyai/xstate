"""Sismic

Choose Sismic when you need to inspect intermediate steps, check contracts or run a second statechart as a monitor. Choose XState Python when you need to replay a JSON definition, branch from a snapshot or hand effects to an actor or workflow host.

Porting a chart

Sismic 1.7.0 (https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/README.rst#L18-L32) uses YAML charts with Python expressions. Translate those expressions to Python handlers. XState’s JSON loader rejects executable expressions. Where the Sismic model mutates interpreter variables, return a context patch. For example, the elevator writes the requested floor to context, then takes eventless transitions until it arrives.

Sismic checks preconditions and postconditions on both states and transitions (https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/docs/contract.rst#L29-L47). XState Python checks machine invariants and transition postconditions. A Sismic property statechart (https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/docs/properties.rst#L18-L42) automatically receives interpreter notifications. The monitor examples here supply those observations as events. A final failure state means the monitor detected the intended violation.

Replay differences

The 17 cases use nine documentation models and eight YAML test fixtures. Each case links to its source and describes omissions. Timer cases inject the deliveries a clock would produce. Use a simulated clock with a running actor to test scheduling itself.

The event sequences were replayed against the pinned Sismic interpreter, advancing its clock for timer deliveries and wrapping heating observations in Sismic events. The writer (https://github.com/AlexandreDecan/sismic/blob/f429973ef3e98d064167762d40195345c677bbf4/docs/examples/writer_options.yaml#L9-L56) exposes an ordering difference. After enabling both styles, typing X and leaving, Sismic produces `[b][i]X[/b][/i]`. XState Python exits parallel regions in reverse document order and produces `[b][i]X[/i][/b]`. If output order matters, model closing both styles in a single handler.

Sismic clears its active configuration at root completion. XState retains the final state in the snapshot. The replay compares behavior at selected points and does not establish interpreter equivalence.
"""
