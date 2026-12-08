# skills

Osyuu 的個人 Claude Code skill marketplace。

方法論走 [`mattpocock-skills`](https://github.com/mattpocock/skills)——訪談收斂、實作、
review、診斷、原型、交接都在那裡。**這個 marketplace 只放那邊沒有、或有但需要按自己
專案改的東西。**

## 安裝

必裝的是 `mattpocock-skills`，這裡的都是疊在它上面的選配：

```
/plugin install mattpocock-skills@claude-plugins-official

/plugin marketplace add osyuu/skills
/plugin install osyuu-harness@osyuu              # hooks，需要 uv
```

## Hooks（`osyuu-harness`）

| | |
|---|---|
| `git_gate` | 難以收回的 git 動作先問你：push（含強制、刪遠端 ref）、`reset --hard`、`clean -f`、`branch -D`、`checkout .`／`restore .` |
| `agent_model_gate` | sub-agent 不跑 Fable：明確指定、或主對話是 Fable 時沒指定 model／開 fork，都擋下並說明改法 |
| `session_context` | session 開始時注入全域規範（`harness/global-rules.md`），並把 git 狀態（分支、是否預設分支、領先落後、未 commit 數）當事實交給模型 |

hook 只當閘門、不當裁判，界線見 [`.out-of-scope/judge-hooks.md`](./.out-of-scope/judge-hooks.md)。

退役的 skill 已刪除，各自改用哪一支寫在刪除它們的 commit message。

## 用之前

`/plugin update` 要手動跑，開新 session 不會自動拉；而 skill 全文是在被叫用的那一刻抓進
對話的，所以改完要開新 session 或重新叫一次才會生效。
