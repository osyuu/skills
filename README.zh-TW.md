# skills

[English](README.md) | [日本語](README.ja.md) | 繁體中文

Osyuu 的個人 Claude Code skill marketplace。

方法論來自兩個上游：需求訪談走 [`mattpocock-skills`](https://github.com/mattpocock/skills) 的 `grilling`，
結論寫回專案的規格文件；實作走 [`pstack`](https://github.com/cursor/plugins/tree/main/pstack) 的 `poteto-mode`，
每輪用內建的 `/code-review` 審查，收尾用 pstack 的 `interrogate` 對照規格；`converge` skill 把它們串成一個 loop。分工寫在 `harness/global-rules.md` 的 Workflow 一節。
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
| `git_gate` | commit message 不符 Conventional Commits 就擋下並說明改法；repo 設了 `git config --local osyuu.commitPattern` 時改成 subject 要符合那個 regex（regex 寫壞或不是 UTF-8 也擋）；看不出 commit 落在哪個 repo 時，符合 Conventional Commits 或任一可能 repo 的 regex 就放行。其餘 git 一律放行，包括強制 push 與 `reset --hard`，原因見 [`git-gate-destructive-actions.md`](./.out-of-scope/git-gate-destructive-actions.md) |
| `agent_model_gate` | sub-agent 不跑 Fable：明確指定、或主對話是 Fable 時沒指定 model／開 fork，都擋下並說明改法 |
| `session_context` | session 開始時注入全域規範（`harness/global-rules.md`） |
| `reclaim` | 讓 agent 的暫存區（每個 session 的 scratchpad、背景 job 的 `tmp`）合計不超過 30 GB。session 開始時與 Bash 指令之後觸發，最多每 30 分鐘一次，由背景行程從最久沒用的開始刪 100 MB 以上的項目，不會先問。正在使用的、2 小時內用過的會保留；不看內容，所以放在裡面的 git repo 就算有還沒推的東西也會刪。刪掉的項目若是 git worktree，會清掉它在主 repo 的登記，branch 會留著。其他地方的 worktree 一律不動。紀錄在 `~/.cache/osyuu-harness/reclaim.log`；想先看會刪什麼：`uv run --script harness/hooks/reclaim.py --dry-run` |
| `heavy_commands` | 整台機器同時最多跑兩個重指令，所有 Claude session 一起算；多的會排隊並說明正在等。session 開始時，把資料夾放到 Bash 指令的 `PATH` 最前面，攔下 `xcodebuild` 和你用 `heavy-commands` skill 加的指令；沒安裝的指令不攔。不編譯的呼叫（`-version`、`-list`）直接通過。輪到之後滿 10 分鐘，指令和它的子行程會被結束，exit code 是 124；某一次要更久，就設秒數：`OSYUU_HEAVY_TIMEOUT=1800 xcodebuild ...`。排隊機制自己壞掉時，指令照跑、不受限制，並印出警告。你自己的終端機不受影響；`xcrun xcodebuild` 和絕對路徑攔不到。關掉：`uv run --script harness/hooks/heavy_commands.py add xcodebuild heavy`；再打開：`uv run --script harness/hooks/heavy_commands.py remove xcodebuild`。移除 plugin 之後，刪掉 `~/.cache/osyuu-harness` 與 `~/.config/osyuu-harness` |

hook 只當閘門、不當裁判，界線見 [`.out-of-scope/judge-hooks.md`](./.out-of-scope/judge-hooks.md)。

## 按檔案載入的規則（`harness/rules/`）

| | |
|---|---|
| `ui-layout.md` | UI 排版先用排版元件，再用錨點等相對關係，最後才用寫死的座標。只在 Claude 讀寫 UI 檔案時載入，由 `install.sh` 連到 `~/.claude/rules/` |

## Skills（`osyuu-harness`）

| | |
|---|---|
| `project-harness` | 維護每個 repo 的個人 `CLAUDE.local.md`：從 repo 檔案整理 Facts（驗證步驟、架構邊界）、提出與團隊慣例不同之處（Overrides）、記錄附證據的 Lessons。每一段都先給你看 diff，核准才寫；Notes 是你手寫的，從不動。只能手動叫用：`/project-harness`、`/project-harness lesson` |
| `requirements` | 動手之前先談定要做什麼：重述目標、用 `grilling` 訪談、補齊邊界情況、寫進規格，最後給你 `converge` 指令。你提出新功能時 Claude 會自己載入 |
| `converge` | 依規格實作，再審查、修正到沒有 Important 的 bug；寫明什麼算 Important、何時收斂、何時停下來問。只串接上游的 skill，不複製它們的方法。無人看管時用心跳接續，被擋住會記錄並通知。只能手動叫用，三個一起打：`/osyuu-harness:converge /pstack:poteto-mode /pstack:interrogate <spec>` |
| `heavy-commands` | 把別的工具鏈的指令加進 `heavy_commands` 的排隊：找出並量測哪些指令重、確認專案的叫法 `PATH` 攔得到、寫入設定，再用實際執行證明第三個指令會等。設定只在這台機器有效。只能手動叫用，在有問題的專案裡打：`/osyuu-harness:heavy-commands` |

退役的 skill 已刪除，各自改用哪一支寫在刪除它們的 commit message。

## Agents（`osyuu-harness`）

| | |
|---|---|
| `opus-5-5` | 固定用 Claude Opus 5.5，因為 `opus` 這個別名會跟著最新版走。`interrogate` 預設用兩個它加一個 Sonnet。某台機器要用別的，就在那台的 `~/.claude/rules/pstack-models.md` 寫 `interrogate reviewers` 那一行；刪掉就回到預設 |

## 看 agent 改了什麼（`osyuu-harness:agent-watch`）

`/osyuu-harness:agent-watch` 開一個面板，像 IDE 看 git 一樣：每個任務一句意圖，下面是它改的檔案，點檔案看 diff。agent 正在工作時打短名 `/agent-watch`，會立刻打開，不用排隊。只看不擋，也不回報給模型。

- 意圖由 Haiku 看 diff 寫，標「AI」；面板開著才會寫，機密檔的內容不會送出。
- 分不出是誰改的就列「不確定是誰改的」，不猜。已知看不出來的情況寫在設計文件，最常見的是：只有一個 agent 的指令在跑時，你自己改的檔案會算到它頭上。
- 紀錄放在 plugin 自己的資料夾，7 天後刪除；機密檔、二進位檔、超過 1 MB 的檔案只記錄有改動。
- 跟著 `osyuu-harness` 一起裝，沒有另外的開關。
- 測試：`claude plugin test harness`，以及對真的 git 跑同一組情境的 `node --test harness/tests/agent-watch/real-git.mjs`。

## 設計文件（`docs/design/`）

| | |
|---|---|
| `rules-inventory.md` | `global-rules.md` 每一條規則的分類：為什麼存在（World／Patch／Binding）、該放哪一層。Patch 是在糾正模型壞習慣的規則，換模型後可能就不需要了 |
| `rules-ab-eval.md` | **暫停中，沒有實作。** 量測工具：同一組設好陷阱的題目，用兩版 global rules 各跑幾次，評分後並列比較，用來判斷某條 Patch 規則還有沒有作用。對象是 global rules，不是專案級 harness。**新模型發布時**，或對某條規則拿不定主意時，再拿出來補完 spec 並實作 |
| `converge.md` | `converge` skill 的由來：參考來源、每個決定的理由、試跑結果，以及還沒驗證的部分。要改工作流前先看這份 |
| `project-harness.md` | `project-harness` skill 的規格 |
| `agent-watch.md` | `agent-watch` 的規格與設計 |
| `git-gate-autonomy.md` | `git_gate` 為什麼不再攔危險的 git 動作：`ask` 會讓沒人看管的 loop 停住，auto mode 已有對應規則。附紀錄重跑與實測結果 |
| `disk-reclaim.md` | `reclaim` hook 的規格：可以刪什麼、一定保留什麼，以及沒有採用的做法 |
| `agent-cpu.md` | `heavy_commands` hook 與 `heavy-commands` skill 的規格：機器為什麼過載、試過什麼，以及為什麼限制指令數量而不是看負載 |
| `shift-left.md` | 把找錯的時機往前移：同類錯誤第二次出現就建議 `/pstack:correct`，把它變成檢查。失敗情境表用過去的 bug 回放後沒有採用，數據在 `shift-left-replay.md` |
| `paper-2609-patterns.md` | 對照論文 arXiv 2609.00006 的 harness 設計模式，逐項決定 osyuu-harness 要不要採用：先篩掉 Claude Code 原生已有的，其餘記下結論與重新考慮的條件。另記兩件當時順帶發現的事與後續結論：`AGENTS.md` 被 `CLAUDE.local.md` 擠掉、bypass 模式下 hook 回 `ask` 的行為 |

## 用之前

更新會自己發生：`install.sh` 替第三方 marketplace 開了 `autoUpdate`，互動 session 送出第一則訊息後十分鐘內拉新版；要立刻更新就重跑 `install.sh`。而 skill 全文是在被叫用的
那一刻抓進對話的，所以更新後要開新 session 或重新叫一次才會生效。
