---
description: 看每個 agent 改了哪些檔案、為什麼改
disable-model-invocation: true
---

The agent-watch pane is opened by this plugin's hooks module, which answers this command before any model reads it. You are reading this, so the module is not loaded. Tell the user that the pane cannot open, and that `claude --debug` shows why.
