# 重指令的入口。heavy_commands.py 在前面補上 shebang、標記與 osyuu_* 設定，存成跟指令同名的檔案。
# 只用 shell 內建指令：輕的呼叫每次都會經過這裡。變數一律加 osyuu_ 前綴，撞名會改到傳給真指令的環境變數。

osyuu_say() { printf 'osyuu-harness: %s\n' "$*" >&2; }

osyuu_real=
set -f
IFS=:
for osyuu_dir in $PATH; do
  osyuu_try=${osyuu_dir:-.}/$osyuu_name
  [ -f "$osyuu_try" ] && [ -x "$osyuu_try" ] || continue
  # 靠標記認出任何版本、任何資料夾裡的入口；把另一個入口當成真指令會無限遞迴。
  osyuu_line=
  { read -r osyuu_line && [ "$osyuu_line" = '#!/bin/sh' ] && read -r osyuu_line; } 2>/dev/null <"$osyuu_try"
  [ "$osyuu_line" = "$osyuu_mark" ] && continue
  osyuu_real=$osyuu_try
  break
done
set +f
unset IFS

if [ -z "$osyuu_real" ]; then
  printf '%s: command not found\n' "$osyuu_name" >&2
  exit 127
fi

# 下面找 Python 時，uv 與它試跑的 python 自己也可能有規則；讓它們排隊會無止境地呼叫自己。
[ -z "${OSYUU_HEAVY_LOOKUP-}" ] || exec "$osyuu_real" "$@"

osyuu_newline='
'
osyuu_hit=
for osyuu_arg do
  case $osyuu_words in *"$osyuu_newline$osyuu_arg$osyuu_newline"*) osyuu_hit=1; break ;; esac
done
case $osyuu_kind$osyuu_hit in
  light | heavy1) ;;
  broken*) osyuu_say "$osyuu_notice $osyuu_name runs without a limit."; exec "$osyuu_real" "$@" ;;
  *) exec "$osyuu_real" "$@" ;;
esac

# 已在某個 slot 裡就不再排隊。環境變數可能比 build 活得久，所以要對得上 slot 檔現在的內容，而且持有者還活著。
if [ -n "${OSYUU_HEAVY_HOLDER-}" ]; then
  osyuu_line=
  { read -r osyuu_line <"$osyuu_slots/${OSYUU_HEAVY_HOLDER%% *}"; } 2>/dev/null
  osyuu_pid=${OSYUU_HEAVY_HOLDER#* }
  if [ "$osyuu_line" = "$OSYUU_HEAVY_HOLDER" ] && kill -0 "${osyuu_pid%% *}" 2>/dev/null; then
    exec "$osyuu_real" "$@"
  fi
fi

[ -z "$osyuu_notice" ] || osyuu_say "$osyuu_notice"

# 用 uv 找 Python 再直接執行：uv run 會改掉 PATH 等環境變數，build 會跟著拿到。
osyuu_said=
osyuu_code=1
if osyuu_python=$(OSYUU_HEAVY_LOOKUP=1 uv python find --no-config --no-project --system '>=3.11' </dev/null 2>/dev/null); then
  # fd 8 是回報用的 pipe：runner 在啟動真指令前寫 started，也靠它得知這個 shell 死了。
  {
    osyuu_said=$("$osyuu_python" -IS "$osyuu_runner" "$osyuu_slots" "$osyuu_name" "${LC_CTYPE-}" "$osyuu_real" "$@" 8>&1 >&9 9>&-)
    osyuu_code=$?
  } 9>&1
fi
[ "$osyuu_said" = started ] && exit "$osyuu_code"
# 排隊時被中斷（HUP、INT、ALRM、TERM）不是故障，不能接著把 build 跑起來。
case $osyuu_code in 129 | 130 | 142 | 143) exit "$osyuu_code" ;; esac
osyuu_say "the limit on heavy commands does not work here, so $osyuu_name runs without it."
exec "$osyuu_real" "$@"
