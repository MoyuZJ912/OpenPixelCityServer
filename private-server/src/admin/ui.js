// 指尖像素城 · 管理后台静态界面（零外部依赖 / 离线可用）
// 所有动态字段一律经由 esc() 转义并通过 data-* 事件委托绑定，杜绝 XSS。

export const ADMIN_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>指尖像素城 · 管理后台</title>
<style>
  :root {
    --bg: #f4f6fb;
    --surface: #ffffff;
    --surface-2: #f8fafc;
    --border: #e2e8f0;
    --text: #0f172a;
    --muted: #64748b;
    --primary: #2563eb;
    --primary-hover: #1d4ed8;
    --danger: #dc2626;
    --danger-bg: #fef2f2;
    --success: #16a34a;
    --success-bg: #f0fdf4;
    --warn: #d97706;
    --warn-bg: #fffbeb;
    --radius: 10px;
    --shadow: 0 1px 3px rgba(15, 23, 42, 0.06), 0 8px 24px rgba(15, 23, 42, 0.04);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    background: var(--bg);
    color: var(--text);
    font-size: 14px;
    line-height: 1.5;
  }
  .hidden { display: none !important; }
  button, input, select { font: inherit; }
  button {
    cursor: pointer;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    border-radius: 7px;
    padding: 7px 14px;
    transition: background .15s, border-color .15s, opacity .15s;
  }
  button:hover:not(:disabled) { background: var(--surface-2); border-color: #cbd5e1; }
  button:disabled { opacity: .5; cursor: not-allowed; }
  button.primary { background: var(--primary); color: #fff; border-color: var(--primary); }
  button.primary:hover:not(:disabled) { background: var(--primary-hover); }
  button.danger { background: var(--danger); color: #fff; border-color: var(--danger); }
  button.danger:hover:not(:disabled) { background: #b91c1c; }
  button.ghost-danger { color: var(--danger); border-color: #fecaca; background: var(--danger-bg); }
  button.sm { padding: 4px 10px; font-size: 12px; }
  input[type="text"], input[type="password"], input[type="number"], select {
    width: 100%;
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-radius: 7px;
    background: #fff;
    color: var(--text);
  }
  input:focus, select:focus {
    outline: none;
    border-color: var(--primary);
    box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.14);
  }

  /* Login */
  .login-wrap {
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
  }
  .login-card {
    width: 100%;
    max-width: 390px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 28px;
    box-shadow: var(--shadow);
  }
  .login-title { margin: 0 0 6px; font-size: 20px; font-weight: 700; }
  .login-sub { margin: 0 0 20px; color: var(--muted); font-size: 13px; }
  .field { margin-bottom: 14px; }
  .field label { display: block; font-size: 12px; font-weight: 600; color: #334155; margin-bottom: 5px; }
  .error-box {
    background: var(--danger-bg);
    color: var(--danger);
    border: 1px solid #fecaca;
    border-radius: 7px;
    padding: 8px 10px;
    font-size: 13px;
    margin-bottom: 12px;
  }
  .hint {
    margin-top: 16px;
    padding-top: 12px;
    border-top: 1px dashed var(--border);
    color: var(--muted);
    font-size: 12px;
  }

  /* App shell */
  .topbar {
    position: sticky;
    top: 0;
    z-index: 20;
    background: rgba(255,255,255,.94);
    backdrop-filter: blur(8px);
    border-bottom: 1px solid var(--border);
    padding: 12px 24px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; font-size: 16px; }
  .topbar-actions { display: flex; align-items: center; gap: 8px; }
  .container { max-width: 1280px; margin: 0 auto; padding: 20px 24px 48px; }

  .badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 600;
    background: #eff6ff;
    color: var(--primary);
    border: 1px solid #dbeafe;
  }
  .badge.ok { background: var(--success-bg); color: var(--success); border-color: #bbf7d0; }
  .badge.warn { background: var(--warn-bg); color: var(--warn); border-color: #fde68a; }
  .badge.bad { background: var(--danger-bg); color: var(--danger); border-color: #fecaca; }
  .badge.muted { background: #f1f5f9; color: #475569; border-color: #e2e8f0; }

  .stats-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
    gap: 14px;
    margin-bottom: 18px;
  }
  .stat-card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 16px;
    box-shadow: var(--shadow);
  }
  .stat-label { font-size: 12px; color: var(--muted); }
  .stat-value { font-size: 24px; font-weight: 700; margin-top: 4px; }

  .grid-2 {
    display: grid;
    grid-template-columns: 1fr 1.6fr;
    gap: 16px;
    margin-bottom: 18px;
  }
  @media (max-width: 900px) { .grid-2 { grid-template-columns: 1fr; } }

  .card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 18px;
    box-shadow: var(--shadow);
    margin-bottom: 18px;
  }
  .card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 14px;
    flex-wrap: wrap;
  }
  .card-title { margin: 0; font-size: 15px; font-weight: 700; }

  .switch-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 0;
    border-bottom: 1px solid #f1f5f9;
    gap: 12px;
  }
  .switch-row:last-child { border-bottom: none; padding-bottom: 0; }
  .switch-desc { font-size: 12px; color: var(--muted); }
  .toggle {
    position: relative;
    width: 44px;
    height: 24px;
    flex-shrink: 0;
  }
  .toggle input { opacity: 0; width: 0; height: 0; }
  .slider {
    position: absolute;
    inset: 0;
    background: #cbd5e1;
    border-radius: 999px;
    cursor: pointer;
    transition: background .18s;
  }
  .slider::before {
    content: "";
    position: absolute;
    width: 18px;
    height: 18px;
    left: 3px;
    top: 3px;
    background: #fff;
    border-radius: 50%;
    transition: transform .18s;
    box-shadow: 0 1px 2px rgba(0,0,0,.2);
  }
  .toggle input:checked + .slider { background: var(--primary); }
  .toggle input:checked + .slider::before { transform: translateX(20px); }

  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  .toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .toolbar input[type="text"] { width: 240px; }

  .table-wrap { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; min-width: 780px; }
  th, td {
    text-align: left;
    padding: 10px 10px;
    border-bottom: 1px solid #f1f5f9;
    white-space: nowrap;
  }
  th { font-size: 12px; color: var(--muted); font-weight: 600; background: var(--surface-2); }
  tr:hover td { background: #f8fafc; }
  td.actions { display: flex; gap: 6px; }
  .pager {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-top: 12px;
    color: var(--muted);
    font-size: 13px;
  }

  /* Modal */
  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(15, 23, 42, 0.45);
    z-index: 50;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }
  .modal {
    width: 100%;
    max-width: 780px;
    max-height: 90vh;
    overflow-y: auto;
    background: var(--surface);
    border-radius: 12px;
    border: 1px solid var(--border);
    box-shadow: 0 20px 60px rgba(15, 23, 42, 0.25);
    padding: 22px;
  }
  .modal-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 14px;
    padding-bottom: 10px;
    border-bottom: 1px solid var(--border);
  }
  .modal-title { margin: 0; font-size: 16px; font-weight: 700; }
  .form-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 12px;
  }
  @media (max-width: 640px) { .form-grid { grid-template-columns: 1fr; } }
  .section-box {
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 12px 14px;
    margin-bottom: 14px;
    background: var(--surface-2);
  }
  .section-box h4 { margin: 0 0 10px; font-size: 13px; color: #334155; }
  .kv-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(145px, 1fr));
    gap: 8px;
    font-size: 12px;
  }
  .kv { background: #fff; border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; }
  .kv .k { color: var(--muted); }
  .kv .v { font-weight: 700; margin-top: 2px; word-break: break-all; }
  .grant-row {
    display: grid;
    grid-template-columns: 120px 1fr 110px auto;
    gap: 8px;
    align-items: end;
  }
  @media (max-width: 640px) { .grant-row { grid-template-columns: 1fr 1fr; } }
  .hero-list {
    max-height: 150px;
    overflow-y: auto;
    background: #fff;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: 6px 10px;
    font-size: 12px;
  }
  .hero-item {
    display: flex;
    justify-content: space-between;
    padding: 3px 0;
    border-bottom: 1px solid #f1f5f9;
  }
  .hero-item:last-child { border-bottom: none; }

  .toast {
    position: fixed;
    right: 20px;
    bottom: 20px;
    z-index: 80;
    background: #0f172a;
    color: #fff;
    padding: 10px 16px;
    border-radius: 8px;
    font-size: 13px;
    box-shadow: 0 8px 24px rgba(15,23,42,.24);
    max-width: 360px;
  }
  .toast.ok { background: #15803d; }
  .toast.err { background: #b91c1c; }
</style>
</head>
<body>

<div id="loginView" class="login-wrap">
  <form id="loginForm" class="login-card" autocomplete="off">
    <h1 class="login-title">指尖像素城 · 管理后台</h1>
    <p class="login-sub">本地私服运维与玩家控制台</p>
    <div id="loginError" class="error-box hidden"></div>
    <div class="field">
      <label for="loginUser">管理员用户名</label>
      <input id="loginUser" type="text" value="admin" placeholder="admin" required />
    </div>
    <div class="field">
      <label for="loginPass">密码</label>
      <input id="loginPass" type="password" placeholder="请输入管理员密码" required />
    </div>
    <button id="loginBtn" type="submit" class="primary" style="width:100%">登录</button>
    <div class="hint">
      未在 server.yaml 中设置 admin.password 时，首次启动会生成随机密码并仅在日志中打印一次。<br/>
      如需重置，请删除 data/admin.json 或在配置中设置 admin.password 后重启。
    </div>
  </form>
</div>

<div id="appView" class="hidden">
  <header class="topbar">
    <div class="brand">
      <span>指尖像素城 · 管理后台</span>
      <span id="modeBadge" class="badge">all</span>
    </div>
    <div class="topbar-actions">
      <span id="adminUserLabel" class="badge muted">admin</span>
      <button id="refreshBtn" type="button">刷新</button>
      <button id="logoutBtn" type="button" class="ghost-danger">退出登录</button>
    </div>
  </header>

  <main class="container">
    <section class="stats-grid">
      <div class="stat-card"><div class="stat-label">运行模式</div><div id="statMode" class="stat-value">-</div></div>
      <div class="stat-card"><div class="stat-label">在线玩家</div><div id="statOnline" class="stat-value">0</div></div>
      <div class="stat-card"><div class="stat-label">非系统账号</div><div id="statAccounts" class="stat-value">0</div></div>
      <div class="stat-card"><div class="stat-label">角色总数</div><div id="statPlayers" class="stat-value">0</div></div>
      <div class="stat-card"><div class="stat-label">定时任务</div><div id="statJobs" class="stat-value">0</div></div>
    </section>

    <div class="grid-2">
      <section class="card" style="margin-bottom:0">
        <div class="card-head"><h2 class="card-title">全局 GM 指令开关</h2></div>
        <div class="switch-row">
          <div>
            <div><strong>全局启用 GM 指令</strong></div>
            <div class="switch-desc">关闭后所有玩家均无法执行 OpenPixelCityServer 指令</div>
          </div>
          <label class="toggle"><input id="toggleGmEnabled" type="checkbox" /><span class="slider"></span></label>
        </div>
        <div class="switch-row">
          <div>
            <div><strong>新用户默认允许 GM</strong></div>
            <div class="switch-desc">未单独设置 allowGm 的账号继承此默认策略</div>
          </div>
          <label class="toggle"><input id="toggleDefaultAllow" type="checkbox" /><span class="slider"></span></label>
        </div>
        <div style="margin-top:14px">
          <div class="stat-label">调度器任务</div>
          <div id="jobChips" class="chips"></div>
        </div>
      </section>

      <section class="card" style="margin-bottom:0">
        <div class="card-head"><h2 class="card-title">Dispatch 区服列表</h2></div>
        <div class="table-wrap">
          <table style="min-width:520px">
            <thead>
              <tr><th>SID</th><th>区服名</th><th>平台</th><th>主机</th><th>端口</th><th>协议</th><th>状态</th></tr>
            </thead>
            <tbody id="serversBody"></tbody>
          </table>
        </div>
      </section>
    </div>

    <section class="card">
      <div class="card-head">
        <h2 class="card-title">账号与角色列表</h2>
        <form id="searchForm" class="toolbar">
          <input id="searchInput" type="text" placeholder="搜索 UID / 用户名 / 角色ID / 角色名" />
          <button type="submit" class="primary">搜索</button>
          <button id="clearSearchBtn" type="button">重置</button>
        </form>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>角色ID</th>
              <th>角色名</th>
              <th>UID / 账号</th>
              <th>等级</th>
              <th>星钻</th>
              <th>金币</th>
              <th>英雄</th>
              <th>主线</th>
              <th>状态</th>
              <th>GM权限</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody id="usersBody"></tbody>
        </table>
      </div>
      <div class="pager">
        <div id="pagerInfo">共 0 条</div>
        <div class="toolbar">
          <button id="prevPageBtn" type="button" class="sm">上一页</button>
          <span id="pageText">1 / 1</span>
          <button id="nextPageBtn" type="button" class="sm">下一页</button>
        </div>
      </div>
    </section>
  </main>
</div>

<div id="userModal" class="modal-backdrop hidden">
  <div class="modal">
    <div class="modal-head">
      <h3 id="modalTitle" class="modal-title">角色详情与编辑</h3>
      <button id="closeModalBtn" type="button" class="sm">关闭</button>
    </div>
    <div id="modalBody"></div>
  </div>
</div>

<div id="toast" class="toast hidden"></div>

<script>
(() => {
  const state = {
    username: "",
    q: "",
    page: 1,
    limit: 50,
    pages: 1,
    currentUser: null,
  };

  const $ = (id) => document.getElementById(id);

  function esc(v) {
    return String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  let toastTimer = null;
  function toast(msg, kind = "") {
    const el = $("toast");
    el.textContent = String(msg || "");
    el.className = "toast" + (kind ? " " + kind : "");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = "toast hidden"; }, 3200);
  }

  function showLogin(errMsg = "") {
    $("appView").classList.add("hidden");
    $("userModal").classList.add("hidden");
    $("loginView").classList.remove("hidden");
    const box = $("loginError");
    if (errMsg) {
      box.textContent = errMsg;
      box.classList.remove("hidden");
    } else {
      box.classList.add("hidden");
    }
  }

  function showApp() {
    $("loginView").classList.add("hidden");
    $("appView").classList.remove("hidden");
    $("adminUserLabel").textContent = state.username || "admin";
  }

  async function api(path, opts = {}) {
    const method = (opts.method || "GET").toUpperCase();
    const headers = { ...(opts.headers || {}) };
    if (method !== "GET" && method !== "HEAD") {
      headers["X-Requested-With"] = "XMLHttpRequest";
    }
    if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    const res = await fetch(path, {
      method,
      headers,
      credentials: "same-origin",
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    let data = {};
    try { data = await res.json(); } catch {}
    if (res.status === 401 && path !== "/api/login") {
      if (!opts.silent401) showLogin("登录已过期，请重新登录");
      throw Object.assign(new Error("unauthorized"), { status: 401, data });
    }
    if (!res.ok) {
      throw Object.assign(new Error(data.error || ("请求失败 (" + res.status + ")")), { status: res.status, data });
    }
    return data;
  }

  function fmtTime(ms) {
    if (!ms) return "-";
    const d = new Date(Number(ms));
    if (Number.isNaN(d.getTime())) return "-";
    const p = (n) => String(n).padStart(2, "0");
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  async function loadOverview() {
    const data = await api("/api/overview");
    $("modeBadge").textContent = data.mode || "all";
    $("statMode").textContent = data.mode || "all";
    $("statOnline").textContent = String(data.onlineCount ?? 0);
    $("statAccounts").textContent = String(data.accountCount ?? 0);
    $("statPlayers").textContent = String(data.playerCount ?? 0);
    const jobs = Array.isArray(data.schedulerJobs) ? data.schedulerJobs : [];
    $("statJobs").textContent = String(jobs.length);
    $("toggleGmEnabled").checked = Boolean(data.runtimeSettings?.gmEnabled);
    $("toggleDefaultAllow").checked = Boolean(data.runtimeSettings?.defaultAllowNewUsers);

    $("jobChips").innerHTML = jobs.length
      ? jobs.map((j) => '<span class="badge muted">' + esc(j) + '</span>').join("")
      : '<span class="switch-desc">暂无已注册任务</span>';

    const servers = Array.isArray(data.servers) ? data.servers : [];
    $("serversBody").innerHTML = servers.length
      ? servers.map((s) => {
          const stBadge = (s.isOpen === false || Number(s.state) === 1)
            ? '<span class="badge bad">维护</span>'
            : (s.is_full ? '<span class="badge warn">爆满</span>' : '<span class="badge ok">正常</span>');
          return "<tr>" +
            "<td>" + esc(s.sid) + "</td>" +
            "<td>" + esc(s.sn) + "</td>" +
            "<td>" + esc(s.pf) + "</td>" +
            "<td>" + esc(s.h) + "</td>" +
            "<td>" + esc(s.port) + "</td>" +
            "<td>" + (s.isWss ? "WSS" : "WS") + "</td>" +
            "<td>" + stBadge + "</td>" +
            "</tr>";
        }).join("")
      : '<tr><td colspan="7" style="color:#64748b">未配置区服</td></tr>';
  }

  async function loadUsers() {
    const qs = new URLSearchParams({
      q: state.q,
      page: String(state.page),
      limit: String(state.limit),
    });
    const data = await api("/api/users?" + qs.toString());
    const users = Array.isArray(data.users) ? data.users : [];
    state.pages = Math.max(1, Number(data.pages || 1));
    $("pagerInfo").textContent = "共 " + (data.total ?? 0) + " 条";
    $("pageText").textContent = (data.page ?? 1) + " / " + state.pages;
    $("prevPageBtn").disabled = (data.page ?? 1) <= 1;
    $("nextPageBtn").disabled = (data.page ?? 1) >= state.pages;

    if (!users.length) {
      $("usersBody").innerHTML = '<tr><td colspan="11" style="color:#64748b;text-align:center;padding:24px">暂无符合条件的玩家或账号</td></tr>';
      return;
    }

    $("usersBody").innerHTML = users.map((u) => {
      const hasPlayer = u.playerId !== null && u.playerId !== undefined;
      const onlineTag = u.online ? '<span class="badge ok">在线</span>' : '<span class="badge muted">离线</span>';
      const banTag = u.banned ? ' <span class="badge bad">封禁</span>' : '';
      const gmTag = u.allowGmExplicit === true
        ? '<span class="badge ok">显式允许</span>'
        : u.allowGmExplicit === false
          ? '<span class="badge bad">显式禁止</span>'
          : (u.allowGm ? '<span class="badge muted">默认允许</span>' : '<span class="badge warn">默认禁止</span>');
      const uidCell = esc(u.uid) + (u.authUsername ? '<div class="switch-desc">' + esc(u.authUsername) + '</div>' : '');
      const actions = hasPlayer
        ? '<button type="button" class="sm primary" data-action="edit" data-pid="' + esc(u.playerId) + '">详情/编辑</button>' +
          (u.online ? '<button type="button" class="sm ghost-danger" data-action="kick" data-pid="' + esc(u.playerId) + '">踢下线</button>' : '')
        : '<span class="switch-desc">未建角</span>';
      return "<tr>" +
        "<td>" + (hasPlayer ? esc(u.playerId) : "-") + "</td>" +
        "<td>" + (hasPlayer ? esc(u.name) : "-") + "</td>" +
        "<td>" + uidCell + "</td>" +
        "<td>" + (hasPlayer ? esc(u.level) : "-") + "</td>" +
        "<td>" + (hasPlayer ? esc(u.diamond) : "-") + "</td>" +
        "<td>" + (hasPlayer ? esc(u.coin) : "-") + "</td>" +
        "<td>" + (hasPlayer ? esc(u.heroCount) : "-") + "</td>" +
        "<td>" + (hasPlayer ? esc(u.stage) : "-") + "</td>" +
        "<td>" + onlineTag + banTag + "</td>" +
        "<td>" + gmTag + "</td>" +
        '<td class="actions">' + actions + "</td>" +
        "</tr>";
    }).join("");
  }

  async function refreshAll() {
    try {
      await Promise.all([loadOverview(), loadUsers()]);
    } catch (e) {
      if (e.status !== 401) toast(e.message, "err");
    }
  }

  function renderUserModal(user) {
    state.currentUser = user;
    $("modalTitle").textContent = "角色 #" + user.playerId + " · " + user.name;
    const gmSelVal = user.allowGmExplicit === true ? "true" : user.allowGmExplicit === false ? "false" : "null";
    const currencies = Array.isArray(user.currencies) ? user.currencies : [];
    const heroes = Array.isArray(user.heroes) ? user.heroes : [];
    const city = user.city || {};
    const stageDetail = user.stageDetail || {};

    $("modalBody").innerHTML =
      '<div class="section-box">' +
        '<h4>角色概览</h4>' +
        '<div class="kv-grid">' +
          '<div class="kv"><div class="k">UID</div><div class="v">' + esc(user.uid) + '</div></div>' +
          '<div class="kv"><div class="k">登录账号</div><div class="v">' + esc(user.authUsername || "-") + '</div></div>' +
          '<div class="kv"><div class="k">在线/封禁</div><div class="v">' + (user.online ? "在线" : "离线") + (user.banned ? " / 已封禁" : "") + '</div></div>' +
          '<div class="kv"><div class="k">主线进度</div><div class="v">关' + esc(stageDetail.guard ?? user.stage ?? 0) + ' (城' + esc(stageDetail.city ?? 1) + ' 章' + esc(stageDetail.chapter ?? 0) + ')</div></div>' +
          '<div class="kv"><div class="k">背包道具</div><div class="v">' + esc(user.bagItemCount ?? 0) + ' 格 / ' + esc(user.bagCapacity ?? 1000) + ' (共 ' + esc(user.bagTotalNum ?? 0) + ')</div></div>' +
          '<div class="kv"><div class="k">主城</div><div class="v">Lv.' + esc(city.officerLv ?? 1) + ' · ' + esc(city.buildingCount ?? 0) + ' 座 · 繁荣' + esc(city.prosperity ?? 0) + '</div></div>' +
          '<div class="kv"><div class="k">创建/最近登录</div><div class="v">' + esc(fmtTime(user.createdAt)) + '</div></div>' +
          '<div class="kv"><div class="k">有效 GM 权限</div><div class="v">' + (user.allowGm ? "允许" : "禁止") + (user.allowGmExplicit === null ? " (继承)" : " (显式)") + '</div></div>' +
        '</div>' +
      '</div>' +

      '<div class="section-box">' +
        '<h4>货币明细</h4>' +
        '<div class="kv-grid">' +
          currencies.map((c) => '<div class="kv"><div class="k">' + esc(c.label) + ' (#' + esc(c.id) + ')</div><div class="v">' + esc(c.value) + '</div></div>').join("") +
        '</div>' +
      '</div>' +

      '<form id="editUserForm" class="section-box">' +
        '<h4>编辑角色 / 账号属性</h4>' +
        '<div class="form-grid">' +
          '<div class="field"><label>角色名</label><input id="edName" type="text" maxlength="16" value="' + esc(user.name) + '" /></div>' +
          '<div class="field"><label>等级</label><input id="edLevel" type="number" min="1" value="' + esc(user.level) + '" /></div>' +
          '<div class="field"><label>星钻 (ID:1)</label><input id="edDiamond" type="number" min="0" value="' + esc(user.diamond) + '" /></div>' +
          '<div class="field"><label>金币 (ID:2)</label><input id="edCoin" type="number" min="0" value="' + esc(user.coin) + '" /></div>' +
          '<div class="field"><label>GM 指令权限</label>' +
            '<select id="edAllowGm">' +
              '<option value="null"' + (gmSelVal === "null" ? " selected" : "") + '>继承全局默认</option>' +
              '<option value="true"' + (gmSelVal === "true" ? " selected" : "") + '>显式允许</option>' +
              '<option value="false"' + (gmSelVal === "false" ? " selected" : "") + '>显式禁止</option>' +
            '</select>' +
          '</div>' +
          '<div class="field"><label>重置登录密码（可选，留空不修改）</label><input id="edNewPassword" type="password" minlength="6" placeholder="至少 6 位" /></div>' +
        '</div>' +
        '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:6px;flex-wrap:wrap">' +
          '<label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input id="edBanned" type="checkbox"' + (user.banned ? " checked" : "") + ' /> 封禁账号（保存后立即踢下线）</label>' +
          '<div class="toolbar">' +
            '<button id="modalKickBtn" type="button" class="ghost-danger">踢下线</button>' +
            '<button type="submit" class="primary">保存修改</button>' +
          '</div>' +
        '</div>' +
      '</form>' +

      '<form id="grantForm" class="section-box">' +
        '<h4>快速发放道具 / 货币 / 英雄</h4>' +
        '<div class="grant-row">' +
          '<div class="field" style="margin:0"><label>类型</label><select id="grType"><option value="item">道具 / 货币</option><option value="hero">英雄</option></select></div>' +
          '<div class="field" style="margin:0"><label>配置 ID</label><input id="grId" type="number" min="1" placeholder="如 1(星钻) / 20110201" required /></div>' +
          '<div class="field" style="margin:0"><label>数量</label><input id="grCount" type="number" min="1" value="1" required /></div>' +
          '<button type="submit" class="primary">发放</button>' +
        '</div>' +
      '</form>' +

      '<div class="section-box" style="margin-bottom:0">' +
        '<h4>英雄列表（' + esc(heroes.length) + '）</h4>' +
        '<div class="hero-list">' +
          (heroes.length
            ? heroes.map((h) => '<div class="hero-item"><span>' + esc(h.name) + ' (#' + esc(h.baseId) + ')</span><span>Lv.' + esc(h.level) + ' · ' + esc(h.star) + '星 · 战力 ' + esc(h.fc) + '</span></div>').join("")
            : '<div class="switch-desc">暂无英雄</div>') +
        '</div>' +
      '</div>';

    $("userModal").classList.remove("hidden");

    $("editUserForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const gmRaw = $("edAllowGm").value;
      const allowGmVal = gmRaw === "null" ? null : gmRaw === "true";
      const origGmVal = user.allowGm === undefined ? null : user.allowGm;
      const payload = {};
      const nextName = $("edName").value.trim();
      const nextLevel = Number($("edLevel").value);
      const nextDiamond = Number($("edDiamond").value);
      const nextCoin = Number($("edCoin").value);
      const nextBanned = $("edBanned").checked;
      if (nextName !== String(user.name || "")) payload.name = nextName;
      if (nextLevel !== Number(user.level || 1)) payload.level = nextLevel;
      if (nextDiamond !== Number(user.diamond || 0)) payload.diamond = nextDiamond;
      if (nextCoin !== Number(user.coin || 0)) payload.coin = nextCoin;
      if (allowGmVal !== origGmVal) payload.allowGm = allowGmVal;
      if (nextBanned !== Boolean(user.banned)) payload.banned = nextBanned;
      const np = $("edNewPassword").value;
      if (np) payload.newPassword = np;
      if (Object.keys(payload).length === 0) {
        toast("未修改任何字段", "ok");
        return;
      }
      try {
        const res = await api("/api/users/" + encodeURIComponent(user.playerId), { method: "PATCH", body: payload });
        toast("已保存修改" + (res.kicked ? "，并已踢下线" : ""), "ok");
        renderUserModal(res.user);
        refreshAll();
      } catch (err) {
        if (err.status !== 401) toast(err.message, "err");
      }
    });

    $("grantForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const payload = {
        type: $("grType").value,
        id: Number($("grId").value),
        count: Number($("grCount").value),
      };
      try {
        const res = await api("/api/users/" + encodeURIComponent(user.playerId) + "/grant", { method: "POST", body: payload });
        const g = res.granted || {};
        toast("发放成功：" + (g.name || g.id) + " +" + (g.added ?? g.count ?? payload.count), "ok");
        renderUserModal(res.user);
        refreshAll();
      } catch (err) {
        if (err.status !== 401) toast(err.message, "err");
      }
    });

    $("modalKickBtn").addEventListener("click", () => kickPlayer(user.playerId));
  }

  async function openUserModal(playerId) {
    try {
      const data = await api("/api/users/" + encodeURIComponent(playerId));
      renderUserModal(data.user);
    } catch (e) {
      if (e.status !== 401) toast(e.message, "err");
    }
  }

  async function kickPlayer(playerId) {
    try {
      const res = await api("/api/users/" + encodeURIComponent(playerId) + "/kick", {
        method: "POST",
        body: { reason: "被管理员踢下线" },
      });
      toast(res.kicked ? "已将该玩家踢下线" : "玩家当前不在线", res.kicked ? "ok" : "");
      refreshAll();
    } catch (e) {
      if (e.status !== 401) toast(e.message, "err");
    }
  }

  $("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("loginBtn");
    btn.disabled = true;
    $("loginError").classList.add("hidden");
    try {
      const data = await api("/api/login", {
        method: "POST",
        body: { username: $("loginUser").value.trim(), password: $("loginPass").value },
      });
      state.username = data.username || "admin";
      $("loginPass").value = "";
      showApp();
      await refreshAll();
    } catch (err) {
      showLogin(err.message || "登录失败");
    } finally {
      btn.disabled = false;
    }
  });

  $("logoutBtn").addEventListener("click", async () => {
    try { await api("/api/logout", { method: "POST" }); } catch {}
    showLogin();
  });

  $("refreshBtn").addEventListener("click", refreshAll);

  $("toggleGmEnabled").addEventListener("change", async (e) => {
    const val = e.target.checked;
    try {
      await api("/api/settings", { method: "PATCH", body: { gmEnabled: val } });
      toast("已更新：全局 GM 指令 = " + (val ? "开启" : "关闭"), "ok");
    } catch (err) {
      e.target.checked = !val;
      if (err.status !== 401) toast(err.message, "err");
    }
  });

  $("toggleDefaultAllow").addEventListener("change", async (e) => {
    const val = e.target.checked;
    try {
      await api("/api/settings", { method: "PATCH", body: { defaultAllowNewUsers: val } });
      toast("已更新：新用户默认 GM = " + (val ? "允许" : "禁止"), "ok");
      loadUsers().catch(() => {});
    } catch (err) {
      e.target.checked = !val;
      if (err.status !== 401) toast(err.message, "err");
    }
  });

  $("searchForm").addEventListener("submit", (e) => {
    e.preventDefault();
    state.q = $("searchInput").value.trim();
    state.page = 1;
    loadUsers().catch((err) => { if (err.status !== 401) toast(err.message, "err"); });
  });

  $("clearSearchBtn").addEventListener("click", () => {
    $("searchInput").value = "";
    state.q = "";
    state.page = 1;
    loadUsers().catch((err) => { if (err.status !== 401) toast(err.message, "err"); });
  });

  $("prevPageBtn").addEventListener("click", () => {
    if (state.page > 1) {
      state.page -= 1;
      loadUsers().catch(() => {});
    }
  });

  $("nextPageBtn").addEventListener("click", () => {
    if (state.page < state.pages) {
      state.page += 1;
      loadUsers().catch(() => {});
    }
  });

  $("usersBody").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const action = btn.getAttribute("data-action");
    const pid = btn.getAttribute("data-pid");
    if (!pid) return;
    if (action === "edit") openUserModal(pid);
    else if (action === "kick") kickPlayer(pid);
  });

  $("closeModalBtn").addEventListener("click", () => {
    $("userModal").classList.add("hidden");
  });
  $("userModal").addEventListener("click", (e) => {
    if (e.target === $("userModal")) $("userModal").classList.add("hidden");
  });

  // Boot: try loading overview to reuse active cookie session
  (async () => {
    try {
      const ov = await api("/api/overview", { silent401: true });
      if (ov) {
        state.username = state.username || "admin";
        showApp();
        await Promise.all([loadOverview(), loadUsers()]);
      }
    } catch {
      showLogin("");
    }
  })();
})();
</script>
</body>
</html>
`;

export function renderAdminHtml() {
  return ADMIN_HTML;
}
