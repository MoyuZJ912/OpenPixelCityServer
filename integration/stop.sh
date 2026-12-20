#!/usr/bin/env bash
# 指尖像素城 · 停止 integration/start.sh / start-all.sh 启动的进程
# 仅处理 integration/.run/*.pid 中的 PID，并在 kill 前用 /proc/<pid>/cmdline 校验，
# 避免 PID 被系统复用后误杀无关进程。
#
# 用法：bash integration/stop.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
RUN_DIR="$SCRIPT_DIR/.run"

log()  { printf '[stop] %s\n' "$*"; }
warn() { printf '[stop][warn] %s\n' "$*" >&2; }

pid_alive() {
  local pid="$1"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  kill -0 "$pid" 2>/dev/null
}

pid_cmdline() {
  tr '\0' ' ' < "/proc/$1/cmdline" 2>/dev/null || true
}

# stop_one <显示名> <pid文件> <cmdline 必须包含的片段>
stop_one() {
  local name="$1" pidfile="$2" match="$3"
  if [[ ! -f "$pidfile" ]]; then
    log "$name: 没有 PID 文件（$pidfile），未处理"
    return 0
  fi
  local pid
  pid="$(tr -d '[:space:]' < "$pidfile" 2>/dev/null || true)"
  if [[ ! "$pid" =~ ^[0-9]+$ ]]; then
    warn "$name: PID 文件内容非法（'$pid'），清理 PID 文件"
    rm -f "$pidfile"
    return 0
  fi
  if ! pid_alive "$pid"; then
    log "$name: 进程 PID=$pid 已不存在，清理 PID 文件"
    rm -f "$pidfile"
    return 0
  fi
  local cmd
  cmd="$(pid_cmdline "$pid")"
  if [[ "$cmd" != *"$match"* ]]; then
    warn "$name: PID=$pid 的 cmdline 不包含 '$match'，拒绝 kill（可能已被复用）。cmdline: ${cmd:0:200}"
    rm -f "$pidfile"
    return 0
  fi

  log "$name: 发送 SIGTERM 给 PID=$pid"
  kill -TERM "$pid" 2>/dev/null || true
  local i
  for i in $(seq 1 50); do   # 最多 10 秒
    pid_alive "$pid" || break
    sleep 0.2
  done
  if pid_alive "$pid"; then
    warn "$name: PID=$pid 10 秒内未退出，发送 SIGKILL"
    kill -KILL "$pid" 2>/dev/null || true
    for i in $(seq 1 25); do
      pid_alive "$pid" || break
      sleep 0.2
    done
  fi
  if pid_alive "$pid"; then
    warn "$name: PID=$pid 仍然存活，请手动检查"
    return 1
  fi
  log "$name: 已退出（PID=$pid），清理 PID 文件"
  rm -f "$pidfile"
  return 0
}

rc=0
stop_one "private-server" "$RUN_DIR/server.pid" "private-server/src/main.js" || rc=1
stop_one "local-host" "$RUN_DIR/host.pid" "local-host/server.js" || rc=1
exit "$rc"
