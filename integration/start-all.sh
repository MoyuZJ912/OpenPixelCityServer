#!/usr/bin/env bash
# 指尖像素城 · 一键启动私服 + 本地宿主页面（可选）
#
# 用法：
#   bash integration/start-all.sh            # 私服 + 本地宿主页面
#   bash integration/start-all.sh --no-host  # 只起 private-server（同 start.sh）
#
# 环境变量：
#   HTTP_PORT 8088（私服 HTTP）、WS_PORT 9001（私服 WS）
#   HOST_PORT 8090（本地宿主页面，start-all 默认）、XK_HOST_BIND 0.0.0.0（默认对局域网/手机浏览器开放；127.0.0.1 仅本机）
#   DATA_DIR / LOG_DIR / BIND_HOST 同 start.sh
#   local-host 不存在或启动失败只打印 warning，不影响私服启动。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
RUN_DIR="$SCRIPT_DIR/.run"
HOST_PID_FILE="$RUN_DIR/host.pid"

HTTP_PORT="${HTTP_PORT:-8088}"
WS_PORT="${WS_PORT:-9001}"
HOST_PORT="${HOST_PORT:-8090}"
LOG_DIR="${LOG_DIR:-$SCRIPT_DIR/logs}"
NODE_BIN="${NODE_BIN:-node}"
LOCAL_HOST_DIR="$PROJECT_ROOT/local-host"
HOST_SERVER="$LOCAL_HOST_DIR/server.js"
HOST_SHIM="$LOCAL_HOST_DIR/shim/index.js"
HOST_LOG="$LOG_DIR/host.log"
HOST_BIND="${XK_HOST_BIND:-0.0.0.0}"

if [[ "$HOST_BIND" == "0.0.0.0" || "$HOST_BIND" == "::" || -z "$HOST_BIND" ]]; then
  HOST_URL_HOST="127.0.0.1"
else
  HOST_URL_HOST="$HOST_BIND"
fi

log()  { printf '[start-all] %s\n' "$*"; }
warn() { printf '[start-all][warn] %s\n' "$*" >&2; }

for arg in "$@"; do
  case "$arg" in
    --no-host) NO_HOST=1 ;;
    --help|-h)
      sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "[start-all][error] 未知参数: $arg（支持 --no-host / --help）" >&2; exit 2 ;;
  esac
done
NO_HOST="${NO_HOST:-0}"

export HTTP_PORT WS_PORT LOG_DIR NODE_BIN
if [[ -n "${DATA_DIR:-}" ]]; then export DATA_DIR; fi
if [[ -n "${BIND_HOST:-}" ]]; then export BIND_HOST; fi

# ---------- 1) 私服 ----------
if ! bash "$SCRIPT_DIR/start.sh"; then
  echo "[start-all][error] private-server 启动失败，已中止。" >&2
  exit 1
fi

if [[ "$NO_HOST" == "1" ]]; then
  log "--no-host：仅启动 private-server，跳过本地宿主页面。"
  exit 0
fi

# ---------- 2) 本地宿主页面（容错） ----------
if [[ ! -f "$HOST_SERVER" ]]; then
  warn "未找到 local-host/server.js（$HOST_SERVER），跳过本地宿主页面；私服仍已启动。"
  log "可用: bash integration/status.sh 查看私服状态"
  exit 0
fi
if [[ ! -f "$HOST_SHIM" ]]; then
  warn "未找到 local-host/shim/index.js，宿主 shim 不完整，跳过本地宿主页面；私服仍已启动。"
  exit 0
fi
if [[ ! -f "$LOCAL_HOST_DIR/web/index.html" ]]; then
  warn "未找到 local-host/web/index.html，跳过本地宿主页面；私服仍已启动。"
  exit 0
fi

host_health_ok() {
  "$NODE_BIN" -e '
    fetch(process.argv[1], { signal: AbortSignal.timeout(1500) })
      .then(async (r) => {
        if (!r.ok) process.exit(1);
        const j = await r.json().catch(() => null);
        process.exit(j && j.ok === true ? 0 : 1);
      })
      .catch(() => process.exit(1));
  ' "http://${HOST_URL_HOST}:${HOST_PORT}/health" >/dev/null 2>&1
}

host_port_in_use() {
  "$NODE_BIN" -e '
    const net = require("node:net");
    const s = net.connect({ host: "127.0.0.1", port: Number(process.argv[1]) });
    s.setTimeout(800);
    s.on("connect", () => { s.destroy(); process.exit(0); });
    s.on("timeout", () => { s.destroy(); process.exit(1); });
    s.on("error", () => process.exit(1));
  ' "$1" >/dev/null 2>&1
}

if [[ "$HOST_PORT" == "$HTTP_PORT" || "$HOST_PORT" == "$WS_PORT" ]]; then
  warn "HOST_PORT=$HOST_PORT 与私服端口（HTTP=$HTTP_PORT / WS=$WS_PORT）冲突，跳过本地宿主页面；可用 HOST_PORT=18090 覆盖。"
  exit 0
fi

mkdir -p "$RUN_DIR" "$LOG_DIR"

if host_health_ok; then
  if [[ -f "$HOST_PID_FILE" ]]; then
    log "本地宿主页面已在运行（PID=$(tr -d '[:space:]' < "$HOST_PID_FILE" 2>/dev/null || true)），无需重复启动。"
  else
    log "本地宿主页面已在运行（端口 $HOST_PORT），无需重复启动。"
  fi
  log "页面: http://${HOST_URL_HOST}:${HOST_PORT}/"
  exit 0
fi

if [[ -f "$HOST_PID_FILE" ]]; then
  old_host_pid="$(tr -d '[:space:]' < "$HOST_PID_FILE" 2>/dev/null || true)"
  if [[ "$old_host_pid" =~ ^[0-9]+$ ]] && kill -0 "$old_host_pid" 2>/dev/null; then
    old_cmd="$(tr '\0' ' ' < "/proc/$old_host_pid/cmdline" 2>/dev/null || true)"
    if [[ "$old_cmd" == *"local-host/server.js"* ]]; then
      warn "本地宿主进程存在（PID=$old_host_pid）但 /health 无响应，先停止旧进程再启动。"
      kill -TERM "$old_host_pid" 2>/dev/null || true
      for _ in $(seq 1 25); do kill -0 "$old_host_pid" 2>/dev/null || break; sleep 0.2; done
      if kill -0 "$old_host_pid" 2>/dev/null; then kill -KILL "$old_host_pid" 2>/dev/null || true; fi
    fi
  fi
  rm -f "$HOST_PID_FILE"
fi

if host_port_in_use "$HOST_PORT"; then
  warn "HOST_PORT=$HOST_PORT 已被其他进程占用，跳过本地宿主页面；可用 HOST_PORT=18090 覆盖后重试。私服仍已启动。"
  exit 0
fi

log "启动本地宿主页面: http://${HOST_URL_HOST}:${HOST_PORT}/ （backend=http://127.0.0.1:${HTTP_PORT}）"
: > "$HOST_LOG"
(
  cd "$LOCAL_HOST_DIR"
  exec nohup "$NODE_BIN" "$HOST_SERVER" \
    --port "$HOST_PORT" \
    --host "$HOST_BIND" \
    --backend "http://127.0.0.1:${HTTP_PORT}" \
    >> "$HOST_LOG" 2>&1
) &
host_pid=$!
disown "$host_pid" 2>/dev/null || true
printf '%s\n' "$host_pid" > "$HOST_PID_FILE"

host_ready=0
for _ in $(seq 1 75); do   # 最多 15 秒
  if host_health_ok; then host_ready=1; break; fi
  if ! kill -0 "$host_pid" 2>/dev/null; then
    warn "本地宿主进程提前退出（PID=$host_pid）。最后日志："
    if [[ -f "$HOST_LOG" ]]; then tail -n 20 "$HOST_LOG" >&2 || true; fi
    rm -f "$HOST_PID_FILE"
    log "私服仍正常运行：http://127.0.0.1:${HTTP_PORT}/"
    exit 0
  fi
  sleep 0.2
done

if [[ "$host_ready" != "1" ]]; then
  warn "等待本地宿主 /health 超时（15 秒），停止该宿主进程。最后日志："
  if [[ -f "$HOST_LOG" ]]; then tail -n 20 "$HOST_LOG" >&2 || true; fi
  kill -TERM "$host_pid" 2>/dev/null || true
  for _ in $(seq 1 25); do kill -0 "$host_pid" 2>/dev/null || break; sleep 0.2; done
  if kill -0 "$host_pid" 2>/dev/null; then kill -KILL "$host_pid" 2>/dev/null || true; fi
  rm -f "$HOST_PID_FILE"
  log "私服仍正常运行：http://127.0.0.1:${HTTP_PORT}/"
  exit 0
fi

log "启动成功"
printf '  游戏页面: http://%s:%s/   （本地宿主启动壳 + 宿主 shim）\n' "$HOST_URL_HOST" "$HOST_PORT"
LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
if [[ -n "${LAN_IP:-}" && "$LAN_IP" != "$HOST_URL_HOST" ]]; then
  printf '  局域网页面: http://%s:%s/   （同网段设备可访问；绑定 %s）\n' "$LAN_IP" "$HOST_PORT" "$HOST_BIND"
fi
printf '  私服 HTTP: http://127.0.0.1:%s/   WS: ws://127.0.0.1:%s/\n' "$HTTP_PORT" "$WS_PORT"
server_pid_display="未登记（可能由本脚本之外启动）"
if [[ -f "$RUN_DIR/server.pid" ]]; then
  server_pid_display="$(tr -d '[:space:]' < "$RUN_DIR/server.pid" 2>/dev/null || true)"
  [[ -n "$server_pid_display" ]] || server_pid_display="未登记"
fi
printf '  PID: server=%s host=%s（%s）\n' "$server_pid_display" "$host_pid" "$HOST_PID_FILE"
printf '  日志: %s/server.log 与 %s/host.log\n' "$LOG_DIR" "$LOG_DIR"
printf '  停止: bash %s/stop.sh\n' "$SCRIPT_DIR"
