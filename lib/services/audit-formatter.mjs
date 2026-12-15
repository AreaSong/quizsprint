/** 审计日志可读化格式化与存量裸 ID 批量反查补全工具 */

const RULE_TYPE_LABELS = {
  blacklist: "IP 黑名单",
  whitelist: "全局白名单",
  admin_whitelist: "后台白名单"
};

const REG_MODE_LABELS = {
  open: "开放自主注册",
  invite: "仅限邀请码注册",
  closed: "关闭自主注册"
};

const TRANSFER_MODE_LABELS = {
  self_signed: "本号签名导入导出",
  export_only: "仅导出禁导入",
  off: "完全关闭"
};

const QUICK_ACTION_LABELS = {
  kick_device: "踢出设备全部会话",
  force_pwd_users: "强制改密并下线",
  ban_ip: "封禁来源 IP"
};

const trimText = (raw, max = 36) => {
  const s = String(raw || "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

export const fmtExamTarget = (exam, fallbackId = "") => {
  const id = String(exam?.id || fallbackId || "").trim();
  const title = trimText(exam?.title || "", 36);
  return title ? `《${title}》(${id})` : id;
};

export const fmtBankTarget = (bank, fallbackId = "") => {
  const id = String(bank?.id || fallbackId || "").trim();
  const name = trimText(bank?.name || "", 32);
  return name ? `「${name}」(${id})` : id;
};

export const fmtUserTarget = (user, fallbackId = "") => {
  const uname = String(user?.username || "").trim();
  const nick = String(user?.nickname || "").trim();
  if (uname) return nick && nick !== uname ? `${uname}（${nick}）` : uname;
  return String(user?.id || fallbackId || "").trim();
};

export const fmtRoleLabel = (role = "") => (role === "admin" ? "超级管理员" : "普通学员");

export const fmtRegModeLabel = (mode = "") => REG_MODE_LABELS[mode] || String(mode || "");

export const fmtIpRuleTarget = (ruleType = "", cidr = "") => {
  const label = RULE_TYPE_LABELS[ruleType] || String(ruleType || "");
  return label && cidr ? `${label} ${cidr}` : String(cidr || label || "");
};

export const fmtQuickActionLabel = (action = "") => QUICK_ACTION_LABELS[action] || String(action || "");

export const fmtQuestionSnippet = (q, fallbackId = "") => {
  const title = trimText(q?.title || "", 30);
  const id = String(q?.id || fallbackId || "").trim();
  return title ? `「${title}」(${id})` : id;
};

export const fmtFeaturePolicyDetail = (policy) => {
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) return "";
  const parts = [];
  if ("allowUserAi" in policy) parts.push(`AI助教:${policy.allowUserAi ? "开" : "关"}`);
  if ("allowUser2fa" in policy) parts.push(`自助2FA:${policy.allowUser2fa ? "开" : "关"}`);
  if ("progressTransferMode" in policy) parts.push(`进度迁移:${TRANSFER_MODE_LABELS[policy.progressTransferMode] || policy.progressTransferMode}`);
  if ("allowUserBankReset" in policy) parts.push(`单库重置:${policy.allowUserBankReset ? "开" : "关"}`);
  if ("allowUserHideLeaderboard" in policy) parts.push(`榜单匿名:${policy.allowUserHideLeaderboard ? "开" : "关"}`);
  return parts.length ? parts.join(" · ") : "清除覆写（恢复继承上级策略）";
};

const loadOrgPathMap = (db) => {
  const rows = db.prepare("SELECT id, name, parent_id FROM org_units").all();
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  const pathOf = (id) => {
    const names = [];
    const seen = new Set();
    let cur = byId.get(String(id));
    while (cur && !seen.has(String(cur.id))) {
      seen.add(String(cur.id));
      names.unshift(cur.name);
      cur = cur.parent_id ? byId.get(String(cur.parent_id)) : null;
    }
    return names.join(" / ");
  };
  return { byId, pathOf };
};

const queryByIds = (db, sqlPrefix, ids) => {
  if (!ids.length) return [];
  const ph = ids.map(() => "?").join(",");
  return db.prepare(`${sqlPrefix} IN (${ph})`).all(...ids);
};

const BANK_ACTION_RE = /^(bank|question|wrong_stats)\./;
const BARE_USER_RE = /^u_[a-zA-Z0-9_-]+$/;
const BARE_EXAM_RE = /^ex_[a-zA-Z0-9_-]+$/;
const BARE_ORG_RE = /^org_[a-zA-Z0-9_-]+$/;
const IP_RULE_PREFIX_RE = /^(blacklist|whitelist|admin_whitelist):(.+)$/;

const collectLookupSets = (items) => {
  const userIds = new Set();
  const examIds = new Set();
  const orgIds = new Set();
  const bankIds = new Set();
  const devIds = new Set();
  for (const row of items) {
    const t = String(row.target || "").trim();
    const act = String(row.action || "");
    if (BARE_USER_RE.test(t)) userIds.add(t);
    else if (BARE_EXAM_RE.test(t)) examIds.add(t);
    else if (BARE_ORG_RE.test(t)) orgIds.add(t);
    else if (BANK_ACTION_RE.test(act) && t && t !== "ALL" && !t.includes("「")) {
      bankIds.add(t.includes("/") ? t.split("/")[0] : t);
    }
    if (act.startsWith("device_profile.") && /^DEV-[a-zA-Z0-9_-]+$/i.test(t) && !row.detail) devIds.add(t);
  }
  return { userIds: [...userIds], examIds: [...examIds], orgIds: [...orgIds], bankIds: [...bankIds], devIds: [...devIds] };
};

const enrichSingleRow = (row, maps) => {
  const act = String(row.action || "");
  let target = String(row.target || "").trim();
  let detail = String(row.detail || "");

  if (BARE_USER_RE.test(target) && maps.users.has(target)) {
    target = fmtUserTarget(maps.users.get(target), target);
  } else if (BARE_EXAM_RE.test(target) && maps.exams.has(target)) {
    target = fmtExamTarget(maps.exams.get(target), target);
  } else if (BARE_ORG_RE.test(target) && maps.orgPathOf) {
    const p = maps.orgPathOf(target);
    if (p) target = `${p} (${target})`;
  } else if (BANK_ACTION_RE.test(act) && target && target !== "ALL" && !target.includes("「")) {
    const [bid, qid] = target.includes("/") ? target.split("/") : [target, ""];
    const bank = maps.banks.get(bid);
    if (bank) target = qid ? `「${trimText(bank.name, 28)}」/ ${qid}` : fmtBankTarget(bank, bid);
  } else if (act === "registration.update" && REG_MODE_LABELS[target]) {
    target = REG_MODE_LABELS[target];
  } else if (act.startsWith("ip_rule.") && IP_RULE_PREFIX_RE.test(target)) {
    const [, rt, cidr] = target.match(IP_RULE_PREFIX_RE);
    target = fmtIpRuleTarget(rt, cidr);
  }

  if ((act === "site.feature_policy" || act === "org.feature_policy") && detail.startsWith("{")) {
    try { detail = fmtFeaturePolicyDetail(JSON.parse(detail)); } catch { /* ignore */ }
  } else if (act.startsWith("device_profile.") && !detail && maps.devices.has(target)) {
    detail = `机型：${maps.devices.get(target)}`;
  }

  return (target === row.target && detail === row.detail) ? row : { ...row, target, detail };
};

/** 批量为存量审计日志中的裸 ID 补全当前仍存在的可读名称与中文策略摘要 */
export const enrichAuditLogItems = (db, items = []) => {
  if (!db || !Array.isArray(items) || !items.length) return items || [];
  try {
    const sets = collectLookupSets(items);
    const users = new Map(queryByIds(db, "SELECT id, username, nickname FROM users WHERE id", sets.userIds).map((r) => [String(r.id), r]));
    const exams = new Map(queryByIds(db, "SELECT id, title FROM exams WHERE id", sets.examIds).map((r) => [String(r.id), r]));
    const banks = new Map(queryByIds(db, "SELECT id, name FROM banks WHERE id", sets.bankIds).map((r) => [String(r.id), r]));
    const devices = new Map(queryByIds(db, "SELECT device_id, primary_model FROM device_profiles WHERE device_id", sets.devIds).map((r) => [String(r.device_id), String(r.primary_model || "")]));
    const orgPathOf = sets.orgIds.length ? loadOrgPathMap(db).pathOf : null;
    const maps = { users, exams, banks, devices, orgPathOf };
    return items.map((row) => enrichSingleRow(row, maps));
  } catch {
    return items;
  }
};
