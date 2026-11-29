---
'xstate': patch
---

Use minutes, hours, and compound duration strings in XState delays and timeouts, such as `'60m'`, `'0.5h'`, and `'1h10m10s'`. Configured delay names still take precedence, and ISO 8601 durations still work.
