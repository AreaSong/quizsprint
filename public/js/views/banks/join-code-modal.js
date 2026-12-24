import { apiRequest, escapeHtml, getJoinedBankIds, showToast, toggleJoinedBankId } from "../../api.js";
import { createModalBackdrop } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";

const buildSortedBanks = (course) => [...(course?.banks || [])].sort(
  (a, b) => String(a.name || "").localeCompare(String(b.name || ""), "zh-Hans-CN", { numeric: true })
);

const buildCandidates = (rawQuery, allCourses = [], joinedBankSet) => {
  const kw = String(rawQuery || "").trim().toLowerCase();
  const list = [];
  if (!kw) {
    const sorted = [...allCourses]
      .filter((c) => c.code && !c.isFallback)
      .sort((a, b) => (a.enrolled === b.enrolled ? String(a.code).localeCompare(String(b.code), "zh-Hans-CN", { numeric: true }) : (a.enrolled ? 1 : -1)));
    for (const c of sorted.slice(0, 10)) {
      list.push({ kind: "course", code: c.code, title: c.name, sub: `${(c.banks || []).length} 套题库`, course: c, joined: Boolean(c.enrolled) });
    }
    return { items: list, exactCodeHit: false };
  }
  let exactCodeHit = false;
  for (const c of allCourses) {
    const cCode = String(c.code || "");
    if (cCode && `${cCode} ${c.name}`.toLowerCase().includes(kw)) {
      const exact = cCode.toLowerCase() === kw;
      if (exact) exactCodeHit = true;
      list.push({
        kind: "course", code: cCode, title: c.name, sub: `${(c.banks || []).length} 套题库`,
        course: c, joined: Boolean(c.enrolled), score: exact ? 0 : (cCode.toLowerCase().startsWith(kw) ? 1 : 2)
      });
    }
    const banks = buildSortedBanks(c);
    banks.forEach((b, idx) => {
      const bCode = cCode ? `${cCode}-${idx + 1}` : "";
      if (bCode && `${bCode} ${b.name}`.toLowerCase().includes(kw)) {
        const exact = bCode.toLowerCase() === kw;
        if (exact) exactCodeHit = true;
        list.push({
          kind: "bank", code: bCode, title: b.name, sub: `${c.name} · ${b.questionCount || 0} 题`,
          course: c, bank: b, joined: Boolean(c.enrolled || joinedBankSet.has(b.id)),
          score: exact ? 0 : (bCode.toLowerCase().startsWith(kw) ? 1 : 3)
        });
      }
    });
  }
  list.sort((a, b) => a.score - b.score || a.code.localeCompare(b.code, "zh-Hans-CN", { numeric: true }));
  return { items: list.slice(0, 16), exactCodeHit };
};

/** Spotlight / 命令面板式「按编号加入学习」弹窗（零外部浮层、0px 抖动、支持连续加入与私密号验证） */
export const openJoinByCodeDialog = async ({ allCourses = [], enrolledState = null, isLoggedIn, onRequireUserLogin, onSelectTarget, onRefreshBanks, onJoined }) => {
  if (!isLoggedIn) {
    showToast("请先登录后再通过编号加入", "info");
    return onRequireUserLogin?.();
  }
  const joinedBankSet = new Set(getJoinedBankIds());
  let changed = false;
  let activeIdx = 0;
  let currentRows = [];

  const html = `
    <div class="modal-card jcm-card" role="dialog" aria-modal="true" aria-label="按编号加入学习">
      <div class="jcm-head">
        <span class="jcm-ico" aria-hidden="true">${iconSvg("search", 16)}</span>
        <input id="jcm-input" class="jcm-input" type="text" placeholder="输入课程号（CS-SE-001）、题库号（CS-SE-001-1）或名称..." autocomplete="off">
        <button type="button" class="qs-modal-close" data-modal-close title="关闭 (Esc)" aria-label="关闭弹窗">${iconSvg("x", 16)}</button>
      </div>
      <div id="jcm-list" class="jcm-list" role="listbox" aria-label="匹配课程与题库"></div>
      <div class="jcm-foot">
        <span class="jcm-hint"><kbd>↑</kbd><kbd>↓</kbd> 选择 · <kbd>Enter</kbd> 加入 · <kbd>Esc</kbd> 关闭</span>
        <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm" data-modal-close>完成</button>
      </div>
    </div>
  `;

  const { backdrop } = createModalBackdrop({
    html,
    onClose: () => { if (changed) void (onRefreshBanks || onJoined)?.(); }
  });
  const input = backdrop.querySelector("#jcm-input");
  const listEl = backdrop.querySelector("#jcm-list");
  requestAnimationFrame(() => input?.focus());

  const renderList = () => {
    const raw = String(input?.value || "").trim();
    const { items } = buildCandidates(raw, allCourses, joinedBankSet);
    currentRows = [...items];
    if (raw && !items.length) {
      currentRows.push({ kind: "private", code: raw.toUpperCase(), title: `按编号「${raw}」尝试加入`, sub: "公开目录未匹配到该编号，可尝试直接提交服务端核验", rawCode: raw });
    }
    if (activeIdx >= currentRows.length) activeIdx = Math.max(0, currentRows.length - 1);
    if (!currentRows.length) {
      listEl.innerHTML = `<div class="jcm-empty muted-text">暂无可快速加入的课程，请输入完整课程编号</div>`;
      return;
    }
    const secLabel = raw ? `匹配结果（${currentRows.length}）` : "推荐快速加入（可直接连续点击 + 加入）";
    listEl.innerHTML = `
      <div class="jcm-sec-lbl">${secLabel}</div>
      ${currentRows.map((it, i) => `
        <div class="jcm-row${i === activeIdx ? " is-active" : ""}" role="option" aria-selected="${i === activeIdx ? "true" : "false"}" data-idx="${i}">
          <span class="jcm-code">${escapeHtml(it.code)}</span>
          <span class="jcm-meta">
            <strong>${escapeHtml(it.title)}</strong>
            <small>${escapeHtml(it.sub)}</small>
          </span>
          ${it.kind === "private"
            ? `<button type="button" class="qs-btn qs-btn--primary qs-btn--sm jcm-act-btn" data-act-idx="${i}">尝试加入</button>`
            : `<span class="jcm-kind">${it.kind === "course" ? "课程" : "题库"}</span>
               <button type="button" class="qs-btn ${it.joined ? "qs-btn--ghost" : "qs-btn--soft"} qs-btn--sm jcm-act-btn${it.joined ? " is-joined" : ""}" data-act-idx="${i}" ${it.joined ? "disabled" : ""}>${it.joined ? "✓ 已加入" : "+ 加入"}</button>`}
        </div>
      `).join("")}
    `;
  };

  const joinAt = async (idx) => {
    const it = currentRows[idx];
    if (!it || it.joined) return;
    if (it.kind === "bank") {
      toggleJoinedBankId(it.bank.id, true);
      joinedBankSet.add(it.bank.id);
      it.joined = true;
      changed = true;
      onSelectTarget?.(it.course.id, it.bank.id);
      showToast(`已加入题库「${it.bank.name}」`, "ok");
      renderList();
      return;
    }
    const btn = listEl.querySelector(`[data-act-idx="${idx}"]`);
    if (btn) btn.disabled = true;
    try {
      const code = it.kind === "private" ? it.rawCode : it.code;
      const res = await apiRequest("/api/user/courses", { method: "POST", body: JSON.stringify({ code }) });
      if (it.course) it.course.enrolled = true;
      if (res?.subject?.id) enrolledState?.set?.(res.subject.id, { enrolled: true, enrollSource: "direct" });
      it.joined = true;
      changed = true;
      showToast(`已整门加入课程「${res?.subject?.name || code}」`, "ok");
      renderList();
    } catch (err) {
      if (btn) btn.disabled = false;
      showToast(err.message || "加入失败，请核对编号", "bad");
    }
  };

  listEl.addEventListener("click", (e) => {
    const actBtn = e.target.closest("[data-act-idx]");
    if (actBtn) { e.stopPropagation(); void joinAt(Number(actBtn.dataset.actIdx)); return; }
    const row = e.target.closest(".jcm-row[data-idx]");
    if (row) { activeIdx = Number(row.dataset.idx); renderList(); }
  });
  input?.addEventListener("input", () => { activeIdx = 0; renderList(); });
  input?.addEventListener("keydown", (e) => {
    if (!currentRows.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % currentRows.length;
      renderList();
      listEl.querySelector(`.jcm-row[data-idx="${activeIdx}"]`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      activeIdx = (activeIdx - 1 + currentRows.length) % currentRows.length;
      renderList();
      listEl.querySelector(`.jcm-row[data-idx="${activeIdx}"]`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      void joinAt(activeIdx);
    }
  });
  renderList();
};
