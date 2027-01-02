---
'xstate': patch
---

The migration tools use the same prerelease tag as the installed XState CLI.

```sh
# With XState 6 beta, this used to run @xstate/codemod@latest.
# It now runs @xstate/codemod@beta.
xstate migrate src --dry
```
