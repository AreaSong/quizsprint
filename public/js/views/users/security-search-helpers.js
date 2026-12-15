/**
 * 安全中心各检索面板的 Spotlight 联想候选项构建器（统一结构化图标、副标题与状态徽章）。
 */
import { apiRequest } from "../../api.js";

const fmtMs = (n) => (n == null || Number.isNaN(Number(n)) ? "-" : (n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${Math.round(n)}ms`));

const pushUniq = (map, key, item) => {
  const k = String(key || "").trim().toLowerCase();
  if (!k || map.has(k)) return;
  map.set(k, item);
};

const nickPrefix = (u) => (u?.nickname && u.nickname !== u.username ? `${u.nickname} · ` : "");
const modelLabel = (x) => x?.deviceProfile?.primaryModel || [x?.deviceModel, x?.osDetail].filter(Boolean).join(" · ") || x?.device || "-";

/** 1. 前端性能监控：合并遥测活跃用户 + 在线会话/站内账号懒加载兜底候选 */
export const createTelemetrySuggestLoader = (getActiveUsers, signal) => {
  let extraCache = null;
  let extraPending = null;
  const loadExtra = async () => {
    if (extraCache) return extraCache;
    if (extraPending) return extraPending;
    extraPending = Promise.all([
      apiRequest("/api/admin/sessions", { signal }).catch(() => ({ sessions: [] })),
      apiRequest("/api/admin/users?page=1&pageSize=60", { signal }).catch(() => ({ users: [] }))
    ]).then(([s, u]) => (extraCache = { sessions: s.sessions || [], users: u.users || [] }))
      .finally(() => { extraPending = null; });
    return extraPending;
  };

  return async () => {
    const out = new Map();
    for (const u of (typeof getActiveUsers === "function" ? (getActiveUsers() || []) : [])) {
      const uname = u?.username || u?.user;
      if (!uname) continue;
      const isErr = Number(u.errors || 0) > 0;
      const isSlow = Boolean(u.isSlow);
      pushUniq(out, `u:${uname}`, {
        value: uname, label: uname, category: "遥测活跃", icon: "user",
        tone: isErr ? "bad" : (isSlow ? "warn" : "ok"),
        sub: `${nickPrefix({ username: uname, nickname: u.nickname })}${u.browser || "-"} · ${u.os || "-"} · LCP ${fmtMs(u.lcpP50)} · API ${fmtMs(u.apiP50)}`,
        badge: isErr ? `${u.errors} 异常` : (isSlow ? "疑似偏慢" : `${u.samples || 0} 采样`),
        hint: "回车锁定对比", priority: isErr ? 45 : (isSlow ? 35 : 28),
        keywords: `${uname} ${u.nickname || ""} ${u.browser || ""} ${u.os || ""} ${u.deviceId || ""}`
      });
      if (u.deviceId) {
        pushUniq(out, `d:${u.deviceId}`, {
          value: u.deviceId, label: u.deviceId, category: "活跃设备", icon: "device", tone: "accent",
          sub: `关联账号 ${uname} · ${u.browser || "-"} · ${u.os || "-"}`, badge: "按设备锁定",
          hint: "回车锁定设备", priority: 18, keywords: `${u.deviceId} ${uname} ${u.nickname || ""}`
        });
      }
    }
    const extra = await loadExtra();
    for (const s of extra.sessions) {
      if (s.username) {
        pushUniq(out, `u:${s.username}`, {
          value: s.username, label: s.username, category: "当前在线", icon: "user", tone: "ok",
          sub: `${nickPrefix(s)}${modelLabel(s)} · ${s.ip || "-"}`, badge: "在线", hint: "回车锁定",
          priority: 20, keywords: `${s.username} ${s.nickname || ""} ${s.deviceId || ""}`
        });
      }
      if (s.deviceId) {
        pushUniq(out, `d:${s.deviceId}`, {
          value: s.deviceId, label: s.deviceId, category: "在线设备", icon: "device", tone: "accent",
          sub: `${modelLabel(s)} · ${s.username || "-"}`, badge: "按设备锁定", hint: "回车锁定",
          priority: 12, keywords: `${s.deviceId} ${s.username || ""} ${s.deviceProfile?.primaryModel || ""}`
        });
      }
    }
    for (const u of extra.users) {
      if (!u.username) continue;
      pushUniq(out, `u:${u.username}`, {
        value: u.username, label: u.username, category: u.role === "admin" ? "超管" : "学员", icon: "user",
        tone: "accent", sub: `${nickPrefix(u)}${u.orgPath || u.groupName || "未分配组织"}`,
        hint: "回车锁定", priority: 8, keywords: `${u.username} ${u.nickname || ""} ${u.orgPath || ""}`
      });
    }
    return [...out.values()];
  };
};

/** 2. 安全关系反查弹窗：懒加载并缓存设备 / 账号 / IP 候选池 */
export const createRelationSuggestLoader = (signal) => {
  let cache = null;
  let pending = null;
  const ensureLoaded = async () => {
    if (cache) return cache;
    if (pending) return pending;
    pending = Promise.all([
      apiRequest("/api/admin/sessions", { signal }).catch(() => ({ sessions: [] })),
      apiRequest("/api/admin/login-logs/aggregate-devices?hours=168", { signal }).catch(() => ({ groups: [] })),
      apiRequest("/api/admin/login-logs/aggregate?hours=168", { signal }).catch(() => ({ groups: [] }))
    ]).then(([sesRes, devRes, ipRes]) => {
      const devices = new Map(); const users = new Map(); const ips = new Map();
      for (const s of (sesRes.sessions || [])) {
        if (s.username) {
          pushUniq(users, s.username, {
            value: s.username, label: s.username, category: "在线账号", icon: "user", tone: "ok",
            sub: `${nickPrefix(s)}${modelLabel(s)} · ${s.ip || "-"}`, badge: "在线", hint: "回车反查",
            priority: 28, keywords: `${s.username} ${s.nickname || ""} ${s.deviceId || ""} ${s.ip || ""}`, data: { relType: "user" }
          });
        }
        if (s.deviceId) {
          const isRisk = s.deviceGovernance?.trustLevel === "high_risk";
          pushUniq(devices, s.deviceId, {
            value: s.deviceId, label: s.deviceId, category: "在线设备", icon: "device", tone: isRisk ? "bad" : "accent",
            sub: `${modelLabel(s)} · ${s.username || "-"}`, badge: isRisk ? "高危设备" : "在线", hint: "回车反查",
            priority: isRisk ? 36 : 24, keywords: `${s.deviceId} ${s.deviceProfile?.primaryModel || ""} ${s.username || ""}`, data: { relType: "device" }
          });
        }
      }
      for (const g of (devRes.groups || [])) {
        if (!g.deviceId) continue;
        const isRisk = g.deviceGovernance?.trustLevel === "high_risk";
        pushUniq(devices, g.deviceId, {
          value: g.deviceId, label: g.deviceId, category: "设备", icon: "device",
          tone: isRisk ? "bad" : (g.uniqueUsers >= 2 ? "warn" : "accent"),
          sub: `${modelLabel(g)} · ${(g.usernames || []).slice(0, 3).join(", ")}`,
          badge: isRisk ? "高危" : `${g.uniqueUsers || 1} 人`, hint: "回车反查",
          priority: isRisk ? 34 : (g.uniqueUsers >= 2 ? 22 : 12),
          keywords: `${g.deviceId} ${g.deviceProfile?.primaryModel || ""} ${(g.usernames || []).join(" ")}`, data: { relType: "device" }
        });
        for (const u of (g.usernames || [])) {
          pushUniq(users, u, {
            value: u, label: u, category: "账号", icon: "user", tone: "accent",
            sub: `近期活跃于 ${g.deviceProfile?.primaryModel || g.deviceId} · ${g.location || "-"}`,
            badge: "近 7 天", hint: "回车反查", priority: 12, data: { relType: "user" }
          });
        }
      }
      for (const g of (ipRes.groups || [])) {
        if (!g.ip) continue;
        pushUniq(ips, g.ip, {
          value: g.ip, label: g.ip, category: "IP", icon: "ip", tone: g.failCount ? "warn" : "accent",
          sub: `${g.location || "未知归属"} · ${g.uniqueUsers || 0} 账号 · ${(g.usernames || []).slice(0, 3).join(", ")}`,
          badge: g.failCount ? `${g.failCount} 失败` : `${g.total || 0} 次`, hint: "回车反查",
          priority: g.failCount ? 24 : 14, keywords: `${g.ip} ${g.location || ""} ${(g.usernames || []).join(" ")}`, data: { relType: "ip" }
        });
      }
      return (cache = { device: [...devices.values()], user: [...users.values()], ip: [...ips.values()] });
    }).finally(() => { pending = null; });
    return pending;
  };

  return async (curType, query) => {
    const data = await ensureLoaded();
    const primary = data[curType] || [];
    if (!String(query || "").trim()) return primary;
    const others = Object.entries(data).filter(([k]) => k !== curType).flatMap(([, list]) => list);
    return [...primary.map((x) => ({ ...x, priority: (x.priority || 0) + 12 })), ...others];
  };
};

/** 3. 在线会话检索联想 */
export const buildSessionSuggestItems = (sessions = []) => {
  const out = new Map();
  const userCounts = new Map();
  for (const s of sessions) {
    if (s.username) userCounts.set(s.username, (userCounts.get(s.username) || 0) + 1);
  }
  for (const s of sessions) {
    if (s.username) {
      const cnt = userCounts.get(s.username) || 1;
      pushUniq(out, `u:${s.username}`, {
        value: s.username,
        label: s.username,
        category: "账号",
        icon: "user",
        tone: cnt > 1 ? "warn" : "ok",
        sub: `${s.nickname && s.nickname !== s.username ? `${s.nickname} · ` : ""}${s.deviceProfile?.primaryModel || s.deviceModel || s.device || "-"} · ${s.ip || "-"}`,
        badge: cnt > 1 ? `${cnt} 端在线` : "在线",
        hint: "回车筛选",
        priority: cnt > 1 ? 26 : 18,
        keywords: `${s.username} ${s.nickname || ""} ${s.deviceProfile?.primaryModel || ""} ${s.ip || ""} ${s.deviceId || ""}`
      });
    }
    const model = s.deviceProfile?.primaryModel || s.deviceModel;
    if (model) {
      pushUniq(out, `m:${model}`, {
        value: model,
        label: model,
        category: "机型",
        icon: "device",
        tone: s.deviceProfile ? "accent" : "",
        sub: `${s.osDetail || ""} · ${s.browserDetail || ""} · ${s.deviceId || ""}`.replace(/^ · | · $/g, ""),
        badge: s.deviceProfile ? "已建档" : "未建档",
        hint: "回车筛选",
        priority: 12
      });
    }
    if (s.ip) {
      pushUniq(out, `ip:${s.ip}`, {
        value: s.ip,
        label: s.ip,
        category: "IP",
        icon: "ip",
        tone: "accent",
        sub: `${s.ipLocation || "未知归属"} · ${s.username || "-"}`,
        hint: "回车筛选",
        priority: 10
      });
    }
    if (s.deviceId) {
      pushUniq(out, `d:${s.deviceId}`, {
        value: s.deviceId,
        label: s.deviceId,
        category: "设备ID",
        icon: "device",
        sub: `${model || "-"} · ${s.username || "-"}`,
        hint: "回车筛选",
        priority: 6
      });
    }
  }
  return [...out.values()];
};

/** 4. 登录轨迹 / IP聚合 / 设备聚合 检索联想 */
export const buildLoginLogSuggestItems = ({ mode = "detail", logs = [], groups = [] } = {}) => {
  const out = new Map();
  if (mode === "agg" || mode === "dev") {
    for (const g of groups) {
      if (mode === "dev" && g.deviceId) {
        const model = g.deviceProfile?.primaryModel || g.deviceModel || "";
        pushUniq(out, `d:${g.deviceId}`, {
          value: model || g.deviceId,
          label: model || g.deviceId,
          category: "设备",
          icon: "device",
          tone: g.deviceGovernance?.trustLevel === "high_risk" ? "bad" : (g.uniqueUsers >= 2 ? "warn" : "accent"),
          sub: `${g.deviceId} · ${(g.usernames || []).slice(0, 3).join(", ") || "-"} · ${g.location || "-"}`,
          badge: g.failCount ? `${g.failCount} 失败` : `${g.uniqueUsers || 1} 人`,
          hint: "回车筛选",
          priority: g.uniqueUsers >= 2 ? 24 : 14,
          keywords: `${g.deviceId} ${model} ${g.osDetail || ""} ${(g.usernames || []).join(" ")}`
        });
      } else if (g.ip) {
        pushUniq(out, `ip:${g.ip}`, {
          value: g.ip,
          label: g.ip,
          category: "IP",
          icon: "ip",
          tone: g.failCount ? "warn" : "accent",
          sub: `${g.location || "未知归属"} · ${(g.usernames || []).slice(0, 3).join(", ") || "-"}`,
          badge: g.failCount ? `${g.failCount} 失败` : `${g.uniqueUsers || 0} 人`,
          hint: "回车筛选",
          priority: g.failCount ? 22 : 14,
          keywords: `${g.ip} ${g.location || ""} ${(g.usernames || []).join(" ")}`
        });
      }
      for (const u of (g.usernames || []).slice(0, 3)) {
        pushUniq(out, `u:${u}`, { value: u, label: u, category: "账号", icon: "user", sub: `出现在 ${g.ip || g.deviceId}`, hint: "回车筛选", priority: 10 });
      }
    }
    return [...out.values()];
  }

  for (const l of logs) {
    if (l.username) {
      const hasRisk = (l.riskFlags || []).length > 0;
      const isFail = l.status !== "success";
      pushUniq(out, `u:${l.username}`, {
        value: l.username,
        label: l.username,
        category: "账号",
        icon: "user",
        tone: isFail ? "bad" : (hasRisk ? "warn" : "ok"),
        sub: `${l.nickname && l.nickname !== l.username ? `${l.nickname} · ` : ""}${l.deviceProfile?.primaryModel || l.deviceModel || "-"} · ${l.ip || "-"}`,
        badge: hasRisk ? l.riskFlags[0] : (isFail ? "含失败" : ""),
        hint: "回车筛选",
        priority: hasRisk ? 28 : (isFail ? 22 : 16),
        keywords: `${l.username} ${l.nickname || ""} ${l.ip || ""} ${l.deviceProfile?.primaryModel || ""}`
      });
    }
    const model = l.deviceProfile?.primaryModel;
    if (model) {
      pushUniq(out, `m:${model}`, {
        value: model,
        label: model,
        category: "已建档机型",
        icon: "device",
        tone: "accent",
        sub: `${l.deviceId || "-"} · ${l.osDetail || ""} · ${l.browserDetail || ""}`,
        hint: "回车筛选",
        priority: 14
      });
    }
    if (l.ip) {
      pushUniq(out, `ip:${l.ip}`, {
        value: l.ip,
        label: l.ip,
        category: "IP",
        icon: "ip",
        sub: `${l.location || "未知归属"} · ${l.username || "-"}`,
        hint: "回车筛选",
        priority: 12
      });
    }
    if (l.deviceId) {
      pushUniq(out, `d:${l.deviceId}`, {
        value: l.deviceId,
        label: l.deviceId,
        category: "设备ID",
        icon: "device",
        sub: `${model || l.deviceModel || "-"} · ${l.username || "-"}`,
        hint: "回车筛选",
        priority: 8
      });
    }
  }
  return [...out.values()];
};

/** 5. IP 规则联想 */
export const buildIpRuleSuggestItems = (rules = []) => {
  const TYPE_META = {
    blacklist: { label: "黑名单", tone: "bad" },
    whitelist: { label: "全局白名单", tone: "ok" },
    admin_whitelist: { label: "后台白名单", tone: "warn" }
  };
  return rules.map((r) => {
    const m = TYPE_META[r.ruleType] || { label: r.ruleType || "规则", tone: "accent" };
    return {
      value: r.cidr || "",
      label: r.cidr || "-",
      category: m.label,
      icon: "shield",
      tone: m.tone,
      sub: r.reason || "无备注",
      badge: r.hitCount ? `命中 ${r.hitCount}` : "",
      hint: "回车筛选",
      keywords: `${r.cidr || ""} ${r.reason || ""} ${m.label}`
    };
  });
};

/** 6. 安全事件联想 */
export const buildSecurityEventSuggestItems = (events = [], getEventLabel = (x) => x) => {
  const out = new Map();
  const typeCount = new Map();
  for (const ev of events) typeCount.set(ev.eventType, (typeCount.get(ev.eventType) || 0) + 1);
  for (const ev of events) {
    const zh = getEventLabel(ev.eventType);
    const tone = ev.severity === "high" ? "bad" : (ev.severity === "warn" ? "warn" : "accent");
    pushUniq(out, `t:${ev.eventType}`, {
      value: zh,
      label: zh,
      category: "事件类型",
      icon: "event",
      tone,
      sub: ev.detail || ev.path || ev.eventType,
      badge: `${typeCount.get(ev.eventType) || 1} 次`,
      hint: "回车筛选",
      priority: ev.severity === "high" ? 30 : 18,
      keywords: `${zh} ${ev.eventType || ""} ${ev.detail || ""}`
    });
    if (ev.ip) {
      pushUniq(out, `ip:${ev.ip}`, { value: ev.ip, label: ev.ip, category: "IP", icon: "ip", tone, sub: `${zh} · ${ev.username || "匿名"}`, hint: "回车筛选", priority: 14 });
    }
    if (ev.username) {
      pushUniq(out, `u:${ev.username}`, { value: ev.username, label: ev.username, category: "账号", icon: "user", tone, sub: `${zh} · ${ev.ip || "-"}`, hint: "回车筛选", priority: 16 });
    }
  }
  return [...out.values()];
};

/** 7. 审计日志联想 */
export const buildAuditSuggestItems = (logs = [], describeAction = (a) => ({ label: a, level: "normal" }), targetHints = {}) => {
  const out = new Map();
  for (const l of logs) {
    const desc = describeAction(l.action);
    const tone = desc.level === "danger" ? "bad" : (desc.level === "warn" ? "warn" : "accent");
    pushUniq(out, `a:${l.action}`, {
      value: desc.label,
      label: desc.label,
      category: "动作",
      icon: "action",
      tone,
      sub: `${l.actor || "-"} · ${targetHints[l.target] || l.target || "-"}`,
      badge: desc.level === "danger" ? "高危" : (desc.level === "warn" ? "策略" : ""),
      hint: "回车筛选",
      priority: desc.level === "danger" ? 28 : 16,
      keywords: `${desc.label} ${l.action || ""} ${l.target || ""}`
    });
    if (l.actor) {
      pushUniq(out, `actor:${l.actor}`, { value: l.actor, label: l.actor, category: "操作人", icon: "user", tone: "accent", sub: `最近：${desc.label} · ${l.ip || "-"}`, hint: "回车筛选", priority: 20 });
    }
    if (l.ip) {
      pushUniq(out, `ip:${l.ip}`, { value: l.ip, label: l.ip, category: "IP", icon: "ip", sub: `${l.actor || "-"} · ${desc.label}`, hint: "回车筛选", priority: 10 });
    }
    if (l.target) {
      pushUniq(out, `tgt:${l.target}`, { value: l.target, label: targetHints[l.target] || l.target, category: "对象", icon: "shield", sub: `${l.target} · ${desc.label}`, hint: "回车筛选", priority: 8, keywords: `${l.target} ${targetHints[l.target] || ""}` });
    }
  }
  return [...out.values()];
};

/** 8. 已建档机型库联想 */
export const buildDeviceProfileSuggestItems = (profiles = []) => {
  const out = new Map();
  for (const p of profiles) {
    pushUniq(out, `m:${p.deviceId}`, {
      value: p.primaryModel || p.deviceId,
      label: p.primaryModel || p.deviceId,
      category: p.brand || "机型",
      icon: "device",
      tone: "accent",
      sub: `${p.deviceId}${p.hardwareHash ? ` · ${p.hardwareHash}` : ""}${p.summary ? ` · ${p.summary}` : ""}`,
      badge: `命中 ${p.logHits || 0}`,
      hint: "回车筛选",
      priority: 18,
      keywords: `${p.primaryModel || ""} ${p.brand || ""} ${p.deviceId || ""} ${p.hardwareHash || ""}`
    });
  }
  return [...out.values()];
};

/** 9. 邀请码检索联想 */
export const buildInviteSuggestItems = (invites = []) => {
  const out = new Map();
  for (const inv of invites) {
    const active = Boolean(inv.enabled && !inv.expired && !inv.exhausted);
    const orgLabel = inv.orgPath || inv.groupName || "";
    pushUniq(out, `c:${inv.code}`, {
      value: inv.code,
      label: inv.code,
      category: "邀请码",
      icon: "key",
      tone: active ? "ok" : "bad",
      sub: `${orgLabel || "未绑定班级"}${inv.note ? ` · ${inv.note}` : ""}`,
      badge: active ? `${inv.usedCount || 0}/${inv.maxUses || "∞"}` : "已失效",
      hint: "回车筛选",
      priority: active ? 20 : 10,
      keywords: `${inv.code} ${orgLabel} ${inv.note || ""}`
    });
    if (orgLabel) {
      pushUniq(out, `o:${orgLabel}`, { value: orgLabel, label: orgLabel, category: "班级", icon: "org", sub: inv.code, hint: "回车筛选", priority: 14 });
    }
  }
  return [...out.values()];
};
