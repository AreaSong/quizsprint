/**
 * 题目标签体系（预设标签 + 自定义多标签、刷题页打标弹窗与按标签筛选工具）。
 * 标签数据存储在 bankState.questionTags[qid] 中，随刷题进度自动云端同步与备份导出。
 */
import { escapeHtml, showToast } from "../../api.js";
import { openFormDialog } from "../../ui/dialog.js";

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
  const existingSet = new Set(PRESET_QUESTION_TAGS);
  for (const arr of Object.values(bankState.questionTags || {})) {
    for (const t of normalizeTagList(arr)) existingSet.add(t);
  }
  for (const t of current) existingSet.add(t);
  const isFav = (bankState.favoriteIds || []).includes(qid);
  const fields = [
    {
      name: "picked",
      label: "选择标签（支持多选，取消勾选可移除）",
      type: "checkboxes",
      value: current,
      options: [...existingSet].map((t) => ({ value: t, label: `#${t}` }))
    },
    {
      name: "customText",
      label: "新增自定义标签（选填，逗号或空格分隔，单标签 ≤ 16 字）",
      placeholder: "如：高频考点 期末原题 第三章"
    },
    ...(!isFav ? [{
      name: "alsoFav",
      type: "checkbox",
      label: "同时将本题加入收藏夹",
      value: false
    }] : [])
  ];
  const form = await openFormDialog({
    title,
    description: "标签会随刷题进度自动云端同步，可在刷题页按标签专练，或在「我的学习」跨题库筛选。",
    fields,
    submitText: "保存标签"
  });
  if (!form) return;
  const extra = String(form.customText || "").split(/[\s,，;；#]+/).map((s) => s.trim()).filter(Boolean);
  const next = setQuestionTags(bankState, qid, [...(Array.isArray(form.picked) ? form.picked : []), ...extra]);
  if (form.alsoFav && !(bankState.favoriteIds || []).includes(qid)) {
    bankState.favoriteIds = [...(bankState.favoriteIds || []), qid];
  }
  showToast(next.length ? `已保存 ${next.length} 个标签` : "已清空本题标签", "ok");
  await onSaved?.(next);
};
