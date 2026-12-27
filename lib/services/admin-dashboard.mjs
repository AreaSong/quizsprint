/**
 * 管理后台「全局管理总览（#dashboard）」单次聚合数据服务。
 */
import fs from "node:fs";
import path from "node:path";
import { getDb } from "../core/db.mjs";
import { listServerErrors } from "../core/error-tracker.mjs";
import { shanghaiRecentDates } from "../core/shanghai-time.mjs";
import { APP_VERSION, APP_VERSION_META } from "../core/version.mjs";
import { countUnreadFeedback } from "../stores/feedback-store.mjs";
import { countPendingRecoveryRequests } from "../stores/recovery-store.mjs";
import { listAuditLogs } from "./audit.mjs";
import { getAutoBackupOverview } from "./auto-backup.mjs";
import { getHostMetricsSnapshot } from "./host-metrics.mjs";
import { getSecurityPostureSummary } from "./security-ops.mjs";
import { getUpdateProbeSnapshot } from "./system-updater.mjs";

const safeCount = (db, sql, ...params) => {
  try { return Number(db.prepare(sql).get(...params)?.c || 0); } catch { return 0; }
};

const Q_TYPE_LABELS = { "0": "单选题", "1": "多选题", "2": "填空题", "3": "判断题", "4": "简答题", "5": "实验题" };

const buildTrend7d = (db) => {
  const dates = shanghaiRecentDates(7);
  const start = dates[0] || "";
  const loginMap = new Map();
  const ansMap = new Map();
  try {
    db.prepare("SELECT substr(created_at, 1, 10) AS d, COUNT(*) AS c FROM login_logs WHERE status = 'success' AND substr(created_at, 1, 10) >= ? GROUP BY d")
      .all(start).forEach((r) => loginMap.set(r.d, Number(r.c || 0)));
  } catch { /* ignore */ }
  try {
    db.prepare("SELECT stat_date AS d, SUM(answered) AS c FROM user_daily_stats WHERE stat_date >= ? GROUP BY d")
      .all(start).forEach((r) => ansMap.set(r.d, Number(r.c || 0)));
  } catch { /* ignore */ }
  return dates.map((d) => ({ date: d, label: d.slice(5), logins: loginMap.get(d) || 0, answered: ansMap.get(d) || 0 }));
};

const buildQuestionMix = (db) => {
  try {
    return db.prepare("SELECT type, COUNT(*) AS c FROM questions GROUP BY type ORDER BY c DESC").all()
      .map((r) => ({ type: String(r.type || ""), label: Q_TYPE_LABELS[String(r.type || "")] || "其他题型", count: Number(r.c || 0) }))
      .filter((r) => r.count > 0);
  } catch { return []; }
};

export const buildAdminDashboardPayload = ({ dataDir, repoDir, store }) => {
  const db = getDb(dataDir);
  const content = store?.getContentCounts?.() || { bankCount: 0, questionCount: 0 };
  const subjects = safeCount(db, "SELECT COUNT(*) AS c FROM subjects");
  const users = safeCount(db, "SELECT COUNT(*) AS c FROM users");
  const admins = safeCount(db, "SELECT COUNT(*) AS c FROM users WHERE role = 'admin'");
  const disabledUsers = safeCount(db, "SELECT COUNT(*) AS c FROM users WHERE disabled = 1");
  const exams = safeCount(db, "SELECT COUNT(*) AS c FROM exams");
  const activeExams = safeCount(db, "SELECT COUNT(*) AS c FROM exams WHERE status = 'published'");
  const submissions = safeCount(db, "SELECT COUNT(*) AS c FROM exam_submissions");

  const posture = (() => { try { return getSecurityPostureSummary(dataDir) || {}; } catch { return {}; } })();
  const pSum = posture.summary || {};
  const backup = (() => { try { return getAutoBackupOverview(dataDir) || {}; } catch { return {}; } })();
  const metrics = (() => { try { return getHostMetricsSnapshot(dataDir)?.current || {}; } catch { return {}; } })();
  const audits = (() => { try { const r = listAuditLogs(dataDir, { limit: 5 }); return Array.isArray(r) ? r : (r?.logs || []); } catch { return []; } })();
  const serverErrors = (() => { try { return listServerErrors({ limit: 50 }) || []; } catch { return []; } })();
  const updateProbe = (() => { try { return getUpdateProbeSnapshot(repoDir) || {}; } catch { return {}; } })();

  let dbSizeBytes = 0;
  try { dbSizeBytes = fs.statSync(path.join(dataDir, "question-bank.db")).size; } catch { dbSizeBytes = 0; }

  const latestSnap = Array.isArray(backup.snapshots) && backup.snapshots.length ? backup.snapshots[0] : null;
  const baseScore = Number(posture.baseline?.score ?? 0);

  return {
    code: 200,
    counts: {
      subjects,
      banks: Number(content.bankCount || 0),
      questions: Number(content.questionCount || 0),
      users,
      students: Math.max(0, users - admins),
      admins,
      disabledUsers,
      exams,
      activeExams,
      submissions
    },
    pending: {
      recoveryRequests: countPendingRecoveryRequests(dataDir),
      unreadFeedback: countUnreadFeedback(dataDir),
      riskLogins24h: Number(pSum.riskLogins24h || 0),
      securityEvents24h: Number(pSum.securityEvents24h || 0),
      clientErrors24h: Number(pSum.frontendErrors || 0),
      serverErrors: serverErrors.length,
      updateBehindCount: Number(updateProbe.behindCount || 0)
    },
    posture: {
      onlineUsers: Number(pSum.onlineUsers || 0),
      onlineSessions: Number(pSum.onlineSessions || 0),
      logins24h: Number(pSum.logins24h || 0),
      baselineScore: baseScore,
      baselineMax: 100,
      baselineGrade: baseScore >= 85 ? "优良" : (baseScore >= 60 ? "中等" : "待加固")
    },
    trend7d: buildTrend7d(db),
    questionMix: buildQuestionMix(db),
    system: {
      version: APP_VERSION,
      versionStage: APP_VERSION_META.stage,
      uptimeSeconds: Math.floor(process.uptime()),
      dbSizeBytes,
      cpuPercent: Number(metrics.hostCpuPct ?? 0),
      memUsedPercent: Number(metrics.hostMemPct ?? 0),
      autoBackupEnabled: Boolean(backup.config?.enabled),
      backupCount: Array.isArray(backup.snapshots) ? backup.snapshots.length : 0,
      latestBackupName: latestSnap?.name || "",
      latestBackupAt: latestSnap?.mtime || ""
    },
    recentAudits: audits.map((a) => ({
      id: a.id,
      actor: a.actor || "admin",
      action: a.action || "",
      target: a.target || "",
      detail: a.detail || "",
      createdAt: a.createdAt || ""
    }))
  };
};
