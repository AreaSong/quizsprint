import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { reportClientExport } from "../../api-ext.js";
import { formatShanghaiDateTime, formatShanghaiIso, shanghaiNowParts } from "../../core/shanghai-time.js";
import { attachSearchSuggest } from "../../ui/search-suggest.js";
import { buildAuditSuggestItems } from "./security-search-helpers.js";

const formatAuditPreciseTime = (input) => {
  const iso = formatShanghaiIso(input);
  return iso ? `${iso.slice(0, 10)} ${iso.slice(11, 23)}` : (formatShanghaiDateTime(input) || "-");
};

export const AUDIT_ACTIONS = {
  "apikey.rotate": ["轮换系统 API Key", "warn"],
  "auth_methods.update": ["更新多登录方式配置", "warn"],
  "backup.auto_run": ["执行定时备份", "ok"],
  "backup.config": ["修改定时备份策略", "warn"],
  "backup.delete": ["删除备份快照", "danger"],
  "bank.clean_broken_images": ["清理题库失效图片", "warn"],
  "bank.deduplicate": ["题库智能去重", "warn"],
  "bank.delete": ["删除题库", "danger"],
  "bank.merge": ["合并题库", "warn"],
  "catalog.create": ["新建题库分类节点", "ok"],
  "catalog.update": ["编辑题库分类节点", "normal"],
  "catalog.delete": ["删除题库分类节点", "danger"],
  "content_update.add": ["发布内容更新动态", "ok"],
  "content_update.delete": ["删除内容动态", "danger"],
  "todo.update": ["编辑项目待办清单", "normal"],
  "todo.pull_local": ["拉取远程规划至本地", "ok"],
  "todo.remote_config": ["配置规划远程数据源", "warn"],
  "todo.sync_file": ["同步写回仓库 TODO.md", "warn"],
  "todo.asset_upload": ["上传待办规划截图", "ok"],
  "todo.prefs": ["修改规划视图与规则", "normal"],
  "todo.trash_clear": ["清空待办回收站", "danger"],
  "todo.from_feedback": ["用户反馈转为待办", "ok"],
  "todo.github_push": ["推送待办至 GitHub", "ok"],
  "user.deactivate_request": ["申请注销账号（冷静期）", "warn"],
  "user.deactivate_cancel": ["登录撤销账号注销", "ok"],
  "user.deactivate_policy": ["修改账号注销策略天数", "warn"],
  "user.deactivate_release": ["解除注销重注册冷却", "warn"],
  "user.self_delete": ["冷静期满彻底注销账号", "danger"],
  "db.maintain": ["清理压缩数据库", "normal"],
  "db.restore": ["热恢复数据库", "danger"],
  "db.restore_snapshot": ["从快照恢复数据库", "danger"],
  "device_profile.ai_identify": ["AI 研判设备机型", "ok"],
  "device_profile.delete": ["删除设备机型档案", "danger"],
  "device_profile.governance": ["设置设备治理标签", "warn"],
  "device_profile.import_batch": ["批量建档设备机型", "ok"],
  "device_profile.save": ["建档设备机型", "ok"],
  "device_profile.sync_signature": ["同步设备硬件签名", "ok"],
  "device_profile.update": ["更新设备机型档案", "warn"],
  "device_profile.verify": ["人工确认锁定设备机型", "ok"],
  "docs.votes_reset": ["重置文档满意度计数", "warn"],
  "exam.delete": ["删除考试", "danger"],
  "exam.extend_session": ["延长考生考场时间", "warn"],
  "exam.grade": ["整卷批阅评分", "normal"],
  "exam.grade_question": ["按题批阅评分", "normal"],
  "exam.grant_retake": ["准予考生重新补考", "warn"],
  "exam.submissions_clear": ["清空考试交卷记录", "danger"],
  "export.audit_csv": ["导出操作审计日志 CSV", "warn"],
  "export.bank_json": ["导出题库 JSON", "normal"],
  "export.bank_xlsx": ["导出题库 Excel", "normal"],
  "export.docs_print": ["打印/导出使用文档 PDF", "normal"],
  "export.exam_csv": ["导出考场成绩单 CSV", "warn"],
  "export.exam_xlsx": ["导出考场成绩矩阵 Excel", "warn"],
  "export.legal_pdf": ["下载法务合规 PDF", "normal"],
  "export.progress_json": ["导出个人学习进度备份", "normal"],
  "export.study_md": ["导出复习讲义 Markdown", "normal"],
  "export.study_print": ["打印/导出复习讲义 PDF", "normal"],
  "export.submissions_xlsx": ["导出个人成绩单 Excel", "normal"],
  "feedback.clear": ["清空用户反馈", "danger"],
  "feedback.delete": ["删除单条反馈", "danger"],
  "invite.create": ["新建班级邀请码", "ok"],
  "invite.delete": ["删除邀请码", "danger"],
  "ip_rule.add": ["添加 IP 规则", "ok"],
  "ip_rule.delete": ["移除 IP 规则", "danger"],
  "login_logs.clear": ["清空登录轨迹日志", "danger"],
  "maintenance.clean_orphans": ["清理孤儿附件文件", "warn"],
  "message.admin_send": ["群发站内管理通知", "ok"],
  "user.avatars_reset_all": ["重置全员头像", "warn"],
  "org.batch_create": ["批量建树组织", "ok"],
  "org.create": ["新建组织节点", "ok"],
  "org.delete": ["删除组织节点", "danger"],
  "org.feature_policy": ["修改组织功能策略", "warn"],
  "org.manager_invite": ["发送组织管理权限邀请", "ok"],
  "org.managers": ["指派组织管理员", "warn"],
  "org.request_review": ["审批组织加入/权限申请", "warn"],
  "org.subjects_update": ["配置组织课程包", "warn"],
  "org.update": ["编辑组织节点", "normal"],
  "question.batch_delete": ["批量删除试题", "danger"],
  "question.delete": ["删除试题", "danger"],
  "question.import": ["批量导入试题", "ok"],
  "registration.update": ["更新公网注册门禁", "warn"],
  "scoped_key.create": ["签发分级 API Key", "ok"],
  "scoped_key.delete": ["删除分级 API Key", "danger"],
  "scoped_key.rotate": ["轮换分级 API Key", "warn"],
  "security.2fa_admin_reset": ["超管强制解绑 2FA", "danger"],
  "security.2fa_disable": ["关闭 2FA 双因素认证", "warn"],
  "security.2fa_enable": ["启用 2FA 双因素认证", "ok"],
  "security.2fa_recovery_regen": ["重置 2FA 备用恢复码", "warn"],
  "security.events_clear": ["清空安全拦截日志", "danger"],
  "security.kick_all": ["全员应急强制下线", "danger"],
  "security.policy_update": ["更新安全风控策略", "warn"],
  "security.quick_action": ["执行风控一键处置", "danger"],
  "security.recovery_2fa_self_disable": ["凭恢复码自助解绑 2FA", "warn"],
  "security.recovery_appeal_auto_reset": ["可信设备高分核验自助改密", "warn"],
  "security.recovery_handle": ["处理账号找回申请", "warn"],
  "security.recovery_key_gen": ["生成/重置离线恢复密钥", "warn"],
  "security.recovery_key_reset_pwd": ["凭离线恢复密钥自助改密", "warn"],
  "service.mode_change": ["切换全站服务运行状态", "danger"],
  "session.revoke": ["强制踢出在线设备", "danger"],
  "site.feature_policy": ["更新全站默认策略", "warn"],
  "site.update": ["更新站点基础设置", "warn"],
  "subject.managers": ["指派学科管理员", "warn"],
  "system.bench_run": ["发起本机极限压测", "warn"],
  "system.capacity_baseline": ["校准本机压测容量基准", "ok"],
  "system.restart": ["重启后端服务", "warn"],
  "system.setup": ["初始化站点与超管", "ok"],
  "system.update": ["在线拉取代码更新", "warn"],
  "telemetry.clear": ["清空前端遥测缓冲", "danger"],
  "user.auth_unbind": ["强制解绑账号登录方式", "warn"],
  "user.batch_create": ["批量创建账号", "ok"],
  "user.batch_delete": ["批量删除账号", "danger"],
  "user.batch_disable": ["批量冻结账号", "warn"],
  "user.batch_enable": ["批量解封账号", "ok"],
  "user.batch_force_pwd": ["批量强制改密", "warn"],
  "user.batch_reset_password": ["批量重置密码", "warn"],
  "user.batch_set_group": ["批量调整班级", "normal"],
  "user.batch_subjects": ["批量分配/移除课程", "normal"],
  "user.create": ["新建账号", "ok"],
  "user.delete": ["删除账号", "danger"],
  "user.device_unbind": ["解绑信任设备", "warn"],
  "user.kick": ["强制下线账号", "danger"],
  "user.password_reset": ["重置账号密码", "warn"],
  "user.progress_clear": ["清空学员刷题进度", "danger"],
  "user.role": ["变更账号角色", "warn"],
  "user.roster_import": ["花名册批量导入账号", "ok"],
  "user.status": ["冻结/解封账号", "warn"],
  "user.unlock": ["解除账号登录锁定", "ok"],
  "wrong_stats.clear": ["清空全班错题聚合", "danger"]
};

const TARGET_HINTS = {
  open: "开放注册",
  invite: "凭邀请码",
  closed: "仅管理员开号",
  public: "公网直连",
  lan: "内网直连",
  local: "本地模式",
  all: "全站全体学员",
  orgs: "指定组织/班级",
  users: "指定学员",
  security_policy: "全局安全策略",
  site_feature_policy: "全站默认功能策略",
  auth_methods: "多方式登录配置",
  ALL: "全量数据"
};

const ACTION_GROUPS = [
  { value: "", label: "全部动作", prefixes: [] },
  { value: "user", label: "账号与权限", prefixes: ["user."] },
  { value: "org", label: "组织架构与策略", prefixes: ["org.", "scoped_key."] },
  { value: "invite", label: "邀请码与门禁", prefixes: ["invite.", "registration."] },
  { value: "security", label: "IP 与安全风控", prefixes: ["security.", "ip_rule.", "login_logs.", "device_profile.", "telemetry.", "auth_methods."] },
  { value: "session", label: "在线会话", prefixes: ["session."] },
  { value: "bank", label: "题库与试题", prefixes: ["bank.", "catalog.", "subject.", "question.", "wrong_stats."] },
  { value: "exam", label: "考试管理", prefixes: ["exam."] },
  { value: "export", label: "数据导出留痕", prefixes: ["export."] },
  { value: "system", label: "系统与灾备", prefixes: ["system.", "site.", "service.", "backup.", "db.", "apikey.", "feedback.", "content_update.", "todo.", "maintenance.", "message."] }
];

const describeAuditAction = (action = "") => {
  const hit = AUDIT_ACTIONS[action];
  if (hit) return { label: hit[0], level: hit[1] };
  if (/delete|clear|revoke|kick|restore/.test(action)) return { label: action, level: "danger" };
  if (/policy|update|role|status|password|disable|config/.test(action)) return { label: action, level: "warn" };
  return { label: action || "-", level: "normal" };
};

const formatTargetHtml = (target = "") => {
  const raw = String(target || "").trim();
  if (!raw) return '<span class="muted-text">-</span>';
  if (raw === "[object Object]") return '<span class="muted-text">分类节点（历史记录）</span>';
  const hint = TARGET_HINTS[raw];
  if (hint) {
    return `<button type="button" class="ll-pick-link js-aud-pick" data-q="${escapeHtml(raw)}" title="点击筛选此对象"><code>${escapeHtml(raw)}</code></button> <span class="muted-text" style="font-size:0.74rem;">(${escapeHtml(hint)})</span>`;
  }
  // 可读名称 + 括号内原始 ID（如《数据结构期末考》(ex_a421f351)）拆成主标题与浅灰小字编号
  const split = raw.match(/^(.+?)\s*\(([a-zA-Z0-9_.:/-]{3,32})\)$/);
  if (split) {
    return `<button type="button" class="ll-pick-link js-aud-pick" data-q="${escapeHtml(split[1].trim())}" title="完整对象：${escapeHtml(raw)}（点击筛选）" style="text-align:left;white-space:normal;word-break:break-word;"><span>${escapeHtml(split[1].trim())}</span> <code class="muted-text" style="font-size:0.72rem;">${escapeHtml(split[2])}</code></button>`;
  }
  const isBareCode = /^[a-zA-Z0-9_.:/@-]+$/.test(raw);
  const inner = isBareCode ? `<code>${escapeHtml(raw)}</code>` : `<span>${escapeHtml(raw)}</span>`;
  return `<button type="button" class="ll-pick-link js-aud-pick" data-q="${escapeHtml(raw)}" title="点击筛选此对象" style="text-align:left;white-space:normal;word-break:break-word;">${inner}</button>`;
};

const renderAuditRowsHtml = (logs, totalAll) => {
  if (!logs.length) {
    const msg = totalAll ? "没有匹配的审计记录，可调整筛选条件或清空关键词" : "暂无管理员操作审计记录";
    return `<tr class="inv-empty-row"><td colspan="6" class="muted-text" style="text-align:center;padding:24px;">${msg}</td></tr>`;
  }
  return logs.map((l) => {
    const { label, level } = describeAuditAction(l.action);
    const tagCls = level === "danger" ? "qs-tag--bad" : (level === "warn" ? "qs-tag--warn" : (level === "ok" ? "qs-tag--ok" : ""));
    const rowCls = level === "danger" ? "ll-row is-fail" : (level === "warn" ? "ll-row is-risk" : "");
    return `
      <tr class="${rowCls}" style="cursor:default;">
        <td data-label="时间" class="muted-text" style="white-space:nowrap;font-variant-numeric:tabular-nums;" title="东八区精确到毫秒：${escapeHtml(formatAuditPreciseTime(l.createdAt))}">${escapeHtml(formatAuditPreciseTime(l.createdAt))}</td>
        <td data-label="操作人">
          <button type="button" class="ll-pick-link js-aud-pick" data-q="${escapeHtml(l.actor || "")}" title="${escapeHtml(l.actor || "admin")}（点击筛选此操作人）" style="max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:block;">${escapeHtml(l.actor || "admin")}</button>
        </td>
        <td data-label="动作">
          <button type="button" class="ll-pick-link js-aud-pick-act" data-act="${escapeHtml(l.action || "")}" title="原码：${escapeHtml(l.action || "-")}（点击筛选此类动作）">
            <span class="qs-tag ${tagCls}">${escapeHtml(label)}</span>
          </button>
        </td>
        <td data-label="对象">${formatTargetHtml(l.target)}</td>
        <td data-label="详情" class="muted-text" title="${escapeHtml(l.detail || "")}">${escapeHtml(l.detail || "-")}</td>
        <td data-label="IP">
          ${l.ip ? `<button type="button" class="ll-pick-link js-aud-pick" data-q="${escapeHtml(l.ip)}" title="点击筛选此 IP"><code>${escapeHtml(l.ip)}</code></button>` : '<span class="muted-text">-</span>'}
        </td>
      </tr>
    `;
  }).join("");
};

const exportAuditCsv = (rows) => {
  if (!rows.length) return showToast("当前没有可导出的审计日志", "bad");
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csv = [
    "时间,操作人,动作名称,动作编码,对象,详情,IP",
    ...rows.map((l) => [`${formatAuditPreciseTime(l.createdAt)}\t`, l.actor, describeAuditAction(l.action).label, l.action, l.target, l.detail, l.ip].map(esc).join(","))
  ].join("\n");
  const { date, time } = shanghaiNowParts();
  const stamp = `${date}-${time.replace(/:/g, "")}`;
  const blob = new Blob([`\uFEFF${csv}\n`], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `quizsprint-audit-logs-${stamp}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  reportClientExport("export.audit_csv", "操作审计日志", `导出审计日志 CSV · 共 ${rows.length} 条`);
  showToast(`已导出 ${rows.length} 条审计日志`, "ok");
};

/** 挂载「安全中心 → 审计日志」全高检索面板（动作中文化、风险色标、快筛与固定列宽） */
export const mountAuditLogsPanel = async (host, { signal } = {}) => {
  if (!host) return;
  host.innerHTML = `
    <div class="ll-toolbar">
      <div id="aud-stats" class="row-gap" style="gap:5px;flex-wrap:wrap;"></div>
      <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
        <select id="aud-group" class="manage-select-sm" style="min-width:128px;" aria-label="按动作类别筛选">
          ${ACTION_GROUPS.map((g) => `<option value="${escapeHtml(g.value)}">${escapeHtml(g.label)}</option>`).join("")}
        </select>
        <input id="aud-kw" type="search" placeholder="搜操作人 / 动作 / 对象 / IP…" style="min-width:210px;height:32px;font-size:0.8125rem;">
        <button type="button" id="aud-reset" class="qs-btn qs-btn--ghost qs-btn--sm" hidden>重置</button>
        <button type="button" id="aud-apikey-logs" class="qs-btn qs-btn--soft qs-btn--sm">API Key 调用日志</button>
        <button type="button" id="aud-export" class="qs-btn qs-btn--ghost qs-btn--sm">导出 CSV</button>
        <button type="button" id="aud-refresh" class="qs-btn qs-btn--secondary qs-btn--sm">刷新</button>
      </div>
    </div>
    <div class="admin-table-wrap view-scroll" style="flex:1;min-height:0;">
      <table class="data-table mobile-card-table ll-fixed-table" style="margin-top:0;">
        <thead><tr><th style="width:186px;">时间（精确到毫秒）</th><th style="width:15%;">操作人</th><th style="width:16%;">动作</th><th style="width:19%;">对象</th><th>详情</th><th style="width:118px;">IP</th></tr></thead>
        <tbody id="aud-tbody"><tr><td colspan="6" class="muted-text">加载中...</td></tr></tbody>
      </table>
    </div>
  `;

  let allLogs = [];
  let visibleLogs = [];
  let riskFilter = "all"; // all | danger | warn
  let exactAction = "";
  const groupSel = host.querySelector("#aud-group");
  const kwInput = host.querySelector("#aud-kw");
  const resetBtn = host.querySelector("#aud-reset");
  const statsEl = host.querySelector("#aud-stats");
  const tbody = host.querySelector("#aud-tbody");

  const renderLocal = () => {
    const grp = ACTION_GROUPS.find((g) => g.value === groupSel.value);
    const kw = kwInput.value.trim().toLowerCase();
    const base = allLogs.filter((l) => {
      if (exactAction && l.action !== exactAction) return false;
      if (grp?.prefixes?.length && !grp.prefixes.some((p) => String(l.action || "").startsWith(p))) return false;
      if (!kw) return true;
      const zh = describeAuditAction(l.action).label;
      return `${l.actor || ""} ${l.action || ""} ${zh} ${l.target || ""} ${TARGET_HINTS[l.target] || ""} ${l.detail || ""} ${l.ip || ""}`.toLowerCase().includes(kw);
    });
    const dangerCnt = base.filter((l) => describeAuditAction(l.action).level === "danger").length;
    const warnCnt = base.filter((l) => describeAuditAction(l.action).level === "warn").length;
    const exportCnt = base.filter((l) => String(l.action || "").startsWith("export.")).length;
    visibleLogs = base.filter((l) => {
      if (riskFilter === "export") return String(l.action || "").startsWith("export.");
      const lv = describeAuditAction(l.action).level;
      if (riskFilter === "danger") return lv === "danger";
      if (riskFilter === "warn") return lv === "warn";
      return true;
    });
    statsEl.innerHTML = `
      <button type="button" class="ll-stat-btn ${riskFilter === "all" ? "is-active" : ""}" data-rf="all">全部 ${base.length}</button>
      <button type="button" class="ll-stat-btn ${dangerCnt ? "is-bad" : ""} ${riskFilter === "danger" ? "is-active" : ""}" data-rf="danger">高危删除 ${dangerCnt}</button>
      <button type="button" class="ll-stat-btn ${warnCnt ? "is-warn" : ""} ${riskFilter === "warn" ? "is-active" : ""}" data-rf="warn">策略变更 ${warnCnt}</button>
      <button type="button" class="ll-stat-btn ${riskFilter === "export" ? "is-active" : ""}" data-rf="export">数据导出 ${exportCnt}</button>
      ${exactAction ? `<span class="qs-tag">已锁定：${escapeHtml(describeAuditAction(exactAction).label)}</span>` : ""}
    `;
    resetBtn.hidden = !(kw || groupSel.value || exactAction);
    tbody.innerHTML = renderAuditRowsHtml(visibleLogs, allLogs.length);
  };

  const reload = async () => {
    try {
      const res = await apiRequest("/api/admin/audit-logs?limit=300", { fresh: true, signal });
      if (signal?.aborted) return;
      allLogs = res.logs || [];
      renderLocal();
    } catch (err) {
      if (!signal?.aborted) showToast(err.message, "bad");
    }
  };

  statsEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-rf]");
    if (!btn) return;
    riskFilter = btn.dataset.rf;
    renderLocal();
  }, { signal });
  const kwSuggest = attachSearchSuggest(kwInput, {
    getItems: () => buildAuditSuggestItems(allLogs, describeAuditAction, TARGET_HINTS),
    onSelect: renderLocal,
    onClear: renderLocal,
    emptyTitle: "高频审计动作 / 操作人 / 对象",
    defaultHint: "回车筛选",
    signal
  });
  let kwTimer = null;
  signal?.addEventListener("abort", () => clearTimeout(kwTimer), { once: true });
  groupSel.addEventListener("change", () => { exactAction = ""; renderLocal(); }, { signal });
  kwInput.addEventListener("input", () => { clearTimeout(kwTimer); kwTimer = setTimeout(renderLocal, 120); }, { signal });
  kwInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && kwInput.value) { e.preventDefault(); clearTimeout(kwTimer); kwInput.value = ""; kwSuggest?.syncClear(); renderLocal(); }
  }, { signal });
  resetBtn.addEventListener("click", () => { clearTimeout(kwTimer); kwInput.value = ""; kwSuggest?.syncClear(); groupSel.value = ""; exactAction = ""; riskFilter = "all"; renderLocal(); }, { signal });
  host.querySelector("#aud-apikey-logs")?.addEventListener("click", async () => {
    const { openApiKeyLogsModal } = await import("./api-key-logs-modal.js");
    openApiKeyLogsModal();
  }, { signal });
  host.querySelector("#aud-refresh").addEventListener("click", reload, { signal });
  host.querySelector("#aud-export").addEventListener("click", () => exportAuditCsv(visibleLogs), { signal });

  tbody.addEventListener("click", (e) => {
    const pick = e.target.closest(".js-aud-pick");
    if (pick) { kwInput.value = pick.dataset.q || ""; kwSuggest?.syncClear(); renderLocal(); return; }
    const actBtn = e.target.closest(".js-aud-pick-act");
    if (actBtn) { exactAction = exactAction === actBtn.dataset.act ? "" : (actBtn.dataset.act || ""); groupSel.value = ""; renderLocal(); }
  }, { signal });

  await reload();
};
