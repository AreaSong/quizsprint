import fs from "node:fs";
import path from "node:path";
import { sanitizeId } from "../core/fs-utils.mjs";
import { normalizeTitle } from "../stores/question-record.mjs";

const UPLOAD_URL_RE = /\/uploads\/([a-zA-Z0-9._-]+\.(?:png|jpe?g|webp|gif))/gi;

const parseJsonArray = (raw) => {
  try {
    const arr = JSON.parse(raw || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
};

const collectQuestionUploadNames = (row) => {
  const names = new Set();
  const extract = (str) => {
    const text = String(str || "");
    UPLOAD_URL_RE.lastIndex = 0;
    let m;
    while ((m = UPLOAD_URL_RE.exec(text)) !== null) {
      names.add(m[1]);
    }
  };
  for (const src of parseJsonArray(row.images_json)) extract(src);
  for (const src of parseJsonArray(row.answer_images_json)) extract(src);
  extract(row.title);
  extract(row.analysis);
  for (const opt of parseJsonArray(row.options_json)) extract(opt);
  return [...names];
};

const isMissingAnswer = (row) => {
  if (String(row.type) === "9") {
    const lab = String(row.lab_spec_json || "").trim();
    if (lab && lab !== "{}" && lab !== "null") return false;
  }
  const answers = parseJsonArray(row.answers_json);
  return !answers.some((a) => String(a ?? "").trim().length > 0);
};

const buildSample = (row, extra = {}) => ({
  id: row.id,
  type: String(row.type || "0"),
  chapter: String(row.chapter || ""),
  title: String(row.title || "").replace(/\s+/g, " ").trim().slice(0, 72),
  ...extra
});

/** 扫描指定题库的质量问题：缺答案、缺解析、失效图片与重复题 */
export const inspectBankQuality = (db, bankId, uploadsDir = "") => {
  const safeBank = sanitizeId(bankId);
  const bank = db.prepare("SELECT id, name FROM banks WHERE id = ?").get(safeBank);
  if (!bank) return { error: "题库不存在", statusCode: 404 };

  const rows = db.prepare("SELECT * FROM questions WHERE bank_id = ? ORDER BY rowid ASC").all(safeBank);
  const absUploads = uploadsDir ? path.resolve(uploadsDir) : "";
  const fileExistsCache = new Map();
  const checkUploadExists = (name) => {
    if (!absUploads) return true;
    if (fileExistsCache.has(name)) return fileExistsCache.get(name);
    const full = path.join(absUploads, name);
    let ok = false;
    try { ok = fs.lstatSync(full).isFile(); } catch { ok = false; }
    fileExistsCache.set(name, ok);
    return ok;
  };

  const missingAnswerIds = [];
  const missingAnswerSamples = [];
  const missingAnalysisIds = [];
  const missingAnalysisSamples = [];
  const brokenImageIds = [];
  const brokenImageSamples = [];
  const dupGroupsMap = new Map();

  for (const r of rows) {
    if (isMissingAnswer(r)) {
      missingAnswerIds.push(r.id);
      if (missingAnswerSamples.length < 8) missingAnswerSamples.push(buildSample(r));
    }
    if (!String(r.analysis || "").trim()) {
      missingAnalysisIds.push(r.id);
      if (missingAnalysisSamples.length < 8) missingAnalysisSamples.push(buildSample(r));
    }
    const refs = collectQuestionUploadNames(r);
    const missingFiles = refs.filter((name) => !checkUploadExists(name));
    if (missingFiles.length) {
      brokenImageIds.push(r.id);
      if (brokenImageSamples.length < 8) brokenImageSamples.push(buildSample(r, { missingFiles }));
    }
    const key = `${r.type}\0${r.norm_title || normalizeTitle(r.title)}`;
    if (!dupGroupsMap.has(key)) dupGroupsMap.set(key, []);
    dupGroupsMap.get(key).push(r);
  }

  const duplicateIds = [];
  const duplicateSamples = [];
  let duplicateGroupCount = 0;
  let removableDupCount = 0;
  for (const group of dupGroupsMap.values()) {
    if (group.length < 2) continue;
    duplicateGroupCount += 1;
    removableDupCount += group.length - 1;
    for (const r of group) duplicateIds.push(r.id);
    if (duplicateSamples.length < 8) {
      duplicateSamples.push(buildSample(group[0], { count: group.length }));
    }
  }

  const total = rows.length;
  const issueRatio = total > 0
    ? (missingAnswerIds.length * 1.4 + brokenImageIds.length * 1.4 + removableDupCount * 0.9 + missingAnalysisIds.length * 0.35) / total
    : 0;
  const healthScore = total === 0 ? 100 : Math.max(0, Math.min(100, Math.round(100 - Math.min(100, issueRatio * 100))));

  return {
    ok: true,
    bankId: bank.id,
    bankName: bank.name,
    total,
    healthScore,
    summary: {
      missingAnswer: missingAnswerIds.length,
      missingAnalysis: missingAnalysisIds.length,
      brokenImage: brokenImageIds.length,
      duplicateGroups: duplicateGroupCount,
      duplicateQuestions: duplicateIds.length,
      removableDuplicates: removableDupCount
    },
    ids: {
      missingAnswer: missingAnswerIds,
      missingAnalysis: missingAnalysisIds,
      brokenImage: brokenImageIds,
      duplicate: duplicateIds
    },
    samples: {
      missingAnswer: missingAnswerSamples,
      missingAnalysis: missingAnalysisSamples,
      brokenImage: brokenImageSamples,
      duplicate: duplicateSamples
    }
  };
};
