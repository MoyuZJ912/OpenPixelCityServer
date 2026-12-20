// 启动 app/game.js（原文件未改动）
(function () {
  'use strict';
  const W = window;
  const log = (...a) => (W.__xkLog ? W.__xkLog(...a) : console.log('[boot]', ...a));
  try {
    W.__xkStatus && W.__xkStatus('启动壳: 执行 app/game.js');
    W.require('./game.js');
    log('game.js executed');
  } catch (e) {
    W.__xkStatus && W.__xkStatus('game.js 执行失败: ' + (e && (e.message || e)));
    log('GAME.JS ERROR', e && (e.stack || e));
    if (W.__xkShowError) {
      try { W.__xkShowError(e); } catch (e2) { /* ignore */ }
    }
    console.error(e);
  }
})();
