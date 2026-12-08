# bootstrap — 新機器的全域環境

```sh
git clone https://github.com/osyuu/skills <任意路徑>   # 路徑自己挑，腳本從自己的位置推導
sh <任意路徑>/bootstrap/install.sh                  # --dry-run 可先看
```

裝好 marketplace 與 plugin 清單，把 statusline 接成 symlink，合併 settings。
全域規範不在這裡：它在 `harness/global-rules.md`，由 `osyuu-harness` 的 SessionStart hook 注入，
`/plugin update` 只拿得到已推上去的版本。`~/.claude/CLAUDE.md` 留給本機自己的規則。
idempotent，可重跑。

## 為什麼全域規範不用 symlink

symlink 讓全域規範跟著 clone 的分支走：切到 feature 分支改到一半，所有 session 讀的就是半成品。
clone 一搬或刪，規範整份消失且不報錯；Edit/Write 工具不寫穿 symlink；Cowork 直接跳過
symlink 的 `~/.claude/CLAUDE.md`。改由 plugin 注入後，只有推上去的版本會到各台機器。

`statusline.sh` 仍是 symlink，**這個 clone 搬過位置就重跑一次 install.sh**。

## settings 的合併規則

`settings.fragment.json` 不含 `enabledPlugins` 與 `extraKnownMarketplaces`（那兩個由
plugin CLI 管）。合併時：缺的鍵補上、dict 逐鍵補、**純量衝突保留本機的值並印出來**，
不自動覆蓋——那台機器可能刻意設了別的。

**片段只放跨機通用的。** 只有某一台裝了的 skill、某個客戶或公司專屬的工具，
它們的 override 不要放進來——那些設定在別台是空轉，而且會讓人以為那些 skill 該存在。
單機限定的設定直接改那台的 `~/.claude/settings.json`，別回寫進片段。

## 這裡不涵蓋的

- **每個 repo 各跑一次 `/mattpocock-skills:setup-matt-pocock-skills`**。它產出 `docs/agents/*.md`，
  並往該 repo 的 CLAUDE.md 注入一個 `## Agent skills` 區塊。**兩種消費方式不同**：
  `code-review` 與 setup 自己**按路徑讀** `docs/agents/issue-tracker.md`（缺了會叫你先跑 setup）；
  `to-spec` / `to-tickets` / `triage` / `wayfinder` 走注入 CLAUDE.md 的那個區塊；`ask-matt` 不讀。
  個人專案的 issue tracker 選 local markdown。

- **從舊版升上來的機器要手動清一次**：早期版本 ship 過十幾支 skill，`/plugin uninstall`
  掉不再列在 `marketplace.json` 裡的那些。**不清的話它們仍然載入、description 仍佔清單預算**，
  而且沒有任何錯誤訊息——你會在一個跟新機器不同的環境上工作而不自知。
- 專案自己的 `CLAUDE.md`。
- `~/.claude/skills/` 底下的本機 skill——那些不跟 plugin 走，要自己搬。
