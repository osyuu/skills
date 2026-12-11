# skills

Osyuu 的個人 Claude Code skill marketplace。

方法論來自兩個上游：需求訪談走 [`mattpocock-skills`](https://github.com/mattpocock/skills) 的 `grilling`，
結論寫回專案的規格文件；實作走 [`pstack`](https://github.com/cursor/plugins/tree/main/pstack) 的 `poteto-mode`，
交付前用它的 `interrogate` 對照規格審查。分工寫在 `harness/global-rules.md` 的 Workflow 一節。
**這個 marketplace 只放上游沒有、或有但需要按自己專案改的東西。**

## 安裝

```sh
git clone https://github.com/osyuu/skills <任意路徑>
sh <任意路徑>/bootstrap/install.sh
```

plugin 清單只有一份：`bootstrap/install.sh` 的 `PLUGINS`。腳本補裝缺的、更新已裝的，
並列出清單外多出來的。`osyuu-harness` 把 `mattpocock-skills` 與 `ui-ux-pro-max` 宣告成依賴，只裝它也會帶進來。細節見 [`bootstrap/README.md`](./bootstrap/README.md)。

## Hooks（`osyuu-harness`）

| | |
|---|---|
| `git_gate` | 救不回來的 git 動作先問你：強制 push、刪遠端 ref、`reset --hard`、`clean -f`、`checkout .`／`restore .`。commit message 不符 Conventional Commits 就擋下並說明改法。一般 push 與其餘 git 一律放行 |
| `agent_model_gate` | sub-agent 不跑 Fable：明確指定、或主對話是 Fable 時沒指定 model／開 fork，都擋下並說明改法 |
| `session_context` | session 開始時注入全域規範（`harness/global-rules.md`） |

hook 只當閘門、不當裁判，界線見 [`.out-of-scope/judge-hooks.md`](./.out-of-scope/judge-hooks.md)。

退役的 skill 已刪除，各自改用哪一支寫在刪除它們的 commit message。

## 用之前

更新會自己發生：`install.sh` 替第三方 marketplace 開了 `autoUpdate`，互動 session 送出第一則訊息後十分鐘內拉新版；要立刻更新就重跑 `install.sh`。而 skill 全文是在被叫用的
那一刻抓進對話的，所以更新後要開新 session 或重新叫一次才會生效。
