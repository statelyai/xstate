---
'@xstate/scxml': patch
---

Inline SCXML scripts now run code inside CDATA sections and after XML comments. The importer also keeps all the text in `<donedata><content>`.

```xml
<script><![CDATA[if (count < 1 && ready) { count = 2; }]]></script>
```

With `count` set to `0` and `ready` set to `true`, the script used to leave `count` at `0`. It now sets `count` to `2`.
