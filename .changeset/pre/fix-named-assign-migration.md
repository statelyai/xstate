---
'@xstate/codemod': patch
---

Inline supported named `assign` actions as context patches. Report assignments that could change behavior after conversion, such as `assign({ items: [] })`, for manual migration. Correct the `stateIn` migration hint to use the current transition state.
