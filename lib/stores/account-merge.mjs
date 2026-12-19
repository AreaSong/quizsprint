/**
 * 双号安全合并与第三方身份换绑事务模块。
 * 场景：学员曾用第三方快捷登录建过临时号 A，后获学校分配正式学号 B，
 * 在已登录 B 且现场完成同一第三方 OAuth 授权后，可将 A 的刷题进度、错题、收藏、笔记与第三方绑定安全迁入 B。
 */
import { getDb, withTx } from "../core/db.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";
import { computeProgressCounts } from "./org-schema.mjs";
import { pruneUserSeenUpdates } from "./user-batch.mjs";

const mergeStringSet = (a, b) => [...new Set([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])])];

const mergeBankProgressJson = (targetRaw, sourceRaw) => {
  let t = {};
  let s = {};
  try { t = JSON.parse(targetRaw || "{}"); } catch { t = {}; }
  try { s = JSON.parse(sourceRaw || "{}"); } catch { s = {}; }
  const mergedNotes = { ...(s.notes && typeof s.notes === "object" ? s.notes : {}), ...(t.notes && typeof t.notes === "object" ? t.notes : {}) };
  const merged = {
    ...s,
    ...t,
    masteredIds: mergeStringSet(t.masteredIds, s.masteredIds),
    wrongIds: mergeStringSet(t.wrongIds, s.wrongIds),
    favoriteIds: mergeStringSet(t.favoriteIds, s.favoriteIds),
    doneIds: mergeStringSet(t.doneIds, s.doneIds),
    notes: mergedNotes,
    studySeconds: Math.max(0, Number(t.studySeconds || 0)) + Math.max(0, Number(s.studySeconds || 0)),
    lastStudiedAt: String(t.lastStudiedAt || "") >= String(s.lastStudiedAt || "") ? (t.lastStudiedAt || "") : (s.lastStudiedAt || "")
  };
  return merged;
};

/** 预检是否允许将 sourceUserId 合并进 targetUserId，并返回源账号摘要 */
export const inspectMergeCandidate = (dataDir, sourceUserId, targetUserId) => {
  const db = getDb(dataDir);
  if (!sourceUserId || !targetUserId || sourceUserId === targetUserId) {
    return { allowed: false, reason: "不能合并同一个账号" };
  }
  const src = db.prepare("SELECT id, username, nickname, role, disabled, group_name FROM users WHERE id = ?").get(sourceUserId);
  const dst = db.prepare("SELECT id, username, role, disabled FROM users WHERE id = ?").get(targetUserId);
  if (!src || !dst || dst.disabled) return { allowed: false, reason: "源账号或目标账号不存在" };
  if (src.role === "admin") return { allowed: false, reason: "该第三方账号已绑定管理员账号，禁止自助换绑或合并，请联系超管处理" };
  const conflictExam = db.prepare(`
    SELECT e1.exam_id FROM exam_submissions e1
    JOIN exam_submissions e2 ON e1.exam_id = e2.exam_id
    WHERE e1.user_id = ? AND e2.user_id = ? LIMIT 1
  `).get(sourceUserId, targetUserId);
  if (conflictExam) {
    return { allowed: false, reason: "两个账号在同一场正式考试中均有交卷记录，为保障成绩公平，禁止自助合并，请联系管理员处理" };
  }
  const progStat = db.prepare("SELECT COUNT(*) AS bankCnt, COALESCE(SUM(mastered_count), 0) AS mastered, COALESCE(SUM(notes_count), 0) AS notes FROM user_progress WHERE user_id = ?").get(sourceUserId);
  return {
    allowed: true,
    summary: {
      sourceUserId: src.id,
      username: src.username,
      nickname: src.nickname || src.username,
      groupName: src.group_name || "",
      bankCount: Number(progStat?.bankCnt || 0),
      masteredCount: Number(progStat?.mastered || 0),
      notesCount: Number(progStat?.notes || 0)
    }
  };
};

/** 单事务原子合并普通学员旧号到当前目标账号，并迁移第三方 OAuth 绑定 */
export const mergeStudentAccountAndTransferOAuth = (dataDir, { sourceUserId, targetUserId, provider, providerUid, profile = {} }) => {
  const db = getDb(dataDir);
  return withTx(db, () => {
    const check = inspectMergeCandidate(dataDir, sourceUserId, targetUserId);
    if (!check.allowed) return { error: check.reason };
    const dstSameProvider = db.prepare("SELECT id FROM user_oauth_identities WHERE user_id = ? AND provider = ?").get(targetUserId, provider);
    if (dstSameProvider) return { error: "当前账号已绑定同平台第三方身份，请先解绑后再合并" };
    const binding = db.prepare("SELECT id FROM user_oauth_identities WHERE user_id = ? AND provider = ? AND provider_uid = ?")
      .get(sourceUserId, provider, String(providerUid || ""));
    if (!binding) return { error: "源账号的第三方绑定状态已变更，请重试" };

    const now = shanghaiNowIso();
    // 1. 合并刷题进度（按题库并集）
    const srcProgs = db.prepare("SELECT * FROM user_progress WHERE user_id = ?").all(sourceUserId);
    let mergedBanks = 0;
    for (const sp of srcProgs) {
      const tp = db.prepare("SELECT * FROM user_progress WHERE user_id = ? AND bank_id = ?").get(targetUserId, sp.bank_id);
      if (!tp) {
        db.prepare(`
          INSERT INTO user_progress (user_id, bank_id, data_json, mastered_count, wrong_count, notes_count, counts_synced, study_seconds, last_studied_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(targetUserId, sp.bank_id, sp.data_json, sp.mastered_count, sp.wrong_count, sp.notes_count, sp.counts_synced, sp.study_seconds, sp.last_studied_at, now);
      } else {
        const mergedData = mergeBankProgressJson(tp.data_json, sp.data_json);
        const cnt = computeProgressCounts(mergedData);
        const studySec = Math.max(0, Number(tp.study_seconds || 0)) + Math.max(0, Number(sp.study_seconds || 0));
        const lastStudied = String(tp.last_studied_at || "") >= String(sp.last_studied_at || "") ? (tp.last_studied_at || "") : (sp.last_studied_at || "");
        db.prepare(`
          UPDATE user_progress SET data_json = ?, mastered_count = ?, wrong_count = ?, notes_count = ?, counts_synced = 1, study_seconds = ?, last_studied_at = ?, updated_at = ?
          WHERE user_id = ? AND bank_id = ?
        `).run(JSON.stringify(mergedData), cnt.masteredCount, cnt.wrongCount, cnt.notesCount, studySec, lastStudied, now, targetUserId, sp.bank_id);
      }
      mergedBanks += 1;
    }

    // 2. 合并每日学习统计
    const srcStats = db.prepare("SELECT * FROM user_daily_stats WHERE user_id = ?").all(sourceUserId);
    for (const st of srcStats) {
      db.prepare(`
        INSERT INTO user_daily_stats (user_id, stat_date, answered, correct, seconds, practice_seconds, recite_seconds, exam_seconds, search_seconds, active_sessions)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, stat_date) DO UPDATE SET
          answered = answered + excluded.answered,
          correct = correct + excluded.correct,
          seconds = seconds + excluded.seconds,
          practice_seconds = practice_seconds + excluded.practice_seconds,
          recite_seconds = recite_seconds + excluded.recite_seconds,
          exam_seconds = exam_seconds + excluded.exam_seconds,
          search_seconds = search_seconds + excluded.search_seconds,
          active_sessions = active_sessions + excluded.active_sessions
      `).run(targetUserId, st.stat_date, st.answered, st.correct, st.seconds, st.practice_seconds || 0, st.recite_seconds || 0, st.exam_seconds || 0, st.search_seconds || 0, st.active_sessions || 0);
    }

    // 3. 迁移不冲突的考试交卷记录、Passkey 与目标 OAuth 绑定
    db.prepare("UPDATE exam_submissions SET user_id = ? WHERE user_id = ?").run(targetUserId, sourceUserId);
    db.prepare("UPDATE user_passkeys SET user_id = ? WHERE user_id = ?").run(targetUserId, sourceUserId);
    db.prepare(`
      UPDATE user_oauth_identities
      SET user_id = ?, provider_username = ?, provider_name = ?, provider_email = ?, avatar_url = ?, last_used_at = ?
      WHERE id = ?
    `).run(
      targetUserId,
      String(profile.username || "").slice(0, 80),
      String(profile.name || "").slice(0, 80),
      String(profile.email || "").slice(0, 120),
      String(profile.avatar || "").slice(0, 300),
      now,
      binding.id
    );

    // 4. 清理旧账号残留并删除旧号
    for (const tbl of ["user_progress", "user_daily_stats", "user_sessions", "user_trusted_devices", "user_oauth_identities", "auth_challenges", "exam_sessions"]) {
      db.prepare(`DELETE FROM ${tbl} WHERE user_id = ?`).run(sourceUserId);
    }
    db.prepare("DELETE FROM scoped_api_keys WHERE owner_user_id = ?").run(sourceUserId);
    db.prepare("DELETE FROM users WHERE id = ?").run(sourceUserId);
    pruneUserSeenUpdates(db, [sourceUserId]);

    return { ok: true, mergedBanks, removedSourceUsername: check.summary.username };
  });
};
