// 服务端定时任务调度器（Server Scheduler）。
// 负责每日 00:00（UTC+8）、每周一 00:00（UTC+8）与周期性后台结算任务
// （如每日任务重置推送、公会周工资结算、SLG 行军/集结到达通知、公会战结算等）。
const DAY_OFFSET_SEC = 8 * 3600;

export function currentDayKey(nowSec = Math.floor(Date.now() / 1000)) {
  const shifted = Math.floor(nowSec) + DAY_OFFSET_SEC;
  const d = new Date(shifted * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

export function currentWeekKey(nowSec = Math.floor(Date.now() / 1000)) {
  const shifted = (Math.floor(nowSec) + DAY_OFFSET_SEC) * 1000;
  const d = new Date(shifted);
  const offset = (d.getUTCDay() + 6) % 7;
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - offset);
  return d.toISOString().slice(0, 10);
}

export function createScheduler({ tickMs = 30000, log = () => {}, ctx = {} } = {}) {
  const jobs = new Map();
  let timer = null;
  let lastDay = currentDayKey();
  let lastWeek = currentWeekKey();
  let running = false;

  function registerJob(name, spec = {}) {
    if (!name || typeof name !== "string") throw new Error("scheduler job name required");
    const job = {
      name,
      intervalMs: Math.max(0, Number(spec.intervalMs) || 0),
      lastRunAt: 0,
      onDay: typeof spec.onDay === "function" ? spec.onDay : null,
      onWeek: typeof spec.onWeek === "function" ? spec.onWeek : null,
      run: typeof spec.run === "function" ? spec.run : null,
    };
    jobs.set(name, job);
    return job;
  }

  async function runTick(nowMs = Date.now()) {
    if (running) return;
    running = true;
    const nowSec = Math.floor(nowMs / 1000);
    const dk = currentDayKey(nowSec);
    const wk = currentWeekKey(nowSec);
    const dayChanged = dk !== lastDay;
    const weekChanged = wk !== lastWeek;
    if (dayChanged) lastDay = dk;
    if (weekChanged) lastWeek = wk;

    const tickCtx = { ...ctx, nowMs, nowSec, dayKey: dk, weekKey: wk, dayChanged, weekChanged };
    try {
      for (const job of jobs.values()) {
        if (dayChanged && job.onDay) {
          try { await job.onDay(tickCtx); } catch (e) {
            try { log(`[scheduler] job=${job.name} onDay err: ${e && e.stack ? e.stack : e}`); } catch {}
          }
        }
        if (weekChanged && job.onWeek) {
          try { await job.onWeek(tickCtx); } catch (e) {
            try { log(`[scheduler] job=${job.name} onWeek err: ${e && e.stack ? e.stack : e}`); } catch {}
          }
        }
        if (job.run && (job.intervalMs === 0 || nowMs - job.lastRunAt >= job.intervalMs)) {
          job.lastRunAt = nowMs;
          try { await job.run(tickCtx); } catch (e) {
            try { log(`[scheduler] job=${job.name} run err: ${e && e.stack ? e.stack : e}`); } catch {}
          }
        }
      }
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => { runTick().catch(() => {}); }, Math.max(1000, tickMs));
    if (typeof timer.unref === "function") timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function listJobs() {
    return [...jobs.keys()];
  }

  return { registerJob, runTick, start, stop, listJobs, get lastDay() { return lastDay; }, get lastWeek() { return lastWeek; } };
}

export const NOOP_SCHEDULER = Object.freeze({
  registerJob: () => {},
  runTick: async () => {},
  start: () => {},
  stop: () => {},
  listJobs: () => [],
});

export default { createScheduler, NOOP_SCHEDULER, currentDayKey, currentWeekKey };
