import { apiRequest, clearApiCache } from "../../api.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { formatBytes, pollUntilReady } from "./system-ops-cards.js";

/** 绑定「更新与灾备」页签内的系统更新、重启、恢复、快照与数据库整理动作 */
export const bindSystemOpsActions = (container, {
  signal, pSig, ctx, notify, syncUptimeAnchor, syncSubbarMeta, loadAll, renderPage, patchState
}) => {
  const bind = (sel, ev, fn) => container.querySelector(sel)?.addEventListener(ev, fn, { signal: pSig });

  bind("#sys-check-btn", "click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "探测中...";
    try {
      const result = await apiRequest("/api/admin/system/check-update", { method: "POST", signal: pSig });
      if (signal.aborted) return;
      patchState({ checkResult: result, statusData: result });
      syncUptimeAnchor(result.uptimeSeconds);
      syncSubbarMeta();
      ctx.onUpdateProbeChanged?.(result.updateProbe || { behindCount: result.behindCount, commits: result.commits });
      notify(result.behindCount > 0 ? `发现 ${result.behindCount} 个待拉取提交` : "当前已是最新版本", "ok");
      renderPage();
    } catch (err) {
      notify(err.message, "bad");
      if (!signal.aborted && !pSig.aborted) { btn.disabled = false; btn.textContent = "立即探测"; }
    }
  });

  bind("#sys-pull-btn", "click", async () => {
    const ok = await openConfirmDialog({ title: "更新并重启服务", message: "确认拉取远端最新代码（git pull --ff-only）吗？若有新提交，系统将自动重启服务并刷新页面。", confirmText: "立即更新" });
    if (!ok || signal.aborted) return;
    try {
      notify("正在拉取最新补丁...");
      const res = await apiRequest("/api/admin/system/update", { method: "POST", body: JSON.stringify({ autoRestart: true }), signal: pSig });
      if (signal.aborted) return;
      syncUptimeAnchor(res.status?.uptimeSeconds);
      if (res.updated) ctx.onUpdateProbeChanged?.({ behindCount: 0, commits: [] });
      patchState({
        statusData: res.status,
        checkResult: null,
        outputText: `${res.updated ? `已更新：${res.beforeCommit} -> ${res.afterCommit}` : "已是最新提交"}${res.depsInstalled ? "\n已自动更新 npm 依赖" : ""}\n${res.output}`
      });
      renderPage();
      if (res.restarting) { notify("更新成功，正在自动重启服务...", "ok"); await pollUntilReady(container.querySelector("#sys-output"), signal); }
      else notify(res.updated ? "更新成功" : "当前已是最新版本", "ok");
    } catch (err) { notify(err.message, "bad"); }
  });

  bind("#sys-restart-btn", "click", async () => {
    const ok = await openConfirmDialog({ title: "重启服务", message: "确认重启服务吗？需搭配 pm2 / systemd / Docker 重启策略才会自动拉起。", confirmText: "确认重启", danger: true });
    if (!ok || signal.aborted) return;
    try { await apiRequest("/api/admin/system/restart", { method: "POST", signal: pSig }); await pollUntilReady(container.querySelector("#sys-output"), signal); }
    catch (err) { notify(err.message, "bad"); }
  });

  bind("#db-restore-file", "change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const ok = await openConfirmDialog({ title: "恢复数据库备份", message: `确定使用「${file.name}」覆盖恢复全部题库、用户与考试数据吗？系统会在恢复前自动保留一份 question-bank.pre-restore.db 快照。`, confirmText: "确认覆盖恢复", danger: true });
    if (!ok || signal.aborted) return;
    try {
      notify("正在校验并恢复数据库...");
      const rawRes = await fetch("/api/admin/db/restore", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/octet-stream" }, body: file });
      const res = await rawRes.json().catch(() => ({}));
      if (signal.aborted) return;
      if (!rawRes.ok) throw new Error(res.msg || `恢复失败 (${rawRes.status})`);
      patchState({
        dbStats: res.stats,
        maintainReport: `备份恢复成功（已保留 pre-restore 快照）：题库 ${res.stats?.counts?.banks ?? 0} 个 · 试题 ${res.stats?.counts?.questions ?? 0} 道${res.restoredUploads ? ` · 还原图片 ${res.restoredUploads} 张` : ""}`
      });
      notify("数据库恢复完成", "ok");
      clearApiCache();
      if (ctx.onRefreshBanksDataOnly) await ctx.onRefreshBanksDataOnly();
      else await ctx.onRefreshBanks?.();
      await loadAll(true);
      renderPage();
    } catch (err) { notify(err.message, "bad"); }
  });

  bind("#sys-auto-backup-btn", "click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "生成中...";
    try {
      const res = await apiRequest("/api/admin/backups/run", { method: "POST", signal: pSig });
      if (!signal.aborted) notify(`已生成全量快照：${res.name}`, "ok");
    } catch (err) { notify(err.message, "bad"); }
    if (signal.aborted) return;
    try { patchState({ backupOverview: await apiRequest("/api/admin/backups", { fresh: true, signal: pSig }) }); renderPage(); }
    catch (err) { notify(err.message, "bad"); }
  });

  bind("#db-maintain-btn", "click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await apiRequest("/api/admin/db/maintain", { method: "POST", signal: pSig });
      if (signal.aborted) return;
      patchState({
        dbStats: res.stats,
        maintainReport: `整理完成：清理孤立进度 ${res.removedProgress} 条、孤立错题 ${res.removedWrongStats} 条、孤立图片 ${res.removedImages} 张；体积 ${formatBytes(res.beforeSizeBytes)} → ${formatBytes(res.afterSizeBytes)}`
      });
      notify("数据库整理压缩完成", "ok");
      renderPage();
    } catch (err) { notify(err.message, "bad"); if (!signal.aborted && !pSig.aborted) btn.disabled = false; }
  });

  bind("#db-orphan-btn", "click", async () => {
    try {
      const scan = await apiRequest("/api/admin/maintenance/orphan-assets", { fresh: true, signal: pSig });
      if (signal.aborted) return;
      if (!scan.totalCount) return notify("未发现无引用孤儿图片，存储很干净", "ok");
      const ok = await openConfirmDialog({
        title: `清理 ${scan.totalCount} 张孤儿图片`,
        message: `检测到 uploads/ 孤儿图片 ${scan.uploadsCount} 张、规划截图孤儿 ${scan.todoAssetsCount} 张，共占用 ${formatBytes(scan.totalBytes)}。清理后可显著缩减 .qsbak 备份体积，确定清理吗？`,
        confirmText: "安全清理",
        danger: true
      });
      if (!ok || signal.aborted) return;
      const done = await apiRequest("/api/admin/maintenance/orphan-assets/clean", { method: "POST", signal: pSig });
      if (!signal.aborted) {
        const msg = `已清理孤儿附件 ${done.removedCount} 张，释放空间 ${formatBytes(done.freedBytes)}`;
        patchState({ maintainReport: msg });
        notify(msg, "ok");
        renderPage();
      }
    } catch (err) { notify(err.message, "bad"); }
  });
};
