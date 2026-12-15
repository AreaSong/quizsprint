/**
 * 本地全量测试数据一键初始化脚本（npm run seed:full）
 * - 先自动将当前数据库完整备份至 data/backups/pre-seed-full-<timestamp>.db
 * - 保留原 admin 超管账号（密码不变），重置其余业务表并灌入 26 张表全链路测试数据
 * - 支持通过 DATA_DIR 环境变量指定独立测试目录
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getDb, withTx } from "../lib/core/db.mjs";
import { formatShanghaiDateTime } from "../lib/core/shanghai-time.mjs";
import { runAutoBackup, saveAutoBackupConfig } from "../lib/services/auto-backup.mjs";
import { createExamStore } from "../lib/stores/exam-store.mjs";
import { createStore } from "../lib/stores/store.mjs";
import { createUserStore } from "../lib/stores/user-store.mjs";
import { seedBanksAndQuestions } from "./seed-full/seed-banks-questions.mjs";
import { seedExamsAndSessions } from "./seed-full/seed-exams.mjs";
import { seedGovernanceAndSite } from "./seed-full/seed-governance.mjs";
import { seedLearningAndSocial } from "./seed-full/seed-learning-social.mjs";
import { seedOrgsAndUsers } from "./seed-full/seed-orgs-users.mjs";
import { seedTodoAndRoadmapMeta } from "./seed-full/seed-todo-meta.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "..", "data");
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
const BACKUPS_DIR = path.join(DATA_DIR, "backups");

const backupCurrentDb = (db) => {
  const dbFile = path.join(DATA_DIR, "question-bank.db");
  if (!fs.existsSync(dbFile)) return "";
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  const stamp = formatShanghaiDateTime(new Date()).replace(/[:\s]/g, "-");
  const outPath = path.join(BACKUPS_DIR, `pre-seed-full-${stamp}.db`);
  // 使用 VACUUM INTO 导出包含 WAL 最新提交的一体化干净快照
  const safeSqlPath = outPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${safeSqlPath}'`);
  return outPath;
};

const clearBusinessTables = (db, preservedAdminId) => {
  const tables = [
    "api_key_audit_logs",
    "audit_logs",
    "watermark_traces",
    "exam_sessions",
    "exam_submissions",
    "exams",
    "question_wrong_stats",
    "user_daily_stats",
    "user_progress",
    "user_message_blocks",
    "user_messages",
    "user_feedback",
    "user_sessions",
    "user_trusted_devices",
    "device_profiles",
    "scoped_api_keys",
    "invite_codes",
    "ip_rules",
    "ip_geo_cache",
    "security_events",
    "login_logs",
    "org_managers",
    "org_units",
    "questions",
    "banks",
    "subjects"
  ];
  withTx(db, () => {
    for (const tbl of tables) {
      db.prepare(`DELETE FROM ${tbl}`).run();
    }
    if (preservedAdminId) {
      db.prepare("DELETE FROM users WHERE id != ?").run(preservedAdminId);
      db.prepare("UPDATE users SET org_id = '', group_name = '' WHERE id = ?").run(preservedAdminId);
    } else {
      db.prepare("DELETE FROM users").run();
    }
    db.prepare("DELETE FROM kv_store WHERE key IN ('site_config', 'content_updates', 'user_seen_updates', 'exam_extra_attempts_v1', 'feature_policy_orgs', 'project_todo_override', 'todo_github_links_v1', 'todo_prefs_v1')").run();
  });

  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  for (const name of fs.readdirSync(UPLOADS_DIR)) {
    if (name.startsWith("demo-") || name.startsWith("seed-")) {
      fs.unlinkSync(path.join(UPLOADS_DIR, name));
    }
  }
};

const runSeedFull = () => {
  const db = getDb(DATA_DIR);
  const store = createStore(DATA_DIR);
  const userStore = createUserStore(DATA_DIR);
  const examStore = createExamStore(DATA_DIR);

  const backupPath = backupCurrentDb(db);
  const existingAdmin = db.prepare("SELECT id, username, nickname, role FROM users WHERE username = 'admin' LIMIT 1").get();

  clearBusinessTables(db, existingAdmin?.id || "");

  const { orgUnits, usersByName } = seedOrgsAndUsers(db, userStore, existingAdmin || null, UPLOADS_DIR);
  const { subjects, banks } = seedBanksAndQuestions(db, store, UPLOADS_DIR);
  const exams = seedExamsAndSessions(db, DATA_DIR, store, examStore, { banks, usersByName });
  seedLearningAndSocial(db, DATA_DIR, store, userStore, { banks, usersByName });
  seedGovernanceAndSite(db, DATA_DIR, { usersByName });
  seedTodoAndRoadmapMeta(db, DATA_DIR);

  // 配置定时备份策略并生成 1 份真实 .qsbak 含图备份快照，让「系统与维护 → 更新与灾备」直接有快照与状态记录
  saveAutoBackupConfig(DATA_DIR, { enabled: true, intervalHours: 24, keepCount: 7, format: "qsbak" });
  runAutoBackup(DATA_DIR, UPLOADS_DIR, { manual: true });

  const totalQuestions = db.prepare("SELECT COUNT(*) AS c FROM questions").get().c;
  const totalSubmissions = db.prepare("SELECT COUNT(*) AS c FROM exam_submissions").get().c;

  console.log("\n✅ QuizSprint 本地全量测试数据灌库完成！");
  if (backupPath) console.log(`📦 原库已自动备份至：${backupPath}`);
  console.log(`📊 数据概览：${orgUnits.length} 个组织节点 / ${Object.keys(usersByName).length} 个测试账号 / ${Object.keys(subjects).length} 个科目 / ${Object.keys(banks).length} 个题库（${totalQuestions} 题，0~9 全题型 + 10 大交互实验）/ ${Object.keys(exams).length} 场考试（${totalSubmissions} 份交卷）`);
  console.log("🔑 常用测试账号（除 admin 保留原密码外，其余测试账号统一密码：123456）：");
  console.log("   - 超管：admin（保留原密码；空库初始化时为 admin123）");
  console.log("   - 分级管理员：dean_cs（计院院长）、teacher_se（软工+数据2301兼管）、monitor_cs2301（计科2301学委）");
  console.log("   - 活跃学员：demo / stu_lin / stu_chen / stu_wang / stu_zhou / stu_sun / stu_xu 等 12 人");
  console.log("   - 边界账号：stu_disabled（禁用）、stu_locked（锁定）、stu_resetpwd（强制改密）、stu_hidden（隐身）、stu_unassigned（无组织）");
  console.log("🎫 邀请码：QS-2026-OPEN（全校）、CS2301-JOIN（计科2301）、USED-FULL-01（已满）、EXPIRED-2025（已过期）");
  console.log("📝 在线考场访问码（计算机网络随堂测验）：NET2026 | 加密题库解锁口令：QS2026\n");
};

runSeedFull();
