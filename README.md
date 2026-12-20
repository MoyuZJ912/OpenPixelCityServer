# OpenPixelCityServer

**OpenPixelCityServer** is an open-source (GPLv3) local private server and browser host/shim for *指尖像素城* (Pixel City), written in Node.js (ESM).

> **Disclaimer**: This repository contains **only** the open-source server, protocol codec, local host/shim, tests, and integration tooling. It does **not** include any proprietary game client assets, binaries, official configuration tables, or captured network traffic/credentials. You must supply your own legally obtained local game resource directory via `XK_ROOT` or `--root`.

## Repository Layout

```text
OpenPixelCityServer/
├── private-server/     # HTTP + WebSocket game server (1,424+ registered handlers)
│   ├── src/
│   │   ├── codec/      # Binary frame & protobuf-like field codec
│   │   ├── config/     # Game config loader
│   │   ├── http/       # HTTP gateway & static resource handler
│   │   ├── storage/    # Local JSON persistence (runtime data/ is gitignored)
│   │   ├── systems/    # Core, battle, social, economy, activities, SLG, army, gwar, towerdef, etc.
│   │   ├── tools/      # Coverage export helper
│   │   └── ws/         # WebSocket gateway & handshake
│   └── test/           # Node test suites
├── local-host/         # Local browser bootstrap shell, static proxy & platform shim
│   ├── shim/           # Client runtime API shim
│   ├── spike/          # Diagnostic mini-client & browser spike scripts
│   ├── test/           # Host & shim unit tests
│   └── web/            # Bootstrap page & account gate UI
├── integration/        # Start/stop/status scripts, coverage matrix & verification harnesses
│   ├── start-all.sh    # Launch private-server + local-host
│   ├── start.sh        # Launch private-server only
│   ├── stop.sh         # Stop running services
│   ├── status.sh       # Check health & log tails
│   └── reset-data.sh   # Back up and reset local save data
├── HIVE-HANDOFF.md     # Architecture & development handoff notes
├── LICENSE             # GNU General Public License v3.0
└── README.md
```

## Requirements

- **Node.js** 20+ (tested on Node.js 24.x, ESM)
- **Bash** (for `integration/*.sh` helper scripts)
- A local game resource directory (`<game-root>`) containing `_meta/xkpro.decoded.json`, `server_root/`, `remote/`, and `app/`.

If this repository is placed at `<game-root>/Server/`, scripts automatically detect `<game-root>` as the parent directory (`..`). Otherwise, set `XK_ROOT=/path/to/<game-root>` or pass `--root /path/to/<game-root>`.

## Quick Start

1. Install server dependencies:

   ```bash
   cd private-server && npm install
   ```

2. Start both the game server (`HTTP 8088`, `WS 9001`) and local host (`HTTP 8090`):

   ```bash
   bash integration/start-all.sh
   ```

   Or start manually:

   ```bash
   # Game server
   node private-server/src/main.js --http-port 8088 --ws-port 9001 --root /path/to/<game-root>

   # Local browser host
   node local-host/server.js --port 8090 --backend http://127.0.0.1:8088 --root /path/to/<game-root>
   ```

3. Open `http://127.0.0.1:8090/` in your browser.

4. Check status or stop services:

   ```bash
   bash integration/status.sh
   bash integration/stop.sh
   ```

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `XK_ROOT` | `..` (parent of repo) | Path to the local game resource directory |
| `HTTP_PORT` | `8088` | Private server HTTP port |
| `WS_PORT` | `9001` | Private server WebSocket port |
| `HOST_PORT` | `8090` | Local browser host HTTP port |
| `DATA_DIR` | `private-server/data` | Save data directory (gitignored) |
| `BIND_HOST` | `0.0.0.0` | Private server bind address |
| `XK_HOST_BIND` | `0.0.0.0` | Local browser host bind address |

## Running Tests

```bash
# Private server tests (serial for deterministic store I/O)
cd private-server && node --test --test-concurrency=1 $(find test -name '*.test.*' | sort)

# Local host tests
cd local-host && node --test $(find test -name '*.test.*' | sort)
```

## Security & Privacy

- Local player saves (`private-server/data/`), runtime logs (`logs/`, `*.log`), screenshots, capture files (`*.mitm`, `*.jsonl`), keys/certificates (`*.pem`, `*.keystore`), and `.env*` files are excluded via `.gitignore`.
- No official account tokens, cookies, LAN IPs, or personal device paths are included in this repository.

## License

Licensed under the **GNU General Public License v3.0 (GPL-3.0)**. See [LICENSE](LICENSE) for the full text.
