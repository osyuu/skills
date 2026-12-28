# skills

[English](README.md) | 日本語 | [繁體中文](README.zh-TW.md)

Osyuu 個人用の Claude Code skill marketplace です。

方法論は 2 つの上流から来ています。要件のヒアリングには [`mattpocock-skills`](https://github.com/mattpocock/skills) の `grilling` を使い、結論はプロジェクトの仕様書に書き込みます。実装には [`pstack`](https://github.com/cursor/plugins/tree/main/pstack) の `poteto-mode` を使います。各ラウンドを組み込みの `/code-review` でレビューし、最後に pstack の `interrogate` で仕様と照らし合わせます。これらを 1 つのループにつなぐのが `converge` skill です。役割分担は `harness/global-rules.md` の Workflow 節にあります。
**この marketplace に置くのは、上流にないもの、または自分のプロジェクトに合わせて変える必要があるものだけです。**

## インストール

```sh
git clone https://github.com/osyuu/skills <任意のパス>
sh <任意のパス>/bootstrap/install.sh
```

plugin の一覧は `bootstrap/install.sh` の `PLUGINS` だけです。スクリプトは足りないものをインストールし、インストール済みのものを更新し、一覧にないものを表示します。`osyuu-harness` は `mattpocock-skills` と `ui-ux-pro-max` を依存として宣言しているので、これだけをインストールしても両方が入ります。詳しくは [`bootstrap/README.md`](./bootstrap/README.md)（繁体字中国語）を参照してください。

## Hooks（`osyuu-harness`）

| | |
|---|---|
| `git_gate` | Conventional Commits に合わない commit message を拒否し、直し方を示します。repo に `git config --local osyuu.commitPattern` が設定されていれば、代わりに subject がその regex に一致する必要があります（regex が壊れている場合や UTF-8 でない場合も拒否）。どの repo への commit か判別できないときは、Conventional Commits か、候補となるいずれかの repo の regex に合えば通します。強制 push や `reset --hard` を含め、ほかの git 操作はすべて通します。理由は [`git-gate-destructive-actions.md`](./.out-of-scope/git-gate-destructive-actions.md) にあります |
| `agent_model_gate` | sub-agent では Fable を使いません。明示的に指定した場合と、メインの会話が Fable のときに model を指定しない場合や fork する場合に拒否し、直し方を示します |
| `session_context` | session の開始時にグローバルルール（`harness/global-rules.md`）を注入します |
| `reclaim` | agent の一時領域（各 session の scratchpad とバックグラウンド job の `tmp`）を合計 30 GB 以内に保ちます。session の開始時と Bash コマンドの後に、最大で 30 分に 1 回、バックグラウンドのプロセスが 100 MB 以上の項目を最後に使われたのが古い順に、確認なしで削除します。使用中のものと 2 時間以内に使われたものは残します。中身は見ないため、そこに置いた git リポジトリは push していない作業があっても削除されます。削除した項目が git worktree だった場合は、元の repo に残る登録を消します。branch は残ります。それ以外の場所にある worktree には一切触れません。ログは `~/.cache/osyuu-harness/reclaim.log`、削除対象の確認は `uv run --script harness/hooks/reclaim.py --dry-run` |
| `heavy_commands` | 重いコマンドの同時実行を、すべての Claude session を合わせてマシン全体で 2 つまでにします。それ以上は順番を待ち、待っていることを表示します。session の開始時に、Bash コマンドの `PATH` の先頭にフォルダを追加し、`xcodebuild` と `heavy-commands` skill で追加したコマンドのうち、インストール済みのものを受け止めます。ビルドしない呼び出し（`-version`、`-list`）はすぐに通します。順番が来てから 10 分たつと、コマンドとその子プロセスを終了し、exit code 124 を返します。1 回だけ延ばすには秒数を指定します：`OSYUU_HEAVY_TIMEOUT=1800 xcodebuild ...`。この仕組み自体が失敗したときは、警告を表示し、制限なしでコマンドを実行します。自分のターミナルには影響しません。`xcrun xcodebuild` と絶対パスは対象外です。無効にするには `uv run --script harness/hooks/heavy_commands.py add xcodebuild heavy`、戻すには `uv run --script harness/hooks/heavy_commands.py remove xcodebuild` を実行します。plugin をアンインストールした後は `~/.cache/osyuu-harness` と `~/.config/osyuu-harness` を削除してください |

hook はゲートであり、審判ではありません。境界は [`.out-of-scope/judge-hooks.md`](./.out-of-scope/judge-hooks.md) にあります。

## ファイルに応じて読み込まれるルール（`harness/rules/`）

| | |
|---|---|
| `ui-layout.md` | UI の配置は、まずレイアウト用コンポーネント、次にアンカーなどの相対関係を使い、座標の直接指定は最後の手段とします。Claude が UI ファイルを読み書きするときだけ読み込まれます。`install.sh` が `~/.claude/rules/` にリンクします |

## Skills（`osyuu-harness`）

| | |
|---|---|
| `project-harness` | repo ごとの個人用 `CLAUDE.local.md` を管理します。repo のファイルから Facts（検証手順、アーキテクチャの境界）をまとめ、チームの慣例と異なる点（Overrides）を提案し、根拠付きの Lessons を記録します。セクションごとに diff を見せ、承認されたものだけを書き込みます。Notes は自分で書く欄で、変更されることはありません。手動でのみ起動します：`/project-harness`、`/project-harness lesson` |
| `requirements` | 実装の前に何を作るかを固めます。目標を言い直し、`grilling` でヒアリングし、境界ケースを洗い出して仕様書に書き、最後に `converge` のコマンドを渡します。新機能を頼むと Claude が自動で読み込みます |
| `converge` | 仕様どおりに実装し、Important なバグがなくなるまでレビューと修正を繰り返します。何を Important とするか、いつ収束とみなすか、いつ止まって質問するかを定めています。上流の skill をつなぐだけで、その方法は複製しません。無人のときは heartbeat で再開し、妨げられた場合は記録して通知します。手動でのみ起動し、3 つをまとめて入力します：`/osyuu-harness:converge /pstack:poteto-mode /pstack:interrogate <spec>` |
| `heavy-commands` | ほかのツールチェーンのコマンドを `heavy_commands` の順番待ちに追加します。重いコマンドを探して測定し、プロジェクトでの呼び出し方を `PATH` で受け止められるか確認し、設定を書き込み、3 つ目のコマンドが待つことを実際の実行で確かめます。設定はそのマシンでのみ有効です。問題のあるプロジェクトで、手動でのみ起動します：`/osyuu-harness:heavy-commands` |

廃止した skill は削除済みです。それぞれの代わりは、削除した commit の message に書いてあります。

## Agents（`osyuu-harness`）

| | |
|---|---|
| `opus-5-5` | Claude Opus 5.5 に固定した agent です。`opus` という別名は最新版を指すためです。`interrogate` は既定でこれを 2 つと Sonnet を 1 つ使います。特定のマシンで変えるには、そのマシンの `~/.claude/rules/pstack-models.md` に `interrogate reviewers` の行を書きます。行を消せば既定に戻ります |

## agent の変更を見る（`osyuu-harness:agent-watch`）

`/osyuu-harness:agent-watch` は、IDE の git 表示のようなパネルを開きます。タスクごとに意図が 1 文で示され、その下に変更したファイルが並び、クリックすると diff が見られます。agent の作業中に短い名前の `/agent-watch` を入力すると、順番を待たずにすぐ開きます。表示するだけで、何も止めず、モデルにも何も伝えません。

- 意図は Haiku が diff から書き、「AI」と表示されます。書くのはパネルが開いている間だけで、機密ファイルの内容は送信しません。
- 誰の変更か分からないものは、推測せずに不明として表示します。判別できないと分かっているケースは設計文書にあります。最も多いのは、1 つの agent のコマンドだけが動いている間に自分で変更したファイルが、その agent の変更として数えられるケースです。
- 記録は plugin 自身のフォルダに置かれ、7 日後に削除されます。機密ファイル、バイナリ、1 MB を超えるファイルは、変更があったことだけを記録します。
- `osyuu-harness` と一緒にインストールされ、個別のスイッチはありません。
- テスト：`claude plugin test harness` と、同じシナリオを本物の git で実行する `node --test harness/tests/agent-watch/real-git.mjs`。

## 設計文書（`docs/design/`）

| | |
|---|---|
| `rules-inventory.md` | `global-rules.md` の全ルールの分類です。存在する理由（World／Patch／Binding）と、置くべき層を示します。Patch はモデルの悪い癖を直すルールで、モデルが変われば不要になるかもしれません |
| `rules-ab-eval.md` | **保留中、未実装。** 測定ツールです。罠を仕込んだ同じ課題を 2 つの版の global rules でそれぞれ数回実行し、採点して比べ、ある Patch ルールにまだ効果があるかを判断します。対象は global rules で、プロジェクト単位の harness ではありません。**新しいモデルが出たとき**や、あるルールで迷ったときに再開します |
| `converge.md` | `converge` skill の由来です。参考にした資料、それぞれの決定の理由、試行の結果、まだ検証していない点をまとめています。ワークフローを変える前に読んでください |
| `project-harness.md` | `project-harness` skill の仕様 |
| `agent-watch.md` | `agent-watch` の仕様と設計 |
| `git-gate-autonomy.md` | `git_gate` が危険な git 操作を止めなくなった理由です。`ask` は無人のループを止めてしまい、auto mode にはすでに同様のルールがあります。過去の記録の再実行と実測結果付き |
| `disk-reclaim.md` | `reclaim` hook の仕様です。削除してよいもの、必ず残すもの、採用しなかった案をまとめています |
| `agent-cpu.md` | `heavy_commands` hook と `heavy-commands` skill の仕様です。マシンが過負荷になった原因、試したこと、負荷ではなくコマンドの数を制限する理由をまとめています |
| `shift-left.md` | 間違いをより早く見つけるための設計です。同じ種類の間違いが 2 回目に現れたら `/pstack:correct` を提案し、チェックに変えます。失敗ケースの表は過去のバグで試したうえで採用しませんでした。データは `shift-left-replay.md` にあります |
| `paper-2609-patterns.md` | 論文 arXiv 2609.00006 の harness 設計パターンを 1 つずつ検討し、osyuu-harness に採用するかを決めます。Claude Code にすでにあるものを除き、残りは結論と再検討の条件を記録します。その過程で見つけた 2 点とその後の結論も記録しています：`CLAUDE.local.md` があると `AGENTS.md` が読み込まれなくなること、bypass モードで hook が `ask` を返したときの動作 |

## 使う前に

更新は自動で届きます。`install.sh` がサードパーティの marketplace の `autoUpdate` を有効にするので、対話 session で最初のメッセージを送ってから 10 分以内に新しい版が取得されます。すぐに更新したいときは `install.sh` をもう一度実行してください。skill の全文は起動した時点で会話に取り込まれるため、更新は新しい session を開くか、skill を起動し直すまで反映されません。
