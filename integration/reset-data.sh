#!/usr/bin/env bash
# 指尖像素城 · 重置本地存档（谨慎）
#   1. 若服务端仍在运行，拒绝操作（请先 bash integration/stop.sh）；
#   2. 备份 $DATA_DIR/store.json 到 $DATA_DIR/backup-<时间戳>/store.json；
#   3. 删除 $DATA_DIR/store.json 与 $DATA_DIR/server.json（不删 node_modules，也不删整个 data）。
#
# 用法：bash integration/reset-data.sh --yes
# 环境变量：DATA_DIR（默认 <项目>/private-server/data）
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
PRIVATE_DIR="$PROJECT_ROOT/private-server"
DATA_DIR="${DATA_DIR:-$PRIVATE_DIR/data}"
PID_FILE="$SCRIPT_DIR/.run/server.pid"

usage() {
  cat <<'EOF'
用法: bash integration/reset-data.sh --yes

备份并删除本地私服存档：
  - 备份 data/store.json 到 data/backup-<时间戳>/store.json
  - 删除 data/store.json 与 data/server.json
  - 不删除 node_modules，不删除整个 data 目录

必须显式传入 --yes 才会执行。执行前请先停止服务（bash integration/stop.sh）。
可用环境变量 DATA_DIR 覆盖数据目录（默认 private-server/data）。
EOF
}

confirmed=0
for arg in "$@"; do
  case "$arg" in
    --yes|-y) confirmed=1 ;;
    --help|-h) usage; exit 0 ;;
    *) echo "[reset][error] 未知参数: $arg" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ "$confirmed" != "1" ]]; then
  usage >&2
  echo "[reset][error] 缺少 --yes，未做任何修改。" >&2
  exit 2
fi

# 运行中拒绝：运行中的服务可能继续写 store.json，备份会不一致
if [[ -f "$PID_FILE" ]]; then
  pid="$(tr -d '[:space:]' < "$PID_FILE" 2>/dev/null || true)"
  if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
    cmd="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
    if [[ "$cmd" == *"private-server/src/main.js"* ]]; then
      echo "[reset][error] 服务端仍在运行（PID=$pid）。请先执行: bash integration/stop.sh" >&2
      exit 1
    fi
  fi
fi

if [[ ! -d "$DATA_DIR" ]]; then
  echo "[reset] 数据目录不存在: $DATA_DIR（无需重置）"
  exit 0
fi

store="$DATA_DIR/store.json"
server_json="$DATA_DIR/server.json"
stamp="$(date '+%Y%m%d-%H%M%S')"
backup_dir="$DATA_DIR/backup-$stamp"
n=1
while [[ -e "$backup_dir" ]]; do
  backup_dir="$DATA_DIR/backup-$stamp-$n"
  n=$((n + 1))
done

if [[ -f "$store" ]]; then
  mkdir -p "$backup_dir"
  cp -p "$store" "$backup_dir/store.json"
  echo "[reset] 已备份: $store -> $backup_dir/store.json"
else
  echo "[reset] 未找到 store.json（无存档可备份）: $store"
fi

if [[ -f "$store" ]]; then
  rm -f "$store"
  echo "[reset] 已删除: $store"
fi
if [[ -f "$server_json" ]]; then
  rm -f "$server_json"
  echo "[reset] 已删除: $server_json"
fi

echo "[reset] 完成。node_modules 与 data 目录本身未删除。备份目录: ${backup_dir}（仅当存在 store.json 时创建）"
