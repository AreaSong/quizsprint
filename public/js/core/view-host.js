/**
 * 前端轻量视图生命周期宿主（ViewHost）。
 * 每次切换路由自动中止上一视图的 AbortController 并执行注册的清理钩子，
 * 彻底消除各视图手写全局 AbortController 与遗漏事件/定时器清理的问题。
 */
let activeScope = null;

export const cleanupActiveViewScope = () => {
  if (!activeScope) return;
  const scope = activeScope;
  activeScope = null;
  try { scope.ctrl.abort(); } catch {}
  for (const fn of scope.cleanups) {
    try { fn(); } catch {}
  }
};

export const mountViewScope = (routeName = "") => {
  cleanupActiveViewScope();
  const ctrl = new AbortController();
  const cleanups = [];
  activeScope = { routeName, ctrl, cleanups };
  return {
    signal: ctrl.signal,
    onCleanup: (fn) => {
      if (typeof fn === "function") cleanups.push(fn);
    }
  };
};
