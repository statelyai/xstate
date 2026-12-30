---
'xstate': patch
---

Generic machine factories can now return a context update without a target. For example, when context and event data share a type parameter `T`, TypeScript accepts `replace: ({ event }) => ({ context: { data: event.data } })`.
