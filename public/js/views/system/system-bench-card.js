import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";
import { openCalibrateModal } from "./system-metrics-card.js";

const buildStatusTagHtml = (bench) => {
  if (bench?.running) return `<span class="qs-tag qs-tag--warn">压测中 · ${Math.round(bench.progressPct || 0)}%</span>`;
  if (bench?.status === "done") return '<span class="qs-tag qs-tag--ok">上次压测完成</span>';
  if (bench?.status === "failed") return '<span class="qs-tag qs-tag--bad">上次压测异常</span>';
  if (bench?.status === "stopped") return '<span class="qs-tag">已手动停止</span>';
  return '<span class="qs-tag">空闲待命</span>';
};

const buildLiveBoxHtml = (bench) => {
  if (!bench || (bench.status === "idle" && !bench.logs?.length)) return "";
  const pct = Math.max(0, Math.min(100, Number(bench.progressPct || 0)));
  const logs = Array.isArray(bench.logs) ? bench.logs.slice(-40) : [];
  return `
    <div class="sys-bench-live">
      <div class="row-gap" style="justify-content:space-between;font-size:0.76rem;margin-bottom:5px;">
        <strong>${escapeHtml(bench.stage || "准备中")}</strong>
        <span class="muted-text" style="font-variant-numeric:tabular-nums;">${bench.running ? `${pct}%` : (bench.finishedAt ? formatShanghaiDateTime(bench.finishedAt).slice(11) : "")}</span>
      </div>
      <div class="progress-bar"><span style="width:${pct}%;"></span></div>
      ${bench.error ? `<div style="margin-top:6px;font-size:0.76rem;color:var(--bad);">${escapeHtml(bench.error)}</div>` : ""}
      ${logs.length ? `<pre class="sys-bench-log" id="sys-bench-log">${escapeHtml(logs.join("\n"))}</pre>` : ""}
    </div>
  `;
};

const buildHistoryListHtml = (history = []) => {
  if (!history.length) {
    return '<div class="muted-text" style="font-size:0.76rem;">暂无压测记录。每当本机新增其他服务后，点上方「一键开始极限压测」即可自动测出新极限并在此留存对比。</div>';
  }
  return `
    <div class="sys-cap-hist">
      ${history.map((item, idx) => `
        <div class="sys-cap-row ${idx === 0 ? "is-cur" : ""}">
          <div class="sys-cap-row-main">
            <strong>${escapeHtml(item.label)}${idx === 0 ? ' <span class="qs-tag qs-tag--ok">当前满刻度</span>' : ""}</strong>
            <span class="muted-text" style="font-size:0.74rem;">
              刷题极限 ${item.maxPracticeUsers} 人 · 集中开考 ${item.maxExamBurst} 人 · 登录峰值 ${item.maxLoginBurst || "-"} 人 · 带宽 ${item.bandwidthMbps}M
            </span>
            <span class="muted-text" style="font-size:0.71rem;">
              ${escapeHtml(formatShanghaiDateTime(item.measuredAt) || item.measuredAt)}${item.bottleneck ? ` · ${escapeHtml(item.bottleneck)}` : ""}
            </span>
          </div>
          <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-del-cap-hist" data-id="${escapeHtml(item.id)}" title="删除此条压测记录" aria-label="删除此条压测记录">×</button>
        </div>
      `).join("")}
    </div>
  `;
};

/** 渲染「网页一键极限压测与历史对比」工作台卡片 */
export const buildBenchCardHtml = (bench = null, metrics = null) => {
  const curBase = metrics?.baseline?.current || null;
  const hist = Array.isArray(metrics?.baseline?.history) ? metrics.baseline.history : [];
  const running = Boolean(bench?.running);
  const bwVal = bench?.running ? bench.bandwidth : (curBase?.bandwidthMbps || 5);
  const modeVal = bench?.quick === false ? "full" : "quick";

  return `
    <section class="panel sys-card" id="sys-bench-card">
      <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <div>
          <h3 style="margin:0;font-size:0.95rem;">本机极限压测工作台</h3>
          <span class="muted-text" style="font-size:0.76rem;">隔离临时库自动探顶（零污染线上数据），跑完自动更新上方仪表盘满刻度</span>
        </div>
        <div id="sys-bench-tag-slot">${buildStatusTagHtml(bench)}</div>
      </div>

      <form id="sys-bench-form" class="stack-form" style="gap:10px;">
        <div class="row-gap" style="flex-wrap:wrap;">
          <label style="flex:1.25;min-width:150px;">
            <span>本次压测备注（方便对比新增服务前后）</span>
            <input id="sys-bench-label" maxlength="60" value="${escapeHtml(bench?.label || "")}" placeholder="如：初始单服务 / 新增博客后" ${running ? "disabled" : ""}>
          </label>
          <label style="flex:0.75;min-width:115px;">
            <span>出口带宽 (Mbps)</span>
            <input id="sys-bench-bw" type="number" min="1" max="10000" step="0.5" value="${escapeHtml(bwVal)}" ${running ? "disabled" : ""}>
          </label>
        </div>
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
          ${renderSegmentedHtml({
            id: "sys-bench-mode-seg",
            dataAttr: "bmode",
            ariaLabel: "压测强度",
            activeValue: modeVal,
            items: [
              { value: "quick", label: "快速摸底 (~45s)" },
              { value: "full", label: "完整探顶 (~90s)" }
            ]
          })}
          <div class="row-gap" style="gap:6px;">
            <button type="button" id="sys-bench-manual" class="qs-btn qs-btn--ghost qs-btn--sm" ${running ? "disabled" : ""}>${iconSvg("sliders", 14)}<span>手动校准</span></button>
            ${running
              ? '<button type="button" id="sys-bench-stop" class="qs-btn qs-btn--danger qs-btn--sm">停止压测</button>'
              : '<button type="submit" id="sys-bench-start" class="qs-btn qs-btn--primary qs-btn--sm">一键开始极限压测</button>'}
          </div>
        </div>
      </form>

      <div id="sys-bench-live-slot">${buildLiveBoxHtml(bench)}</div>

      <div class="sys-bench-hist-wrap">
        <div class="row-gap" style="justify-content:space-between;margin-bottom:6px;">
          <strong style="font-size:0.8rem;">历史压测容量对比（最近 ${hist.length} / 12 次）</strong>
        </div>
        <div id="sys-bench-hist-slot">${buildHistoryListHtml(hist)}</div>
      </div>
    </section>
  `;
};

/** 绑定网页一键极限压测交互、实时日志轮询与历史管理 */
export const bindBenchCard = (container, { bench, metrics, onStateChanged, onRefreshMetrics, signal } = {}) => {
  const card = container.querySelector("#sys-bench-card");
  if (!card) return;
  let curBench = bench || { running: false, status: "idle", logs: [] };
  let curMetrics = metrics;
  let benchMode = curBench.quick === false ? "full" : "quick";
  let pollTimer = null;

  const stopPoll = () => { if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; } };
  signal?.addEventListener("abort", stopPoll, { once: true });

  const syncModeSeg = () => {
    card.querySelectorAll("button[data-bmode]").forEach((b) => {
      const on = b.dataset.bmode === benchMode;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  };
  card.querySelectorAll("button[data-bmode]").forEach((b) => b.addEventListener("click", () => {
    if (curBench.running) return;
    benchMode = b.dataset.bmode === "full" ? "full" : "quick";
    syncModeSeg();
  }, { signal }));

  const bindHistoryDelete = () => {
    card.querySelectorAll(".js-del-cap-hist").forEach((b) => b.addEventListener("click", async () => {
      const ok = await openConfirmDialog({ title: "删除历史压测记录", message: "确定删除该条压测容量基准记录吗？", confirmText: "删除", danger: true });
      if (!ok || signal?.aborted) return;
      try {
        await apiRequest(`/api/admin/system/capacity-baseline/${encodeURIComponent(b.dataset.id)}`, { method: "DELETE", signal });
        if (signal?.aborted) return;
        showToast("已删除记录", "ok");
        const nextM = await onRefreshMetrics?.();
        if (nextM) {
          curMetrics = nextM;
          const slot = card.querySelector("#sys-bench-hist-slot");
          if (slot) { slot.innerHTML = buildHistoryListHtml(nextM.baseline?.history || []); bindHistoryDelete(); }
        }
      } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
    }, { signal }));
  };
  bindHistoryDelete();

  card.querySelector("#sys-bench-manual")?.addEventListener("click", () => {
    openCalibrateModal({
      current: curMetrics?.baseline?.current || null,
      signal,
      onSaved: async () => {
        const nextM = await onRefreshMetrics?.();
        if (nextM) {
          curMetrics = nextM;
          const slot = card.querySelector("#sys-bench-hist-slot");
          if (slot) { slot.innerHTML = buildHistoryListHtml(nextM.baseline?.history || []); bindHistoryDelete(); }
        }
      }
    });
  }, { signal });

  const updateLiveUi = (nextBench) => {
    curBench = nextBench;
    onStateChanged?.(nextBench);
    const tagSlot = card.querySelector("#sys-bench-tag-slot");
    const liveSlot = card.querySelector("#sys-bench-live-slot");
    if (tagSlot) tagSlot.innerHTML = buildStatusTagHtml(nextBench);
    if (liveSlot) {
      liveSlot.innerHTML = buildLiveBoxHtml(nextBench);
      const pre = liveSlot.querySelector("#sys-bench-log");
      if (pre) pre.scrollTop = pre.scrollHeight;
    }
  };

  const pollBench = async () => {
    if (signal?.aborted || !card.isConnected) return;
    try {
      const res = await apiRequest("/api/admin/system/bench", { fresh: true, silent: true, signal });
      if (signal?.aborted || !card.isConnected) return;
      const wasRunning = curBench.running;
      updateLiveUi(res.bench);
      if (res.bench?.running) {
        pollTimer = setTimeout(() => { void pollBench(); }, 1200);
      } else if (wasRunning) {
        if (res.bench?.status === "done") showToast("极限压测完成，仪表盘满刻度已自动更新！", "ok");
        const nextM = await onRefreshMetrics?.();
        onStateChanged?.(res.bench, { rerender: true, nextMetrics: nextM });
      }
    } catch {
      if (curBench.running && !signal?.aborted) pollTimer = setTimeout(() => { void pollBench(); }, 2500);
    }
  };

  card.querySelector("#sys-bench-stop")?.addEventListener("click", async () => {
    try {
      const res = await apiRequest("/api/admin/system/bench/stop", { method: "POST", signal });
      if (signal?.aborted) return;
      stopPoll();
      showToast(res.msg || "已停止压测", "ok");
      onStateChanged?.(res.bench, { rerender: true });
    } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
  }, { signal });

  card.querySelector("#sys-bench-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (curBench.running) return;
    const label = card.querySelector("#sys-bench-label")?.value.trim() || "本机极限压测";
    const bandwidth = Number(card.querySelector("#sys-bench-bw")?.value || 5);
    const ok = await openConfirmDialog({
      title: "确认启动本机极限压测",
      message: `将在临时隔离目录启动独立实例执行${benchMode === "full" ? "完整探顶（约 90 秒）" : "快速摸底（约 45 秒）"}，不会污染线上数据库；压测期间会短暂吃满主机 CPU，建议在无正式考试的空闲时段执行。确定开始吗？`,
      confirmText: "立即开始压测"
    });
    if (!ok || signal?.aborted) return;
    try {
      const res = await apiRequest("/api/admin/system/bench/start", {
        method: "POST",
        body: JSON.stringify({ label, bandwidth, quick: benchMode !== "full" }),
        signal
      });
      if (signal?.aborted) return;
      showToast(res.msg || "压测已启动", "ok");
      onStateChanged?.(res.bench, { rerender: true });
    } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
  }, { signal });

  if (curBench.running) pollTimer = setTimeout(() => { void pollBench(); }, 1000);
};
