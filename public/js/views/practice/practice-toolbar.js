import { buildBankOptionsHtml, escapeHtml, TYPE_LABELS } from "../../api.js";
import { iconSvg } from "../../ui/icons.js";
import { renderActionMenuHtml } from "../../ui/menu.js";

const PRACTICE_MODES = [
  { id: "order", label: "顺序练习", icon: "play" },
  { id: "chapter", label: "章节练习", icon: "layers" },
  { id: "random", label: "随机练习", icon: "shuffle" },
  { id: "type", label: "题型专项", icon: "sliders" },
  { id: "review", label: "待复习", icon: "rotate" },
  { id: "wrong", label: "错题本", icon: "alert" },
  { id: "favorite", label: "收藏夹", icon: "star" },
  { id: "exam", label: "模拟考试", icon: "clock" }
];

export const buildPracticeModeBarHtml = ({
  bank, banks = [], mode, bankState, dueReviewCount = 0,
  typeFilter, chapterFilter, chapterStats, examSession,
  settings, notesCollapsed = false, progress = {}
}) => {
  const modeMeta = {
    review: dueReviewCount,
    wrong: (bankState.wrongIds || []).length,
    favorite: (bankState.favoriteIds || []).length
  };
  const curMode = PRACTICE_MODES.find((m) => m.id === mode) || { id: mode, label: "专项练习", icon: "play" };
  const curCnt = modeMeta[mode];
  const triggerLabel = curCnt !== undefined ? `${curMode.label} (${curCnt})` : curMode.label;
  const modeItems = PRACTICE_MODES.map((m) => ({
    value: m.id,
    label: m.label,
    icon: m.icon,
    active: mode === m.id,
    meta: modeMeta[m.id] !== undefined ? `${modeMeta[m.id]} 题` : ""
  }));
  const pct = progress.total ? Math.round(((progress.current + 1) / progress.total) * 100) : 0;
  const progText = progress.total ? `${progress.current + 1} / ${progress.total}` : "0 / 0";

  return `
    <div class="qs-bar practice-toolbar">
      <div class="qs-bar-start">
        ${banks.length > 1 ? `
          <select id="p-bank-select" class="bank-select-inline" aria-label="切换刷题题库">
            ${buildBankOptionsHtml(banks, bank.id, { showCount: true })}
          </select>
        ` : `<span class="toolbar-bank-name">${iconSvg("book", 15)}<span>${escapeHtml(bank.name)}</span></span>`}
        <span class="qs-bar-sep" aria-hidden="true"></span>
        ${renderActionMenuHtml({
          menuId: "practice-mode",
          label: triggerLabel,
          icon: curMode.icon,
          variant: "secondary",
          size: "sm",
          align: "left",
          items: modeItems
        })}
        ${mode === "type" ? `
          <select id="p-type-filter" class="toolbar-sub-select">
            <option value="">全部题型</option>
            ${Object.entries(TYPE_LABELS).map(([k, v]) => `<option value="${k}" ${typeFilter === k ? "selected" : ""}>${v}</option>`).join("")}
          </select>
        ` : ""}
        ${mode === "chapter" ? `
          <select id="p-chapter-filter" class="toolbar-sub-select">
            <option value="">全部章节 (${chapterStats.reduce((s, c) => s + c.total, 0)} 题)</option>
            ${chapterStats.map((c) => `<option value="${escapeHtml(c.name)}" ${chapterFilter === c.name ? "selected" : ""}>${escapeHtml(c.name)} (${c.done}/${c.total})</option>`).join("")}
          </select>
        ` : ""}
      </div>
      <div class="qs-bar-mid">
        ${examSession ? `
          <span class="qs-tag qs-tag--warn">剩余 <span id="exam-clock">${String(Math.floor(examSession.remainSec / 60)).padStart(2, "0")}:${String(examSession.remainSec % 60).padStart(2, "0")}</span></span>
          <span id="p-bar-prog-text" class="muted-text" style="font-size:0.7813rem;font-variant-numeric:tabular-nums;">${progText}</span>
          ${examSession.submitted ? "" : '<button type="button" id="btn-submit-exam" class="qs-btn qs-btn--primary qs-btn--sm">交卷评分</button>'}
        ` : `
          <div class="qs-bar-progress">
            <span id="p-bar-prog-text" class="muted-text" style="white-space:nowrap;">${progText}</span>
            <div class="qs-bar-progress-track"><span id="p-bar-prog-fill" class="qs-bar-progress-fill" style="width:${pct}%"></span></div>
            <span class="muted-text" style="white-space:nowrap;"><b id="p-bar-stat-ok" style="color:var(--ok);">对 ${progress.ok || 0}</b> · <b id="p-bar-stat-bad" style="color:var(--bad);">错 ${progress.bad || 0}</b></span>
          </div>
        `}
      </div>
      <div class="qs-bar-end">
        <button type="button" id="btn-quick-recite" class="qs-btn qs-btn--sm ${settings.reciteMode ? "qs-btn--soft" : "qs-btn--ghost"}" title="开启或关闭背题直出答案">${iconSvg("eye", 14)}<span>背题</span></button>
        <button type="button" id="btn-toggle-notes" class="qs-btn qs-btn--ghost qs-btn--sm desktop-only-btn${!notesCollapsed ? " is-active" : ""}" title="收起或展开左侧笔记栏">${iconSvg("sidebarLeft", 14)}<span>笔记</span></button>
        <button type="button" id="btn-toggle-aside" class="qs-btn qs-btn--ghost qs-btn--sm desktop-only-btn${!settings.asideCollapsed ? " is-active" : ""}" title="收起或展开右侧辅助栏">${iconSvg("sidebar", 14)}<span>辅助</span></button>
        <button type="button" id="btn-toggle-immersive" class="qs-btn qs-btn--ghost qs-btn--sm" title="全屏沉浸作答">${iconSvg("maximize", 14)}<span>沉浸</span></button>
      </div>
    </div>
  `;
};

export const syncPracticeBarProgress = (container, { current = 0, total = 0, ok = 0, bad = 0 }) => {
  const txt = container.querySelector("#p-bar-prog-text");
  const fill = container.querySelector("#p-bar-prog-fill");
  const okEl = container.querySelector("#p-bar-stat-ok");
  const badEl = container.querySelector("#p-bar-stat-bad");
  if (txt) txt.textContent = total ? `${current + 1} / ${total}` : "0 / 0";
  if (fill) fill.style.width = `${total ? Math.round(((current + 1) / total) * 100) : 0}%`;
  if (okEl) okEl.textContent = `对 ${ok}`;
  if (badEl) badEl.textContent = `错 ${bad}`;
};

export const bindPracticeBarEvents = (container, handlers) => {
  container.querySelector("#p-bank-select")?.addEventListener("change", (e) => handlers.onBankChange(e.target.value));
  container.querySelector("#p-type-filter")?.addEventListener("change", (e) => handlers.onTypeChange(e.target.value));
  container.querySelector("#p-chapter-filter")?.addEventListener("change", (e) => handlers.onChapterChange(e.target.value));
  container.querySelector("#btn-submit-exam")?.addEventListener("click", handlers.onSubmitExam);
  container.querySelector("#btn-quick-recite")?.addEventListener("click", handlers.onToggleRecite);
  container.querySelector("#btn-toggle-notes")?.addEventListener("click", handlers.onToggleNotes);
  container.querySelector("#btn-toggle-aside")?.addEventListener("click", handlers.onToggleAside);
  container.querySelector("#btn-toggle-immersive")?.addEventListener("click", handlers.onToggleImmersive);
};

export const calcPracticeBarProgress = (list, currentIndex, activeRecords) => ({
  current: currentIndex,
  total: list.length,
  ok: list.filter((it) => activeRecords[it.id]?.correct === true).length,
  bad: list.filter((it) => activeRecords[it.id]?.correct === false).length
});

export const computeModeBarKey = ({ bankId, mode, typeFilter, chapterFilter, dueReviewCount, bankState, settings, notesCollapsed, examSession, chapterProg }) => [
  bankId, mode, typeFilter, chapterFilter, dueReviewCount,
  (bankState.wrongIds || []).length, (bankState.favoriteIds || []).length,
  settings.reciteMode, notesCollapsed, settings.asideCollapsed, settings.immersive,
  Boolean(examSession), Boolean(examSession?.submitted), chapterProg
].join("|");
