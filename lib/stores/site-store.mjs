import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getDb, withTx } from "../core/db.mjs";
import { formatShanghaiDate, formatShanghaiIso, shanghaiNowIso, shanghaiToday } from "../core/shanghai-time.mjs";
import { normalizeAnnouncements, pickLegacyAnnouncementText } from "./announcement-store.mjs";
import { signProgressBundle, verifyProgressBundleSignature } from "./feature-policy.mjs";

const DEFAULT_SITE_CONFIG = {
  siteName: "QuizSprint",
  subtitle: "",
  announcement: "",
  announcements: [],
  aboutIntro: "",
  allowGuestBrowse: true,
  allowUserClearStats: false,
  allowUserApiKeys: false,
  allowStudentDm: true,
  studentDmScope: "org",
  footerNote: "© 2026 QuizSprint · AreaSong",
  examNotices: []
};

const normalizeExamNotices = (raw) => {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 20)
    .map((item) => ({
      title: String(item?.title || "").trim().slice(0, 60),
      timeText: String(item?.timeText || "").trim().slice(0, 60),
      duration: String(item?.duration || "").trim().slice(0, 40),
      note: String(item?.note || "").trim().slice(0, 160)
    }))
    .filter((item) => item.title || item.timeText);
};

export const getSiteConfig = (dataDir) => {
  const db = getDb(dataDir);
  const row = db.prepare("SELECT value_json FROM kv_store WHERE key = 'site_config'").get();
  if (!row) return { ...DEFAULT_SITE_CONFIG };
  try {
    const parsed = JSON.parse(row.value_json || "{}");
    return {
      siteName: String(parsed.siteName || DEFAULT_SITE_CONFIG.siteName).trim() || DEFAULT_SITE_CONFIG.siteName,
      subtitle: String(parsed.subtitle ?? DEFAULT_SITE_CONFIG.subtitle).trim(),
      announcement: String(parsed.announcement || "").trim(),
      announcements: normalizeAnnouncements(parsed.announcements, [], { preserveTimestamps: true }),
      aboutIntro: String(parsed.aboutIntro || "").trim(),
      allowGuestBrowse: parsed.allowGuestBrowse !== false,
      allowUserClearStats: Boolean(parsed.allowUserClearStats),
      allowUserApiKeys: Boolean(parsed.allowUserApiKeys),
      allowStudentDm: parsed.allowStudentDm !== false,
      studentDmScope: parsed.studentDmScope === "all" ? "all" : "org",
      footerNote: String(parsed.footerNote || "").trim(),
      examNotices: normalizeExamNotices(parsed.examNotices)
    };
  } catch {
    return { ...DEFAULT_SITE_CONFIG };
  }
};

export const saveSiteConfig = (dataDir, patch = {}) => {
  const p = patch && typeof patch === "object" ? patch : {};
  const cur = getSiteConfig(dataDir);
  const announcements = p.announcements !== undefined
    ? normalizeAnnouncements(p.announcements, cur.announcements)
    : cur.announcements;
  const announcement = p.announcements !== undefined
    ? pickLegacyAnnouncementText(announcements)
    : String(p.announcement ?? cur.announcement).trim().slice(0, 300);
  const next = {
    siteName: String(p.siteName ?? cur.siteName).trim().slice(0, 40) || DEFAULT_SITE_CONFIG.siteName,
    subtitle: String(p.subtitle ?? cur.subtitle).trim().slice(0, 60),
    announcement,
    announcements,
    aboutIntro: String(p.aboutIntro ?? cur.aboutIntro).trim().slice(0, 1200),
    allowGuestBrowse: p.allowGuestBrowse !== undefined ? Boolean(p.allowGuestBrowse) : cur.allowGuestBrowse,
    allowUserClearStats: p.allowUserClearStats !== undefined ? Boolean(p.allowUserClearStats) : Boolean(cur.allowUserClearStats),
    allowUserApiKeys: p.allowUserApiKeys !== undefined ? Boolean(p.allowUserApiKeys) : Boolean(cur.allowUserApiKeys),
    allowStudentDm: p.allowStudentDm !== undefined ? Boolean(p.allowStudentDm) : cur.allowStudentDm !== false,
    studentDmScope: p.studentDmScope !== undefined ? (p.studentDmScope === "all" ? "all" : "org") : (cur.studentDmScope === "all" ? "all" : "org"),
    footerNote: String(p.footerNote ?? cur.footerNote).trim().slice(0, 200),
    examNotices: p.examNotices !== undefined ? normalizeExamNotices(p.examNotices) : cur.examNotices
  };
  const db = getDb(dataDir);
  db.prepare(`
    INSERT INTO kv_store (key, value_json) VALUES ('site_config', ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(JSON.stringify(next));
  return next;
};

const SETUP_TOKEN_FILENAME = ".setup-token";

const safeEqualSecret = (a, b) => {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (!bufA.length || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

export const getSetupTokenPath = (dataDir) => path.join(String(dataDir || ""), SETUP_TOKEN_FILENAME);

/** 将未显式配置的随机临时管理口令写入本机 0600 受保护文件，避免明文密码打入 stdout 日志 */
export const writeGeneratedAdminPasswordFile = (dataDir, password) => {
  if (!dataDir || !password) return null;
  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = path.join(String(dataDir), ".admin-password");
  try { fs.unlinkSync(filePath); } catch { /* ignore */ }
  fs.writeFileSync(filePath, `${String(password)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
  return filePath;
};

const hasExplicitEnvSetupSecret = () => Boolean(
  String(process.env.SETUP_TOKEN || "").trim()
  || (String(process.env.ADMIN_PASSWORD || "").trim() && process.env.QS_ADMIN_PASSWORD_GENERATED !== "1")
);

const removeSetupTokenFile = (dataDir) => {
  try { fs.unlinkSync(getSetupTokenPath(dataDir)); } catch { /* ignore */ }
};

/** 首次空库启动时生成一次性本机初始化凭据文件（0600 权限），已完成初始化则自动清理 */
export const ensureSetupToken = (dataDir) => {
  if (!dataDir) return null;
  if (!needsInitialSetup(dataDir)) {
    removeSetupTokenFile(dataDir);
    return null;
  }
  if (hasExplicitEnvSetupSecret()) return null;
  const tokenPath = getSetupTokenPath(dataDir);
  try {
    const st = fs.lstatSync(tokenPath);
    if (!st.isSymbolicLink() && st.isFile()) {
      const existing = fs.readFileSync(tokenPath, "utf8").trim();
      if (existing.length >= 16) {
        try { fs.chmodSync(tokenPath, 0o600); } catch {}
        return tokenPath;
      }
    }
  } catch { /* create below */ }
  fs.mkdirSync(dataDir, { recursive: true });
  const token = crypto.randomBytes(24).toString("hex");
  try {
    fs.writeFileSync(tokenPath, `${token}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
  } catch (err) {
    if (err?.code !== "EEXIST") throw err;
  }
  return tokenPath;
};

const verifySetupCredential = (dataDir, submittedToken) => {
  const input = String(submittedToken || "").trim();
  if (!input) return false;
  const envSetup = String(process.env.SETUP_TOKEN || "").trim();
  if (envSetup) return safeEqualSecret(input, envSetup);
  const envAdmin = process.env.QS_ADMIN_PASSWORD_GENERATED !== "1" ? String(process.env.ADMIN_PASSWORD || "").trim() : "";
  if (envAdmin) return safeEqualSecret(input, envAdmin);
  try {
    const fileToken = fs.readFileSync(getSetupTokenPath(dataDir), "utf8").trim();
    return Boolean(fileToken) && safeEqualSecret(input, fileToken);
  } catch {
    return false;
  }
};

export const needsInitialSetup = (dataDir) => {
  if (process.env.DISABLE_SETUP_WIZARD === "1") return false;
  const db = getDb(dataDir);
  const doneRow = db.prepare("SELECT value_json FROM kv_store WHERE key = 'initial_setup_done'").get();
  if (doneRow?.value_json === "true") return false;
  return !db.prepare("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1").get();
};

/** 首次空库初始化：验证部署者凭据后，在写事务内原子创建首个管理员账号并锁定初始化状态 */
export const completeInitialSetup = (dataDir, userStore, rawPayload = {}) => {
  const { username, password, nickname = "管理员", siteName = "", setupToken = "" } = rawPayload && typeof rawPayload === "object" ? rawPayload : {};
  if (!needsInitialSetup(dataDir)) {
    return { error: "系统已完成初始化，请直接登录管理员账号", status: 403 };
  }
  if (!verifySetupCredential(dataDir, setupToken)) {
    return { error: "初始化凭据无效，请填写部署时配置的 SETUP_TOKEN / ADMIN_PASSWORD 或查看服务器数据目录下的 .setup-token 文件", status: 403 };
  }
  const db = getDb(dataDir);
  db.exec("BEGIN IMMEDIATE");
  let out;
  try {
    if (!needsInitialSetup(dataDir)) {
      db.exec("ROLLBACK");
      return { error: "系统已完成初始化，请直接登录管理员账号", status: 403 };
    }
    const res = userStore.register({ username, password, nickname: String(nickname || "管理员").trim() || "管理员", role: "admin" });
    if (res.error) {
      db.exec("ROLLBACK");
      return { error: res.error, status: 400 };
    }
    db.prepare(`
      INSERT INTO kv_store (key, value_json) VALUES ('initial_setup_done', 'true')
      ON CONFLICT(key) DO UPDATE SET value_json = 'true'
    `).run();
    const siteConfig = siteName ? saveSiteConfig(dataDir, { siteName }) : getSiteConfig(dataDir);
    db.exec("COMMIT");
    out = { user: res.user, siteConfig };
  } catch (err) {
    try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  }
  removeSetupTokenFile(dataDir);
  return out;
};

export const exportUserProgressBundle = (userStore, user, dataDir = "") => {
  const prog = userStore.loadProgress(user.id);
  const banks = prog.banks || {};
  const dailyStats = prog.dailyStats || {};
  const ownerUserId = String(user.id || "");
  const base = {
    format: dataDir ? "quizsprint-progress-v2" : "quizsprint-progress-v1",
    exportedAt: shanghaiNowIso(),
    ownerUserId,
    username: user.username,
    banks,
    dailyStats
  };
  if (dataDir) {
    base.signature = signProgressBundle(dataDir, { ownerUserId, banks, dailyStats });
  }
  return base;
};

export const importUserProgressBundle = (dataDir, userStore, user, payload, opts = {}) => {
  if (!payload || typeof payload !== "object" || !payload.banks || typeof payload.banks !== "object" || Array.isArray(payload.banks)) {
    return { error: "无效的学习进度备份格式" };
  }
  const sigChk = verifyProgressBundleSignature(dataDir, user, payload, opts);
  if (sigChk.error) return { error: sigChk.error };
  const db = getDb(dataDir);
  const validBankIds = new Set(db.prepare("SELECT id FROM banks").all().map((r) => String(r.id)));
  const entries = Object.entries(payload.banks)
    .filter(([bid, val]) => bid && val && typeof val === "object" && (!validBankIds.size || validBankIds.has(String(bid).replace(/[^a-zA-Z0-9_-]/g, ""))))
    .slice(0, 200);
  const MAX_BANK_SEC = 365 * 86400;
  for (const [bankId, bankData] of entries) {
    const safeBid = String(bankId).replace(/[^a-zA-Z0-9_-]/g, "");
    userStore.saveBankProgress(user.id, safeBid, bankData, null);
    const impSec = Math.min(MAX_BANK_SEC, Math.max(0, Math.trunc(Number(bankData.studySeconds || 0))));
    const impLast = String(bankData.lastStudiedAt || "").slice(0, 32);
    if (impSec > 0 || impLast) {
      db.prepare(`
        UPDATE user_progress
        SET study_seconds = MAX(study_seconds, ?),
            last_studied_at = CASE WHEN ? > last_studied_at THEN ? ELSE last_studied_at END
        WHERE user_id = ? AND bank_id = ?
      `).run(impSec, impLast, impLast, user.id, safeBid);
    }
  }
  if (payload.dailyStats && typeof payload.dailyStats === "object") {
    const today = shanghaiToday();
    const stmt = db.prepare(`
      INSERT INTO user_daily_stats (
        user_id, stat_date, answered, correct, seconds,
        practice_seconds, recite_seconds, exam_seconds, search_seconds, active_sessions
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, stat_date) DO UPDATE SET
        answered = MAX(answered, excluded.answered),
        correct = MAX(correct, excluded.correct),
        seconds = MAX(seconds, excluded.seconds),
        practice_seconds = MAX(practice_seconds, excluded.practice_seconds),
        recite_seconds = MAX(recite_seconds, excluded.recite_seconds),
        exam_seconds = MAX(exam_seconds, excluded.exam_seconds),
        search_seconds = MAX(search_seconds, excluded.search_seconds),
        active_sessions = MAX(active_sessions, excluded.active_sessions)
    `);
    const dayEntries = Object.entries(payload.dailyStats).slice(0, 366);
    withTx(db, () => {
      for (const [dateStr, st] of dayEntries) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || dateStr > today || !st || typeof st !== "object") continue;
        const ans = Math.min(5000, Math.max(0, Math.trunc(Number(st.answered) || 0)));
        const cor = Math.min(ans, Math.max(0, Math.trunc(Number(st.correct) || 0)));
        const sec = Math.min(86400, Math.max(0, Math.trunc(Number(st.seconds) || 0)));
        const pSec = Math.min(86400, Math.max(0, Math.trunc(Number(st.practiceSeconds) || 0)));
        const rSec = Math.min(86400, Math.max(0, Math.trunc(Number(st.reciteSeconds) || 0)));
        const eSec = Math.min(86400, Math.max(0, Math.trunc(Number(st.examSeconds) || 0)));
        const sSec = Math.min(86400, Math.max(0, Math.trunc(Number(st.searchSeconds) || 0)));
        const sess = Math.min(500, Math.max(0, Math.trunc(Number(st.sessions) || 0)));
        stmt.run(user.id, dateStr, ans, cor, sec, pSec, rSec, eSec, sSec, sess);
      }
    });
  }
  return { ok: true, importedBanks: entries.length, progress: userStore.loadProgress(user.id) };
};

export const listContentUpdates = (dataDir, limit = 30) => {
  const db = getDb(dataDir);
  const row = db.prepare("SELECT value_json FROM kv_store WHERE key = 'content_updates'").get();
  if (!row) return [];
  try {
    const arr = JSON.parse(row.value_json || "[]");
    return Array.isArray(arr) ? arr.slice(0, Math.max(1, Math.min(80, Number(limit) || 30))) : [];
  } catch {
    return [];
  }
};

const saveContentUpdates = (db, items) => {
  db.prepare(`
    INSERT INTO kv_store (key, value_json) VALUES ('content_updates', ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(JSON.stringify(items.slice(0, 80)));
};

/** 追加一条题库/题目/考试更新动态（保留最近 80 条，倒序展示） */
export const appendContentUpdate = (dataDir, item = {}) => {
  const p = item && typeof item === "object" ? item : {};
  const title = String(p.title || "").trim().slice(0, 120);
  if (!title) return { error: "更新内容标题不能为空" };
  const nowDate = new Date();
  const now = formatShanghaiIso(nowDate);
  const entry = {
    id: `cu_${crypto.randomUUID().slice(0, 8)}`,
    date: formatShanghaiDate(nowDate),
    category: String(p.category || "更新").trim().slice(0, 12) || "更新",
    title,
    detail: String(p.detail || "").trim().slice(0, 240),
    createdAt: now
  };
  const next = [entry, ...listContentUpdates(dataDir, 80)].slice(0, 80);
  saveContentUpdates(getDb(dataDir), next);
  return { ok: true, entry, updates: next };
};

export const deleteContentUpdate = (dataDir, id) => {
  const target = String(id || "").trim();
  const cur = listContentUpdates(dataDir, 80);
  const next = cur.filter((x) => x.id !== target);
  if (next.length === cur.length) return { error: "记录不存在" };
  saveContentUpdates(getDb(dataDir), next);
  return { ok: true, updates: next };
};

const readSeenMap = (db) => {
  const row = db.prepare("SELECT value_json FROM kv_store WHERE key = 'user_seen_updates'").get();
  if (!row) return {};
  try {
    const parsed = JSON.parse(row.value_json || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
};

export const getUserSeenUpdateIds = (dataDir, userId) => {
  const uid = String(userId || "").trim();
  if (!uid) return [];
  const list = readSeenMap(getDb(dataDir))[uid];
  return Array.isArray(list) ? list : [];
};

const ANN_SEEN_PREFIX = "ann:";

/** 标记当前用户已读的更新动态与通告弹窗 ID（普通动态保留最近 120 条，通告弹窗独立保留最近 60 条防挤出） */
export const markUserSeenUpdates = (dataDir, userId, ids = []) => {
  const uid = String(userId || "").trim();
  if (!uid) return [];
  const db = getDb(dataDir);
  const map = readSeenMap(db);
  const incoming = (Array.isArray(ids) ? ids : []).map((x) => String(x || "").trim().slice(0, 80)).filter(Boolean);
  const prev = Array.isArray(map[uid]) ? map[uid] : [];
  const dedup = [...new Set([...incoming, ...prev])];
  const annIds = dedup.filter((x) => x.startsWith(ANN_SEEN_PREFIX)).slice(0, 60);
  const updateIds = dedup.filter((x) => !x.startsWith(ANN_SEEN_PREFIX)).slice(0, 120);
  const merged = [...annIds, ...updateIds];
  map[uid] = merged;
  db.prepare(`
    INSERT INTO kv_store (key, value_json) VALUES ('user_seen_updates', ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
  `).run(JSON.stringify(map));
  return merged;
};
