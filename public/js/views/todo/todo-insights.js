import { apiRequest, escapeHtml, getLocalAiConfig, showToast } from "../../api.js";
import { copyTextSafe } from "../../features/shell/todo-actions.js";
import { TODO_LABEL_MAP, TODO_STATUS_META } from "../../features/shell/todo-render.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { renderRichMarkdown } from "../../ui/markdown.js";

const exportTextFile = (filename, content, mime = "text/plain;charset=utf-8") => {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
};

const isSafeHttpUrl = (u) => /^https?:\/\/[^\s"'<>]+$/i.test(String(u || "").trim());

const renderSwitchRow = ({ id, checked, title, desc }) => `
  <label class="qti-toggle-row">
    <span class="qti-toggle-copy">
      <strong>${escapeHtml(title)}</strong>
      <span class="muted-text">${escapeHtml(desc)}</span>
    </span>
    <span class="qs-toggle">
      <input type="checkbox" id="${id}" class="qs-toggle-input" ${checked ? "checked" : ""}>
      <span class="qs-toggle-track" aria-hidden="true"></span>
    </span>
  </label>
`;

/** 渲染全宽「工具与偏好设置」页（零死角留白、全站 .qs-toggle 开关、去掉空洞图表） */
export const renderInsightsPanelHtml = ({ insights, trash, prefs }) => {
  const ins = insights || { total: 0, open: 0, done: 0, byStatus: {}, byPriority: {}, byLabel: {}, milestones: [], overdue: [], stale: [] };
  const statusRows = TODO_STATUS_META.map((s) => {
    const cnt = ins.byStatus?.[s.key] || 0;
    const pct = ins.total ? Math.round((cnt / ins.total) * 100) : 0;
    return `
      <div class="qti-bar-row">
        <span class="qti-bar-lbl"><span class="qtp-dot is-${s.tone}"></span>${s.label}</span>
        <div class="qti-bar-track"><span class="qti-bar-fill is-${s.tone}" style="width:${pct}%"></span></div>
        <strong class="qti-bar-val">${cnt}</strong>
      </div>
    `;
  }).join("");

  const msRows = (ins.milestones || []).filter((m) => m.name !== "未规划版本").slice(0, 5).map((m) => {
    const pct = m.total ? Math.round((m.done / m.total) * 100) : 0;
    return `
      <div class="qti-bar-row">
        <span class="qti-bar-lbl"><strong>@${escapeHtml(m.name)}</strong></span>
        <div class="qti-bar-track"><span class="qti-bar-fill is-ok" style="width:${pct}%"></span></div>
        <strong class="qti-bar-val">${m.done}/${m.total}</strong>
      </div>
    `;
  }).join("");

  const labelChips = Object.entries(ins.byLabel || {}).sort((a, b) => b[1] - a[1]).map(([k, cnt]) => {
    const m = TODO_LABEL_MAP[k] || { label: k, tone: "muted" };
    return `<span class="qtb-lbl is-${m.tone}">${escapeHtml(m.label)} ${cnt}</span>`;
  }).join("") || '<span class="muted-text" style="font-size:0.75rem;">暂无标签统计</span>';

  const alerts = [
    ...(ins.overdue || []).map((o) => ({ ...o, kind: "bad", tag: `逾期 ${o.dueDate}` })),
    ...(ins.stale || []).map((s) => ({ ...s, kind: "warn", tag: `进行中停滞 ${s.days} 天` }))
  ];

  const trashItems = Array.isArray(trash) ? trash : [];

  return `
    <div class="qti-tools-wrap">
      ${alerts.length ? `
        <section class="qti-ins-card qti-alert-banner">
          <div class="qti-ins-head">
            <strong>逾期与停滞提醒</strong>
            <span class="qs-tag qs-tag--bad">${alerts.length} 条关注</span>
          </div>
          <div class="qti-alert-list">
            ${alerts.slice(0, 6).map((a) => `
              <button type="button" class="qti-alert-row is-${a.kind} js-ins-open" data-id="${escapeHtml(a.id)}">
                <span>#${a.num} ${escapeHtml(a.title)}</span>
                <span class="qs-tag qs-tag--${a.kind}">${escapeHtml(a.tag)}</span>
              </button>
            `).join("")}
          </div>
        </section>
      ` : ""}

      <div class="qti-tools-grid">
        <section class="qti-ins-card">
          <div class="qti-ins-head">
            <strong>研发进度与版本概览</strong>
            <span class="qs-tag">共 ${ins.total} 项 · P0:${ins.byPriority?.p0 || 0} / P1:${ins.byPriority?.p1 || 0} / P2:${ins.byPriority?.p2 || 0}</span>
          </div>
          <div class="qti-bar-list">${statusRows}</div>
          ${msRows ? `<div class="qti-sub-div">版本里程碑进度</div><div class="qti-bar-list">${msRows}</div>` : ""}
          <div class="qti-chip-stats">${labelChips}</div>
        </section>

        <section class="qti-ins-card">
          <div class="qti-ins-head">
            <strong>AI 研发助手 & 更新日志草稿</strong>
            <div class="row-gap" style="gap:6px;">
              <button type="button" id="qti-ai-brief" class="qs-btn qs-btn--primary qs-btn--sm">AI 今日建议</button>
              <button type="button" id="qti-gen-cl" class="qs-btn qs-btn--secondary qs-btn--sm">生成 CHANGELOG</button>
            </div>
          </div>
          <div id="qti-ai-out" class="qti-ai-out muted-text">结合当前未完成项优先级与状态，一键生成今日推进建议或符合本仓规范（带东八区时间戳与 [仅管理] 隔离标记）的更新日志草稿。</div>
        </section>

        <section class="qti-ins-card">
          <div class="qti-ins-head">
            <strong>规则、公开路线图与导出</strong>
            <button type="button" id="qti-exp-md" class="qs-btn qs-btn--ghost qs-btn--sm">下载 TODO.md</button>
          </div>
          <div class="qti-rules-list">
            ${renderSwitchRow({
              id: "qti-rule-pub",
              checked: prefs?.publicRoadmapEnabled !== false,
              title: "开启「关于我们」公开路线图与学员投票",
              desc: "仅脱敏展示勾选「公开」的条目，绝不泄露内部明细与截图"
            })}
            ${renderSwitchRow({
              id: "qti-rule-sub",
              checked: prefs?.autoReviewOnSubtasksDone !== false,
              title: "子任务全部勾完时自动流转至「待验收」",
              desc: "在详情面板保存且所有子项均已勾选时自动推进状态"
            })}
            ${renderSwitchRow({
              id: "qti-rule-norm",
              checked: Boolean(prefs?.autoNormalizeOnSync),
              title: "写回 TODO.md 时自动按状态与优先级规整排序",
              desc: "保持仓库 Markdown 始终按进行中 → 待办 → 想法 → 已完成有序排列"
            })}
          </div>
        </section>

        <section class="qti-ins-card">
          <div class="qti-ins-head">
            <strong>Git 与 GitHub 仓库联动</strong>
            <button type="button" id="qti-gh-load" class="qs-btn qs-btn--ghost qs-btn--sm">探测 PR / Issues</button>
          </div>
          <div id="qti-gh-box" class="muted-text" style="font-size:0.79rem;line-height:1.6;">点击探测读取本地 Git 分支状态及远端 GitHub Open Issues / PR 列表（单条待办可在详情面板底部二次确认后推送为 GitHub Issue）。</div>
        </section>
      </div>

      <section class="qti-ins-card">
        <div class="qti-ins-head">
          <strong>回收站（最近删除 ${trashItems.length} 条）</strong>
          ${trashItems.length ? '<button type="button" id="qti-trash-clear" class="qs-btn qs-btn--danger-ghost qs-btn--sm">清空回收站</button>' : ""}
        </div>
        ${trashItems.length
          ? `<div class="qti-trash-list">${trashItems.slice(0, 12).map((t) => `
              <div class="qti-trash-row">
                <span><strong>${escapeHtml(t.item?.title || "")}</strong> <span class="muted-text">· ${escapeHtml(t.groupName || "")} · ${escapeHtml(String(t.deletedAt || "").slice(5, 16).replace("T", " "))}</span></span>
                <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-restore-trash" data-trash-id="${escapeHtml(t.trashId)}">恢复</button>
              </div>
            `).join("")}</div>`
          : '<div class="muted-text" style="font-size:0.78rem;">回收站为空。删除单条或批量待办后会自动暂存在此，支持随时一键恢复。</div>'}
      </section>
    </div>
  `;
};

export const bindInsightsEvents = ({ hostEl, curTodoMd, signal, onSelectItem, onWorkspacePayload }) => {
  hostEl.querySelectorAll(".js-ins-open").forEach((b) => b.addEventListener("click", () => onSelectItem?.(b.dataset.id), { signal }));

  hostEl.querySelector("#qti-ai-brief")?.addEventListener("click", async () => {
    const box = hostEl.querySelector("#qti-ai-out");
    box.textContent = "AI 正在结合当前待办生成今日推进建议…";
    try {
      const res = await apiRequest("/api/admin/todo/ai-assist", {
        method: "POST",
        body: JSON.stringify({ mode: "briefing", aiConfig: getLocalAiConfig() }),
        signal
      });
      if (!signal.aborted) {
        box.classList.remove("muted-text");
        box.innerHTML = `<div class="md-content">${renderRichMarkdown(res.report || "暂无输出")}</div>`;
      }
    } catch (err) {
      if (!signal.aborted) {
        box.textContent = err.message || "AI 调用失败";
        showToast(err.message || "AI 调用失败", "bad");
      }
    }
  }, { signal });

  hostEl.querySelector("#qti-gen-cl")?.addEventListener("click", async () => {
    try {
      const res = await apiRequest("/api/admin/todo/changelog-draft", { method: "POST", body: JSON.stringify({ adminOnly: true }), signal });
      if (signal.aborted) return;
      const vals = await openFormDialog({
        title: `CHANGELOG 草稿（已汇总 ${res.count} 项）`,
        description: "已自动附带东八区精确到秒时间戳与 [仅管理] 脱敏标记，可直接复制贴入 CHANGELOG.md。",
        submitText: "一键复制",
        maxWidth: 660,
        fields: [{ name: "draft", label: "Markdown 草稿", type: "textarea", rows: 10, mono: true, value: res.draft }]
      });
      if (vals?.draft && !signal.aborted) {
        await copyTextSafe(vals.draft);
        if (!signal.aborted) showToast("已复制 CHANGELOG 草稿", "ok");
      }
    } catch (err) { if (!signal.aborted) showToast(err.message || "生成失败", "bad"); }
  }, { signal });

  hostEl.querySelector("#qti-gh-load")?.addEventListener("click", async () => {
    const box = hostEl.querySelector("#qti-gh-box");
    box.textContent = "正在查询本地 Git 与 GitHub 仓库…";
    try {
      const res = await apiRequest("/api/admin/todo/github", { signal });
      if (signal.aborted) return;
      const gitLine = res.git?.isGitRepo
        ? `分支 <code>${escapeHtml(res.git.branch)}</code> · 提交 <code>${escapeHtml(res.git.shortCommit)}</code> · 未提交文件 <strong>${res.git.dirtyFiles?.length || 0}</strong> 个`
        : "非 Git 仓库目录";
      const renderGhLink = (prefix, row) => {
        const numText = escapeHtml(String(row?.number ?? ""));
        const label = `${prefix} #${numText}`;
        const linkHtml = isSafeHttpUrl(row?.url)
          ? `<a href="${escapeHtml(row.url)}" target="_blank" rel="noopener noreferrer">${label}</a>`
          : `<span>${label}</span>`;
        return `<li>${linkHtml} ${escapeHtml(row?.title || "")}</li>`;
      };
      const prHtml = (res.prs || []).slice(0, 6).map((p) => renderGhLink("PR", p)).join("");
      const issHtml = (res.issues || []).slice(0, 6).map((i) => renderGhLink("Issue", i)).join("");
      box.innerHTML = `
        <div style="margin-bottom:8px;">${gitLine}</div>
        ${res.ghAvailable
          ? `<div class="qti-gh-cols"><div><strong>Open PR (${res.prs.length})</strong><ul>${prHtml || '<li class="muted-text">无</li>'}</ul></div><div><strong>Open Issues (${res.issues.length})</strong><ul>${issHtml || '<li class="muted-text">无</li>'}</ul></div></div>`
          : `<div class="muted-text">${escapeHtml(res.message || "未连接 GitHub CLI")}</div>`}
      `;
    } catch (err) { if (!signal.aborted) box.textContent = err.message || "探测失败"; }
  }, { signal });

  const saveRules = async () => {
    try {
      const res = await apiRequest("/api/admin/todo/prefs", {
        method: "PUT",
        body: JSON.stringify({
          publicRoadmapEnabled: Boolean(hostEl.querySelector("#qti-rule-pub")?.checked),
          autoReviewOnSubtasksDone: Boolean(hostEl.querySelector("#qti-rule-sub")?.checked),
          autoNormalizeOnSync: Boolean(hostEl.querySelector("#qti-rule-norm")?.checked)
        }),
        signal
      });
      if (!signal.aborted) { showToast("规则偏好已保存", "ok"); onWorkspacePayload?.({ prefs: res.prefs }); }
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  };
  ["#qti-rule-pub", "#qti-rule-sub", "#qti-rule-norm"].forEach((sel) => {
    hostEl.querySelector(sel)?.addEventListener("change", saveRules, { signal });
  });

  hostEl.querySelector("#qti-exp-md")?.addEventListener("click", () => exportTextFile("TODO.md", curTodoMd || "", "text/markdown;charset=utf-8"), { signal });

  hostEl.querySelectorAll(".js-restore-trash").forEach((b) => b.addEventListener("click", async () => {
    try {
      const res = await apiRequest("/api/admin/todo", { method: "PUT", body: JSON.stringify({ action: "restore_trash", trashId: b.dataset.trashId }), signal });
      if (!signal.aborted) { showToast("已从回收站恢复", "ok"); onWorkspacePayload?.(res); }
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal }));

  hostEl.querySelector("#qti-trash-clear")?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({ title: "清空回收站", message: "清空后回收站内的历史删除记录将不可恢复，确定继续吗？", confirmText: "清空", danger: true });
    if (!ok || signal.aborted) return;
    try {
      await apiRequest("/api/admin/todo/trash", { method: "DELETE", signal });
      if (!signal.aborted) { showToast("回收站已清空", "ok"); onWorkspacePayload?.({ trash: [] }); }
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal });
};
