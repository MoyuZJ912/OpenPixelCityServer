#!/usr/bin/env bash
# 指尖像素城 · 本地私服状态
# 报告：HTTP /health、WS 端口、PID、本地宿主页面（若已启动）、日志尾部。
#
# 用法：bash integration/status.sh
# 环境变量：HTTP_PORT(8088) / WS_PORT(9001) / LOG_DIR / BIND_HOST 与 start.sh 一致。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
RUN_DIR="$SCRIPT_DIR/.run"
HTTP_PORT="${HTTP_PORT:-8088}"
WS_PORT="${WS_PORT:-9001}"
LOG_DIR="${LOG_DIR:-$SCRIPT_DIR/logs}"
BIND_HOST="${BIND_HOST:-0.0.0.0}"
NODE_BIN="${NODE_BIN:-node}"

if [[ "${BIND_HOST}" == "0.0.0.0" || "${BIND_HOST}" == "::" || "${BIND_HOST}" == "" ]]; then
  CHECK_HOST="127.0.0.1"
else
  CHECK_HOST="$BIND_HOST"
fi
HOST_BIND="${XK_HOST_BIND:-127.0.0.1}"
if [[ "${HOST_BIND}" == "0.0.0.0" || "${HOST_BIND}" == "::" || "${HOST_BIND}" == "" ]]; then
  HOST_CHECK_HOST="127.0.0.1"
else
  HOST_CHECK_HOST="$HOST_BIND"
fi

section() { printf '\n== %s ==\n' "$*"; }

pid_info() {
  local name="$1" pidfile="$2" match="$3"
  if [[ ! -f "$pidfile" ]]; then
    printf '%s: 无 PID 文件（%s）\n' "$name" "$pidfile"
    return
  fi
  local pid
  pid="$(tr -d '[:space:]' < "$pidfile" 2>/dev/null || true)"
  if [[ ! "$pid" =~ ^[0-9]+$ ]]; then
    printf '%s: PID 文件内容非法（%s）\n' "$name" "$pid"
    return
  fi
  if ! kill -0 "$pid" 2>/dev/null; then
    printf '%s: PID=%s 已不存在（PID 文件残留）\n' "$name" "$pid"
    return
  fi
  local cmd
  cmd="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
  if [[ "$cmd" == *"$match"* ]]; then
    printf '%s: PID=%s 运行中（cmdline 校验通过）\n' "$name" "$pid"
  else
    printf '%s: PID=%s 存活但 cmdline 不匹配（可能已被复用）: %s\n' "$name" "$pid" "${cmd:0:160}"
  fi
}

check_http() {
  local label="$1" url="$2"
  "$NODE_BIN" -e '
    const url = process.argv[1];
    fetch(url, { signal: AbortSignal.timeout(2000) })
      .then(async (r) => {
        const text = await r.text();
        let summary = text;
        try {
          const j = JSON.parse(text);
          if (j && typeof j === "object") summary = JSON.stringify(j);
        } catch {}
        console.log(`HTTP ${r.status} ${url}\n  body: ${String(summary).replace(/\s+/g, " ").slice(0, 500)}`);
        process.exit(r.ok ? 0 : 1);
      })
      .catch((e) => {
        console.log(`不可达 ${url}: ${e && (e.cause ? (e.cause.code || e.cause.message) : e.message)}`);
        process.exit(1);
      });
  ' "$url" || true
}

check_tcp() {
  local label="$1" host="$2" port="$3"
  if "$NODE_BIN" -e '
    const net = require("node:net");
    const s = net.connect({ host: process.argv[1], port: Number(process.argv[2]) });
    s.setTimeout(1200);
    s.on("connect", () => { console.log(`TCP ${process.argv[1]}:${process.argv[2]} 可连接（${process.argv[3]}）`); s.destroy(); process.exit(0); });
    s.on("timeout", () => { console.log(`TCP ${process.argv[1]}:${process.argv[2]} 超时（${process.argv[3]}）`); s.destroy(); process.exit(1); });
    s.on("error", (e) => { console.log(`TCP ${process.argv[1]}:${process.argv[2]} 不可连接（${process.argv[3]}）: ${e.code || e.message}`); process.exit(1); });
  ' "$host" "$port" "$label"; then :; else :; fi
}

echo "指尖像素城 · 本地私服状态（$(date '+%Y-%m-%d %H:%M:%S %z')）"

section "private-server 进程"
pid_info "server" "$RUN_DIR/server.pid" "private-server/src/main.js"

section "HTTP 健康检查"
check_http "server" "http://${CHECK_HOST}:${HTTP_PORT}/health"

section "WebSocket 端口"
check_tcp "WS" "$CHECK_HOST" "$WS_PORT"

section "本地宿主页面（local-host，可选）"
HOST_PORT="${HOST_PORT:-8090}"
pid_info "host" "$RUN_DIR/host.pid" "local-host/server.js"
if [[ -f "$PROJECT_ROOT/local-host/server.js" ]]; then
  check_http "local-host" "http://${HOST_CHECK_HOST}:${HOST_PORT}/health"
  check_tcp "local-host" "$HOST_CHECK_HOST" "$HOST_PORT"
else
  echo "未安装 local-host/server.js"
fi

section "日志尾部"
if [[ -f "$LOG_DIR/server.log" ]]; then
  echo "--- $LOG_DIR/server.log（最后 15 行）---"
  tail -n 15 "$LOG_DIR/server.log" || true
else
  echo "无 server 日志: $LOG_DIR/server.log"
fi
if [[ -f "$LOG_DIR/host.log" ]]; then
  echo "--- $LOG_DIR/host.log（最后 8 行）---"
  tail -n 8 "$LOG_DIR/host.log" || true
fi
