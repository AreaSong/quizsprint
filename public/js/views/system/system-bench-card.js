import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { renderSwitchHtml } from "../../ui/controls.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";
import { buildBenchVisualHtml, openBenchDetailModal } from "./system-bench-visual.js";
import { openCalibrateModal } from "./system-metrics-card.js";

const buildStatusTagHtml = (bench) => {
  if (bench?.running) return `<span class="qs-tag qs-tag--warn">压测中 · ${Math.round(bench.progressPct || 0)}%</span>`;
  if (bench?.status === "done") return '<span class="qs-tag qs-tag--ok">上次压测完成</span>';
  if (bench?.status === "failed") return '<span class="qs-tag qs-tag--bad">上次压测异常</span>';
  if (bench?.status === "stopped") return '<span class="qs-tag">已手动停止</span>';
  return '<span class="qs-tag">空闲待命</span>';
};

const buildLiveBoxHtml = (bench, opts = {}) => buildBenchVisualHtml(bench, opts);

const renderDeltaBadge = (cur, prev) => {
  if (!prev || !cur || prev <= 0) return "";
  const diff = Math.round(((cur - prev) / prev) * 100);
  if (diff === 0) return '<span class="sys-delta is-flat">持平 0%</span>';
  return `<span class="sys-delta ${diff > 0 ? "is-up" : "is-down"}" title="对比上一次同维度压测流畅上限">${diff > 0 ? `↑ +${diff}%` : `↓ ${diff}%`}</span>`;
};

const fmtPair = (safe, crash, brk) => {
  const ceil = crash > safe ? crash : (brk > safe ? brk : 0);
  return ceil ? `${safe}<em>/${ceil}</em>` : String(safe || "-");
};

const buildHistoryListHtml = (history = [], currentId = "") => {
  if (!history.length) {
    return '<div class="muted-text" style="font-size:0.74rem;">暂无压测记录。每当本机新增其他服务后，点上方「一键开始极限压测」即可压出「流畅/崩盘」刻度并在此横向对比。</div>';
  }
  const activeId = currentId || history[0]?.id || "";
  const maxPractice = Math.max(1, ...history.map((h) => Number(h.crashPracticeUsers || h.breakPracticeUsers || h.maxPracticeUsers || 1)));
  return `
    <div class="sys-cap-hist">
      ${history.map((item, idx) => {
        const isCur = item.id === activeId;
        const prev = history[idx + 1] || null;
        const smoothW = Math.min(100, Math.round((Number(item.maxPracticeUsers || 0) / maxPractice) * 100));
        const crashVal = Number(item.crashPracticeUsers || item.breakPracticeUsers || item.maxPracticeUsers || 0);
        const crashW = Math.min(100, Math.round((crashVal / maxPractice) * 100));
        const tsShort = (formatShanghaiDateTime(item.measuredAt) || item.measuredAt).slice(5, 16);
        const peak = item.peakRps ? `${item.peakRps} RPS` : "";
        return `
        <div class="sys-cap-row ${isCur ? "is-cur" : ""}">
          <div class="sys-cap-line1">
            <div class="sys-cap-title js-view-cap-hist" data-id="${escapeHtml(item.id)}" role="button" tabindex="0" title="点击查看该次压测完整可视化曲线与逐档报告">
              <strong>${escapeHtml(item.label)}</strong>
              ${item.multiCore ? '<span class="qs-tag qs-tag--warn">多核</span>' : ""}
              ${item.precision === "ultra" ? '<span class="qs-tag qs-tag--accent">极致±1.5%</span>' : ""}
              ${item.suite === "mixed" ? '<span class="qs-tag">仅综合</span>' : ""}
              ${isCur ? '<span class="qs-tag qs-tag--ok">当前</span>' : ""}
              ${renderDeltaBadge(item.maxPracticeUsers, prev?.maxPracticeUsers)}
            </div>
            <div class="sys-cap-nums" title="格式：绝对流畅 / 绝对红线">
              ${item.maxMixedUsers ? `<span>综合 <b>${fmtPair(item.maxMixedUsers, item.crashMixedUsers, item.breakMixedUsers)}</b></span>` : ""}
              ${item.suite !== "mixed" ? `<span>刷题 <b>${fmtPair(item.maxPracticeUsers, item.crashPracticeUsers, item.breakPracticeUsers)}</b></span><span>开考 <b>${fmtPair(item.maxExamBurst, item.crashExamBurst, item.breakExamBurst)}</b></span><span>登录 <b>${fmtPair(item.maxLoginBurst, item.crashLoginBurst, item.breakLoginBurst)}</b></span>` : ""}
            </div>
            <div class="sys-cap-acts">
              <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-view-cap-hist" data-id="${escapeHtml(item.id)}" title="${item.hasDetails ? `查看完整可视化报告（含 ${item.stepCount || 0} 档爬坡曲线）` : "查看该次压测详情摘要"}">详情</button>
              ${!isCur ? `<button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-use-cap-hist" data-id="${escapeHtml(item.id)}" title="设为当前仪表盘满刻度">启用</button>` : ""}
              <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-del-cap-hist" data-id="${escapeHtml(item.id)}" title="删除此条压测记录" aria-label="删除此条压测记录">×</button>
            </div>
          </div>
          <div class="sys-cap-line2">
            <div class="sys-cap-meter" title="刷题相对容量条：实色流畅，浅色崩盘"><i class="is-crash" style="width:${crashW}%;"></i><i class="is-smooth" style="width:${smoothW}%;"></i></div>
            <span class="sys-cap-sub muted-text" title="${escapeHtml(item.bottleneck || "")}">${escapeHtml(tsShort)}${peak ? ` · ${peak}` : ""}${item.bottleneck ? ` · ${escapeHtml(item.bottleneck)}` : ""}</span>
          </div>
        </div>
      `;
      }).join("")}
    </div>
  `;
};

/** 渲染「网页一键极限压测与历史对比」工作台卡片 */
export const buildBenchCardHtml = (bench = null, metrics = null) => {
  const curBase = metrics?.baseline?.current || null;
  const hist = Array.isArray(metrics?.baseline?.history) ? metrics.baseline.history : [];
  const running = Boolean(bench?.running);
  const bwVal = bench?.running ? bench.bandwidth : (curBase?.bandwidthMbps || 5);
  const reserveVal = Math.max(5, Math.min(30, Number(bench?.running ? bench.reservePct : (curBase?.reservePct || 5)) || 5));
  const precVal = ["quick", "deep", "ultra"].includes(bench?.precision) ? bench.precision : (bench?.quick === false ? "deep" : "quick");
  const suiteVal = bench?.suite === "mixed" ? "mixed" : "full";

  return `
    <section class="panel sys-card sys-bench-split" id="sys-bench-card">
      <div class="sys-bench-main">
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
          <div>
            <h3 style="margin:0;font-size:0.95rem;">本机极限压测工作台</h3>
            <span class="muted-text" style="font-size:0.75rem;">指数定界 + 双边界二分精测，精准测出「绝对流畅 / 轻微卡顿 / 绝对红线」三段区间</span>
          </div>
          <div id="sys-bench-tag-slot">${buildStatusTagHtml(bench)}</div>
        </div>

        <form id="sys-bench-form" class="stack-form" style="gap:10px;">
          <div class="row-gap" style="flex-wrap:wrap;">
            <label style="flex:1.25;min-width:150px;">
              <span>本次压测备注（方便对比新增服务前后）</span>
              <input id="sys-bench-label" maxlength="60" value="${escapeHtml(bench?.label || "")}" placeholder="如：初始单服务 / 新增博客后" ${running ? "disabled" : ""}>
            </label>
            <label style="flex:0.65;min-width:105px;">
              <span>出口带宽 (Mbps)</span>
              <input id="sys-bench-bw" type="number" min="1" max="10000" step="0.5" value="${escapeHtml(bwVal)}" ${running ? "disabled" : ""}>
            </label>
            <label style="flex:0.65;min-width:115px;" title="强制为宿主机保留的最低 CPU/内存冗余比例（最低 5%），触及即自动熔断防主机卡死">
              <span>主机安全冗余 (%)</span>
              <input id="sys-bench-reserve" type="number" min="5" max="30" step="1" value="${escapeHtml(reserveVal)}" ${running ? "disabled" : ""}>
            </label>
          </div>
          ${renderSwitchHtml({
            id: "sys-bench-multicore",
            label: "多核集群压测（与生产多核启动一致）",
            desc: "默认拉起真实多核集群（node:cluster 共享单端口）吃满主机多核算力；关闭后仅启动 1 核进程用于单核基线对比",
            checked: bench?.multiCore !== false,
            disabled: running,
            variant: "row",
            size: "sm"
          })}
          <div class="row-gap" style="flex-wrap:wrap;gap:8px;">
            ${renderSegmentedHtml({
              id: "sys-bench-mode-seg",
              dataAttr: "bmode",
              ariaLabel: "压测精度档位",
              activeValue: precVal,
              items: [
                { value: "quick", label: "精准探顶 (±8%)" },
                { value: "deep", label: "深度精测 (±4%)" },
                { value: "ultra", label: "极致精测 (±1.5%)", title: "双边界极致二分收敛 + 15 秒稳态持续复核" }
              ]
            })}
            ${renderSegmentedHtml({
              id: "sys-bench-suite-seg",
              dataAttr: "bsuite",
              ariaLabel: "压测场景范围",
              activeValue: suiteVal,
              items: [
                { value: "full", label: "全套含综合", title: "依次压测 登录 / 刷题 / 开考 / 综合混合并发" },
                { value: "mixed", label: "仅综合混合", title: "直接压测 60%刷题 + 25%考场 + 10%登录 + 5%搜题 真实混合高峰" }
              ]
            })}
          </div>
          <div class="row-gap" style="justify-content:flex-end;gap:8px;padding-top:4px;border-top:1px solid color-mix(in srgb, var(--line) 75%, transparent);">
            <button type="button" id="sys-bench-manual" class="qs-btn qs-btn--ghost qs-btn--sm" ${running ? "disabled" : ""}>${iconSvg("sliders", 14)}<span>手动校准</span></button>
            ${running
              ? '<button type="button" id="sys-bench-stop" class="qs-btn qs-btn--danger qs-btn--sm">停止压测</button>'
              : '<button type="submit" id="sys-bench-start" class="qs-btn qs-btn--primary qs-btn--sm">一键开始极限压测</button>'}
          </div>
        </form>

        <div id="sys-bench-live-slot">${buildLiveBoxHtml(bench)}</div>
      </div>

      <div class="sys-bench-hist-wrap">
        <div class="row-gap" style="justify-content:space-between;margin-bottom:8px;">
          <strong style="font-size:0.84rem;">扩容容量对比历史（最近 ${hist.length} / 12 次）</strong>
          <span class="muted-text" style="font-size:0.71rem;">实色 = 流畅上限 · 浅色 = 崩盘死线</span>
        </div>
        <div id="sys-bench-hist-slot">${buildHistoryListHtml(hist, curBase?.id)}</div>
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
  let benchPrecision = ["quick", "deep", "ultra"].includes(curBench.precision) ? curBench.precision : (curBench.quick === false ? "deep" : "quick");
  let benchSuite = curBench.suite === "mixed" ? "mixed" : "full";
  let selectedPhase = "";
  let pollTimer = null;

  const stopPoll = () => { if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; } };
  signal?.addEventListener("abort", stopPoll, { once: true });

  const syncSeg = (attr, val) => {
    card.querySelectorAll(`button[data-${attr}]`).forEach((b) => {
      const on = b.getAttribute(`data-${attr}`) === val;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
  };
  card.querySelectorAll("button[data-bmode]").forEach((b) => b.addEventListener("click", () => {
    if (curBench.running) return;
    benchPrecision = ["quick", "deep", "ultra"].includes(b.dataset.bmode) ? b.dataset.bmode : "quick";
    syncSeg("bmode", benchPrecision);
  }, { signal }));
  card.querySelectorAll("button[data-bsuite]").forEach((b) => b.addEventListener("click", () => {
    if (curBench.running) return;
    benchSuite = b.dataset.bsuite === "mixed" ? "mixed" : "full";
    syncSeg("bsuite", benchSuite);
  }, { signal }));

  const repaintHistory = (nextM) => {
    if (!nextM) return;
    curMetrics = nextM;
    const slot = card.querySelector("#sys-bench-hist-slot");
    if (slot) {
      slot.innerHTML = buildHistoryListHtml(nextM.baseline?.history || [], nextM.baseline?.current?.id);
      bindHistoryActions();
    }
  };

  const openHistoryDetail = async (id) => {
    if (!id) return;
    try {
      const res = await apiRequest(`/api/admin/system/capacity-baseline/${encodeURIComponent(id)}`, { fresh: true, signal });
      if (signal?.aborted || !res?.item) return;
      openBenchDetailModal({ item: res.item, signal });
    } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
  };

  const bindHistoryActions = () => {
    card.querySelectorAll(".js-view-cap-hist").forEach((el) => {
      el.addEventListener("click", () => { void openHistoryDetail(el.dataset.id); }, { signal });
      if (el.tagName !== "BUTTON") {
        el.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); void openHistoryDetail(el.dataset.id); }
        }, { signal });
      }
    });

    card.querySelectorAll(".js-use-cap-hist").forEach((b) => b.addEventListener("click", async () => {
      try {
        await apiRequest(`/api/admin/system/capacity-baseline/${encodeURIComponent(b.dataset.id)}/activate`, { method: "POST", signal });
        if (signal?.aborted) return;
        showToast("已切换当前仪表盘满刻度基准", "ok");
        repaintHistory(await onRefreshMetrics?.());
      } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
    }, { signal }));

    card.querySelectorAll(".js-del-cap-hist").forEach((b) => b.addEventListener("click", async () => {
      const ok = await openConfirmDialog({ title: "删除历史压测记录", message: "确定删除该条压测容量基准记录吗？", confirmText: "删除", danger: true });
      if (!ok || signal?.aborted) return;
      try {
        await apiRequest(`/api/admin/system/capacity-baseline/${encodeURIComponent(b.dataset.id)}`, { method: "DELETE", signal });
        if (signal?.aborted) return;
        showToast("已删除记录", "ok");
        repaintHistory(await onRefreshMetrics?.());
      } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
    }, { signal }));
  };
  bindHistoryActions();

  card.querySelector("#sys-bench-manual")?.addEventListener("click", () => {
    openCalibrateModal({
      current: curMetrics?.baseline?.current || null,
      signal,
      onSaved: async () => repaintHistory(await onRefreshMetrics?.())
    });
  }, { signal });

  const updateLiveUi = (nextBench) => {
    curBench = nextBench;
    onStateChanged?.(nextBench);
    const tagSlot = card.querySelector("#sys-bench-tag-slot");
    const liveSlot = card.querySelector("#sys-bench-live-slot");
    if (tagSlot) tagSlot.innerHTML = buildStatusTagHtml(nextBench);
    if (liveSlot) {
      const wasFoldOpen = Boolean(liveSlot.querySelector(".sys-bench-fold")?.open);
      const prevTblScroll = liveSlot.querySelector(".sys-bviz-tbl-wrap")?.scrollTop || 0;
      liveSlot.innerHTML = buildLiveBoxHtml(nextBench, { selectedPhase });
      const fold = liveSlot.querySelector(".sys-bench-fold");
      if (fold && wasFoldOpen) fold.open = true;
      const tblWrap = liveSlot.querySelector(".sys-bviz-tbl-wrap");
      if (tblWrap && prevTblScroll > 0) tblWrap.scrollTop = prevTblScroll;
      const pre = liveSlot.querySelector("#sys-bench-log");
      if (pre) pre.scrollTop = pre.scrollHeight;
    }
  };

  card.addEventListener("click", (e) => {
    const pbtn = e.target.closest("button[data-bphase]");
    if (!pbtn) return;
    selectedPhase = pbtn.dataset.bphase || "";
    updateLiveUi(curBench);
  }, { signal });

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
    const multiCore = Boolean(card.querySelector("#sys-bench-multicore")?.checked);
    const precName = benchPrecision === "ultra" ? "极致精测（±1.5% + 15s稳态复核，约 10~15 分钟）"
      : (benchPrecision === "deep" ? "深度精测（±4% 精度，约 4~7 分钟）" : "精准探顶（±8% 精度，约 2~3 分钟）");
    const suiteName = benchSuite === "mixed" ? "仅综合混合并发（60%刷题 + 25%考场 + 10%登录 + 5%搜题）" : "全套四场景（登录 / 刷题 / 开考 / 综合混合并发）";
    const defaultLabel = `${multiCore ? "多核集群" : "单核基准"}${benchSuite === "mixed" ? "综合" : ""}${benchPrecision === "ultra" ? "极致精测" : (benchPrecision === "deep" ? "深度精测" : "精准探顶")}`;
    const label = card.querySelector("#sys-bench-label")?.value.trim() || defaultLabel;
    const bandwidth = Number(card.querySelector("#sys-bench-bw")?.value || 5);
    const reservePct = Math.max(5, Math.min(30, Math.round(Number(card.querySelector("#sys-bench-reserve")?.value || 5))));
    const ok = await openConfirmDialog({
      title: multiCore ? "确认启动「多核集群」极限压测" : "确认启动「单核基准」极限压测",
      message: `将在隔离临时目录执行【${suiteName}】· ${precName}，并强制保留 ${reservePct}% 宿主机安全冗余（内存/CPU 触及 ${100 - reservePct}% 自动熔断保护，小内存主机自动降档防卡死）。不会污染线上数据且随时可中止。确定开始吗？`,
      confirmText: "开始压测",
      danger: multiCore
    });
    if (!ok || signal?.aborted) return;
    try {
      const res = await apiRequest("/api/admin/system/bench/start", {
        method: "POST",
        body: JSON.stringify({ label, bandwidth, reservePct, quick: benchPrecision === "quick", precision: benchPrecision, suite: benchSuite, multiCore }),
        signal
      });
      if (signal?.aborted) return;
      showToast(res.msg || "压测已启动", "ok");
      onStateChanged?.(res.bench, { rerender: true });
    } catch (err) { if (!signal?.aborted) showToast(err.message, "bad"); }
  }, { signal });

  if (curBench.running) pollTimer = setTimeout(() => { void pollBench(); }, 1000);
};
