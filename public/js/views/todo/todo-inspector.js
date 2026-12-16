import { apiRequest, escapeHtml, getLocalAiConfig, showToast } from "../../api.js";
import { copyTextSafe, uploadTodoScreenshotFile } from "../../features/shell/todo-actions.js";
import { TODO_LABEL_META, TODO_STATUS_META } from "../../features/shell/todo-render.js";
import { renderCheckboxHtml, renderDisclosureHtml, renderSwitchHtml } from "../../ui/controls.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { renderRichMarkdown } from "../../ui/markdown.js";
import { animateOutAndHide, showAnimated } from "../../ui/motion.js";

const ASSET_RE = /!\[([^\]]*)\]\(todo-asset:(todo_[a-f0-9]{12,32}\.(?:png|jpe?g|webp|gif))\)/gi;
const PRI_OPTS = [
  { value: "p0", label: "P0" },
  { value: "p1", label: "P1" },
  { value: "p2", label: "P2" },
  { value: "", label: "无" }
];
const EST_OPTS = [
  { value: "", label: "无" },
  { value: "xs", label: "XS" },
  { value: "s", label: "S" },
  { value: "m", label: "M" },
  { value: "l", label: "L" }
];

const splitDetailsAndShots = (details = []) => {
  const textLines = [];
  const shots = [];
  for (const raw of details || []) {
    const line = String(raw || "");
    const found = [...line.matchAll(ASSET_RE)];
    for (const m of found) {
      shots.push({ alt: m[1] || "截图", name: m[2], url: `/api/admin/todo/assets/${m[2]}`, mdToken: `![${m[1] || "截图"}](todo-asset:${m[2]})` });
    }
    const stripped = line.replace(ASSET_RE, "").trim();
    if (stripped) textLines.push(stripped);
  }
  return { text: textLines.join("\n"), shots };
};

const parseNums = (raw) =>
  String(raw || "").split(/[,\s]+/).map((s) => Number(s.replace(/^#/, "").trim())).filter((n) => Number.isInteger(n) && n > 0);

const buildAiPromptForItem = (item, detailsText, subtasks, shots) => {
  const lines = [
    `请帮我完成以下 QuizSprint 待办任务：`,
    `- 编号：#${item.num || "?"}`,
    `- 标题：${item.rawTitle || item.title}`,
    `- 所属分组：${item.group}`,
    `- 当前状态：${item.status}｜优先级：${item.priority ? item.priority.toUpperCase() : "常规"}${item.milestone ? `｜里程碑：${item.milestone}` : ""}${item.estimate ? `｜工作量：${item.estimate.toUpperCase()}` : ""}`
  ];
  if (item.labels?.length) lines.push(`- 标签：${item.labels.map((l) => `#${l}`).join(" ")}`);
  if (detailsText.trim()) lines.push(`- 详细说明：\n${detailsText.trim().split("\n").map((s) => `  - ${s}`).join("\n")}`);
  if (subtasks.length) lines.push(`- 子任务清单：\n${subtasks.map((s) => `  - [${s.done ? "x" : " "}] ${s.text}`).join("\n")}`);
  if (shots.length) lines.push(`- 关联截图（仓库本地路径，可直接 read_file 查看）：\n${shots.map((s) => `  - data/todo-assets/${s.name}`).join("\n")}`);
  return lines.join("\n");
};

/** 挂载分层极简右侧详情检查器（零原生控件 + 折叠低频高级属性 + 吸底保存栏） */
export const mountTodoInspector = ({
  hostEl,
  item,
  todoDoc,
  activity,
  githubLink,
  signal,
  onClose,
  onJumpNum,
  onWorkspacePayload,
  onDeletedWithUndo
}) => {
  if (!item) {
    animateOutAndHide(hostEl, { timeoutMs: 140, onDone: () => { if (hostEl.hidden) hostEl.innerHTML = ""; } });
    return;
  }
  const wasHidden = hostEl.hidden || hostEl.classList.contains("is-leaving");
  showAnimated(hostEl, wasHidden ? { enterClass: "is-panel-enter", timeoutMs: 210 } : {});

  const parsed = splitDetailsAndShots(item.details);
  const shots = [...parsed.shots];
  const subtasks = (item.subtasks || []).map((s) => ({ done: Boolean(s.done), text: s.text }));
  let curStatus = item.status || (item.done ? "done" : "todo");
  let curPri = item.priority || "";
  let curEst = item.estimate || "";
  let curStar = Boolean(item.starred);
  let curLabels = [...(item.labels || [])];
  let mdPreview = false;
  let busy = false;
  let uploading = false;

  const groupOpts = [...new Set([...(todoDoc?.groups || []).map((g) => g.name), item.group, "工程治理与发布收口", "产品演进想法池"])];
  const events = Array.isArray(activity?.events) ? activity.events : [];
  const hasMoreInfo = Boolean(item.dueDate || (item.blockedBy || []).length || (item.relates || []).length || item.isPublic || events.length || githubLink?.url);

  hostEl.innerHTML = `
    <div class="qti-panel">
      <div class="qti-head">
        <div class="row-gap" style="gap:6px;">
          <strong class="qti-head-title">#${item.num} 待办详情</strong>
          <button type="button" id="qti-star" class="qtt-star ${curStar ? "is-on" : ""}" title="今日焦点置顶">${curStar ? "★" : "☆"}</button>
        </div>
        <div class="row-gap" style="gap:5px;">
          <button type="button" id="qti-copy-ai" class="qs-btn qs-btn--ghost qs-btn--sm">复制给 AI</button>
          <button type="button" id="qti-close" class="qtf-icon-btn is-close" title="关闭 (Esc)" aria-label="关闭">×</button>
        </div>
      </div>

      <form id="qti-form" class="qti-form">
        <div class="qti-body">
          <div class="qti-field">
            <span class="qti-lbl">五态流转</span>
            <div class="qti-seg-row" style="grid-template-columns:repeat(5,minmax(0,1fr));">
              ${TODO_STATUS_META.map((o) => {
                const shortLbl = o.key === "todo" ? "待办" : (o.key === "backlog" ? "想法" : o.label);
                return `<button type="button" class="qti-seg-btn js-qti-status ${curStatus === o.key ? "is-active" : ""}" data-val="${o.key}">${shortLbl}</button>`;
              }).join("")}
            </div>
          </div>

          <div class="qti-two-col">
            <div class="qti-field">
              <span class="qti-lbl">优先级</span>
              <div class="qti-seg-row" style="grid-template-columns:repeat(4,minmax(0,1fr));">
                ${PRI_OPTS.map((o) => `<button type="button" class="qti-seg-btn js-qti-pri ${curPri === o.value ? "is-active" : ""}" data-val="${o.value}">${o.label}</button>`).join("")}
              </div>
            </div>
            <label class="qti-field">
              <span class="qti-lbl">所属分组</span>
              <input id="qti-group" list="qti-grp-dl" value="${escapeHtml(item.group)}" maxlength="40" required>
              <datalist id="qti-grp-dl">${groupOpts.map((g) => `<option value="${escapeHtml(g)}"></option>`).join("")}</datalist>
            </label>
          </div>

          <label class="qti-field">
            <span class="qti-lbl">待办标题</span>
            <input id="qti-title" type="text" value="${escapeHtml(item.rawTitle || item.title)}" maxlength="120" required>
          </label>

          <div class="qti-field">
            <span class="qti-lbl">类型标签（多选）</span>
            <div class="qti-lbl-picker">
              ${TODO_LABEL_META.map((l) => `<button type="button" class="qtb-lbl is-${l.tone} js-qti-lbl ${curLabels.includes(l.key) ? "is-on" : ""}" data-lbl="${l.key}">${l.label}</button>`).join("")}
            </div>
          </div>

          <div class="qti-field">
            <div class="qti-shots-head">
              <span class="qti-lbl">详细说明（Markdown · Ctrl+V 贴图）</span>
              <div class="row-gap" style="gap:5px;">
                <button type="button" id="qti-md-toggle" class="qtf-icon-btn">预览</button>
                <button type="button" id="qti-ai-triage" class="qtf-icon-btn" title="AI 自动推荐标签/优先级并查重">AI 打标</button>
                <button type="button" id="qti-ai-split" class="qtf-icon-btn" title="AI 自动拆解为可执行子任务">AI 拆解</button>
              </div>
            </div>
            <textarea id="qti-details" rows="4" placeholder="写下背景、复现步骤、代码块或验收标准…">${escapeHtml(parsed.text)}</textarea>
            <div id="qti-md-preview" class="qti-md-preview md-content" hidden></div>
          </div>

          <div class="qti-field">
            <div class="qti-shots-head">
              <span class="qti-lbl">子任务清单（<span id="qti-sub-cnt">${subtasks.filter((s) => s.done).length}/${subtasks.length}</span>）</span>
            </div>
            <div id="qti-sub-list" class="qti-sub-list"></div>
            <div class="qti-inline-add">
              <input id="qti-sub-in" type="text" placeholder="输入子任务，点添加或回车…" maxlength="200">
              <button type="button" id="qti-sub-add" class="qs-btn qs-btn--ghost qs-btn--sm">+ 子项</button>
            </div>
          </div>

          <div class="qti-field">
            <div class="qti-shots-head">
              <span class="qti-lbl">关联截图（<span id="qti-shot-cnt">${shots.length}</span>）</span>
              <input id="qti-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden>
              <button type="button" id="qti-pick-shot" class="qs-btn qs-btn--ghost qs-btn--sm">+ 贴图</button>
            </div>
            <div id="qti-shot-grid" class="qti-shot-grid"></div>
          </div>

          ${renderDisclosureHtml({
            className: "qti-more",
            summaryClass: "qti-more-sum",
            bodyClass: "qti-more-body",
            open: Boolean(hasMoreInfo),
            summaryHtml: `<span>更多属性、公开路线图与进展记录</span><span class="muted-text" style="font-size:0.71rem;">${item.milestone ? `@${escapeHtml(item.milestone)}` : ""}${item.isPublic ? " · 公开" : ""}${events.length ? ` · ${events.length} 条记录` : ""}</span>`,
            bodyHtml: `
              <div class="qti-two-col">
                <label class="qti-field">
                  <span class="qti-lbl">版本里程碑</span>
                  <input id="qti-ms" type="text" value="${escapeHtml(item.milestone || "")}" placeholder="如 v2.1.0" maxlength="32">
                </label>
                <label class="qti-field">
                  <span class="qti-lbl">截止日期</span>
                  <input id="qti-due" type="date" value="${escapeHtml(item.dueDate || "")}">
                </label>
              </div>

              <div class="qti-field">
                <span class="qti-lbl">预估工作量</span>
                <div class="qti-seg-row" style="grid-template-columns:repeat(5,minmax(0,1fr));">
                  ${EST_OPTS.map((o) => `<button type="button" class="qti-seg-btn js-qti-est ${curEst === o.value ? "is-active" : ""}" data-val="${o.value}">${o.label}</button>`).join("")}
                </div>
              </div>

              ${renderSwitchHtml({
                id: "qti-pub",
                label: "展示到「关于我们」公开路线图",
                desc: "开启后学员可见标题与简介并可投票",
                checked: Boolean(item.isPublic),
                variant: "row",
                className: "qti-toggle-row is-compact"
              })}

              <div class="qti-two-col">
                <label class="qti-field">
                  <span class="qti-lbl">前置阻塞（如 #2）</span>
                  <input id="qti-blk" type="text" value="${(item.blockedBy || []).map((n) => `#${n}`).join(", ")}" placeholder="例如 #2">
                </label>
                <label class="qti-field">
                  <span class="qti-lbl">关联任务（如 #4）</span>
                  <input id="qti-rel" type="text" value="${(item.relates || []).map((n) => `#${n}`).join(", ")}" placeholder="例如 #4, #7">
                </label>
              </div>
              ${((item.blockedBy || []).length || (item.relates || []).length) ? `
                <div class="qti-dep-links">
                  ${(item.blockedBy || []).map((n) => `<button type="button" class="qtb-blk-pill js-jump-num" data-num="${n}">跳至阻塞 #${n}</button>`).join("")}
                  ${(item.relates || []).map((n) => `<button type="button" class="qtb-grp-pill js-jump-num" data-num="${n}">跳至关联 #${n}</button>`).join("")}
                </div>
              ` : ""}

              <div class="qti-field">
                <span class="qti-lbl">进展备注与时间线（${events.length}）</span>
                <div class="qti-inline-add">
                  <input id="qti-cmt-in" type="text" placeholder="记录一条开发进展备注…" maxlength="400">
                  <button type="button" id="qti-cmt-send" class="qs-btn qs-btn--ghost qs-btn--sm">备注</button>
                </div>
                <div class="qti-events">
                  ${events.length
                    ? events.slice(0, 12).map((ev) => `<div class="qti-ev"><span class="qti-ev-meta">${escapeHtml(ev.actor || "超管")} · ${escapeHtml(String(ev.at || "").slice(5, 16).replace("T", " "))}</span><div class="qti-ev-txt">${escapeHtml(ev.text || "")}</div></div>`).join("")
                    : '<div class="muted-text" style="font-size:0.74rem;">暂无进展记录</div>'}
                </div>
              </div>`
          })}
        </div>

        <div class="qti-foot">
          <div class="row-gap" style="gap:6px;">
            <button type="button" id="qti-del" class="qs-btn qs-btn--danger-ghost qs-btn--sm">删除</button>
            ${githubLink?.url && /^https?:\/\/[^\s"'<>]+$/i.test(githubLink.url)
              ? `<a href="${escapeHtml(githubLink.url)}" target="_blank" rel="noopener noreferrer" class="qs-btn qs-btn--ghost qs-btn--sm">GH #${escapeHtml(String(githubLink.number || "Issue"))}</a>`
              : `<button type="button" id="qti-gh-push" class="qs-btn qs-btn--ghost qs-btn--sm" title="推送为远端 GitHub Issue">推 GitHub</button>`}
          </div>
          <button type="submit" id="qti-save" class="qs-btn qs-btn--primary qs-btn--sm">保存修改</button>
        </div>
      </form>
    </div>
  `;

  const shotGridEl = hostEl.querySelector("#qti-shot-grid");
  const shotCntEl = hostEl.querySelector("#qti-shot-cnt");
  const subListEl = hostEl.querySelector("#qti-sub-list");
  const subCntEl = hostEl.querySelector("#qti-sub-cnt");
  const titleEl = hostEl.querySelector("#qti-title");
  const groupEl = hostEl.querySelector("#qti-group");
  const detailsEl = hostEl.querySelector("#qti-details");
  const previewEl = hostEl.querySelector("#qti-md-preview");

  const renderSubtasks = () => {
    subCntEl.textContent = `${subtasks.filter((s) => s.done).length}/${subtasks.length}`;
    subListEl.innerHTML = subtasks.map((s, idx) => `
      <div class="qti-sub-row ${s.done ? "is-done" : ""}">
        ${renderCheckboxHtml({ bare: true, inputClass: "qtp-chk js-qti-sub-chk", checked: Boolean(s.done), ariaLabel: `完成子任务：${s.text}`, attrs: { "data-idx": idx } })}
        <span class="qti-sub-txt">${escapeHtml(s.text)}</span>
        <button type="button" class="cl-todo-op-btn is-bad js-qti-sub-rm" data-idx="${idx}" title="删除子任务" aria-label="删除子任务">×</button>
      </div>
    `).join("");
  };

  subListEl.addEventListener("change", (e) => {
    const chk = e.target.closest(".js-qti-sub-chk");
    if (!chk) return;
    const idx = Number(chk.dataset.idx);
    if (subtasks[idx]) { subtasks[idx].done = Boolean(chk.checked); renderSubtasks(); }
  }, { signal });
  subListEl.addEventListener("click", (e) => {
    const btn = e.target.closest(".js-qti-sub-rm");
    if (!btn) return;
    subtasks.splice(Number(btn.dataset.idx), 1);
    renderSubtasks();
  }, { signal });

  const renderShots = () => {
    shotCntEl.textContent = String(shots.length);
    shotGridEl.innerHTML = shots.length
      ? shots.map((s, idx) => `<div class="qti-shot-card"><img class="cl-todo-thumb" src="${escapeHtml(s.url)}" alt="${escapeHtml(s.alt || "截图")}" title="点击全屏放大" loading="lazy" decoding="async"><button type="button" class="qtf-attach-rm js-qti-rm-shot" data-idx="${idx}" title="移除截图" aria-label="移除截图">×</button></div>`).join("")
      : '<div class="qti-shot-empty muted-text">暂无截图，可按 Ctrl/Cmd+V 直接粘贴或点「+ 贴图」</div>';
  };
  shotGridEl.addEventListener("click", (e) => {
    const btn = e.target.closest(".js-qti-rm-shot");
    if (!btn) return;
    shots.splice(Number(btn.dataset.idx), 1);
    renderShots();
  }, { signal });

  const submitSave = async () => {
    if (busy || uploading) return;
    const title = titleEl.value.trim();
    if (!title) return showToast("待办标题不能为空", "bad");
    const lines = detailsEl.value.replace(/\r\n/g, "\n").split("\n").map((s) => s.trim()).filter(Boolean);
    for (const s of shots) lines.push(s.mdToken);
    busy = true;
    try {
      const res = await apiRequest("/api/admin/todo", {
        method: "PUT",
        body: JSON.stringify({
          action: "update",
          id: item.id,
          group: groupEl.value.trim() || item.group,
          status: curStatus,
          priority: curPri,
          starred: curStar,
          isPublic: Boolean(hostEl.querySelector("#qti-pub")?.checked),
          labels: curLabels,
          milestone: hostEl.querySelector("#qti-ms").value.trim(),
          estimate: curEst,
          dueDate: hostEl.querySelector("#qti-due").value.trim(),
          blockedBy: parseNums(hostEl.querySelector("#qti-blk").value),
          relates: parseNums(hostEl.querySelector("#qti-rel").value),
          subtasks,
          title,
          details: lines.join("\n")
        }),
        signal
      });
      if (!signal.aborted) { showToast("已保存待办修改", "ok"); onWorkspacePayload?.(res); }
    } catch (err) { if (!signal.aborted) showToast(err.message || "保存失败", "bad"); }
    finally { busy = false; }
  };

  hostEl.querySelectorAll(".js-qti-status").forEach((b) => b.addEventListener("click", () => {
    curStatus = b.dataset.val || "todo";
    hostEl.querySelectorAll(".js-qti-status").forEach((n) => n.classList.toggle("is-active", n === b));
  }, { signal }));
  hostEl.querySelectorAll(".js-qti-pri").forEach((b) => b.addEventListener("click", () => {
    curPri = b.dataset.val ?? "";
    hostEl.querySelectorAll(".js-qti-pri").forEach((n) => n.classList.toggle("is-active", n === b));
  }, { signal }));
  hostEl.querySelectorAll(".js-qti-est").forEach((b) => b.addEventListener("click", () => {
    curEst = b.dataset.val ?? "";
    hostEl.querySelectorAll(".js-qti-est").forEach((n) => n.classList.toggle("is-active", n === b));
  }, { signal }));
  hostEl.querySelectorAll(".js-qti-lbl").forEach((b) => b.addEventListener("click", () => {
    const l = b.dataset.lbl;
    if (curLabels.includes(l)) curLabels = curLabels.filter((x) => x !== l);
    else curLabels.push(l);
    b.classList.toggle("is-on", curLabels.includes(l));
  }, { signal }));
  hostEl.querySelector("#qti-star").addEventListener("click", (e) => {
    curStar = !curStar;
    e.currentTarget.classList.toggle("is-on", curStar);
    e.currentTarget.textContent = curStar ? "★" : "☆";
  }, { signal });
  hostEl.querySelector("#qti-md-toggle").addEventListener("click", (e) => {
    mdPreview = !mdPreview;
    detailsEl.hidden = mdPreview;
    previewEl.hidden = !mdPreview;
    e.currentTarget.textContent = mdPreview ? "编辑" : "预览";
    if (mdPreview) previewEl.innerHTML = renderRichMarkdown(detailsEl.value || "_暂无详细说明_");
  }, { signal });

  const addSubtask = () => {
    const inp = hostEl.querySelector("#qti-sub-in");
    const txt = inp.value.trim();
    if (!txt) return;
    subtasks.push({ done: false, text: txt });
    inp.value = "";
    renderSubtasks();
  };
  hostEl.querySelector("#qti-sub-add").addEventListener("click", addSubtask, { signal });
  hostEl.querySelector("#qti-sub-in").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addSubtask(); } }, { signal });

  hostEl.querySelector("#qti-ai-split").addEventListener("click", async () => {
    try {
      showToast("AI 正在拆解子任务…", "ok");
      const res = await apiRequest("/api/admin/todo/ai-assist", { method: "POST", body: JSON.stringify({ mode: "decompose", title: titleEl.value.trim(), details: detailsEl.value, aiConfig: getLocalAiConfig() }), signal });
      if (signal.aborted) return;
      for (const t of res.subtasks || []) subtasks.push({ done: false, text: t });
      if (["xs", "s", "m", "l"].includes(res.estimate)) {
        curEst = res.estimate;
        hostEl.querySelectorAll(".js-qti-est").forEach((b) => b.classList.toggle("is-active", b.dataset.val === curEst));
      }
      for (const l of res.labels || []) { if (!curLabels.includes(l)) curLabels.push(l); }
      hostEl.querySelectorAll(".js-qti-lbl").forEach((b) => b.classList.toggle("is-on", curLabels.includes(b.dataset.lbl)));
      renderSubtasks();
      showToast(`AI 已拆解 ${res.subtasks?.length || 0} 条子任务，记得点「保存修改」`, "ok");
    } catch (err) { if (!signal.aborted) showToast(err.message || "AI 拆解失败", "bad"); }
  }, { signal });

  hostEl.querySelector("#qti-ai-triage").addEventListener("click", async () => {
    try {
      const res = await apiRequest("/api/admin/todo/ai-assist", { method: "POST", body: JSON.stringify({ mode: "triage", title: titleEl.value.trim(), details: detailsEl.value, aiConfig: getLocalAiConfig() }), signal });
      if (signal.aborted) return;
      for (const l of res.labels || []) { if (!curLabels.includes(l)) curLabels.push(l); }
      hostEl.querySelectorAll(".js-qti-lbl").forEach((b) => b.classList.toggle("is-on", curLabels.includes(b.dataset.lbl)));
      if (["xs", "s", "m", "l"].includes(res.estimate)) {
        curEst = res.estimate;
        hostEl.querySelectorAll(".js-qti-est").forEach((b) => b.classList.toggle("is-active", b.dataset.val === curEst));
      }
      const sim = (res.similarNums || []).length ? `；疑似关联：${res.similarNums.map((n) => `#${n}`).join(" ")}` : "";
      showToast(`AI 建议：${res.reason || "已推荐标签与工作量"}${sim}`, "ok");
    } catch (err) { if (!signal.aborted) showToast(err.message || "AI 打标失败", "bad"); }
  }, { signal });

  hostEl.querySelector("#qti-cmt-send").addEventListener("click", async () => {
    const inp = hostEl.querySelector("#qti-cmt-in");
    const text = inp.value.trim();
    if (!text) return;
    try {
      const res = await apiRequest("/api/admin/todo/comments", { method: "POST", body: JSON.stringify({ title: item.title, text }), signal });
      if (!signal.aborted) { inp.value = ""; showToast("进展备注已记录", "ok"); onWorkspacePayload?.({ activity: res.activity }); }
    } catch (err) { if (!signal.aborted) showToast(err.message || "备注失败", "bad"); }
  }, { signal });

  let pushingGh = false;
  hostEl.querySelector("#qti-gh-push")?.addEventListener("click", async () => {
    if (pushingGh) return;
    const ok = await openConfirmDialog({
      title: "推送为远端 GitHub Issue",
      message: `确定将「#${item.num} ${item.title}」创建为远端仓库 GitHub Issue 吗？\n（仅推送标题、公开说明与子任务，自动过滤站内截图链接）`,
      confirmText: "确认推送"
    });
    if (!ok || signal.aborted) return;
    pushingGh = true;
    try {
      const res = await apiRequest("/api/admin/todo/github/push", { method: "POST", body: JSON.stringify({ id: item.id }), signal });
      if (!signal.aborted) { showToast(`已推送为 GitHub Issue #${res.link?.number || ""}`, "ok"); onWorkspacePayload?.({ githubLinks: res.githubLinks }); }
    } catch (err) { if (!signal.aborted) showToast(err.message || "推送失败", "bad"); }
    finally { pushingGh = false; }
  }, { signal });

  hostEl.querySelectorAll(".js-jump-num").forEach((b) => b.addEventListener("click", () => onJumpNum?.(Number(b.dataset.num)), { signal }));
  hostEl.querySelector("#qti-form").addEventListener("submit", (e) => { e.preventDefault(); submitSave(); }, { signal });
  detailsEl.addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); submitSave(); } }, { signal });

  const handleFiles = async (files) => {
    const imgs = [...(files || [])].filter((f) => String(f?.type || "").startsWith("image/"));
    if (!imgs.length || uploading) return;
    uploading = true;
    try {
      for (const f of imgs.slice(0, 6)) {
        const res = await uploadTodoScreenshotFile(f, signal);
        if (signal.aborted || !res?.url) return;
        shots.push({ alt: "截图", name: res.name, url: res.url, mdToken: res.mdToken });
      }
      renderShots();
      showToast("截图已附带，记得点「保存修改」", "ok");
    } catch (err) { if (!signal.aborted) showToast(err.message || "上传失败", "bad"); }
    finally { uploading = false; }
  };
  hostEl.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.items || [])].filter((i) => i.type.startsWith("image/")).map((i) => i.getAsFile()).filter(Boolean);
    if (files.length) { e.preventDefault(); handleFiles(files); }
  }, { signal });
  const fileInput = hostEl.querySelector("#qti-file");
  hostEl.querySelector("#qti-pick-shot").addEventListener("click", () => fileInput.click(), { signal });
  fileInput.addEventListener("change", () => { handleFiles(fileInput.files); fileInput.value = ""; }, { signal });

  hostEl.querySelector("#qti-copy-ai").addEventListener("click", async () => {
    try {
      await copyTextSafe(buildAiPromptForItem({ ...item, rawTitle: titleEl.value.trim() || item.rawTitle, group: groupEl.value.trim() || item.group, priority: curPri, status: curStatus, labels: curLabels, milestone: hostEl.querySelector("#qti-ms").value.trim(), estimate: curEst }, detailsEl.value, subtasks, shots));
      if (!signal.aborted) showToast("已复制为 AI 提示词（含子任务与截图路径）", "ok");
    } catch { if (!signal.aborted) showToast("复制失败", "bad"); }
  }, { signal });

  hostEl.querySelector("#qti-del").addEventListener("click", async () => {
    if (busy) return;
    const ok = await openConfirmDialog({ title: "删除待办事项", message: `确定删除「#${item.num} ${item.title}」吗？\n删除后将进入回收站，随时可撤销恢复。`, confirmText: "删除", danger: true });
    if (!ok || signal.aborted) return;
    busy = true;
    try {
      const res = await apiRequest("/api/admin/todo", { method: "PUT", body: JSON.stringify({ action: "delete", id: item.id }), signal });
      if (!signal.aborted) { onClose?.(); onWorkspacePayload?.(res); onDeletedWithUndo?.(res.trashId, item.title); }
    } catch (err) { if (!signal.aborted) showToast(err.message || "删除失败", "bad"); }
    finally { busy = false; }
  }, { signal });

  hostEl.querySelector("#qti-close").addEventListener("click", () => onClose?.(), { signal });
  renderSubtasks();
  renderShots();
};
