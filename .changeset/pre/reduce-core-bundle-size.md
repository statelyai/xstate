---
'xstate': patch
---

Reduced the minified and gzipped bundle size of `xstate` (a minimal `createMachine` + `createActor` bundle drops from `29.88 kB` to `27.80 kB` gzip with esbuild, and `28.77 kB` to `26.83 kB` gzip with terser) with no public API or behavior changes.
