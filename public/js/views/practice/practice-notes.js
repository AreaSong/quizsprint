import { LETTERS, saveBankPracticeState, showToast } from "../../api.js";
import { closeStaticModal, openConfirmDialog, openStaticModal } from "../../ui/dialog.js";
import { notifyPracticeAnswer, resetPracticeEggStreak } from "../../features/easter/easter-eggs.js";
import { buildNoteHistoryItemsHtml } from "./practice-templates.js";

export { resetPracticeEggStreak };

export const createNotesController = ({ container, bankId, bankState, resolveStoreByQid, getList, onJump }) => {
  let saveTimer = null;
  let pending = null;
  const getTarget = (qid) => (resolveStoreByQid ? resolveStoreByQid(qid) : { bid: bankId, st: bankState });
  const collectNotesMap = () => {
    const merged = {};
    for (const q of getList()) {
      const { st } = getTarget(q.id);
      if (st?.notes?.[q.id]) merged[q.id] = st.notes[q.id];
    }
    return merged;
  };

  const syncUi = (statusText) => {
    if (statusText) container.querySelectorAll(".js-note-status").forEach((el) => { el.textContent = statusText; });
    const curSt = getTarget(currentQid).st;
    const hasCur = Boolean(String((curSt.notes || {})[currentQid] || "").trim());
    container.querySelectorAll(".js-clear-cur-note").forEach((b) => { b.hidden = !hasCur; });
    container.querySelectorAll(".js-notes-tab-dot").forEach((d) => { d.hidden = !hasCur; });
    const { count, html } = buildNoteHistoryItemsHtml(getList(), collectNotesMap());
    container.querySelectorAll(".js-note-history-count").forEach((el) => { el.textContent = String(count); });
    container.querySelectorAll(".js-note-history-wrap").forEach((el) => { el.innerHTML = html; });
  };

  const removeNote = async (targetQid) => {
    if (!(await openConfirmDialog({ title: "删除笔记", message: "确定删除这条笔记吗？删除后无法恢复。", confirmText: "确认删除", danger: true }))) return;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (pending?.qid === targetQid) pending = null;
    const { bid, st } = getTarget(targetQid);
    st.notes = st.notes || {}; delete st.notes[targetQid]; saveBankPracticeState(bid, st);
    if (targetQid === currentQid) ["#aside-note-input", "#modal-note-input"].forEach((sel) => { const el = container.querySelector(sel); if (el) el.value = ""; });
    syncUi("已删除"); showToast("已删除笔记", "ok");
  };

  const flush = () => {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (!pending) return;
    const { qid, val } = pending;
    pending = null;
    const { bid, st } = getTarget(qid);
    st.notes = st.notes || {};
    st.notes[qid] = String(val || "").trim();
    saveBankPracticeState(bid, st);
    syncUi("已保存");
  };

  const append = (qid, text) => {
    flush();
    const clean = String(text || "").trim();
    if (!clean) return;
    const { bid, st } = getTarget(qid);
    st.notes = st.notes || {};
    const prev = String(st.notes[qid] || "").trim();
    const next = prev ? `${prev}\n\n${clean}` : clean;
    st.notes[qid] = next;
    saveBankPracticeState(bid, st);
    ["#aside-note-input", "#modal-note-input"].forEach((sel) => {
      const el = container.querySelector(sel);
      if (el) el.value = next;
    });
    syncUi("已保存");
    showToast("已写入本题笔记", "ok");
  };

  let currentQid = "";
  let currentOnOpenDesktop = null;

  const bindOnce = (el, handler) => {
    if (!el || el.dataset.noteBound === "1") return;
    el.dataset.noteBound = "1";
    handler(el);
  };

  const bind = (qid, onOpenDesktop) => {
    currentQid = qid;
    currentOnOpenDesktop = onOpenDesktop;
    const schedule = (val) => {
      pending = { qid: currentQid, val };
      container.querySelectorAll(".js-note-status").forEach((el) => { el.textContent = "保存中..."; });
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(flush, 600);
    };
    ["#aside-note-input", "#modal-note-input"].forEach((sel) => {
      bindOnce(container.querySelector(sel), (el) => {
        el.addEventListener("input", (e) => schedule(e.target.value));
        el.addEventListener("change", flush);
      });
    });
    const modal = container.querySelector("#notes-modal");
    container.querySelectorAll(".js-open-notes-modal").forEach((b) => bindOnce(b, (el) => el.addEventListener("click", () => openStaticModal(modal))));
    bindOnce(container.querySelector("#notes-modal-close"), (el) => el.addEventListener("click", () => { flush(); closeStaticModal(modal); }));
    bindOnce(container.querySelector("#btn-jump-note"), (el) => el.addEventListener("click", () => {
      if (window.innerWidth <= 960 || document.body.classList.contains("immersive-mode")) {
        if (modal) { openStaticModal(modal); container.querySelector("#modal-note-input")?.focus(); }
        return;
      }
      currentOnOpenDesktop?.();
    }));
    container.querySelectorAll(".js-clear-cur-note").forEach((b) => bindOnce(b, (el) => el.addEventListener("click", () => removeNote(currentQid))));
    container.querySelectorAll(".note-history-list").forEach((wrap) => {
      bindOnce(wrap, (el) => el.addEventListener("click", (e) => {
        const delBtn = e.target.closest("button[data-del-note]");
        if (delBtn) return removeNote(delBtn.dataset.delNote);
        const btn = e.target.closest("button[data-jump]");
        if (!btn) return;
        flush();
        closeStaticModal(modal);
        onJump?.(Number(btn.dataset.jump));
      }));
    });
  };

  const setQid = (qid) => {
    currentQid = qid;
    const curSt = getTarget(currentQid).st;
    const hasCur = Boolean(String((curSt.notes || {})[currentQid] || "").trim());
    container.querySelectorAll(".js-clear-cur-note").forEach((b) => { b.hidden = !hasCur; });
    container.querySelectorAll(".js-notes-tab-dot").forEach((d) => { d.hidden = !hasCur; });
  };

  return { flush, append, bind, setQid };
};

/** 简答/实操题作答草稿与翻看参考答案后的持续编辑持久化控制器 */
export const createEssayController = ({ container, bankId, bankState, resolveQStore, getActiveRecord, onSynced }) => {
  const draftMap = new Map();
  let saveTimer = null;
  let pending = null;

  const flush = () => {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (!pending) return;
    const { q, val } = pending;
    pending = null;
    const rec = getActiveRecord(q.id);
    if (!rec) { draftMap.set(q.id, val); return; }
    const nextSel = [String(val || "").trim() || "（已查看参考答案）"];
    rec.selected = nextSel;
    const { bid, st } = resolveQStore ? resolveQStore(q) : { bid: bankId, st: bankState };
    if (st.records?.[q.id] && st.records[q.id] !== rec) {
      st.records[q.id].selected = nextSel;
    }
    saveBankPracticeState(bid, st);
    onSynced?.(q);
  };

  const clearDraft = (qid) => {
    if (pending?.q?.id === qid) {
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      pending = null;
    }
    draftMap.delete(qid);
  };

  const bind = (q, showAnswerNow, examSession) => {
    const el = container.querySelector("#essay-input");
    if (!el || el.dataset.essayBound === "1" || examSession?.submitted) return;
    el.dataset.essayBound = "1";
    el.addEventListener("input", () => {
      if (!showAnswerNow || examSession) { draftMap.set(q.id, el.value); return; }
      pending = { q, val: el.value };
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(flush, 500);
    });
    el.addEventListener("change", () => { if (showAnswerNow && !examSession) flush(); });
    el.addEventListener("blur", () => { if (showAnswerNow && !examSession) flush(); });
  };

  return { getDraft: (qid) => draftMap.get(qid) || "", clearDraft, flush, bind };
};

const scrollingAncestor = (el) => {
  let node = el?.parentElement || null;
  while (node && node !== document.body) {
    const oy = getComputedStyle(node).overflowY;
    if ((oy === "auto" || oy === "scroll") && node.scrollHeight > node.clientHeight + 2) return node;
    node = node.parentElement;
  }
  return null;
};

export const syncQuestionHead = (headEl, key, html) => {
  if (!headEl || headEl.dataset.head === key) return;
  headEl.dataset.head = key;
  headEl.innerHTML = html;
};

export const captureQuestionScroll = (container) => {
  const body = container.querySelector("#p-q-body");
  const page = scrollingAncestor(body || container);
  return { bodyTop: body ? body.scrollTop : 0, page, pageTop: page ? page.scrollTop : 0 };
};

const revealInScroller = (scroller, anchor) => {
  if (!scroller || !anchor) return;
  const scRect = scroller.getBoundingClientRect();
  const aRect = anchor.getBoundingClientRect();
  if (aRect.top >= scRect.top + 8 && aRect.bottom <= scRect.bottom - 8) return;
  const delta = aRect.top < scRect.top ? aRect.top - scRect.top - 8 : aRect.bottom - scRect.bottom + 8;
  scroller.scrollTop += delta;
};

export const restoreQuestionScroll = (container, snap, { changed, justAnswered }) => {
  const body = container.querySelector("#p-q-body");
  if (!body || !snap) return;
  if (changed || justAnswered) {
    const active = document.activeElement;
    if (active instanceof HTMLElement && body.contains(active)) active.blur();
  }
  const page = snap.page && snap.page.isConnected ? snap.page : scrollingAncestor(body);
  const apply = () => {
    if (changed) {
      body.scrollTop = 0;
      const head = container.querySelector("#p-q-head");
      if (page && head) {
        const delta = head.getBoundingClientRect().top - page.getBoundingClientRect().top;
        if (Math.abs(delta) > 2) page.scrollTop += delta;
      }
      return;
    }
    body.scrollTop = snap.bodyTop;
    if (page) page.scrollTop = snap.pageTop;
    if (!justAnswered) return;
    const anchor = body.querySelector(".answer-box") || body.querySelector(".option-item.correct, .option-item.wrong");
    const scroller = body.scrollHeight > body.clientHeight + 2 ? body : page;
    revealInScroller(scroller, anchor);
  };
  apply();
  requestAnimationFrame(() => { apply(); requestAnimationFrame(apply); });
};

const SWIPE_IGNORE_SELECTOR = [
  "input", "textarea", "select", "pre", "table", ".table-wrap",
  "img", ".q-img", ".md-img-wrap", ".answer-img-wrap",
  ".md-math", ".md-code-block", ".embedded-lab-slot", ".lab-svg-wrap",
  ".se-lab-stage", ".lab-studio-shell", ".pert-float-editor", ".pert-grid-box",
  "svg", "canvas", ".order-item", ".match-chip", ".match-slot", ".match-board",
  "[draggable=\"true\"]"
].join(", ");

const hasHorizontalScrollAncestor = (target, rootEl) => {
  let node = target?.parentElement ? target : null;
  const getStyle = typeof getComputedStyle === "function" ? getComputedStyle : null;
  while (node && node !== rootEl) {
    if ((node.scrollWidth || 0) > (node.clientWidth || 0) + 2) {
      const ox = getStyle ? getStyle(node).overflowX : node.style?.overflowX;
      if (!ox || ox === "auto" || ox === "scroll") return true;
    }
    node = node.parentElement;
  }
  return false;
};

const isViewportZoomed = () => Number(typeof window !== "undefined" ? window.visualViewport?.scale || 1 : 1) > 1.05;

export const bindSwipeNav = (el, onPrev, onNext, signal) => {
  if (!el) return;
  let tx = 0; let ty = 0; let active = false; let axis = ""; let clearTimer = null;
  const reset = (animate = true) => {
    if (clearTimer) { clearTimeout(clearTimer); clearTimer = null; }
    el.style.transition = animate ? "transform 0.18s ease" : "";
    el.style.transform = "";
    active = false; axis = "";
    if (animate) clearTimer = setTimeout(() => { if (!active) el.style.transition = ""; clearTimer = null; }, 200);
  };
  const opts = signal ? { passive: true, signal } : { passive: true };
  el.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1 || isViewportZoomed()) return reset(false);
    const target = e.target;
    if (target?.closest?.(SWIPE_IGNORE_SELECTOR) || hasHorizontalScrollAncestor(target, el)) return reset(false);
    if (clearTimer) { clearTimeout(clearTimer); clearTimer = null; }
    tx = e.touches[0].clientX; ty = e.touches[0].clientY; active = true; axis = "";
    el.style.transition = "none";
  }, opts);
  el.addEventListener("touchmove", (e) => {
    if (!active) return;
    if (e.touches.length !== 1 || isViewportZoomed()) return reset(false);
    const dx = e.touches[0].clientX - tx; const dy = e.touches[0].clientY - ty;
    if (!axis) {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { axis = "y"; return reset(false); }
      if (Math.abs(dx) > 16 && Math.abs(dx) > Math.abs(dy) * 1.6) axis = "x";
    }
    if (axis === "x") el.style.transform = `translate3d(${Math.max(-36, Math.min(36, dx * 0.28))}px, 0, 0)`;
  }, opts);
  el.addEventListener("touchend", (e) => {
    if (!active) return;
    const lockedX = axis === "x";
    const touch = e.changedTouches?.[0];
    reset(lockedX);
    if (!lockedX || !touch || isViewportZoomed()) return;
    const dx = touch.clientX - tx; const dy = touch.clientY - ty;
    if (Math.abs(dx) >= 64 && Math.abs(dx) > Math.abs(dy) * 1.5) { if (dx < 0) onNext?.(); else onPrev?.(); }
  }, opts);
  el.addEventListener("touchcancel", () => reset(false), opts);
};

/** 绑定刷题页两栏之间的拖拽调整辅助栏宽度与双击恢复默认宽度 */
export const bindPaneResizers = ({ container, settings, onSave, signal }) => {
  const shell = container.querySelector(".practice-shell");
  const layout = container.querySelector(".practice-layout");
  if (!shell || !layout) return;

  const applyWidths = () => {
    shell.style.setProperty("--aside-w", `${Number(settings.asideWidth || 336)}px`);
  };
  applyWidths();

  container.querySelectorAll(".pane-resizer[data-resize]").forEach((handle) => {
    const side = handle.dataset.resize;
    handle.addEventListener("dblclick", () => {
      onSave?.(side, 336);
      applyWidths();
      showToast("已恢复默认辅助栏宽度");
    });

    handle.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const startW = Number(settings.asideWidth || 336);
      const totalW = layout.getBoundingClientRect().width;
      const maxAllow = Math.max(280, totalW - 420);
      const minW = 280;
      const maxW = Math.min(620, maxAllow);
      let latestW = startW;

      handle.classList.add("dragging");
      document.body.classList.add("is-resizing");

      const onMove = (ev) => {
        const delta = startX - ev.clientX;
        latestW = Math.round(Math.min(maxW, Math.max(minW, startW + delta)));
        shell.style.setProperty("--aside-w", `${latestW}px`);
      };
      const onAbort = () => { handle.classList.remove("dragging"); document.body.classList.remove("is-resizing"); };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        signal?.removeEventListener("abort", onAbort);
        handle.classList.remove("dragging");
        document.body.classList.remove("is-resizing");
        onSave?.(side, latestW);
      };
      window.addEventListener("mousemove", onMove, { signal });
      window.addEventListener("mouseup", onUp, { signal });
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  });
};

/** 同步翻开或遮回背题遮罩，并与选择题选项高亮联动防剧透 */
export const toggleReciteMaskReveal = (container, forceReveal) => {
  const masks = [...(container?.querySelectorAll?.(".recite-blur-mask") || [])];
  if (!masks.length) return false;
  const needReveal = masks.some((m) => !m.classList.contains("is-revealed"));
  const next = typeof forceReveal === "boolean" ? forceReveal : needReveal;
  if (forceReveal === true && !needReveal) return false;
  masks.forEach((m) => m.classList.toggle("is-revealed", next));
  container.querySelector?.(".options-list")?.classList.toggle("is-mask-hidden", !next);
  return true;
};

/** 创建刷题页键盘快捷键处理器（在输入框或弹窗内自动让位） */
export const createPracticeKeydown = ({ container, getContext, onPrev, onNext, onCleanup, onShortcut }) => (e) => {
  if (!document.body.contains(container) || (location.hash.startsWith("#") && !location.hash.startsWith("#practice"))) {
    onCleanup?.();
    return;
  }
  if (document.querySelector(".modal-backdrop:not([hidden]):not(.modal-closing)") || e.isComposing) return;
  const tag = e.target?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable) {
    if (e.key === "Enter" && (e.target.id === "fill-input" || e.target.classList?.contains("js-fill-seg"))) {
      e.preventDefault(); container.querySelector("#btn-confirm-fill")?.click();
    } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && e.target.id === "essay-input") {
      e.preventDefault(); container.querySelector("#btn-confirm-essay")?.click();
    }
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "ArrowLeft") { e.preventDefault(); onPrev(); return; }
  if (e.key === "ArrowRight") { e.preventDefault(); onNext(); return; }
  const { opts, showAnswerNow, isSubj, isMulti, reciteMask } = getContext();
  if (e.key === " ") {
    if (reciteMask && showAnswerNow && toggleReciteMaskReveal(container, true)) { e.preventDefault(); return; }
    if (!showAnswerNow && isSubj) { e.preventDefault(); container.querySelector("#btn-confirm-essay")?.click(); return; }
  }
  if (e.key === "Enter") {
    if (!showAnswerNow && isMulti) { e.preventDefault(); container.querySelector("#btn-confirm-multi")?.click(); }
    else if (showAnswerNow) { e.preventDefault(); onNext(); }
    return;
  }
  if (showAnswerNow && isSubj) {
    if (e.key === "1") { e.preventDefault(); container.querySelector("#btn-eval-master")?.click(); return; }
    if (e.key === "2") { e.preventDefault(); container.querySelector("#btn-eval-fuzzy")?.click(); return; }
    if (e.key === "3") { e.preventDefault(); container.querySelector("#btn-eval-bad")?.click(); return; }
  }
  if (!showAnswerNow && opts.length) {
    // 客观题未作答时优先响应当前有效选项字母/数字，避免 6~9 选项题按 F/I 误触发收藏或 AI
    const idx = LETTERS.indexOf(e.key.toUpperCase());
    const numIdx = /^[1-9]$/.test(e.key) ? Number(e.key) - 1 : -1;
    const target = idx >= 0 && idx < opts.length ? idx : (numIdx >= 0 && numIdx < opts.length ? numIdx : -1);
    if (target >= 0) { e.preventDefault(); container.querySelectorAll(".option-item")[target]?.click(); return; }
  }
  const lower = e.key.toLowerCase();
  if (lower === "f" && onShortcut?.("fav")) { e.preventDefault(); return; }
  if (lower === "m" && onShortcut?.("master")) { e.preventDefault(); return; }
  if (lower === "r" && onShortcut?.("recite")) { e.preventDefault(); return; }
  if (lower === "i" && onShortcut?.("ai")) { e.preventDefault(); return; }
};

const SRS_INTERVAL_DAYS = [0.5, 1, 2, 4, 7, 15, 30];

/** 批量按艾宾浩斯间隔重复规则更新一组题目（单次集合构造，消除模考交卷 O(N×M) 拷贝） */
export const applySrsReviewBatch = (st, qids = [], grade = "again") => {
  if (!Array.isArray(qids) || !qids.length) return;
  st.srs = st.srs || {};
  const fuzzySet = new Set(st.fuzzyIds || []);
  const wrongSet = new Set(st.wrongIds || []);
  const masterSet = new Set(st.masteredIds || []);
  const now = Date.now();
  for (const qid of qids) {
    const curLevel = Number(st.srs[qid]?.level || 0);
    if (grade === "master") {
      masterSet.add(qid); wrongSet.delete(qid); fuzzySet.delete(qid); delete st.srs[qid];
    } else if (grade === "fuzzy") {
      fuzzySet.add(qid);
      st.srs[qid] = { level: Math.max(0, curLevel - 1), dueAt: now + 12 * 3600 * 1000, status: "fuzzy" };
    } else if (grade === "again") {
      wrongSet.add(qid); fuzzySet.delete(qid);
      st.srs[qid] = { level: 0, dueAt: now, status: "again" };
    } else {
      const nextLv = Math.min(SRS_INTERVAL_DAYS.length - 1, curLevel + 1);
      fuzzySet.delete(qid);
      st.srs[qid] = { level: nextLv, dueAt: now + SRS_INTERVAL_DAYS[nextLv] * 86400 * 1000, status: "good" };
    }
  }
  st.fuzzyIds = [...fuzzySet];
  st.wrongIds = [...wrongSet];
  st.masteredIds = [...masterSet];
};

/** 按艾宾浩斯间隔重复规则更新题目下次复习时间与模糊标记 */
export const applySrsReview = (st, qid, grade = "good") => applySrsReviewBatch(st, [qid], grade);

/** 统计当前题库到期需复习的题目（含模糊标记与 SRS 到期题） */
export const getDueReviewQuestions = (allQuestions, st) => {
  const now = Date.now();
  const fuzzySet = new Set(st?.fuzzyIds || []);
  const masterSet = new Set(st?.masteredIds || []);
  const srs = st?.srs || {};
  return (allQuestions || []).filter((q) => {
    if (masterSet.has(q.id)) return false;
    if (fuzzySet.has(q.id)) return true;
    const item = srs[q.id];
    return Boolean(item && Number(item.dueAt || 0) <= now);
  });
};

/** 更新指定题库状态的答题记录与错题连续巩固计数，并返回是否刚被移出错题本 */
export const applyPracticeAnswerToState = (st, qid, selectedArr, correct, needStreak) => {
  st.records = st.records || {};
  st.records[qid] = { selected: selectedArr, correct };
  st.wrongStreaks = st.wrongStreaks || {};
  const wrongSet = new Set(st.wrongIds || []);
  const prevWrongCount = wrongSet.size;
  let clearedMsg = "";
  if (correct && wrongSet.has(qid)) {
    const nextStreak = Number(st.wrongStreaks[qid] || 0) + 1;
    if (nextStreak >= needStreak) {
      wrongSet.delete(qid);
      delete st.wrongStreaks[qid];
      if (needStreak > 1) clearedMsg = `已连续答对 ${needStreak} 次，移出错题本！`;
    } else {
      st.wrongStreaks[qid] = nextStreak;
      clearedMsg = `错题巩固进度：${nextStreak}/${needStreak}`;
    }
  } else if (!correct) {
    wrongSet.add(qid);
    st.wrongStreaks[qid] = 0;
  }
  st.wrongIds = [...wrongSet];
  applySrsReview(st, qid, correct ? "good" : "again");
  notifyPracticeAnswer({ correct, prevWrongCount, nextWrongCount: st.wrongIds.length });
  return clearedMsg;
};
