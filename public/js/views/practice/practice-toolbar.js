import { buildBankOptionsHtml, escapeHtml, getJoinedBankIds, showToast, TYPE_LABELS } from "../../api.js";
import { renderSwitchHtml } from "../../ui/controls.js";
import { closeStaticModal } from "../../ui/dialog.js";
import { bindFloatingDismiss } from "../../ui/floating.js";
import { iconSvg } from "../../ui/icons.js";
import { renderActionMenuHtml } from "../../ui/menu.js";
import { renderEmptyStateHtml } from "../../ui/primitives.js";
import { animateOutAndHide, showAnimated, triggerOneShotAnimation } from "../../ui/motion.js";
import { notifyPopoverOpen } from "../../ui/surfaces.js";

const PRACTICE_MODES = [
  { id: "order", label: "顺序练习", icon: "play" },
  { id: "chapter", label: "章节练习", icon: "layers" },
  { id: "random", label: "随机练习", icon: "shuffle" },
  { id: "type", label: "题型专项", icon: "sliders" },
  { id: "review", label: "待复习", icon: "rotate" },
  { id: "wrong", label: "错题本", icon: "alert" },
  { id: "favorite", label: "收藏夹", icon: "star" },
  { id: "tag", label: "标签专练", icon: "book" },
  { id: "exam", label: "模拟考试", icon: "clock" }
];

/** 渲染练习偏好设置公共表单项（复用于顶栏设置浮窗与答题卡折叠块，单源头避免双份维护） */
export const buildPracticeSettingsFieldsHtml = ({ settings, examSession, selectClass = "p-set-sel", selectStyle = "" }) => {
  const selAttr = selectStyle ? ` style="${escapeHtml(selectStyle)}"` : "";
  const selCls = selectClass ? ` ${escapeHtml(selectClass)}` : "";
  const curFontScale = Number(settings.practiceFontScale || 1);
  return `
    <div class="switch-row">
      <span>刷题字号（仅本题区）</span>
      <select class="js-sw-pfont${selCls}"${selAttr}>
        ${[[0.9, "紧凑 (90%)"], [1, "标准 (100%)"], [1.15, "偏大 (115%)"], [1.3, "大号 (130%)"], [1.45, "超大 (145%)"]].map(([v, lbl]) => `<option value="${v}" ${Math.abs(curFontScale - v) < 0.01 ? "selected" : ""}>${lbl}</option>`).join("")}
      </select>
    </div>
    ${renderSwitchHtml({ label: "背题模式（直出答案）", inputClass: "js-sw-recite", checked: Boolean(settings.reciteMode), variant: "row" })}
    ${renderSwitchHtml({ label: "背题遮罩自测（Space 翻卡）", inputClass: "js-sw-recite-mask", checked: Boolean(settings.reciteMask), variant: "row" })}
    ${renderSwitchHtml({ label: "显示答案解析", inputClass: "js-sw-analysis", checked: settings.showAnalysis !== false, variant: "row" })}
    ${renderSwitchHtml({ label: "答对自动下一题", inputClass: "js-sw-auto", checked: Boolean(settings.autoNext), variant: "row" })}
    ${renderSwitchHtml({ label: "选项乱序", inputClass: "js-sw-shuffle", checked: Boolean(settings.shuffleOptions), variant: "row" })}
    ${examSession ? "" : `
      <div class="switch-row">
        <span>选题策略</span>
        <select class="js-sw-strategy${selCls}"${selAttr}>
          <option value="default" ${settings.strategy === "default" ? "selected" : ""}>默认顺序</option>
          <option value="wrongFirst" ${settings.strategy === "wrongFirst" ? "selected" : ""}>错题优先</option>
          <option value="unansweredFirst" ${settings.strategy === "unansweredFirst" ? "selected" : ""}>未做题优先</option>
        </select>
      </div>
      <div class="switch-row">
        <span>错题移出条件</span>
        <select class="js-sw-streak${selCls}"${selAttr}>
          ${[1, 2, 3].map((n) => `<option value="${n}" ${Number(settings.wrongClearStreak || 1) === n ? "selected" : ""}>连续答对 ${n} 次</option>`).join("")}
        </select>
      </div>
    `}
  `;
};

const buildPracticeSettingsPopHtml = ({ settings, examSession }) => `
  <div id="p-settings-pop" class="p-settings-pop" role="dialog" aria-label="练习偏好设置" hidden>
    <div class="p-settings-head">
      <strong>练习偏好设置</strong>
    </div>
    <div class="p-settings-body">
      ${buildPracticeSettingsFieldsHtml({ settings, examSession })}
    </div>
  </div>
`;

const filterMyPracticeBanks = (banks = [], subjects = [], currentBankId = "") => {
  const enrolledSubIds = new Set((subjects || []).filter((s) => s.enrolled && !s.isFallback).map((s) => s.id));
  const joinedBankSet = new Set(getJoinedBankIds());
  return (banks || []).filter((b) => (
    b.id === currentBankId || joinedBankSet.has(b.id) || (b.subjectId && enrolledSubIds.has(b.subjectId))
  ));
};

export const buildPracticeModeBarHtml = ({
  bank, banks = [], subjects = [], mode, bankState, dueReviewCount = 0,
  typeFilter, chapterFilter, chapterStats, tagFilter = "", tagStats = [], examSession, examRes = null,
  settings, progress = {}, customTitle = "", returnTab = ""
}) => {
  const modeMeta = {
    review: dueReviewCount,
    wrong: (bankState.wrongIds || []).length,
    favorite: (bankState.favoriteIds || []).length,
    tag: Object.keys(bankState.questionTags || {}).length
  };
  const curMode = PRACTICE_MODES.find((m) => m.id === mode) || { id: mode, label: "专项练习", icon: "play" };
  const curCnt = modeMeta[mode];
  const triggerLabel = curCnt !== undefined ? `${curMode.label} (${curCnt})` : curMode.label;
  const toMenuItem = (m) => ({
    value: m.id,
    label: m.label,
    icon: m.icon,
    active: mode === m.id,
    meta: modeMeta[m.id] > 0 ? `${modeMeta[m.id]} 题` : ""
  });
  const modeItems = [
    { type: "group", label: "常规刷题" },
    ...PRACTICE_MODES.slice(0, 4).map(toMenuItem),
    { type: "sep" },
    { type: "group", label: "本库复习" },
    ...PRACTICE_MODES.slice(4, 8).map(toMenuItem),
    { type: "sep" },
    { type: "group", label: "自测模拟" },
    ...PRACTICE_MODES.slice(8).map(toMenuItem)
  ];
  const myBanks = filterMyPracticeBanks(banks, subjects, bank.id);
  const isCrossMix = mode === "crossMix" && Boolean(customTitle);
  const pct = progress.total ? Math.round(((progress.current + 1) / progress.total) * 100) : 0;
  const progText = progress.total ? `${progress.current + 1} / ${progress.total}` : "0 / 0";

  return `
    <div class="qs-bar practice-toolbar">
      <div class="qs-bar-start">
        ${isCrossMix ? `
          <button type="button" id="p-cross-back" class="qs-btn qs-btn--ghost qs-btn--sm" title="返回「${escapeHtml(customTitle)}」">← 返回</button>
          <span class="qs-bar-sep" aria-hidden="true"></span>
          <span class="toolbar-bank-name">${iconSvg(returnTab === "review" ? "rotate" : "layers", 15)}<span>${escapeHtml(customTitle)}</span></span>
        ` : (myBanks.length > 1 ? `
          <select id="p-bank-select" class="bank-select-inline" aria-label="切换我的在练题库"${myBanks.length >= 10 ? ' data-searchable="1"' : ""}>
            ${buildBankOptionsHtml(myBanks, bank.id, { showCount: true })}
          </select>
        ` : `<span class="toolbar-bank-name">${iconSvg("book", 15)}<span>${escapeHtml(bank.name)}</span></span>`)}
        <span class="p-bar-mode-wrap${settings.asideCollapsed ? "" : " is-aside-open"}">
          <span class="qs-bar-sep" aria-hidden="true"></span>
          ${renderActionMenuHtml({
            menuId: "practice-mode",
            label: triggerLabel,
            icon: curMode.icon,
            variant: "ghost",
            size: "sm",
            align: "left",
            items: modeItems
          })}
        </span>
        ${(() => {
          const sub = buildSubFilterSelectHtml({ mode, typeFilter, chapterFilter, chapterStats, tagFilter, tagStats, inHead: false });
          return sub ? `<span class="p-bar-sub-filter">${sub}</span>` : "";
        })()}
      </div>
      <div class="qs-bar-mid">
        ${examSession && examSession.submitted && examRes ? `
          <span class="qs-tag ${examRes.score >= examSession.passScore ? "qs-tag--ok" : "qs-tag--bad"}" title="答对 ${examRes.correctCount} / ${examRes.totalCount} 题 · 及格线 ${examSession.passScore} 分">成绩 ${examRes.score}/${examSession.totalScore} 分 · ${examRes.score >= examSession.passScore ? "及格" : "未及格"}</span>
          <button type="button" id="p-bar-prog-text" class="p-bar-prog-btn" title="点击打开答题卡">${progText}</button>
          <button type="button" id="btn-exam-only-wrong" class="qs-btn qs-btn--sm ${examSession.onlyWrong ? "qs-btn--soft" : "qs-btn--ghost"}">${examSession.onlyWrong ? "查看全部" : "只看错题"}</button>
          <button type="button" id="btn-exam-retake" class="qs-btn qs-btn--primary qs-btn--sm">再考一次</button>
        ` : examSession ? `
          <span class="qs-tag qs-tag--warn">剩余 <span id="exam-clock">${String(Math.floor(examSession.remainSec / 60)).padStart(2, "0")}:${String(examSession.remainSec % 60).padStart(2, "0")}</span></span>
          <button type="button" id="p-bar-prog-text" class="p-bar-prog-btn" title="点击打开答题卡">${progText}</button>
          <button type="button" id="btn-submit-exam" class="qs-btn qs-btn--primary qs-btn--sm">交卷评分</button>
        ` : `
          <div class="qs-bar-progress">
            <button type="button" id="p-bar-prog-text" class="p-bar-prog-btn" title="点击打开答题卡">${progText}</button>
            <div class="qs-bar-progress-track"><span id="p-bar-prog-fill" class="qs-bar-progress-fill" style="width:${pct}%"></span></div>
          </div>
        `}
      </div>
      <div class="qs-bar-end">
        ${examSession ? "" : `
          ${settings.reciteMode ? `<button type="button" id="btn-quick-mask" class="qs-btn qs-btn--sm ${settings.reciteMask ? "qs-btn--soft" : "qs-btn--ghost"}" title="背题遮罩自测（按 Space 翻卡）" aria-label="背题遮罩自测">${iconSvg("sliders", 14)}<span>遮罩</span></button>` : ""}
          <button type="button" id="btn-quick-recite" class="qs-btn qs-btn--sm ${settings.reciteMode ? "qs-btn--soft" : "qs-btn--ghost"}" title="开启或关闭背题直出答案 (R)" aria-label="背题模式">${iconSvg("eye", 14)}<span>背题</span></button>
          <span class="qs-bar-sep desktop-only-btn" aria-hidden="true"></span>
        `}
        <button type="button" id="btn-toggle-aside" class="qs-btn qs-btn--ghost qs-btn--icon qs-btn--sm desktop-only-btn" title="${settings.asideCollapsed ? "展开右侧辅助栏" : "收起右侧辅助栏"}" aria-label="${settings.asideCollapsed ? "展开右侧辅助栏" : "收起右侧辅助栏"}">${iconSvg("sidebar", 15)}</button>
        <button type="button" id="btn-toggle-immersive" class="qs-btn qs-btn--ghost qs-btn--icon qs-btn--sm" title="全屏沉浸作答" aria-label="全屏沉浸作答">${iconSvg("maximize", 15)}</button>
        <div class="p-settings-wrap">
          <button type="button" id="btn-p-settings" class="qs-btn qs-btn--ghost qs-btn--icon qs-btn--sm" aria-haspopup="dialog" aria-expanded="false" title="练习偏好设置" aria-label="练习偏好设置">${iconSvg("settings", 15)}</button>
          ${buildPracticeSettingsPopHtml({ settings, examSession })}
        </div>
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

export const setPracticeSettingsPopOpen = (container, open) => {
  const pop = container.querySelector("#p-settings-pop");
  const btn = container.querySelector("#btn-p-settings");
  if (pop) {
    if (open) showAnimated(pop);
    else animateOutAndHide(pop, { timeoutMs: 120 });
  }
  if (btn) { btn.setAttribute("aria-expanded", open ? "true" : "false"); btn.classList.toggle("is-active", Boolean(open)); }
};

export const closePracticeSettingsPop = (container) => setPracticeSettingsPopOpen(container, false);

export const syncImmersiveBarSlot = ({ container, bankName, currentIndex, total, settings, lastKey, buildHtml }) => {
  const immEl = container.querySelector("#p-immbar-slot");
  if (!immEl) return "";
  const isFs = isBrowserFullscreen();
  const nextKey = settings.immersive ? [bankName, Boolean(settings.reciteMode), Boolean(settings.reciteMask), total === 0, isFs].join("|") : "";
  if (nextKey !== lastKey) {
    immEl.innerHTML = settings.immersive ? buildHtml(bankName, currentIndex, total, settings, isFs) : "";
    return nextKey;
  }
  if (settings.immersive) {
    const txt = container.querySelector("#imm-prog-text");
    const fill = container.querySelector("#imm-progress-fill");
    if (txt) txt.textContent = total ? `${currentIndex + 1} / ${total}` : "0 / 0";
    if (fill) fill.style.width = `${total ? Math.round(((currentIndex + 1) / total) * 100) : 0}%`;
  }
  return lastKey;
};

export const isBrowserFullscreen = () => typeof document !== "undefined" && Boolean(document.fullscreenElement || document.webkitFullscreenElement);

export const exitBrowserFullscreen = () => {
  if (!isBrowserFullscreen()) return;
  const fn = document.exitFullscreen || document.webkitExitFullscreen;
  try { Promise.resolve(fn?.call(document)).catch(() => {}); } catch {}
};

export const toggleBrowserFullscreen = async () => {
  if (typeof document === "undefined") return;
  if (isBrowserFullscreen()) return exitBrowserFullscreen();
  const root = document.documentElement;
  const req = root?.requestFullscreen || root?.webkitRequestFullscreen;
  if (typeof req !== "function") return showToast("当前浏览器不支持网页全屏，请使用系统快捷键", "bad");
  try { await req.call(root); }
  catch { showToast("未能进入全屏，请检查浏览器权限或使用 F11", "bad"); }
};

export const syncImmFullscreenBtn = (container) => {
  const btn = container?.querySelector?.("#btn-imm-fullscreen");
  if (!btn) return;
  const on = isBrowserFullscreen();
  const label = on ? "退出全屏 (Esc)" : "浏览器全屏";
  btn.classList.toggle("qs-btn--soft", on);
  btn.classList.toggle("qs-btn--ghost", !on);
  btn.innerHTML = iconSvg(on ? "minimize" : "maximize", 14);
  btn.setAttribute("aria-label", label);
  if (btn.dataset) btn.dataset.qsTip = label;
  btn.removeAttribute?.("title");
};

export const bindImmersiveEscape = ({ container, signal, getImmersive, onExit, onFlushNotes, onCloseAi }) => {
  let wasFs = isBrowserFullscreen();
  let lastFsExitAt = 0;
  const onFsChange = () => {
    const nowFs = isBrowserFullscreen();
    if (wasFs && !nowFs) lastFsExitAt = Date.now();
    wasFs = nowFs;
    syncImmFullscreenBtn(container);
  };
  document.addEventListener("fullscreenchange", onFsChange, { signal });
  document.addEventListener("webkitfullscreenchange", onFsChange, { signal });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (isBrowserFullscreen() || Date.now() - lastFsExitAt < 250) return;
    const appMenu = document.getElementById("appearance-menu");
    if (appMenu && !appMenu.hidden && !appMenu.classList?.contains?.("is-leaving")) return;
    const notesM = container.querySelector("#notes-modal");
    const sheetM = container.querySelector("#sheet-modal");
    const aiM = container.querySelector("#ai-chat-modal");
    const isModalOpen = (el) => Boolean(el && !el.hidden && !el.classList?.contains?.("modal-closing"));
    const topModal = typeof document.querySelectorAll === "function"
      ? [...document.querySelectorAll(".modal-backdrop")].filter(isModalOpen).at(-1) || null
      : [notesM, sheetM, aiM].find(isModalOpen) || null;
    if (topModal) {
      if (topModal === notesM) { e.preventDefault?.(); e.stopImmediatePropagation?.(); onFlushNotes?.(); closeStaticModal(notesM); return; }
      if (topModal === sheetM) { e.preventDefault?.(); e.stopImmediatePropagation?.(); closeStaticModal(sheetM); return; }
      if (topModal === aiM) { e.preventDefault?.(); e.stopImmediatePropagation?.(); onCloseAi?.(); return; }
      // WHY: 顶层叠有确认弹窗或图片灯箱时交由 dialog.js 栈顶 Esc 处理器关闭，禁止穿透误关底层弹窗或退出沉浸模式
      return;
    }
    if (!getImmersive()) return;
    if (document.querySelector?.(".modal-backdrop:not([hidden]):not(.modal-closing)")) return;
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") { document.activeElement.blur(); return; }
    e.preventDefault();
    onExit?.();
  }, { signal, capture: true });
};

export const bindPracticeSettingsDismiss = (container, signal) => {
  const getPop = () => container.querySelector("#p-settings-pop");
  bindFloatingDismiss({
    isOpen: () => Boolean(getPop() && !getPop().hidden && !getPop().classList?.contains?.("is-leaving")),
    getPopover: getPop,
    isInside: (t) => Boolean(t instanceof Element && (t.closest(".p-settings-wrap") || t.closest(".qs-select-menu"))),
    onClose: () => closePracticeSettingsPop(container),
    scroll: false,
    resize: false,
    signal
  });
};

export const bindPracticeBarEvents = (container, handlers, { keepSettingsOpen = false } = {}) => {
  container.querySelector("#p-cross-back")?.addEventListener("click", () => handlers.onCrossBack?.());
  container.querySelector("#p-bank-select")?.addEventListener("change", (e) => handlers.onBankChange(e.target.value));
  container.querySelector("#p-type-filter")?.addEventListener("change", (e) => handlers.onTypeChange(e.target.value));
  container.querySelector("#p-chapter-filter")?.addEventListener("change", (e) => handlers.onChapterChange(e.target.value));
  container.querySelector("#p-tag-filter")?.addEventListener("change", (e) => handlers.onTagChange?.(e.target.value));
  container.querySelector("#btn-submit-exam")?.addEventListener("click", handlers.onSubmitExam);
  container.querySelector("#btn-quick-recite")?.addEventListener("click", handlers.onToggleRecite);
  container.querySelector("#btn-quick-mask")?.addEventListener("click", handlers.onToggleMask);
  container.querySelector("#btn-toggle-aside")?.addEventListener("click", handlers.onToggleAside);
  container.querySelector("#btn-toggle-immersive")?.addEventListener("click", handlers.onToggleImmersive);
  const pop = container.querySelector("#p-settings-pop");
  const setBtn = container.querySelector("#btn-p-settings");
  if (pop && setBtn) {
    setBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = pop.hidden || pop.classList.contains("is-leaving");
      if (willOpen) notifyPopoverOpen(pop, setBtn);
      setPracticeSettingsPopOpen(container, willOpen);
    });
    handlers.onBindSettingsScope?.(pop);
    if (keepSettingsOpen) setPracticeSettingsPopOpen(container, true);
  }
};

const EMPTY_MODE_COPY = {
  review: ["check", "今天没有待复习的题目", "做错或标记模糊的题目会按艾宾浩斯遗忘曲线提醒你回炉复习。"],
  wrong: ["check", "本题库暂时没有错题", "答错的题目会自动收录到这里，方便考前集中消灭。"],
  favorite: ["star", "还没有收藏本题库的题目", "刷题时按 F 或点右上角「收藏」，重点难点随时回看。"],
  tag: ["book", "还没有给题目打标签", "刷题时点击右上角「标签」，可自定义必考、易错等分类。"],
  random: ["check", "未斩题目已全部刷完", "本题库其余题目均已斩题，可切回顺序练习或重置已斩题。"]
};

const SHEET_MODE_ITEMS = [
  ["order", "顺序"], ["chapter", "章节"], ["random", "随机"],
  ["type", "题型"], ["review", "待复习"], ["wrong", "错题"],
  ["favorite", "收藏"], ["tag", "标签"], ["exam", "模拟考"]
];

export const buildSubFilterSelectHtml = ({ mode, typeFilter = "", typeCounts = null, chapterFilter = "", chapterStats = [], tagFilter = "", tagStats = [], inHead = false } = {}) => {
  if (mode === "type") {
    const entries = Object.entries(TYPE_LABELS).filter(([k]) => !typeCounts || (typeCounts[k] || 0) > 0);
    return `<select ${inHead ? 'class="q-head-sub-select js-qhead-type-filter"' : 'id="p-type-filter" class="toolbar-sub-select"'} aria-label="按题型筛选">
      <option value="">全部题型</option>
      ${entries.map(([k, v]) => `<option value="${k}" ${typeFilter === k ? "selected" : ""}>${v}${typeCounts ? ` (${typeCounts[k]})` : ""}</option>`).join("")}
    </select>`;
  }
  if (mode === "chapter") {
    return `<select ${inHead ? 'class="q-head-sub-select js-qhead-chapter-filter"' : 'id="p-chapter-filter" class="toolbar-sub-select"'} aria-label="按章节筛选">
      <option value="">全部章节 (${chapterStats.reduce((s, c) => s + c.total, 0)} 题)</option>
      ${chapterStats.map((c) => `<option value="${escapeHtml(c.name)}" ${chapterFilter === c.name ? "selected" : ""}>${escapeHtml(c.name)} (${c.done}/${c.total})</option>`).join("")}
    </select>`;
  }
  if ((mode === "tag" || mode === "favorite") && tagStats.length > 0) {
    return `<select ${inHead ? 'class="q-head-sub-select js-qhead-tag-filter"' : 'id="p-tag-filter" class="toolbar-sub-select"'} aria-label="按标签筛选">
      <option value="">${mode === "tag" ? "全部已标题目" : "全部收藏"}</option>
      ${tagStats.map((t) => `<option value="${escapeHtml(t.tag)}" ${tagFilter === t.tag ? "selected" : ""}>#${escapeHtml(t.tag)} (${t.count})</option>`).join("")}
    </select>`;
  }
  return "";
};

export const buildPracticeModeGridHtml = ({ mode, bankState, dueReviewCount = 0 } = {}) => {
  const counts = {
    review: dueReviewCount,
    wrong: (bankState?.wrongIds || []).length,
    favorite: (bankState?.favoriteIds || []).length,
    tag: Object.keys(bankState?.questionTags || {}).length
  };
  return `
    <div class="sheet-mode-box">
      <div class="sheet-mode-lbl">练习模式</div>
      <div class="sheet-mode-grid">
        ${SHEET_MODE_ITEMS.map(([id, label]) => {
          const cnt = counts[id];
          return `<button type="button" class="sheet-mode-btn${mode === id ? " is-active" : ""}" data-sheet-mode="${id}"><span>${label}</span>${cnt > 0 ? `<small>${cnt}</small>` : ""}</button>`;
        }).join("")}
      </div>
    </div>
  `;
};

export const buildPracticeEmptyHtml = (mode) => {
  const [icon, title, desc] = EMPTY_MODE_COPY[mode] || ["search", "当前筛选条件下暂无题目", "可切换其他章节、题型，或一键切回顺序练习查看全部题目。"];
  return renderEmptyStateHtml({
    icon,
    title,
    desc,
    actionHtml: '<button type="button" id="p-empty-reset-mode" class="qs-btn qs-btn--primary qs-btn--sm">切回顺序练习</button>'
  });
};

export const calcPracticeBarProgress = (list, currentIndex, activeRecords) => {
  const recMap = activeRecords && typeof activeRecords === "object" ? activeRecords : {};
  let ok = 0;
  let bad = 0;
  for (let i = 0; i < list.length; i += 1) {
    const c = recMap[list[i].id]?.correct;
    if (c === true) ok += 1;
    else if (c === false) bad += 1;
  }
  return { current: currentIndex, total: list.length, ok, bad };
};

export const computeModeBarKey = ({ bankId, mode, typeFilter, chapterFilter, tagFilter = "", dueReviewCount, bankState, settings, examSession, chapterProg }) => [
  bankId, mode, typeFilter, chapterFilter, tagFilter, dueReviewCount,
  (bankState.wrongIds || []).length, (bankState.favoriteIds || []).length, (bankState.masteredIds || []).length, Object.keys(bankState.questionTags || {}).length,
  settings.reciteMode, settings.reciteMask, settings.showAnalysis !== false, settings.shuffleOptions, settings.strategy, settings.wrongClearStreak,
  settings.asideCollapsed, settings.immersive,
  Boolean(examSession), Boolean(examSession?.submitted), Boolean(examSession?.onlyWrong), chapterProg
].join("|");

const Q_ENTER_CLASSES = ["is-q-enter-next", "is-q-enter-prev", "is-q-enter-fade"];

/** 触发刷题切题方向微动效（连按自动打断旧动画，绝不排队阻塞） */
export const animatePracticeQuestionEnter = (el, dir = 0) => {
  const cls = dir > 0 ? "is-q-enter-next" : (dir < 0 ? "is-q-enter-prev" : "is-q-enter-fade");
  triggerOneShotAnimation(el, cls, { timeoutMs: 150, clearClasses: Q_ENTER_CLASSES });
};

/** 触发收藏/斩题按钮图标弹簧轻弹反馈与辅助栏切换淡入 */
export const popPracticeActionIcon = (container, selector) => {
  requestAnimationFrame(() => {
    const btn = container?.querySelector?.(selector);
    const target = btn?.querySelector?.("svg") || btn;
    if (target) triggerOneShotAnimation(target, "is-spring-pop", { timeoutMs: 260 });
  });
};

export const animateAsideTabPanel = (bodyEl) => {
  triggerOneShotAnimation(bodyEl, "qs-subpanel-in", { timeoutMs: 160 });
};
