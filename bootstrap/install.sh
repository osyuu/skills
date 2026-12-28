#!/bin/sh
# osyuu 全域環境部署。idempotent，可重跑。
#
# 新機器：
#   git clone https://github.com/osyuu/skills <任意路徑>
#   sh <任意路徑>/bootstrap/install.sh          # --dry-run 可先看
#
# 全域規範不經這支腳本：它在 osyuu-harness 的 global-rules.md，由 SessionStart hook 注入，
# 隨 osyuu marketplace 自動更新（第 4 段開的 autoUpdate），重跑本腳本也會更新。這支腳本不寫 ~/.claude/CLAUDE.md，那個檔留給本機自己的規則。
#
# clone 放哪都行——REPO 由腳本自己的位置推導，裝完搬走也不影響：statusline.sh 的 symlink
# 指向 osyuu marketplace 的本機副本，同樣隨 autoUpdate 更新。
# **不開 set -e。** 一步失敗只能少那一步；開了它，後面的 settings、MCP、驗證會整段不跑。
# 代價是失敗不會自己停：後一步依賴前一步時（先備份再覆蓋），要自己寫 || return。
set -u

REPO=$(cd "$(dirname "$0")/.." && pwd) || exit 1
DEST="${CLAUDE_CONFIG_DIR:-${HOME}/.claude}"
DRY=""

# **這份清單只有一份。** 安裝段與驗證段各抄一份時兩邊會分頭漂，而漂掉的那支正好是
# 「裝了但沒驗」或「驗了但沒裝」——兩種都不出聲。
# osyuu-harness 把 mattpocock-skills 與 ui-ux-pro-max 宣告成依賴，裝它就會帶進來；
# 這裡照列，第 2 段才會替它們 update、第 6 段才驗得到。
# pstack 承載實作流程（poteto-mode），mattpocock-skills 只負責需求訪談，
# osyuu 收錄的那份只含 grilling。
PLUGINS="osyuu-harness@osyuu
mattpocock-skills@osyuu
pstack@cursor-plugins
ui-ux-pro-max@osyuu
vgv-ai-flutter-plugin@very-good-claude-code-marketplace"

# 第三方 marketplace：`名稱=GitHub repo`。第 1 段照這份 add，第 4 段照這份開 autoUpdate。
# 第三方預設不自動更新；claude-plugins-official 預設就會，不列。
MARKETPLACES="osyuu=osyuu/skills
cursor-plugins=cursor/plugins
very-good-claude-code-marketplace=VeryGoodOpenSource/very_good_claude_marketplace"

[ "${1:-}" = "--dry-run" ] && DRY=1 && echo "== DRY RUN：只印不做 =="

run() { if [ -n "${DRY}" ]; then echo "  \$ $*"; else "$@"; fi; }

# **先確認 claude 在不在。** 少了它，下面兩段每一行都會印「已存在或失敗」，
# 十三次無差別的失敗訊息說不出真正的原因。
if ! command -v claude >/dev/null 2>&1; then
    echo "✗ 找不到 claude 指令。先裝 Claude Code，或確認它在 PATH 裡。"
    exit 1
fi

# osyuu-harness 的 hook 與下面的 settings 合併都走 uv。只提示不代裝：
# 代裝等於 bootstrap 自己去網路抓安裝腳本來執行。
if ! command -v uv >/dev/null 2>&1; then
    echo "✗ 找不到 uv。先裝 uv（https://docs.astral.sh/uv/），再重跑本腳本。"
    exit 1
fi

echo "來源 clone：${REPO}"
echo "目標：${DEST}"
echo

# --- 1. marketplace ---------------------------------------------------------
echo "[1/6] marketplace"
# **已登記的不重 add**：對既有 marketplace 再 add 會改寫它的 settings 條目，把 autoUpdate 洗掉。
_known=$(claude plugin marketplace list 2>/dev/null)
for entry in ${MARKETPLACES}; do
    m="${entry#*=}"
    printf '  %s ... ' "${m}"
    if printf '%s\n' "${_known}" | grep -qF "(${m})"; then echo "已登記"; continue; fi
    if [ -n "${DRY}" ]; then echo "(dry)"; continue; fi
    if claude plugin marketplace add "${m}" >/dev/null 2>&1; then echo "已加入"; else echo "已存在或失敗（第 6 段會查實際狀態）"; fi
done
# **先刷新再 update。** plugin update 拿本機的 marketplace 副本比對；不刷新，
# 副本再舊它也回報「已是最新」。
printf '  刷新全部 marketplace ... '
if [ -n "${DRY}" ]; then echo "(dry)"
elif claude plugin marketplace update >/dev/null 2>&1; then echo "OK"
else echo "失敗（下面的 update 可能拿舊資料比對）"; fi

# --- 2. plugin --------------------------------------------------------------
# claude-plugins-official 是內建 marketplace，不必先 add。
echo
echo "[2/6] plugin"
# ui-ux-pro-max 改由 osyuu marketplace 提供。舊機器上原 marketplace 的那份不拿掉，
# 兩份會同時載入、skill 名稱相撞，而且沒有任何錯誤訊息。
if claude plugin list 2>/dev/null | grep -qF "ui-ux-pro-max@ui-ux-pro-max-skill"; then
    echo "  移除舊來源 ui-ux-pro-max@ui-ux-pro-max-skill（改由 osyuu 提供）"
    run claude plugin uninstall ui-ux-pro-max@ui-ux-pro-max-skill >/dev/null 2>&1
    run claude plugin marketplace remove ui-ux-pro-max-skill >/dev/null 2>&1
fi
# mattpocock-skills 同理：官方 marketplace 的是整套，osyuu 的只有 grilling。那個 marketplace 是內建的，不移除。
if claude plugin list 2>/dev/null | grep -qF "mattpocock-skills@claude-plugins-official"; then
    echo "  移除舊來源 mattpocock-skills@claude-plugins-official（改由 osyuu 提供，只含 grilling）"
    run claude plugin uninstall mattpocock-skills@claude-plugins-official >/dev/null 2>&1
fi
for p in ${PLUGINS}; do
    printf '  %s ... ' "${p}"
    if [ -n "${DRY}" ]; then echo "(dry)"; continue; fi
    if ! claude plugin install "${p}" >/dev/null 2>&1; then echo "安裝失敗（第 6 段會查實際狀態）"; continue; fi
    # install 對已裝的只回 OK、不升級；升級要另外 update。
    _u=$(claude plugin update --json "${p}" 2>/dev/null)
    _old=$(printf '%s' "${_u}" | sed -n 's/.*"oldVersion":"\([^"]*\)".*/\1/p')
    _new=$(printf '%s' "${_u}" | sed -n 's/.*"newVersion":"\([^"]*\)".*/\1/p')
    case "${_u}" in
        *'"updateOutcome":"up_to_date"'*) echo "最新（${_new}）" ;;
        *'"outcome":"ok"'*) echo "已更新 ${_old} → ${_new}（新 session 生效）" ;;
        *) _msg=$(printf '%s' "${_u}" | sed -n 's/.*"message":"\([^"]*\)".*/\1/p')
           echo "已裝，update 失敗：${_msg:-沒有輸出}" ;;
    esac
done

# --- 3. symlink -------------------------------------------------------------
echo
echo "[3/6] statusline 與按檔案載入的規則（symlink）、舊版全域規範連結"
link() {
    src="$1"; dst="$2"; dir=$(dirname "$2")
    if [ -L "${dst}" ] && [ "$(readlink "${dst}")" = "${src}" ]; then
        echo "  ${dst} 已指向來源，跳過"; return
    fi
    # 要在備份之前檢查，否則原檔已被移走而新連結沒建成；dry run 也走這裡。
    if { [ -e "${dir}" ] || [ -L "${dir}" ]; } && { [ ! -d "${dir}" ] || [ ! -w "${dir}" ] || [ ! -x "${dir}" ]; }; then
        echo "  ✗ ${dir} 不是可寫入的資料夾（失效的 symlink、一般檔案或唯讀），${dst} 未連結。修好後重跑。"
        return
    fi
    if [ -L "${dst}" ]; then
        cur=$(readlink "${dst}")
        # **指向別處的 symlink 也要備份。** 它可能是這台機器自己的 dotfiles 佈線，
        # 直接 ln -sfn 蓋掉是靜默接管——與下面實體檔那條不對稱就是這個洞。
        bak="${dst}.bak-$(date +%Y%m%d-%H%M%S)"
        echo "  ${dst} 是 symlink，指向 ${cur}"
        if [ -n "${DRY}" ]; then echo "    (dry) 會保留舊連結到 ${bak}"; else
            echo "    保留舊連結到 ${bak}"; mv "${dst}" "${bak}" || return; fi
    elif [ -e "${dst}" ]; then
        bak="${dst}.bak-$(date +%Y%m%d-%H%M%S)"
        if ! diff -q "${dst}" "${src}" >/dev/null 2>&1; then
            echo "  ⚠  ${dst} 是實體檔，且與來源不同。先看過再決定："
            echo "     diff ${bak} ${src}"
        fi
        if [ -n "${DRY}" ]; then echo "  (dry) 會備份到 ${bak}"; else
            echo "  備份到 ${bak}"; mv "${dst}" "${bak}" || return; fi
    fi
    if ! run mkdir -p "${dir}" || ! run ln -sfn "${src}" "${dst}"; then
        echo "  ✗ ${dst} 連結失敗，原因見上一行。修好後重跑。"
        return
    fi
    # **驗它真的是 symlink。** Git Bash 預設把 ln -s 做成複製（除非
    # MSYS=winsymlinks:nativestrict），那正好回到這支腳本要避免的「兩份會漂」。
    if [ -z "${DRY}" ] && [ ! -L "${dst}" ]; then
        echo "  ✗ ${dst} 建出來不是 symlink（Windows/Git Bash 常見）。"
        echo "    設 MSYS=winsymlinks:nativestrict 後重跑，否則它是一份會漂的複本。"
    else
        echo "  ${dst} -> ${src}"
    fi
}
# 指向 marketplace 副本而不是這個 clone：clone 沒人 pull 就停在舊版，切到 feature 分支還會讀到半成品。
_sl="${DEST}/plugins/marketplaces/osyuu/bootstrap/statusline.sh"
if [ -n "${DRY}" ] || [ -f "${_sl}" ]; then
    link "${_sl}" "${DEST}/statusline.sh"
else
    echo "  ✗ 找不到 ${_sl}（osyuu marketplace 沒加成功？），statusline 未動。修好後重跑。"
fi

# plugin 附帶不了 rules，所以同樣連到 marketplace 副本。這條只在碰到 UI 檔案時載入。
_rule="${DEST}/plugins/marketplaces/osyuu/harness/rules/ui-layout.md"
if [ -n "${DRY}" ] || [ -f "${_rule}" ]; then
    link "${_rule}" "${DEST}/rules/ui-layout.md"
else
    echo "  ✗ 找不到 ${_rule}（osyuu marketplace 沒加成功或還沒更新？），UI 排版規則未連結。修好後重跑。"
fi

# **舊版留下的 CLAUDE.md symlink 要拿掉。** 它指向已不存在的 bootstrap/CLAUDE.md，
# 懸空時 Claude Code 讀不到也不報錯；不懸空則是跟 hook 注入重複的第二份規範。
_old="${DEST}/CLAUDE.md"
if [ -L "${_old}" ]; then
    case "$(readlink "${_old}")" in
        "${REPO}"/*)
            echo "  ${_old} 是舊版指回本 repo 的 symlink，移除（規範改由 osyuu-harness 注入）"
            run rm "${_old}" ;;
    esac
elif [ -s "${_old}" ]; then
    echo "  ⚠  ${_old} 是有內容的實體檔。規範已由 osyuu-harness 注入，"
    echo "     這個檔若是舊版全域規範的複本，兩份會同時載入——看過後自行清空或只留本機規則。"
fi

# --- 4. settings merge ------------------------------------------------------
echo
echo "[4/6] settings.json（合併，不覆蓋 enabledPlugins；extraKnownMarketplaces 只開 autoUpdate）"
# python 自己接住例外並說明哪段被跳過；不接的話使用者只看到 traceback，不知道 settings 沒合併。
DRY="${DRY}" DEST="${DEST}" REPO="${REPO}" MARKETPLACES="${MARKETPLACES}" uv run --quiet --no-project python - <<'PYEOF'
import json, os, sys

dry = bool(os.environ.get("DRY"))
dest_dir = os.environ["DEST"]
dest = os.path.join(dest_dir, "settings.json")
frag_path = os.path.join(os.environ["REPO"], "bootstrap", "settings.fragment.json")

try:
    frag = json.load(open(frag_path, encoding="utf-8"))
except Exception as e:
    print(f"  ✗ 讀不到片段 {frag_path}：{e}")
    print("    這段跳過，settings 未合併。")
    sys.exit(0)

# statusLine 指向的是部署位置，不是寫死的 ~/.claude——設過 CLAUDE_CONFIG_DIR 的機器
# 若沿用片段裡的字面路徑，statusline 會指到一個不存在的地方。
sl = frag.get("statusLine")
if isinstance(sl, dict) and "command" in sl:
    sl["command"] = os.path.join(dest_dir, "statusline.sh")

try:
    cur = json.load(open(dest, encoding="utf-8")) if os.path.exists(dest) else {}
except Exception as e:
    print(f"  ✗ {dest} 不是合法 JSON（{e}）。")
    print("    這段跳過，settings 未合併——修好它再重跑一次本腳本。")
    sys.exit(0)

changed = []
conflicts = []

def same(a, b):
    # 路徑用展開後的形式比：`~/.claude/x` 與 `/Users/me/.claude/x` 是同一個目標，
    # 字面比對會把它們報成衝突，而那種誤報會讓人學會忽略整段輸出。
    if isinstance(a, str) and isinstance(b, str) and ("/" in a or "/" in b):
        return os.path.realpath(os.path.expanduser(a)) == os.path.realpath(os.path.expanduser(b))
    return a == b

def note_conflict(path, mine, theirs):
    conflicts.append(f"  ! {path}: 本機 {mine!r} vs 來源 {theirs!r} —— 保留本機，要換自己改")

for k, v in frag.items():
    if k not in cur:
        changed.append(f"  + {k}")
        if not dry: cur[k] = v
    elif isinstance(v, dict) and isinstance(cur[k], dict):
        # dict 逐鍵補，**不刪這台機器多出來的**——那可能是本機才有的 skill。
        # 但既存鍵的值衝突要出聲：靜默保留跟「合併成功」在畫面上一樣，而使用者
        # 會以為部署好了（實際踩過：statusLine.command 仍指著舊路徑，
        # 而前一段剛接好的 symlink 根本沒被用到）。
        for kk, vv in v.items():
            if kk not in cur[k]:
                changed.append(f"  + {k}.{kk}")
                if not dry: cur[k][kk] = vv
            elif not same(cur[k][kk], vv):
                note_conflict(f"{k}.{kk}", cur[k][kk], vv)
    elif not same(cur[k], v):
        note_conflict(k, cur[k], v)

# 第三方 marketplace 預設不自動更新。只動 autoUpdate 這一個鍵，其餘由 plugin CLI 管；
# 條目不在（舊版 CLI 加的 marketplace）才補上 source。
known = cur.get("extraKnownMarketplaces")
if not isinstance(known, dict):
    known = {}
    if not dry: cur["extraKnownMarketplaces"] = known
for line in os.environ.get("MARKETPLACES", "").split():
    name, _, repo = line.partition("=")
    entry = known.get(name)
    if not isinstance(entry, dict):
        changed.append(f"  + extraKnownMarketplaces.{name}（autoUpdate）")
        if not dry: known[name] = {"source": {"source": "github", "repo": repo}, "autoUpdate": True}
    elif entry.get("autoUpdate") is not True:
        changed.append(f"  + extraKnownMarketplaces.{name}.autoUpdate")
        if not dry: entry["autoUpdate"] = True

# 衝突只印不寫：只有衝突時沒有任何東西要寫，印「已寫入」會讓人以為衝突也被處理了。
if conflicts:
    print("\n".join(conflicts))
if not changed:
    print("  無變更")
else:
    print("\n".join(changed))
    if not dry:
        try:
            tmp = dest + ".tmp"
            os.makedirs(dest_dir, exist_ok=True)
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(cur, fh, ensure_ascii=False, indent=2)
            os.replace(tmp, dest)
            print("  已寫入")
        except Exception as e:
            print(f"  ✗ 寫入失敗：{e}")
PYEOF

# --- 5. MCP server ----------------------------------------------------------
echo
echo "[5/6] MCP server（user scope；缺的才加，既有的不改）"
# user scope 的 server 存在 .claude.json，不在 settings.json。那個檔 Claude Code 執行中會改寫，
# 所以這裡只讀它來比對，寫入一律走 claude mcp add-json。
DRY="${DRY}" REPO="${REPO}" uv run --quiet --no-project python - <<'PYEOF'
import json, os, subprocess, sys

dry = bool(os.environ.get("DRY"))
frag_path = os.path.join(os.environ["REPO"], "bootstrap", "mcp.fragment.json")

try:
    frag = json.load(open(frag_path, encoding="utf-8"))
except Exception as e:
    print(f"  ✗ 讀不到片段 {frag_path}：{e}")
    print("    這段跳過，MCP server 未處理。")
    sys.exit(0)

# .claude.json 不在 DEST 底下：沒設 CLAUDE_CONFIG_DIR 時它在家目錄，而不是 ~/.claude/ 裡。
# 改用 DEST 會讀到不存在的檔，每次都把所有 server 當成缺的。
cfg_dir = os.environ.get("CLAUDE_CONFIG_DIR")
claude_json = os.path.join(cfg_dir, ".claude.json") if cfg_dir else os.path.expanduser("~/.claude.json")
# 檔案不存在是全新機器，等於沒有任何 server；存在卻讀不了就不能當成空的，
# 否則每個 server 都會被當成缺的去 add，蓋掉本機設定。
if not os.path.exists(claude_json):
    servers = {}
else:
    try:
        servers = json.load(open(claude_json, encoding="utf-8")).get("mcpServers")
    except Exception as e:
        print(f"  ✗ {claude_json} 讀不了（{e}），這段跳過。")
        sys.exit(0)
    # 沒有這個鍵才等於空；其他型別（包括空 list）都不是可以放心當成空的狀態。
    if servers is None:
        servers = {}
    elif not isinstance(servers, dict):
        print(f"  ✗ {claude_json} 的 mcpServers 不是物件，這段跳過。")
        sys.exit(0)

for name, spec in frag.items():
    local_spec = servers.get(name)
    if local_spec is None:
        if dry:
            print(f"  (dry) 會加入 {name}")
            continue
        r = subprocess.run(["claude", "mcp", "add-json", "-s", "user", name, json.dumps(spec)],
                           capture_output=True)
        if r.returncode == 0:
            print(f"  + {name}（需要登入的話，在 session 裡跑 /mcp）")
        else:
            print(f"  ✗ {name} 加入失敗：{(r.stderr or r.stdout).decode(errors='replace').strip()[:200]}")
        continue
    # 本機的值一律不印：url、args、env 都可能帶金鑰。只印鍵名與片段的值。
    diff = [k for k, v in spec.items() if local_spec.get(k) != v]
    for k in diff:
        print(f"  ! {name}.{k}: 本機的值與來源 {spec[k]!r} 不同 —— 保留本機，要換自己改")
    if not diff:
        print(f"  {name} 已存在")

extra = sorted(set(servers) - set(frag))
if extra:
    # 這台加的，或從片段拿掉但這台還留著的；分不出來，所以只列不移除。
    print("  ·  片段外的 user scope server（這台加的，或已從片段拿掉）：")
    for n in extra:
        print(f"      {n}  → 不要了就 claude mcp remove -s user {n}")
PYEOF

# --- 6. 驗證 ----------------------------------------------------------------
# **裝了幾支不等於裝對了。** 尤其 pstack 與 mattpocock-skills 承載整條工作流：
# 其中一支失敗而其他都成功時，畫面上跟全部成功一模一樣，直到要用它才發現。
echo
echo "[6/6] 驗證"
if [ -n "${DRY}" ]; then
    echo "  (dry，跳過)"
else
    _list=$(claude plugin list 2>/dev/null)
    _missing=""
    _disabled=""
    for p in ${PLUGINS}; do
        # **只比對名字不夠**：停用的 plugin 照樣列在 list 裡，只是 Status 變 disabled，
        # 於是「九個都在」會在九個全被停用時照樣印出來（實測確認）。
        # 取名字那行之後的區塊，看它是不是 enabled。
        _st=$(printf '%s\n' "${_list}" | awk -v want="${p}" '
            index($0, want) { found=1; next }
            found && /Status:/ { print; exit }
            found && /❯/ { exit }')
        case "${_st}" in
            "") _missing="${_missing} ${p}" ;;
            *enabled*) : ;;
            *) _disabled="${_disabled} ${p}" ;;
        esac
    done
    if [ -z "${_missing}" ] && [ -z "${_disabled}" ]; then
        echo "  ✓ $(printf '%s\n' ${PLUGINS} | wc -l | tr -d ' ') 個 plugin 都在且已啟用"
    fi
    if [ -n "${_missing}" ]; then
        echo "  ✗ 缺（沒裝上）："
        for m in ${_missing}; do echo "      ${m}"; done
    fi
    if [ -n "${_disabled}" ]; then
        echo "  ✗ 裝了但停用："
        for m in ${_disabled}; do echo "      ${m}  → claude plugin enable ${m%@*}"; done
    fi
    case "${_missing}${_disabled}" in
        *mattpocock-skills*)
            echo
            echo "  ⚠  mattpocock-skills 沒有生效——"
            echo "     需求訪談（grilling）在它那裡。" ;;
    esac
    case "${_missing}${_disabled}" in
        *pstack*)
            echo
            echo "  ⚠  pstack 沒有生效——實作流程（/pstack:poteto-mode）與交付前審查（interrogate）都在它那裡。" ;;
    esac

    # **多出來的也是漂移。** 清單拿掉一支，install 不會替你移除：它仍然載入、description
    # 仍佔清單預算，畫面上沒有任何訊號。只列不移除——那台機器可能是刻意多裝的，而移除收不回。
    # 只讀「Installed plugins:」段：其後的 Built-in 段不歸清單管，讀進來會全部誤報。
    _extra=$(printf '%s\n' "${_list}" | awk '
        /^Installed plugins:/ { on=1; next }
        /^[^ ]/ { on=0 }
        on && /❯/ { name=$2 }
        on && /Scope:/ && name { print name, $2; name="" }')
    _n_extra=0
    while read -r _name _scope; do
        [ -n "${_name}" ] || continue
        case "
${PLUGINS}
" in *"
${_name}
"*) continue ;; esac
        # project／local scope 歸該專案決定，只提一下，不算漂移。
        if [ "${_scope}" != user ]; then
            echo "  ·  ${_name}（${_scope} scope，歸裝它的專案管；要移除就到那個專案跑 claude plugin uninstall -s ${_scope} ${_name}）"
            continue
        fi
        if [ "${_n_extra}" -eq 0 ]; then
            echo "  ⚠  裝了但不在清單上（清單拿掉的、或這台刻意多裝的）："
        fi
        _n_extra=$((_n_extra + 1))
        echo "      ${_name}  → claude plugin uninstall ${_name}"
    done <<EOF
${_extra}
EOF
    # 讀不到清單時沒有多餘的可列，但那不是「沒有多餘的」。
    if ! printf '%s\n' "${_list}" | grep -q '^Installed plugins:'; then
        echo "  ✗ 讀不到 claude plugin list，清單外的 plugin 沒檢查"
    elif [ "${_n_extra}" -eq 0 ]; then
        echo "  ✓ 沒有清單外的 user scope plugin"
    fi

    # **全域規範與 `requirements` skill 指名的 skill 還在不在。** 上游改名時 Skill 工具呼叫會報錯，但規範
    # 的散文不會——它只是叫使用者打一個不存在的指令。而那份檔案每個 session 都載入。
    # （量過：那套 skill 幾個月內 11 支有 7 支改過名，而官方 marketplace 釘不了版本。）
    _dead=""
    # 只認反引號包住的 slash command 與限定名——裸的 `/xxx` 會抓到路徑
    # （`conventions/comments.md`、`build/test/run`），那種誤報會讓人學會忽略整段。
    for n in $(grep -ohE '`/[a-z][a-z-]+`|(mattpocock-skills|pstack):[a-z][a-z-]+' "${REPO}/harness/global-rules.md" "${REPO}/harness/skills/requirements/SKILL.md" 2>/dev/null \
               | tr -d '`' | sed -E 's#^(mattpocock-skills|pstack):##; s|^/||' | sort -u); do
        case "${n}" in
            plugin|tasks|clear|compact|config|help|artifacts|loop|init) continue ;;
        esac
        find "${DEST}/plugins/cache" -type d -name "${n}" 2>/dev/null | grep -q . || _dead="${_dead} ${n}"
    done
    if [ -n "${_dead}" ]; then
        echo "  ⚠  全域規範或 requirements 指名但找不到的 skill（可能上游改名了）："
        for d in ${_dead}; do echo "      ${d}"; done
        echo "     散文路線圖的死指標不會報錯，只會叫你打一個不存在的指令。"
    else
        echo "  ✓ 全域規範與 requirements 指名的 skill 都存在"
    fi

    # **第 5 段印了「+」不等於 server 在。** 同 plugin：加入失敗與成功之外，
    # 還有加進了別的 scope、或之後被手動移除，畫面上都看不出來。
    _mcp_names=$(uv run --quiet --no-project python -c 'import json,sys; print("\n".join(json.load(open(sys.argv[1], encoding="utf-8"))))' \
                 "${REPO}/bootstrap/mcp.fragment.json" 2>/dev/null)
    _mcp_missing=""
    for n in ${_mcp_names}; do
        claude mcp get "${n}" 2>/dev/null | grep -q 'Scope: User config' || _mcp_missing="${_mcp_missing} ${n}"
    done
    if [ -z "${_mcp_names}" ]; then
        echo "  ✗ 讀不到 mcp.fragment.json，MCP server 沒檢查"
    elif [ -n "${_mcp_missing}" ]; then
        echo "  ✗ 片段裡的 MCP server 不在 user scope："
        for m in ${_mcp_missing}; do echo "      ${m}"; done
    else
        echo "  ✓ 片段裡的 MCP server 都在 user scope"
    fi
fi

echo
echo "在每個新 repo 裡跑一次。它寫兩樣東西：這台機器的 ~/.claude/rules/pstack-models.md"
echo "（poteto-mode 派 subagent 時照它選模型，跨 repo 共用），以及問要不要替該 repo 產生驗證用的 skill："
echo "  /pstack:setup-pstack"
