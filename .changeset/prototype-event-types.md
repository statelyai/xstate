---
'@xstate/store': patch
---

Unhandled events named after `Object.prototype` members (such as `toString` or `constructor`) are now ignored instead of being treated as transitions, and `validateSchemas` reports them as unknown events. Events explicitly defined with those names still work.
