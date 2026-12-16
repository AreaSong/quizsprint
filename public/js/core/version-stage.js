import { escapeHtml } from "../api.js";

const STAGE_META = {
  alpha: { stage: "alpha", stageLabel: "内测版", shortLabel: "内测", tone: "warn", isPrerelease: true },
  beta: { stage: "beta", stageLabel: "公测版", shortLabel: "公测", tone: "accent", isPrerelease: true },
  rc: { stage: "rc", stageLabel: "候选版", shortLabel: "候选", tone: "ok", isPrerelease: true },
  stable: { stage: "stable", stageLabel: "正式版", shortLabel: "正式", tone: "ok", isPrerelease: false }
};

/** 解析版本号对应的发布阶段元信息（与后端 lib/core/version.mjs 单源头语义一致） */
export const parseVersionStage = (version = "") => {
  const clean = String(version || "").trim().replace(/^v/i, "");
  const m = clean.match(/^(\d+\.\d+\.\d+)(?:-(alpha|beta|rc)(?:\.(\d+))?)?$/i);
  if (!m) return { version: clean, baseVersion: clean, ...STAGE_META.stable, prereleaseNumber: null };
  const key = m[2] ? m[2].toLowerCase() : "stable";
  return {
    version: clean,
    baseVersion: m[1],
    ...(STAGE_META[key] || STAGE_META.stable),
    prereleaseNumber: m[3] ? Number(m[3]) : null
  };
};

/** 渲染与版本阶段匹配的统一单源头徽章 */
export const renderVersionStageBadgeHtml = (version = "", { showStable = false, full = false } = {}) => {
  const meta = parseVersionStage(version);
  if (!meta.isPrerelease && !showStable) return "";
  const label = full ? meta.stageLabel : meta.shortLabel;
  return `<span class="qs-tag qs-tag--${meta.tone}" title="当前处于${escapeHtml(meta.stageLabel)}阶段">${escapeHtml(label)}</span>`;
};
