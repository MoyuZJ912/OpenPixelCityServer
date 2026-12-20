#!/usr/bin/env bash
# 指尖像素城 · 本地私服一键启动（HTTP 静态/业务网关 + WebSocket 游戏服）
#
# 用法：bash integration/start.sh
# 环境变量：
#   HTTP_PORT   HTTP 端口，默认 8088
#   WS_PORT     WebSocket 端口，默认 9001
#   DATA_DIR    存档目录，默认 <项目>/private-server/data
#   LOG_DIR     日志目录，默认 <项目>/integration/logs
#   BIND_HOST   绑定地址，默认 0.0.0.0（--host）
#   NODE_BIN    node 可执行文件，默认 node
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
PRIVATE_DIR="$PROJECT_ROOT/private-server"
MAIN_JS="$PRIVATE_DIR/src/main.js"
RUN_DIR="$SCRIPT_DIR/.run"
PID_FILE="$RUN_DIR/server.pid"

HTTP_PORT="${HTTP_PORT:-8088}"
WS_PORT="${WS_PORT:-9001}"
DATA_DIR="${DATA_DIR:-$PRIVATE_DIR/data}"
LOG_DIR="${LOG_DIR:-$SCRIPT_DIR/logs}"
BIND_HOST="${BIND_HOST:-0.0.0.0}"
NODE_BIN="${NODE_BIN:-node}"
SERVER_LOG="$LOG_DIR/server.log"

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
  exit 0
fi

log()  { printf '[start] %s\n' "$*"; }
warn() { printf '[start][warn] %s\n' "$*" >&2; }
fail() { printf '[start][error] %s\n' "$*" >&2; exit 1; }

validate_port() {
  local name="$1" value="$2"
  case "$value" in
    ''|*[!0-9]*) fail "$name 不是合法端口: '$value'（应为 1-65535 的整数）" ;;
  esac
  if (( value < 1 || value > 65535 )); then
    fail "$name 超出范围: $value（应为 1-65535）"
  fi
}

update_check_host() {
  # 0.0.0.0 / :: 绑定监听所有地址，健康检查走回环
  if [[ "$BIND_HOST" == "0.0.0.0" || "$BIND_HOST" == "::" || "$BIND_HOST" == "" ]]; then
    CHECK_HOST="127.0.0.1"
  else
    CHECK_HOST="$BIND_HOST"
  fi
}

# /health 是否为本项目服务（返回 {"ok":true,...}）
health_ok() {
  "$NODE_BIN" -e '
    fetch(process.argv[1], { signal: AbortSignal.timeout(1500) })
      .then(async (r) => {
        if (!r.ok) process.exit(1);
        const j = await r.json().catch(() => null);
        process.exit(j && j.ok === true ? 0 : 1);
      })
      .catch(() => process.exit(1));
  ' "http://${CHECK_HOST}:${HTTP_PORT}/health" >/dev/null 2>&1
}

# 本机 127.0.0.1:port 是否已有监听
port_in_use() {
  "$NODE_BIN" -e '
    const net = require("node:net");
    const s = net.connect({ host: "127.0.0.1", port: Number(process.argv[1]) });
    s.setTimeout(800);
    s.on("connect", () => { s.destroy(); process.exit(0); });
    s.on("timeout", () => { s.destroy(); process.exit(1); });
    s.on("error", () => process.exit(1));
  ' "$1" >/dev/null 2>&1
}

pid_alive() {
  local pid="$1"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  kill -0 "$pid" 2>/dev/null
}

pid_cmdline() {
  tr '\0' ' ' < "/proc/$1/cmdline" 2>/dev/null || true
}

show_failure_log() {
  if [[ -f "$SERVER_LOG" ]]; then
    printf '\n----- %s 最后 30 行 -----\n' "$SERVER_LOG" >&2
    tail -n 30 "$SERVER_LOG" >&2 || true
    printf '%s\n' '----- 日志结束 -----' >&2
  else
    printf '（日志文件不存在: %s）\n' "$SERVER_LOG" >&2
  fi
}

validate_port "HTTP_PORT" "$HTTP_PORT"
validate_port "WS_PORT" "$WS_PORT"
if [[ "$HTTP_PORT" == "$WS_PORT" ]]; then
  fail "HTTP_PORT 与 WS_PORT 不能相同（当前都是 $HTTP_PORT）"
fi
update_check_host

command -v "$NODE_BIN" >/dev/null 2>&1 || fail "找不到 node（$NODE_BIN）。请安装 Node.js 24，或设置 NODE_BIN。"
[[ -f "$MAIN_JS" ]] || fail "找不到服务端入口: $MAIN_JS"
if [[ ! -f "$PRIVATE_DIR/node_modules/ws/package.json" && ! -f "$PROJECT_ROOT/node_modules/ws/package.json" ]]; then
  fail "缺少 ws 依赖。请先安装：cd \"$PRIVATE_DIR\" && npm install"
fi

mkdir -p "$RUN_DIR" "$LOG_DIR" "$DATA_DIR"

# 1) 幂等：已有本项目服务健康运行
if health_ok; then
  if [[ -f "$PID_FILE" ]]; then
    log "本地私服已在运行（/health 正常，PID=$(tr -d '[:space:]' < "$PID_FILE" 2>/dev/null || true)），无需重复启动。"
  else
    log "本地私服已在运行（/health 正常，端口 $HTTP_PORT），无需重复启动。"
  fi
  log "HTTP: http://${CHECK_HOST}:${HTTP_PORT}/   WS: ws://${CHECK_HOST}:${WS_PORT}/"
  log "日志: $SERVER_LOG"
  exit 0
fi

# 2) 旧 PID 文件：活着但 health 不通 -> 明确报错；已死 -> 清理
if [[ -f "$PID_FILE" ]]; then
  old_pid="$(tr -d '[:space:]' < "$PID_FILE" 2>/dev/null || true)"
  if pid_alive "$old_pid"; then
    old_cmd="$(pid_cmdline "$old_pid")"
    if [[ "$old_cmd" == *"private-server/src/main.js"* ]]; then
      fail "PID 文件指向的服务端进程仍在运行（PID=$old_pid），但 /health 无响应。请先运行 bash integration/stop.sh，或查看日志: $SERVER_LOG"
    fi
  fi
  warn "清理失效的 PID 文件（$PID_FILE）"
  rm -f "$PID_FILE"
fi

# 3) 端口占用检测（不是本项目 /health 的情况）
if port_in_use "$HTTP_PORT"; then
  fail "HTTP 端口 $HTTP_PORT 已被其他进程占用。可用环境变量覆盖后重试：HTTP_PORT=18088 WS_PORT=19001 bash integration/start.sh"
fi
if port_in_use "$WS_PORT"; then
  fail "WS 端口 $WS_PORT 已被其他进程占用。可用环境变量覆盖后重试：HTTP_PORT=18088 WS_PORT=19001 bash integration/start.sh"
fi

# 4) 后台启动
log "启动服务端: HTTP=$HTTP_PORT WS=$WS_PORT DATA_DIR=$DATA_DIR"
: > "$SERVER_LOG"
(
  cd "$PRIVATE_DIR"
  exec nohup "$NODE_BIN" "$MAIN_JS" \
    --http-port "$HTTP_PORT" \
    --ws-port "$WS_PORT" \
    --data-dir "$DATA_DIR" \
    --host "$BIND_HOST" \
    >> "$SERVER_LOG" 2>&1
) &
server_pid=$!
disown "$server_pid" 2>/dev/null || true
printf '%s\n' "$server_pid" > "$PID_FILE"
log "已启动进程 PID=$server_pid，等待 /health（最多 20 秒）…"

cleanup_failed_start() {
  local pid="$1"
  if pid_alive "$pid"; then
    kill -TERM "$pid" 2>/dev/null || true
    for _ in $(seq 1 25); do
      pid_alive "$pid" || break
      sleep 0.2
    done
    if pid_alive "$pid"; then
      kill -KILL "$pid" 2>/dev/null || true
    fi
  fi
  rm -f "$PID_FILE"
}

ready=0
for _ in $(seq 1 100); do
  if health_ok; then ready=1; break; fi
  if ! pid_alive "$server_pid"; then
    printf '[start][error] 服务端进程提前退出（PID=%s）。\n' "$server_pid" >&2
    show_failure_log
    rm -f "$PID_FILE"
    exit 1
  fi
  sleep 0.2
done

if [[ "$ready" != "1" ]]; then
  printf '[start][error] 等待 /health 超时（20 秒）。\n' >&2
  show_failure_log
  cleanup_failed_start "$server_pid"
  exit 1
fi

log "启动成功"
printf '  HTTP:  http://%s:%s/   （/health 正常）\n' "$CHECK_HOST" "$HTTP_PORT"
printf '  WS:    ws://%s:%s/   （客户端路径 /xkminirelease_1，任意 path 均可）\n' "$CHECK_HOST" "$WS_PORT"
printf '  PID:   %s（%s）\n' "$server_pid" "$PID_FILE"
printf '  数据:  %s\n' "$DATA_DIR"
printf '  日志:  %s\n' "$SERVER_LOG"
