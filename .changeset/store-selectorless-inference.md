---
'@xstate/store-angular': patch
'@xstate/store-vue': patch
---

Selectorless `injectStore(store)` and `useSelector(store)` calls now infer the store snapshot type instead of `unknown`.
