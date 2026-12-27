# bootstrap — 新機器的全域環境

```sh
git clone https://github.com/osyuu/skills <任意路徑>   # 路徑自己挑，腳本從自己的位置推導
sh <任意路徑>/bootstrap/install.sh                  # --dry-run 可先看
```

裝好 marketplace 與 plugin 清單並更新到最新，把 statusline 與 UI 排版規則接成 symlink，合併 settings，補上共用的 MCP server。
平常不必為了更新重跑：它替第三方 marketplace 開了 `autoUpdate`。**要立刻更新時就重跑這支**：它先刷新 marketplace 再 update，單跑 `/plugin update` 會拿舊副本比對。
全域規範不在這裡：它在 `harness/global-rules.md`，由 `osyuu-harness` 的 SessionStart hook 注入，
重跑本腳本只拿得到已推上去的版本。`~/.claude/CLAUDE.md` 留給本機自己的規則。
idempotent，可重跑。

## 為什麼全域規範不用 symlink

symlink 讓全域規範跟著 clone 的分支走：切到 feature 分支改到一半，所有 session 讀的就是半成品。
clone 一搬或刪，規範整份消失且不報錯；Edit/Write 工具不寫穿 symlink；Cowork 直接跳過
symlink 的 `~/.claude/CLAUDE.md`。改由 plugin 注入後，只有推上去的版本會到各台機器。

`statusline.sh` 仍是 symlink，但指向 osyuu marketplace 的本機副本（`~/.claude/plugins/marketplaces/osyuu/`），
不是這個 clone：它隨 `autoUpdate` 更新，同樣只有推上去的版本會生效。改它時要先試，直接把 JSON 餵給 clone 裡的那支。

`harness/rules/ui-layout.md` 也是這樣連到 `~/.claude/rules/`：plugin 附帶不了 rules，而放進全域規範會讓不寫 UI 的 session 也載入。
它的 `paths:` 讓 Claude 讀寫 `.dart`、`.swift`、`.css` 等檔案時才載入。每台機器重跑一次 install.sh 才會有連結，之後的修改隨 `autoUpdate` 更新。

## settings 的合併規則

`settings.fragment.json` 不含 `enabledPlugins` 與 `extraKnownMarketplaces`（那兩個由
plugin CLI 管），唯一的例外是第三方 marketplace 的 `autoUpdate`，由第 4 段逐條打開。合併時：缺的鍵補上、dict 逐鍵補、**純量衝突保留本機的值並印出來**，
不自動覆蓋——那台機器可能刻意設了別的。

**片段只放跨機通用的。** 只有某一台裝了的 skill、某個客戶或公司專屬的工具，
它們的 override 不要放進來——那些設定在別台是空轉，而且會讓人以為那些 skill 該存在。
單機限定的設定直接改那台的 `~/.claude/settings.json`，別回寫進片段。

## MCP server 的分層

`mcp.fragment.json` 是每台都要的 MCP server，第 5 段照它用 `claude mcp add-json -s user` 加進 user scope。
規則同 settings：**缺的才加，已有同名的不改**；片段裡的鍵跟本機不同就印出來、保留本機。

| 層 | 放哪裡 |
|---|---|
| 每台都要 | `mcp.fragment.json` |
| 只有某一台要 | 那台自己 `claude mcp add -s user`，不回寫片段 |
| 只有某個專案要 | 在該專案裡 `claude mcp add`（local scope），或該 repo 的 `.mcp.json` |

**片段裡不放金鑰。** 需要 API key 的 server 不進片段，或只用 OAuth 的版本（`/mcp` 登入，每台各登一次）。
從片段拿掉一個 server，install 不會替各台移除；第 5 段會把它列在「片段外的 user scope server」裡，附上移除指令。

## 這裡不涵蓋的

- **每個 repo 各跑一次 `/pstack:setup-pstack`**。模型設定寫在這台機器的 `~/.claude/rules/pstack-models.md`，
  跨 repo 共用；後半段會問要不要替該 repo 產生驗證用的 skill，這部分才是每個 repo 各自的。
  matt 的 `setup-matt-pocock-skills` 不用跑：它設定的 issue tracker 只有 `to-spec`、`to-tickets`、
  `triage`、`wayfinder`、`code-review` 會讀，而工作流程只用到 `grilling`（見 `harness/global-rules.md` 的 Workflow）。

- **移除清單外的 plugin**：install.sh 第 6 段會列出裝了但不在 `PLUGINS` 裡的 plugin 與對應的
  uninstall 指令，但不代為移除。從舊版升上來的機器、或清單剛拿掉一支時，照列出的指令清一次。
  **不清的話它們仍然載入、description 仍佔清單預算**，而且沒有任何錯誤訊息。
- 專案自己的 `CLAUDE.md`。
- `~/.claude/skills/` 底下的本機 skill——那些不跟 plugin 走，要自己搬。

## 新 session 驗收

install.sh 驗不到 session 裡的事。harness 裝好或更新後，開新 session 照這四項看：

1. 問模型上下文裡有沒有 osyuu-harness 的全域規範。
2. 叫它在沒設 `osyuu.commitPattern` 的 repo 跑 `git commit --dry-run -m "bad"`：要被 osyuu-harness 擋下並說明改法；`git push --force` 之類的危險動作不歸它管，不會跳確認框。
3. 叫它用 `model: fable` 開一個 sub-agent：要被擋下並說明改法。
4. 有裝 Xcode 的機器，叫它跑 `command -v xcodebuild; xcodebuild -version`：路徑要是 `~/.cache/osyuu-harness/bin/xcodebuild/xcodebuild`，版本照常印出。你自己的終端機裡則仍是 `/usr/bin/xcodebuild`。
