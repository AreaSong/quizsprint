/**
 * 前端公共 API 聚合门面（向后兼容 re-export core/http 与 core/progress-sync，并承接题库常量与加密读写）。
 */
import { apiRequest, escapeHtml, getApiSessionSignal, showToast, throwIfAborted } from "./core/http.js";
import { sessionGet, sessionRemovePrefix, sessionSet } from "./core/storage.js";
import { openFormDialog } from "./ui/dialog.js";

export { apiRequest, clearApiCache, escapeHtml, peekApiCache, primeApiCache, setApiSessionIdentity, showToast } from "./core/http.js";
export {
  aiRequest,
  clearLocalAiConfig,
  getBankPracticeState,
  getCloudUser,
  getFeaturePolicy,
  getGlobalSettings,
  getJoinedBankIds,
  getLocalAiConfig,
  getLocalDailyStats,
  recordStudyTime,
  replaceLocalBankCache,
  saveBankPracticeState,
  saveGlobalSettings,
  saveLocalAiConfig,
  setCloudSession,
  toggleJoinedBankId
} from "./core/progress-sync.js";

export const BANK_CATEGORIES = {
  theory: "理论",
  notes: "课本重点",
  practice: "实践",
  comprehensive: "综合",
  exam: "真题"
};

export const buildBankOptionsHtml = (banks, selectedId = "", opts = {}) => {
  const { includeAllLabel = "", prefix = "", showCount = false, pinnedIds = null } = opts;
  const pinSet = pinnedIds instanceof Set ? pinnedIds : (Array.isArray(pinnedIds) ? new Set(pinnedIds) : null);
  const pinnedBanks = [];
  const groupOrder = [];
  const groups = new Map();
  for (const b of banks || []) {
    if (pinSet && pinSet.has(b.id)) { pinnedBanks.push(b); continue; }
    const key = b.subjectName || "未分类题库";
    if (!groups.has(key)) { groups.set(key, []); groupOrder.push(key); }
    groups.get(key).push(b);
  }
  const useOptgroup = pinnedBanks.length > 0 || groupOrder.length > 1 || (groupOrder.length === 1 && groupOrder[0] !== "未分类题库");
  const optHtml = (b) => {
    const hasCount = /[（(]\s*\d+\s*题\s*[）)]\s*$/.test(String(b.name || ""));
    const countPart = showCount && !hasCount ? ` (${b.questionCount || 0})` : "";
    return `<option value="${escapeHtml(b.id)}" ${b.id === selectedId ? "selected" : ""}>${escapeHtml(`${prefix}${b.name}${countPart}`)}</option>`;
  };
  const pinnedHtml = pinnedBanks.length ? `<optgroup label="我的在练题库">${pinnedBanks.map(optHtml).join("")}</optgroup>` : "";
  const restHtml = useOptgroup
    ? groupOrder.map((g) => `<optgroup label="${escapeHtml(g)}">${groups.get(g).map(optHtml).join("")}</optgroup>`).join("")
    : (banks || []).map(optHtml).join("");
  return (includeAllLabel ? `<option value="">${escapeHtml(includeAllLabel)}</option>` : "") + pinnedHtml + restHtml;
};

export const TYPE_LABELS = {
  "0": "单选题",
  "1": "多选题",
  "2": "填空题",
  "3": "判断题",
  "4": "简答题",
  "5": "不定项选择题",
  "6": "实操题",
  "7": "排序题",
  "8": "配对题",
  "9": "交互实验题"
};

export const parseMatchPair = (raw) => {
  const s = String(raw || "");
  const m = s.match(/^(.*?)\s*(?:=>|->|::)\s*(.+)$/);
  if (!m) return { left: s.trim(), right: "" };
  return { left: m[1].trim(), right: m[2].trim() };
};

export const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

const BANK_PASSWORD_PREFIX = "as_qb_pwd_";
if (typeof window !== "undefined") {
  window.addEventListener("qs-api-credentials-changed", () => sessionRemovePrefix(BANK_PASSWORD_PREFIX));
}
export const getBankPassword = (bankId) => sessionGet(`${BANK_PASSWORD_PREFIX}${bankId}`);
export const setBankPassword = (bankId, pwd) => { sessionSet(`${BANK_PASSWORD_PREFIX}${bankId}`, pwd); };

export const fetchBankQuestionsSafe = async (bankId, opts = {}) => {
  const signal = getApiSessionSignal();
  const pwd = getBankPassword(bankId);
  const headers = pwd ? { "x-bank-password": pwd } : {};
  const reqOpts = { headers, fresh: Boolean(opts.fresh), silent: Boolean(opts.silent) };
  try {
    return await apiRequest(`/api/banks/${encodeURIComponent(bankId)}/questions`, reqOpts);
  } catch (err) {
    if (!opts.silent && err.status === 403 && err.data?.locked) {
      const form = await openFormDialog({
        title: "题库访问验证",
        description: "该题库已加密，请输入访问密码：",
        fields: [{ name: "password", label: "访问密码", type: "password", required: true }]
      });
      if (!form) throw err;
      throwIfAborted(signal);
      const out = await apiRequest(`/api/banks/${encodeURIComponent(bankId)}/questions`, {
        headers: { "x-bank-password": form.password },
        fresh: Boolean(opts.fresh)
      });
      setBankPassword(bankId, form.password);
      return out;
    }
    throw err;
  }
};

export const downloadBankFileSafe = async (bank, format = "xlsx") => {
  const signal = getApiSessionSignal();
  const suffix = format === "xlsx" ? "export.xlsx" : "export";
  const ext = format === "xlsx" ? ".xlsx" : ".json";
  const tryFetch = async (pwd) => {
    const headers = pwd ? { "x-bank-password": pwd } : {};
    return fetch(`/api/banks/${encodeURIComponent(bank.id)}/${suffix}`, {
      credentials: "same-origin",
      headers,
      signal
    });
  };

  let res = await tryFetch(getBankPassword(bank.id));
  if (res.status === 403) {
    const data = await res.json().catch(() => ({}));
    if (data.locked) {
      const form = await openFormDialog({
        title: "导出加密题库",
        description: "该题库已加密，请输入访问密码后再导出：",
        fields: [{ name: "password", label: "访问密码", type: "password", required: true }]
      });
      if (!form) return;
      throwIfAborted(signal);
      setBankPassword(bank.id, form.password);
      res = await tryFetch(form.password);
    }
  }
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.msg || `导出失败 (${res.status})`);
  }
  const blob = await res.blob();
  throwIfAborted(signal);
  const a = document.createElement("a");
  const objectUrl = URL.createObjectURL(blob);
  a.href = objectUrl;
  a.download = `${bank.name || "题库导出"}${ext}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
};

export const printQuestionsDocument = (title, questions, withAnswers = true, opts = {}) => {
  import("./api-ext.js")
    .then(({ printQuestionsDocumentRich }) => printQuestionsDocumentRich(title, questions, withAnswers, opts))
    .catch(() => showToast("打印组件加载失败，请刷新重试", "bad"));
};
