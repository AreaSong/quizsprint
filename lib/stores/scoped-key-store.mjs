import crypto from "node:crypto";
import { getDb } from "../core/db.mjs";
import { buildOrgPathInfo, loadOrgGraph } from "./org-store.mjs";
import { shanghaiNowIso } from "../core/shanghai-time.mjs";

const hashApiKey = (raw) => crypto.createHash("sha256").update(String(raw || "")).digest("hex");
const lastTouchMap = new Map();

const extractBearerOrApiKey = (req) => {
  const xKey = String(req?.headers?.["x-api-key"] || "").trim();
  if (xKey) return xKey;
  const auth = String(req?.headers?.authorization || "").trim();
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  return "";
};

export const listScopedApiKeys = (dataDir) => {
  const db = getDb(dataDir);
  const graph = loadOrgGraph(db);
  return db.prepare("SELECT * FROM scoped_api_keys ORDER BY created_at DESC").all().map((r) => {
    let scopeOrgIds = [];
    try { scopeOrgIds = JSON.parse(r.scope_org_ids_json || "[]"); } catch { scopeOrgIds = []; }
    const scopeLabels = scopeOrgIds.map((id) => buildOrgPathInfo(graph, id)?.pathLabel || id).filter(Boolean);
    return {
      id: r.id,
      name: r.name,
      keyPrefix: r.key_prefix,
      scopeOrgIds,
      scopeLabels,
      enabled: Boolean(r.enabled),
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at || ""
    };
  });
};

export const createScopedApiKey = (dataDir, { name, scopeOrgIds = [] } = {}) => {
  const cleanName = String(name || "").trim().slice(0, 40);
  if (!cleanName) return { error: "密钥名称不能为空" };
  const ids = [...new Set((Array.isArray(scopeOrgIds) ? scopeOrgIds : []).map((x) => String(x || "").trim()).filter(Boolean))];
  if (!ids.length) return { error: "请至少选择 1 个授权组织或班级节点" };
  const db = getDb(dataDir);
  const ph = ids.map(() => "?").join(",");
  const found = db.prepare(`SELECT id FROM org_units WHERE id IN (${ph})`).all(...ids).map((r) => r.id);
  if (!found.length) return { error: "所选组织节点不存在" };

  const rawKey = `ak_org_${crypto.randomBytes(18).toString("hex")}`;
  const id = `skey_${crypto.randomUUID().slice(0, 8)}`;
  const now = shanghaiNowIso();
  db.prepare(`
    INSERT INTO scoped_api_keys (id, name, key_hash, key_prefix, scope_org_ids_json, enabled, created_at)
    VALUES (?, ?, ?, ?, ?, 1, ?)
  `).run(id, cleanName, hashApiKey(rawKey), rawKey.slice(0, 14), JSON.stringify(found), now);

  return { ok: true, rawKey, key: listScopedApiKeys(dataDir).find((k) => k.id === id) };
};

export const toggleScopedApiKey = (dataDir, id, enabled) => {
  const res = getDb(dataDir).prepare("UPDATE scoped_api_keys SET enabled = ? WHERE id = ?").run(enabled ? 1 : 0, String(id || ""));
  return res.changes ? { ok: true } : { error: "密钥不存在" };
};

export const deleteScopedApiKey = (dataDir, id) => {
  const res = getDb(dataDir).prepare("DELETE FROM scoped_api_keys WHERE id = ?").run(String(id || ""));
  return res.changes ? { ok: true } : { error: "密钥不存在" };
};

/** 校验作用域受限 API Key 并返回有效授权节点列表（采用 SHA-256 摘要比对，不落盘明文） */
export const resolveScopedApiKeyFromReq = (req, dataDir) => {
  if (!dataDir) return null;
  const raw = extractBearerOrApiKey(req);
  if (!raw || !raw.startsWith("ak_org_")) return null;
  const db = getDb(dataDir);
  const row = db.prepare("SELECT id, name, scope_org_ids_json, enabled FROM scoped_api_keys WHERE key_hash = ?").get(hashApiKey(raw));
  if (!row || !row.enabled) return null;
  let scopeOrgIds = [];
  try { scopeOrgIds = JSON.parse(row.scope_org_ids_json || "[]"); } catch { scopeOrgIds = []; }
  const nowMs = Date.now();
  if (nowMs - (lastTouchMap.get(row.id) || 0) > 60 * 1000) {
    lastTouchMap.set(row.id, nowMs);
    try { db.prepare("UPDATE scoped_api_keys SET last_used_at = ? WHERE id = ?").run(shanghaiNowIso(), row.id); } catch { /* ignore */ }
  }
  return { id: row.id, name: row.name, scopeOrgIds };
};
