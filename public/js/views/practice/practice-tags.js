/**
 * 题目标签体系（预设标签 + 自定义多标签、刷题页打标弹窗与按标签筛选工具）。
 * 标签数据存储在 bankState.questionTags[qid] 中，随刷题进度自动云端同步与备份导出。
 */
import { escapeHtml, showToast } from "../../api.js";
import { renderSwitchHtml } from "../../ui/controls.js";
import { createModalBackdrop, openConfirmDialog } from "../../ui/dialog.js";
import { renderModalShellHtml } from "../../ui/modal-shell.js";

export const PRESET_QUESTION_TAGS = Object.freeze(["必考", "易错", "考前突击", "概念"]);

export const normalizeTagList = (raw = []) => {
  const arr = Array.isArray(raw) ? raw : [];
  return [...new Set(arr.map((t) => String(t || "").trim().slice(0, 16)).filter(Boolean))].slice(0, 8);
};

export const getQuestionTags = (bankState, qid) => {
  const map = bankState?.questionTags;
  if (!map || typeof map !== "object") return [];
  return normalizeTagList(map[String(qid || "")]);
};

export const setQuestionTags = (bankState, qid, tags = []) => {
  const key = String(qid || "");
  if (!bankState || !key) return [];
  if (!bankState.questionTags || typeof bankState.questionTags !== "object") bankState.questionTags = {};
  const clean = normalizeTagList(tags);
  if (clean.length) bankState.questionTags[key] = clean;
  else delete bankState.questionTags[key];
  return clean;
};

export const collectBankTagStats = (questions = [], bankState = {}) => {
  const qMap = bankState?.questionTags;
  if (!qMap || typeof qMap !== "object") return [];
  const validSet = new Set(questions.map((q) => String(q.id)));
  const counts = new Map();
  for (const [qid, rawTags] of Object.entries(qMap)) {
    if (!validSet.has(String(qid))) continue;
    for (const tag of normalizeTagList(rawTags)) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-Hans-CN"));
};

export const filterQuestionsByTag = (questions = [], bankState = {}, tag = "") => {
  const target = String(tag || "").trim();
  if (!target) return questions;
  return questions.filter((q) => getQuestionTags(bankState, q.id).includes(target));
};

export const renderQuestionTagChipsHtml = (tags = []) => {
  const clean = normalizeTagList(tags);
  if (!clean.length) return "";
  return clean
    .map((t) => `<span class="qs-tag qs-tag--ok" style="font-size:0.7rem;" title="题目标签：${escapeHtml(t)}">#${escapeHtml(t)}</span>`)
    .join("");
};

export const openQuestionTagsModal = async ({ qid, bankState, title = "管理题目标签", onSaved }) => {
  if (!qid || !bankState) return;
  const current = getQuestionTags(bankState, qid);
  const allTags = [...new Set([
    ...PRESET_QUESTION_TAGS,
    ...Object.values(bankState.questionTags || {}).flatMap((arr) => normalizeTagList(arr)),
    ...current
  ])];
  const picked = new Set(current);
  const isFav = (bankState.favoriteIds || []).includes(qid);

  const presetSet = new Set(PRESET_QUESTION_TAGS);
  const renderChips = () => allTags.map((t) => {
    const on = picked.has(t);
    const isCustom = !presetSet.has(t);
    return `
      <span class="qtag-chip-wrap${on ? " is-active" : ""}">
        <button type="button" class="qtag-chip${on ? " is-active" : ""}" data-qtag="${escapeHtml(t)}" aria-pressed="${on ? "true" : "false"}" title="${on ? "点击取消该标签" : "点击为本题添加该标签"}">#${escapeHtml(t)}</button>
        ${isCustom ? `<button type="button" class="qtag-chip-del" data-del-qtag="${escapeHtml(t)}" title="从本题库彻底删除此自定义标签" aria-label="删除自定义标签 ${escapeHtml(t)}">×</button>` : ""}
      </span>
    `;
  }).join("");

  const modalHtml = renderModalShellHtml({
    title,
    subtitle: "点击胶囊选中或取消 · 自定义标签可点 × 彻底删除（最多 8 个）",
    size: "sm",
    bodyHtml: `
      <div class="qtag-modal-body">
        <div class="qtag-sec-head"><span>快速选择</span><span class="muted-text js-qtag-cnt">${picked.size} / 8</span></div>
        <div class="qtag-chip-grid js-qtag-grid">${renderChips()}</div>
        <div class="qtag-sec-head"><span>新增自定义标签</span></div>
        <div class="qtag-add-row">
          <input type="text" class="js-qtag-input" placeholder="输入标签按回车添加（支持空格/逗号分隔，≤ 16 字）" autocomplete="off">
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm js-qtag-add">+ 添加</button>
        </div>
        ${!isFav ? renderSwitchHtml({ label: "同时将本题加入收藏夹", inputClass: "js-qtag-fav", checked: false, variant: "row" }) : ""}
      </div>
    `,
    footHtml: `
      <button type="button" class="qs-btn qs-btn--ghost" data-modal-close>取消</button>
      <button type="button" class="qs-btn qs-btn--primary js-qtag-save">${picked.size ? `保存标签 (${picked.size})` : "保存标签"}</button>
    `
  });

  const { backdrop, close } = createModalBackdrop({ html: modalHtml });
  const grid = backdrop.querySelector(".js-qtag-grid");
  const cntEl = backdrop.querySelector(".js-qtag-cnt");
  const saveBtn = backdrop.querySelector(".js-qtag-save");
  const input = backdrop.querySelector(".js-qtag-input");

  const syncModalUi = () => {
    if (grid) grid.innerHTML = renderChips();
    if (cntEl) cntEl.textContent = `${picked.size} / 8`;
    if (saveBtn) saveBtn.textContent = picked.size ? `保存标签 (${picked.size})` : "保存标签";
  };

  const addFromInput = (silentEmpty = false) => {
    const raw = String(input?.value || "").trim();
    if (!raw) { if (!silentEmpty) showToast("请输入标签名称", "warn"); return; }
    const extras = raw.split(/[\s,，;；#]+/).map((s) => s.trim().slice(0, 16)).filter(Boolean);
    for (const t of extras) {
      if (!allTags.includes(t)) allTags.push(t);
      if (picked.size < 8) picked.add(t);
      else if (!picked.has(t)) showToast("单题最多保留 8 个标签", "warn");
    }
    if (input) input.value = "";
    syncModalUi();
  };

  grid?.addEventListener("click", async (e) => {
    const delBtn = e.target.closest("button[data-del-qtag]");
    if (delBtn) {
      const target = delBtn.dataset.delQtag;
      if (!(await openConfirmDialog({ title: "删除自定义标签", message: `确定从本题库所有题目中彻底移除标签「#${target}」吗？`, confirmText: "确认删除", danger: true }))) return;
      const idx = allTags.indexOf(target);
      if (idx >= 0) allTags.splice(idx, 1);
      picked.delete(target);
      for (const [k, arr] of Object.entries(bankState.questionTags || {})) {
        const nextArr = normalizeTagList(arr).filter((t) => t !== target);
        if (nextArr.length) bankState.questionTags[k] = nextArr;
        else delete bankState.questionTags[k];
      }
      syncModalUi();
      showToast(`已删除自定义标签 #${target}`, "ok");
      await onSaved?.(getQuestionTags(bankState, qid));
      return;
    }
    const btn = e.target.closest("button[data-qtag]");
    if (!btn) return;
    const tag = btn.dataset.qtag;
    if (picked.has(tag)) picked.delete(tag);
    else if (picked.size >= 8) return void showToast("单题最多保留 8 个标签", "warn");
    else picked.add(tag);
    syncModalUi();
  });

  backdrop.querySelector(".js-qtag-add")?.addEventListener("click", () => { addFromInput(false); input?.focus(); });
  input?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); addFromInput(false); }
  });
  saveBtn?.addEventListener("click", async () => {
    addFromInput(true);
    const next = setQuestionTags(bankState, qid, [...picked]);
    const alsoFav = Boolean(backdrop.querySelector(".js-qtag-fav")?.checked);
    if (alsoFav && !(bankState.favoriteIds || []).includes(qid)) {
      bankState.favoriteIds = [...(bankState.favoriteIds || []), qid];
    }
    close();
    showToast(next.length ? `已保存 ${next.length} 个标签` : "已清空本题标签", "ok");
    await onSaved?.(next);
  });
};
