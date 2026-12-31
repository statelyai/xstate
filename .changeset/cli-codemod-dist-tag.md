---
'xstate': patch
---

`xstate migrate`, `xstate baseline`, and `xstate verify` now resolve the matching `@xstate/codemod` prerelease dist-tag from the installed `xstate` version instead of always fetching `@xstate/codemod@latest`.
