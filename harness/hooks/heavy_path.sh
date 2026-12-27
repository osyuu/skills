# 印出加上入口的 PATH。heavy_commands.py 在前面補上 shebang 與 fronts，存到 plugin 之外；每次 Bash 呼叫前由 /bin/sh 執行，
# 所以使用者 shell 的選項、alias 與函式影響不到這裡，這裡的變數也不會留在那邊。
kept=:$PATH:
while :; do
  case $kept in *":$fronts/"*) ;; *) break ;; esac
  rest=${kept#*":$fronts/"}
  kept=${kept%%":$fronts/"*}:${rest#*:}
done
kept=${kept#:}
PATH=${kept%:}

# 這個 shell 裡沒有真指令的，就不放它的入口：腳本用 `command -v` 判斷裝了沒有，會走錯分支。
first=
for folder in "$fronts"/*; do
  command -v -- "${folder##*/}" >/dev/null && first=$first$folder:
done
printf %s "$first$PATH"
