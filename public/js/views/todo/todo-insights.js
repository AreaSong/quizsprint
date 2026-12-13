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

const toCsv = (items) => {
  // 钝化以公式触发字符开头的单元格，防止 CSV 公式注入
  const q = (v) => {
    const raw = String(v ?? "");
    const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const rows = [["编号", "状态", "优先级", "标题", "分组", "标签", "里程碑", "工作量", "截止日", "焦点", "公开"].map(q).join(",")];
  for (const it of items || []) {
    rows.push([
      `#${it.num}`, it.status, it.priority?.toUpperCase() || "", it.title, it.group,
      (it.labels || []).join("|"), it.milestone || "", it.estimate?.toUpperCase() || "",
      it.dueDate || "", it.starred ? "是" : "", it.isPublic ? "公开" : ""
    ].map(q).join(","));
  }
  return `\uFEFF${rows.join("\n")}\n`;
};

/** 渲染「洞察与联动」页（效能统计、近14天趋势、逾期/停滞预警、AI 简报、GitHub 同步、自动化规则、回收站、导出） */
export const renderInsightsPanelHtml = ({ insights, trash, prefs, todoDoc }) => {
  const ins = insights || { total: 0, open: 0, done: 0, byStatus: {}, byPriority: {}, byLabel: {}, milestones: [], overdue: [], stale: [], trend: [] };
  const maxTrend = Math.max(1, ...(ins.trend || []).map((t) => Math.max(t.created || 0, t.done || 0)));
  const totalSafe = Math.max(1, ins.total);

  return `
    <div class="qti-ins-wrap">
      <div class="qti-ins-grid">
        <section class="qti-ins-card">
          <div class="qti-ins-head"><strong>五态流转分布</strong><span class="muted-text">共 ${ins.total} 项</span></div>
          <div class="qti-bar-list">
            ${TODO_STATUS_META.map((s) => {
              const cnt = ins.byStatus?.[s.key] || 0;
              const pct = Math.round((cnt / totalSafe) * 100);
              return `
                <div class="qti-bar-row">
                  <span class="qti-bar-lbl"><span class="qtp-dot is-${s.tone}"></span>${s.label}</span>
                  <span class="qti-bar-track"><span class="qti-bar-fill is-${s.tone}" style="width:${pct}%"></span></span>
                  <strong class="qti-bar-val">${cnt}</strong>
                </div>
              `;
            }).join("")}
          </div>
        </section>

        <section class="qti-ins-card">
          <div class="qti-ins-head"><strong>类型标签与优先级</strong><span class="muted-text">P0:${ins.byPriority?.p0 || 0} · P1:${ins.byPriority?.p1 || 0} · P2:${ins.byPriority?.p2 || 0}</span></div>
          <div class="qti-chip-stats">
            ${Object.entries(ins.byLabel || {}).length
              ? Object.entries(ins.byLabel).sort((a, b) => b[1] - a[1]).map(([k, cnt]) => {
                  const meta = TODO_LABEL_MAP[k] || { label: k, tone: "muted" };
                  return `<span class="qtb-lbl is-${meta.tone}">${escapeHtml(meta.label)} <strong>${cnt}</strong></span>`;
                }).join("")
              : '<span class="muted-text" style="font-size:0.78rem;">为任务打上 #bug / #feat / #ui 等标签后自动统计分布</span>'}
          </div>
          <div class="qti-ins-head" style="margin-top:10px;"><strong>近 14 天新增 vs 完成</strong><span class="muted-text">蓝新增 · 绿完成</span></div>
          <div class="qti-trend">
            ${(ins.trend || []).map((t) => `
              <div class="qti-trend-col" title="${t.day}：新增 ${t.created} / 完成 ${t.done}">
                <div class="qti-trend-bars">
                  <span class="qti-tb-c" style="height:${Math.round(((t.created || 0) / maxTrend) * 100)}%"></span>
                  <span class="qti-tb-d" style="height:${Math.round(((t.done || 0) / maxTrend) * 100)}%"></span>
                </div>
                <span class="qti-trend-day">${t.day.slice(8)}</span>
              </div>
            `).join("")}
          </div>
        </section>

        <section class="qti-ins-card">
          <div class="qti-ins-head">
            <strong>AI 研发助手 & 更新日志草稿</strong>
            <div class="row-gap" style="gap:6px;">
              <button type="button" id="qti-ai-brief" class="qs-btn qs-btn--primary qs-btn--sm">AI 今日建议与周报</button>
              <button type="button" id="qti-gen-cl" class="qs-btn qs-btn--ghost qs-btn--sm">生成 CHANGELOG 草稿</button>
            </div>
          </div>
          <div id="qti-ai-out" class="qti-ai-out muted-text">点击上方按钮，结合当前待办优先级与进展，自动生成「今日最建议推进 3 件事」或符合本仓规范的更新日志草稿。</div>
        </section>

        <section class="qti-ins-card">
          <div class="qti-ins-head">
            <strong>逾期与停滞预警</strong>
            <span class="qs-tag ${(ins.overdue?.length || ins.stale?.length) ? "qs-tag--warn" : "qs-tag--ok"}">${(ins.overdue?.length || 0) + (ins.stale?.length || 0)} 条预警</span>
          </div>
          ${(ins.overdue?.length || ins.stale?.length)
            ? `
              <div class="qti-alert-list">
                ${(ins.overdue || []).map((o) => `<button type="button" class="qti-alert-row is-bad js-ins-open" data-id="${escapeHtml(o.id)}"><span>逾期 · #${o.num} ${escapeHtml(o.title)}</span><strong>${escapeHtml(o.dueDate)}</strong></button>`).join("")}
                ${(ins.stale || []).map((s) => `<button type="button" class="qti-alert-row is-warn js-ins-open" data-id="${escapeHtml(s.id)}"><span>停滞 ${s.days} 天 · #${s.num} ${escapeHtml(s.title)}</span><strong>进行中</strong></button>`).join("")}
              </div>
            `
            : '<div class="muted-text" style="font-size:0.8rem;">当前没有逾期或长时间停滞的任务，节奏健康！</div>'}
        </section>

        <section class="qti-ins-card">
          <div class="qti-ins-head">
            <strong>Git 与 GitHub 仓库联动</strong>
            <button type="button" id="qti-gh-load" class="qs-btn qs-btn--ghost qs-btn--sm">探测 GitHub Issues / PR</button>
          </div>
          <div id="qti-gh-box" class="muted-text" style="font-size:0.8rem;">点击探测读取本地 Git 状态与远端 GitHub Issues / PR 列表（单条待办可在右侧详情抽屉一键推送为 GitHub Issue）。</div>
        </section>

        <section class="qti-ins-card">
          <div class="qti-ins-head">
            <strong>自动化规则、公开路线图与导出</strong>
            <div class="row-gap" style="gap:5px;">
              <button type="button" id="qti-exp-csv" class="qs-btn qs-btn--ghost qs-btn--sm">导出 CSV</button>
              <button type="button" id="qti-exp-json" class="qs-btn qs-btn--ghost qs-btn--sm">导出 JSON</button>
              <button type="button" id="qti-exp-md" class="qs-btn qs-btn--ghost qs-btn--sm">导出 MD</button>
            </div>
          </div>
          <div class="qti-rules-list">
            <label class="qti-rule-row"><input type="checkbox" id="qti-rule-pub" ${prefs?.publicRoadmapEnabled !== false ? "checked" : ""}><span>开启「关于我们」公开路线图与学员点赞投票（仅展示带 <code>[公开]</code> 标记项）</span></label>
            <label class="qti-rule-row"><input type="checkbox" id="qti-rule-sub" ${prefs?.autoReviewOnSubtasksDone !== false ? "checked" : ""}><span>子任务全部勾完时自动流转至「待验收」</span></label>
            <label class="qti-rule-row"><input type="checkbox" id="qti-rule-norm" ${prefs?.autoNormalizeOnSync ? "checked" : ""}><span>写回 <code>TODO.md</code> 时自动按状态与优先级规整排序</span></label>
          </div>
        </section>
      </div>

      <section class="qti-ins-card">
        <div class="qti-ins-head">
          <strong>回收站（最近删除 ${trash?.length || 0} 条）</strong>
          ${trash?.length ? `<button type="button" id="qti-trash-clear" class="qs-btn qs-btn--danger-ghost qs-btn--sm">清空回收站</button>` : ""}
        </div>
        ${trash?.length
          ? `<div class="qti-trash-list">${trash.map((tr) => `
              <div class="qti-trash-row">
                <span class="qti-trash-title"><strong>${escapeHtml(tr.item?.title || "")}</strong> <span class="muted-text">· ${escapeHtml(tr.groupName || "")} · ${escapeHtml(String(tr.deletedAt || "").slice(0, 16).replace("T", " "))}</span></span>
                <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-restore-trash" data-trash-id="${escapeHtml(tr.trashId)}">恢复</button>
              </div>
            `).join("")}</div>`
          : '<div class="muted-text" style="font-size:0.8rem;">回收站为空。删除单条或批量待办后会自动暂存在此，随时可一键恢复。</div>'}
      </section>
    </div>
  `;
};

/** 绑定「洞察与联动」页所有交互 */
export const bindInsightsEvents = ({ hostEl, todoDoc, curTodoMd, signal, onSelectItem, onWorkspacePayload }) => {
  hostEl.querySelectorAll(".js-ins-open").forEach((b) => b.addEventListener("click", () => onSelectItem?.(b.dataset.id), { signal }));

  hostEl.querySelector("#qti-ai-brief")?.addEventListener("click", async () => {
    const box = hostEl.querySelector("#qti-ai-out");
    box.innerHTML = "AI 正在分析当前待办清单并生成推进建议…";
    try {
      const res = await apiRequest("/api/admin/todo/ai-assist", {
        method: "POST",
        body: JSON.stringify({ mode: "briefing", aiConfig: getLocalAiConfig() }),
        signal
      });
      if (signal.aborted) return;
      box.innerHTML = `<div class="md-content">${renderRichMarkdown(res.report || "暂无建议")}</div>`;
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
        <div style="margin-bottom:6px;">${gitLine}</div>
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

  hostEl.querySelector("#qti-exp-csv")?.addEventListener("click", () => exportTextFile("quizsprint-todo.csv", toCsv(todoDoc?.items), "text/csv;charset=utf-8"), { signal });
  hostEl.querySelector("#qti-exp-json")?.addEventListener("click", () => exportTextFile("quizsprint-todo.json", `${JSON.stringify(todoDoc?.items || [], null, 2)}\n`, "application/json;charset=utf-8"), { signal });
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
