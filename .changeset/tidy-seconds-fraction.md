---
'xstate': patch
---

Bare seconds durations now keep sub-millisecond precision, matching the shorthand and ISO 8601 forms: `after: { '1.2345s': ... }` schedules 1234.5ms instead of truncating to 1234ms, and `'0.0005s'` schedules 0.5ms instead of 0.
