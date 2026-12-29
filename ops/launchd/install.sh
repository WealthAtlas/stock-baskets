#!/bin/sh
# Builds the pages and starts the app from login, on http://127.0.0.1:8770. Run it again after pulling code.
#   ops/launchd/install.sh
#   ops/launchd/install.sh --remove     (the data stays)
set -eu

repo=$(cd "$(dirname "$0")/../.." && pwd)
name=com.stock-baskets
out="$HOME/Library/LaunchAgents/$name.plist"
domain="gui/$(id -u)"
home="${BASKETS_HOME:-$HOME/.local/share/stock-baskets}"

stop() {
  launchctl bootout "$domain/$name" 2>/dev/null || true
  # bootout returns before the old process has exited, and starting it again in that window fails
  i=0
  while launchctl print "$domain/$name" >/dev/null 2>&1; do
    i=$((i + 1))
    [ "$i" -le 60 ] || { echo "$name did not stop within 30s" >&2; exit 1; }
    sleep 0.5
  done
}

if [ "${1:-}" = "--remove" ]; then
  stop
  rm -f "$out"
  echo "removed $name"
  exit 0
fi

uv=$(command -v uv) || { echo "uv not found on PATH" >&2; exit 2; }
command -v pnpm >/dev/null || { echo "pnpm not found on PATH" >&2; exit 2; }
node=$(command -v node) || { echo "node not found on PATH" >&2; exit 2; }  # runs the price scripts
"$node" --permission --allow-net -e 0 2>/dev/null || { echo "node is too old: price scripts need version 25 or later" >&2; exit 2; }
uv sync --project "$repo" --quiet
pnpm --dir "$repo/web" install --frozen-lockfile
pnpm --dir "$repo/web" build

mkdir -p "$home/logs" "$HOME/Library/LaunchAgents"
stop
sed -e "s|__REPO__|$repo|g" -e "s|__UV__|$uv|g" -e "s|__NODE__|$node|g" -e "s|__HOME__|$home|g" -e "s|__LOGS__|$home/logs|g" \
  "$repo/ops/launchd/$name.plist" > "$out"
plutil -lint "$out" >/dev/null
launchctl bootstrap "$domain" "$out"
echo "installed $name: http://127.0.0.1:8770 (log: $home/logs/baskets.log)"
