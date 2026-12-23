import { escapeHtml, saveBankPracticeState, showToast } from "../../api.js";
import { closeStaticModal, openConfirmDialog, openStaticModal } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";

export const NOTE_SEP = "\n\n---\n\n";

/** 将单题笔记字符串解析为多条独立笔记数组（100% 向后兼容旧单条字符串笔记） */
export const parseQuestionNotes = (raw) => String(raw || "")
  .split(/\r?\n{2,}---\r?\n{2,}/)
  .map((s) => s.trim())
  .filter(Boolean);

/** 将多条笔记序列化回兼容云同步与后台统计的单字符串格式 */
export const serializeQuestionNotes = (items) => (items || [])
  .map((s) => String(s || "").trim().replace(/\r?\n{2,}---\r?\n{2,}/g, "\n---\n"))
  .filter(Boolean)
  .join(NOTE_SEP);

export const buildCurrentQuestionNotesHtml = (items = [], editingIdx = -1) => {
  if (!items.length) {
    return '<p class="muted-text note-q-empty">本题暂无笔记，在上方写下第一条吧</p>';
  }
  return items.map((text, idx) => {
    const preview = text.replace(/\r?\n{2,}/g, "\n");
    return `
    <div class="note-entry-card${idx === editingIdx ? " is-editing" : ""}">
      <button type="button" class="note-entry-body js-edit-note-idx" data-edit-note-idx="${idx}" title="点击载入上方编辑修改">
        <span class="note-entry-num">#${idx + 1}</span>
        <span class="note-entry-text">${escapeHtml(preview)}</span>
      </button>
      <button type="button" class="note-entry-del js-del-note-idx" data-del-note-idx="${idx}" title="删除此条笔记" aria-label="删除第 ${idx + 1} 条笔记">×</button>
    </div>`;
  }).join("");
};

export const buildNoteHistoryItemsHtml = (list, notesMap = {}, currentQid = "") => {
  const notedEntries = list
    .map((item, idx) => ({ item, idx, entries: parseQuestionNotes(notesMap[item.id]) }))
    .filter((entry) => entry.entries.length > 0);
  return {
    count: notedEntries.length,
    html: notedEntries.map((entry) => `
      <div class="row-gap" style="gap:4px;align-items:stretch;flex-wrap:nowrap;">
        <button type="button" class="note-history-item${entry.item.id === currentQid ? " is-current" : ""}" style="flex:1;min-width:0;" data-jump="${entry.idx}">
          <div class="note-hist-head">
            <span class="note-hist-title">第 ${entry.idx + 1} 题 · ${escapeHtml(entry.item.title.slice(0, 14))}</span>
            <span class="note-hist-cnt">${entry.entries.length} 条</span>
          </div>
          <div class="muted-text note-hist-preview">${escapeHtml(entry.entries[0].slice(0, 36))}</div>
        </button>
        <button type="button" class="btn ghost-danger tiny js-del-note" data-del-note="${escapeHtml(entry.item.id)}" title="清空该题全部笔记" aria-label="清空该题全部笔记" style="padding:0 6px;flex:none;">×</button>
      </div>
    `).join("") || '<p class="muted-text" style="margin:4px 0;font-size:0.75rem;">暂无历史笔记</p>'
  };
};

export const buildNotesPanelHtml = (list, q, bankState, inputId = "aside-note-input") => {
  const notesMap = bankState.notes || {};
  const curItems = parseQuestionNotes(notesMap[q.id]);
  const { count, html } = buildNoteHistoryItemsHtml(list, notesMap, q.id);

  return `
    <div class="notes-panel-body">
      <div class="row-gap" style="justify-content:space-between;flex:none;">
        <span class="row-gap" style="gap:6px;">${iconSvg("note", 14)}<strong>本题笔记 (<span class="js-cur-note-count">${curItems.length}</span>)</strong></span>
        <span class="muted-text js-note-status" style="font-size:0.75rem;">支持多条记录</span>
      </div>
      <div class="note-composer">
        <textarea id="${inputId}" class="note-textarea" placeholder="新增一条笔记（解题思路、易错点、记忆口诀）..."></textarea>
        <div class="note-composer-foot">
          <span class="note-edit-hint js-note-edit-hint">⌘/Ctrl + Enter 保存</span>
          <div class="row-gap" style="gap:6px;">
            <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-note-cancel-edit" hidden>取消</button>
            <button type="button" class="qs-btn qs-btn--primary qs-btn--sm js-note-submit">添加笔记</button>
          </div>
        </div>
      </div>
      <div class="note-q-list js-cur-notes-list">${buildCurrentQuestionNotesHtml(curItems, -1)}</div>
      <div class="note-hist-divider"><strong>本卷已记 (<span class="js-note-history-count">${count}</span> 题)</strong></div>
      <div class="note-history-list js-note-history-wrap">${html}</div>
    </div>
  `;
};

export const createNotesController = ({ container, bankId, bankState, resolveStoreByQid, getList, onJump }) => {
  let currentQid = "";
  let currentOnOpenDesktop = null;
  let editingIdx = -1;
  const getTarget = (qid) => (resolveStoreByQid ? resolveStoreByQid(qid) : { bid: bankId, st: bankState });
  const getCurNotes = (qid = currentQid) => parseQuestionNotes(getTarget(qid).st?.notes?.[qid]);
  const writeCurNotes = (qid, items) => {
    const { bid, st } = getTarget(qid);
    st.notes = st.notes || {};
    const serialized = serializeQuestionNotes(items);
    if (serialized) st.notes[qid] = serialized;
    else delete st.notes[qid];
    saveBankPracticeState(bid, st);
  };
  const collectNotesMap = () => {
    const merged = {};
    for (const q of getList()) {
      const { st } = getTarget(q.id);
      if (st?.notes?.[q.id]) merged[q.id] = st.notes[q.id];
    }
    return merged;
  };
  const setComposerValue = (val = "", focus = false) => {
    ["#aside-note-input", "#modal-note-input"].forEach((sel) => {
      const el = container.querySelector(sel);
      if (!el) return;
      el.value = val;
      if (focus && el.offsetParent !== null) { el.focus(); el.setSelectionRange(val.length, val.length); }
    });
  };
  const syncComposerState = () => {
    const isEdit = editingIdx >= 0;
    container.querySelectorAll(".js-note-submit").forEach((b) => { b.textContent = isEdit ? "保存修改" : "添加笔记"; });
    container.querySelectorAll(".js-note-cancel-edit").forEach((b) => { b.hidden = !isEdit; });
    container.querySelectorAll(".js-note-edit-hint").forEach((el) => {
      el.textContent = isEdit ? `正在修改第 ${editingIdx + 1} 条` : "⌘/Ctrl + Enter 保存";
      el.classList.toggle("is-editing", isEdit);
    });
  };
  const syncUi = (statusText) => {
    if (statusText) container.querySelectorAll(".js-note-status").forEach((el) => { el.textContent = statusText; });
    const curItems = getCurNotes(currentQid);
    if (editingIdx >= curItems.length) editingIdx = -1;
    const hasCur = curItems.length > 0;
    container.querySelectorAll(".js-notes-tab-dot").forEach((d) => { d.hidden = !hasCur; });
    container.querySelectorAll(".js-cur-note-count").forEach((el) => { el.textContent = String(curItems.length); });
    const curHtml = buildCurrentQuestionNotesHtml(curItems, editingIdx);
    container.querySelectorAll(".js-cur-notes-list").forEach((el) => { el.innerHTML = curHtml; });
    const { count, html } = buildNoteHistoryItemsHtml(getList(), collectNotesMap(), currentQid);
    container.querySelectorAll(".js-note-history-count").forEach((el) => { el.textContent = String(count); });
    container.querySelectorAll(".js-note-history-wrap").forEach((el) => { el.innerHTML = html; });
    syncComposerState();
  };
  const submitComposer = (rawVal) => {
    const clean = String(rawVal ?? "").trim();
    if (!clean) { showToast("请输入笔记内容", "warn"); return; }
    const items = getCurNotes(currentQid);
    const wasEdit = editingIdx >= 0 && editingIdx < items.length;
    if (wasEdit) items[editingIdx] = clean;
    else items.push(clean);
    writeCurNotes(currentQid, items);
    editingIdx = -1;
    setComposerValue("");
    syncUi("已保存");
    if (!wasEdit) container.querySelectorAll(".js-cur-notes-list").forEach((el) => { el.scrollTop = el.scrollHeight; });
    showToast(wasEdit ? "笔记已更新" : "已添加笔记", "ok");
  };
  const removeSingleNote = async (idx) => {
    const items = getCurNotes(currentQid);
    if (idx < 0 || idx >= items.length) return;
    if (!(await openConfirmDialog({ title: "删除笔记", message: `确定删除第 ${idx + 1} 条笔记吗？删除后无法恢复。`, confirmText: "确认删除", danger: true }))) return;
    items.splice(idx, 1);
    writeCurNotes(currentQid, items);
    if (editingIdx === idx) { editingIdx = -1; setComposerValue(""); }
    else if (editingIdx > idx) editingIdx -= 1;
    syncUi("已删除"); showToast("已删除笔记", "ok");
  };
  const removeQuestionNotes = async (targetQid) => {
    if (!(await openConfirmDialog({ title: "清空该题笔记", message: "确定删除该题的全部笔记吗？删除后无法恢复。", confirmText: "确认删除", danger: true }))) return;
    writeCurNotes(targetQid, []);
    if (targetQid === currentQid) { editingIdx = -1; setComposerValue(""); }
    syncUi("已清空"); showToast("已清空该题笔记", "ok");
  };
  const flush = () => {
    const el = container.querySelector("#aside-note-input") || container.querySelector("#modal-note-input");
    const val = String(el?.value || "").trim();
    if (!val || !currentQid) return;
    const items = getCurNotes(currentQid);
    if (editingIdx >= 0 && editingIdx < items.length) {
      if (items[editingIdx] !== val) { items[editingIdx] = val; writeCurNotes(currentQid, items); }
    } else {
      items.push(val); writeCurNotes(currentQid, items);
    }
    editingIdx = -1; setComposerValue(""); syncUi("已保存");
  };
  const append = (qid, text) => {
    const clean = String(text || "").trim();
    if (!clean) return;
    const items = getCurNotes(qid);
    items.push(clean);
    writeCurNotes(qid, items);
    if (qid === currentQid) syncUi("已保存");
    showToast("已新增至本题笔记", "ok");
  };
  const bindOnce = (el, handler) => { if (!el || el.dataset.noteBound === "1") return; el.dataset.noteBound = "1"; handler(el); };
  const bind = (qid, onOpenDesktop) => {
    currentQid = qid; currentOnOpenDesktop = onOpenDesktop;
    ["#aside-note-input", "#modal-note-input"].forEach((sel) => {
      bindOnce(container.querySelector(sel), (el) => {
        el.addEventListener("keydown", (e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); submitComposer(el.value); }
          else if (e.key === "Escape" && editingIdx >= 0) { e.preventDefault(); editingIdx = -1; setComposerValue(""); syncUi(); }
        });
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
    container.querySelectorAll(".js-note-submit").forEach((b) => bindOnce(b, (el) => el.addEventListener("click", () => {
      const box = el.closest(".note-composer")?.querySelector("textarea");
      submitComposer(box?.value || "");
    })));
    container.querySelectorAll(".js-note-cancel-edit").forEach((b) => bindOnce(b, (el) => el.addEventListener("click", () => {
      editingIdx = -1; setComposerValue(""); syncUi();
    })));
    container.querySelectorAll(".js-cur-notes-list").forEach((wrap) => bindOnce(wrap, (el) => el.addEventListener("click", (e) => {
      const delBtn = e.target.closest("button[data-del-note-idx]");
      if (delBtn) return void removeSingleNote(Number(delBtn.dataset.delNoteIdx));
      const editBtn = e.target.closest("button[data-edit-note-idx]");
      if (!editBtn) return;
      const idx = Number(editBtn.dataset.editNoteIdx);
      const items = getCurNotes(currentQid);
      if (idx < 0 || idx >= items.length) return;
      editingIdx = idx;
      setComposerValue(items[idx], true);
      syncUi();
    })));
    container.querySelectorAll(".note-history-list").forEach((wrap) => {
      bindOnce(wrap, (el) => el.addEventListener("click", (e) => {
        const delBtn = e.target.closest("button[data-del-note]");
        if (delBtn) return void removeQuestionNotes(delBtn.dataset.delNote);
        const btn = e.target.closest("button[data-jump]");
        if (!btn) return;
        flush(); closeStaticModal(modal); onJump?.(Number(btn.dataset.jump));
      }));
    });
  };
  const setQid = (qid) => {
    currentQid = qid; editingIdx = -1; setComposerValue(""); syncUi("支持多条记录");
  };
  return { flush, append, bind, setQid };
};
