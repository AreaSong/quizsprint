import { apiRequest, buildBankOptionsHtml, clearApiCache, escapeHtml, getCloudUser, getFeaturePolicy, replaceLocalBankCache, saveGlobalSettings, showToast } from "../../api.js";
import { sessionRemovePrefix } from "../../core/storage.js";
import { applyAppearance } from "../../features/appearance/appearance.js";
import { syncUpdateRedDots } from "../../features/shell/update-notice.js";
import { exportMyProgressJson, triggerImportMyProgress } from "../../features/shell/site-shell.js";
import { renderSwitchHtml } from "../../ui/controls.js";
import { bindModalBackdropClose, openConfirmDialog, openFormDialog, openStaticModal } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";

const SHORTCUT_ITEMS = [
  ["← / →", "切换上一题 / 下一题"],
  ["1 - 9 / A - I", "快速选择对应选项"],
  ["Enter", "提交多选题 / 填完填空提交 / 答完进下一题"],
  ["Space", "背题模式揭晓遮罩 / 主观题翻看参考答案"],
  ["F", "收藏或取消收藏当前题目"],
  ["M", "斩题或取消斩题当前题目"],
  ["R", "快速切换背题模式"],
  ["I", "呼出当前题目 AI 解析"],
  ["1 / 2 / 3（主观题揭晓后）", "快速自评：秒会·斩题 / 模糊·12h 再背 / 不会·入错题"],
  ["Ctrl / Cmd + Enter", "简答题 / 实操题输入框快速提交"],
  ["Esc", "关闭弹窗、面板或退出专注模式"]
];

export const openShortcutsModal = (modalEl, signal) => {
  if (!modalEl) return;
  const mc = new AbortController();
  modalEl.innerHTML = `
    <div class="modal-card" style="max-width:520px;width:min(92vw,520px);">
      <div class="modal-head" style="margin-bottom:12px;">
        <h3 style="margin:0;font-size:1rem;">键盘快捷键速查</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-close-kbd">关闭</button>
      </div>
      <div class="acct-kbd-list">
        ${SHORTCUT_ITEMS.map(([k, desc]) => `<div class="acct-kbd-row"><span class="acct-kbd-desc">${escapeHtml(desc)}</span><kbd class="acct-kbd">${escapeHtml(k)}</kbd></div>`).join("")}
      </div>
    </div>
  `;
  openStaticModal(modalEl);
  const close = bindModalBackdropClose(modalEl, () => { mc.abort(); modalEl.hidden = true; modalEl.innerHTML = ""; }, { signal });
  modalEl.querySelector(".js-close-kbd")?.addEventListener("click", close, { signal: mc.signal });
};

const openResetBankModal = async (modalEl, banks, ctx, signal) => {
  if (!modalEl || !banks?.length) return showToast("当前没有可重置的题库", "bad");
  const mc = new AbortController();
  modalEl.innerHTML = `
    <div class="modal-card" style="max-width:460px;width:min(92vw,460px);">
      <div class="modal-head" style="margin-bottom:10px;">
        <h3 style="margin:0;font-size:1rem;">重置单题库学习进度</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-close-rb">关闭</button>
      </div>
      <p class="muted-text" style="margin:0 0 12px;font-size:0.8125rem;">将清空所选题库的作答记录、错题标记与斩题状态，适合整库二刷。</p>
      <div style="display:flex;flex-direction:column;gap:10px;">
        <label style="display:flex;flex-direction:column;gap:4px;font-size:0.8125rem;">
          <span>选择目标题库</span>
          <select id="acct-rb-select">${buildBankOptionsHtml(banks, ctx.activeBankId || banks[0]?.id, { showCount: true })}</select>
        </label>
        ${renderSwitchHtml({ id: "acct-rb-notes", label: "保留本题库的全部笔记", checked: true, variant: "row", className: "acct-pref-row", wrapAttrs: 'style="padding:2px 0;"' })}
        ${renderSwitchHtml({ id: "acct-rb-favs", label: "保留本题库的全部收藏", checked: true, variant: "row", className: "acct-pref-row", wrapAttrs: 'style="padding:2px 0;"' })}
      </div>
      <div class="row-gap" style="justify-content:flex-end;gap:8px;margin-top:16px;">
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-close-rb">取消</button>
        <button type="button" id="acct-rb-submit" class="qs-btn qs-btn--danger qs-btn--sm">确认重置</button>
      </div>
    </div>
  `;
  openStaticModal(modalEl);
  const close = bindModalBackdropClose(modalEl, () => { mc.abort(); modalEl.hidden = true; modalEl.innerHTML = ""; }, { signal });
  modalEl.querySelectorAll(".js-close-rb").forEach((b) => b.addEventListener("click", close, { signal: mc.signal }));
  modalEl.querySelector("#acct-rb-submit")?.addEventListener("click", async () => {
    const bankId = modalEl.querySelector("#acct-rb-select")?.value;
    if (!bankId) return;
    try {
      const res = await apiRequest(`/api/user/banks/${encodeURIComponent(bankId)}/reset`, {
        method: "POST",
        body: JSON.stringify({
          keepNotes: Boolean(modalEl.querySelector("#acct-rb-notes")?.checked),
          keepFavorites: Boolean(modalEl.querySelector("#acct-rb-favs")?.checked)
        })
      });
      if (signal.aborted) return;
      if (res.bankData) replaceLocalBankCache(bankId, res.bankData);
      clearApiCache("/api/stats");
      close();
      showToast("已重置该题库学习进度", "ok");
    } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
  }, { signal: mc.signal });
};

/** 独立子页「数据与维护」（#account?tab=data） */
export const renderDataTabHtml = (ctx = {}) => {
  const policy = getFeaturePolicy();
  const transferMode = ctx.isAdmin ? "self_signed" : (policy.progressTransferMode || "self_signed");
  const canBankReset = Boolean(ctx.isAdmin || policy.allowUserBankReset !== false);
  const transferDesc = transferMode === "off"
    ? "管理员已关闭当前组织的学习进度导入与导出功能。"
    : (transferMode === "export_only"
      ? "当前组织策略仅允许导出个人离线留档，已关闭学习进度导入。"
      : "导出文件自动附带本账号防篡改签名，仅支持本账号跨设备恢复，防止跨账号代导入。");
  const hasBanks = Boolean(ctx.banks?.length);
  const isBuiltInAdmin = String(getCloudUser()?.username || "").toLowerCase() === "admin";
  return `
    <div class="acct-section acct-section--first acct-span-full">
      <div class="acct-hero-strip" style="border-top:0;">
        <button type="button" class="acct-hero-chip is-btn" id="acct-asset-mastered-btn" title="点击前往已斩题本">
          <span class="acct-hero-chip-lbl">已斩题</span>
          <strong class="acct-hero-chip-val" id="acct-asset-mastered">-</strong>
        </button>
        <button type="button" class="acct-hero-chip is-btn" id="acct-asset-wrong-btn" title="点击前往我的错题本">
          <span class="acct-hero-chip-lbl">待攻克错题</span>
          <strong class="acct-hero-chip-val" id="acct-asset-wrong">-</strong>
        </button>
        <button type="button" class="acct-hero-chip is-btn" id="acct-asset-notes-btn" title="点击前往笔记与复习讲义">
          <span class="acct-hero-chip-lbl">个人笔记</span>
          <strong class="acct-hero-chip-val" id="acct-asset-notes">-</strong>
        </button>
        <div class="acct-hero-chip">
          <span class="acct-hero-chip-lbl">浏览器本地占用</span>
          <strong class="acct-hero-chip-val" id="acct-asset-storage">-</strong>
        </div>
      </div>
    </div>

    <div class="acct-section">
      <span class="acct-group-lbl">${iconSvg("layers", 14)}<span>云端同步与数据留痕</span></span>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>云端数据同步</strong>
          <span class="muted-text">刷题进度、偏好设置与彩蛋成就默认自动同步；多设备切换后可手动拉取最新状态。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-sync-now" class="qs-btn qs-btn--secondary qs-btn--sm">立即同步</button>
        </div>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>数据导出留痕与合规</strong>
          <span class="muted-text">所有个人数据导出均记录东八区毫秒级留痕，支持随时核查或查阅《隐私政策》。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-go-traces" class="qs-btn qs-btn--secondary qs-btn--sm">导出留痕 →</button>
          <button type="button" id="acct-privacy" class="qs-btn qs-btn--ghost qs-btn--sm">隐私政策 ↗</button>
        </div>
      </div>
    </div>

    <div class="acct-section">
      <span class="acct-group-lbl">${iconSvg("copy", 14)}<span>防篡改备份与导出</span></span>
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <strong>学习进度备份（JSON）</strong>
            ${transferMode === "export_only" ? '<span class="qs-tag">仅允许导出</span>' : ""}
            ${transferMode === "off" ? '<span class="qs-tag">组织已禁用</span>' : ""}
          </div>
          <span class="muted-text">${escapeHtml(transferDesc)}</span>
        </div>
        <div class="acct-row-ctrl">
          ${transferMode !== "off" ? '<button type="button" id="acct-exp" class="qs-btn qs-btn--secondary qs-btn--sm">导出进度</button>' : ""}
          ${transferMode === "self_signed" ? '<button type="button" id="acct-imp" class="qs-btn qs-btn--secondary qs-btn--sm">导入进度</button>' : ""}
        </div>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>个人考试成绩单（Excel）</strong>
          <span class="muted-text">将你在本平台提交过的全部正式/模拟考成绩导出为标准 .xlsx 表格留档。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-exp-subs" class="qs-btn qs-btn--secondary qs-btn--sm">导出成绩单</button>
        </div>
      </div>
    </div>

    <div class="acct-section acct-danger-section acct-span-full">
      <span class="acct-group-lbl">${iconSvg("alert", 14)}<span>重置与本地维护</span></span>
      ${hasBanks ? `
        <div class="acct-row">
          <div class="acct-row-text">
            <div class="row-gap" style="gap:6px;">
              <strong>重置单个题库进度</strong>
              ${canBankReset ? "" : '<span class="qs-tag">组织已禁用</span>'}
            </div>
            <span class="muted-text">${canBankReset ? "清空指定题库的作答、错题与斩题记录以重新二刷（重置前自动存 30 天快照进回收站，可随时反悔恢复）。" : "管理员已关闭当前组织的题库进度重置权限。"}</span>
          </div>
          <div class="acct-row-ctrl">
            ${canBankReset ? '<button type="button" id="acct-reset-bank" class="qs-btn qs-btn--sm acct-danger-btn">选择题库重置</button>' : ""}
          </div>
        </div>
      ` : ""}
      <div class="acct-row">
        <div class="acct-row-text">
          <strong>清理缓存与恢复默认偏好</strong>
          <span class="muted-text">清理本地临时缓存或将刷题与外观偏好还原为默认值，不会删除云端学习数据与成就装扮。</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-clear-cache" class="qs-btn qs-btn--secondary qs-btn--sm">清理本地缓存</button>
          <button type="button" id="acct-reset-prefs" class="qs-btn qs-btn--sm acct-danger-btn">恢复默认偏好</button>
        </div>
      </div>
      <div class="acct-row">
        <div class="acct-row-text">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <strong>注销我的账号</strong>
            <span id="acct-deact-cool-tag" class="qs-tag ${isBuiltInAdmin ? "" : "qs-tag--warn"}">${isBuiltInAdmin ? "系统保护" : "7 天冷静期"}</span>
            <span id="acct-deact-cd-tag" class="qs-tag" ${isBuiltInAdmin ? "hidden" : ""}>注销后 30 天重注册冷却</span>
          </div>
          <span id="acct-deact-desc" class="muted-text">${isBuiltInAdmin ? "系统初始超级管理员（admin）受永久保护，不可注销账号。" : "申请后立即退出所有设备并进入 7 天冷静期，期间重新登录可自动撤销；期满彻底清除个人数据，原用户名 30 天内不可重注册。"}</span>
        </div>
        <div class="acct-row-ctrl">
          <button type="button" id="acct-deactivate" class="qs-btn qs-btn--sm acct-danger-btn" ${isBuiltInAdmin ? 'disabled title="系统初始超级管理员（admin）受永久保护，不可注销账号"' : ""}>申请注销账号</button>
        </div>
      </div>
    </div>
  `;
};

export const bindDataTab = (container, ctx, signal) => {
  const modalEl = container.querySelector("#acct-modal");
  container.querySelector("#acct-sync-now")?.addEventListener("click", async () => {
    try { clearApiCache(); await ctx.onAuthChanged?.(); if (!signal.aborted) showToast("已从云端拉取最新进度与偏好", "ok"); }
    catch (err) { if (!signal.aborted) showToast(err.message || "同步失败", "bad"); }
  }, { signal });
  container.querySelector("#acct-asset-mastered-btn")?.addEventListener("click", () => ctx.onNavigate?.("learning", { tab: "mastered" }), { signal });
  container.querySelector("#acct-asset-wrong-btn")?.addEventListener("click", () => ctx.onNavigate?.("learning", { tab: "wrong" }), { signal });
  container.querySelector("#acct-asset-notes-btn")?.addEventListener("click", () => ctx.onNavigate?.("learning", { tab: "notes" }), { signal });
  container.querySelector("#acct-go-traces")?.addEventListener("click", () => {
    container.querySelector('.acct-nav-btn[data-tab="devices"]')?.click();
  }, { signal });
  container.querySelector("#acct-privacy")?.addEventListener("click", () => ctx.onNavigate?.("legal", { tab: "privacy" }), { signal });
  container.querySelector("#acct-exp")?.addEventListener("click", () => exportMyProgressJson(), { signal });
  container.querySelector("#acct-imp")?.addEventListener("click", () => triggerImportMyProgress(async () => { await ctx.onAuthChanged?.(); }), { signal });
  container.querySelector("#acct-exp-subs")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await fetch("/api/user/submissions/export.xlsx", { credentials: "same-origin" });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.msg || "暂无可导出的考试成绩记录");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const cd = res.headers.get("content-disposition") || "";
      const m = cd.match(/filename\*=UTF-8''([^;]+)/i);
      a.download = m ? decodeURIComponent(m[1]) : "QuizSprint-考试成绩单.xlsx";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast("个人考试成绩单 Excel 已开始下载", "ok");
    } catch (err) {
      if (!signal.aborted) showToast(err.message || "导出成绩单失败", "bad");
    } finally {
      if (!signal.aborted) btn.disabled = false;
    }
  }, { signal });
  container.querySelector("#acct-reset-bank")?.addEventListener("click", () => openResetBankModal(modalEl, ctx.banks || [], ctx, signal), { signal });
  container.querySelector("#acct-clear-cache")?.addEventListener("click", () => {
    clearApiCache();
    sessionRemovePrefix("qs_");
    showToast("已清理本地接口与会话缓存", "ok");
  }, { signal });
  container.querySelector("#acct-reset-prefs")?.addEventListener("click", async () => {
    const ok = await openConfirmDialog({
      title: "恢复默认偏好",
      message: "将重置刷题习惯、自动解析、背题遮罩、主题外观与更新提示设置为出厂默认值，不影响你的做题记录、错题本与成就装扮。",
      confirmText: "恢复默认",
      danger: true
    });
    if (!ok || signal.aborted) return;
    saveGlobalSettings({
      reciteMode: false, reciteMask: false, showAnalysis: false, autoNext: true, shuffleOptions: false, eyeCare: false,
      theme: "bay", accent: "theme", ambient: "soft", fontScale: "normal", density: "normal", immersive: false,
      asideCollapsed: false, notesCollapsed: null, strategy: "default", wrongClearStreak: 1, eggMode: "full",
      autoPopupUpdates: false, showUpdateDot: false, reducedMotion: false
    });
    applyAppearance(false);
    syncUpdateRedDots();
    showToast("已恢复默认偏好设置并同步", "ok");
  }, { signal });
  let deactPolicy = { coolingDays: 7, cooldownDays: 30, canDeactivate: true, blockReason: "" };
  const syncDeactPolicyUi = () => {
    const coolTag = container.querySelector("#acct-deact-cool-tag");
    const cdTag = container.querySelector("#acct-deact-cd-tag");
    const descEl = container.querySelector("#acct-deact-desc");
    const btn = container.querySelector("#acct-deactivate");
    const { coolingDays, cooldownDays, canDeactivate, blockReason } = deactPolicy;
    if (!canDeactivate) {
      if (coolTag) { coolTag.textContent = "系统保护"; coolTag.className = "qs-tag"; }
      if (cdTag) cdTag.hidden = true;
      if (descEl) descEl.textContent = blockReason || "当前超级管理员账号受系统保护，不可自助注销。";
      if (btn) { btn.disabled = true; btn.title = blockReason || "不可注销"; }
      return;
    }
    if (btn) { btn.disabled = false; btn.title = ""; }
    if (coolTag) {
      coolTag.textContent = coolingDays > 0 ? `${coolingDays} 天冷静期` : "立即彻底注销";
      coolTag.className = coolingDays > 0 ? "qs-tag qs-tag--warn" : "qs-tag qs-tag--bad";
    }
    if (cdTag) {
      cdTag.hidden = cooldownDays <= 0;
      cdTag.textContent = `注销后 ${cooldownDays} 天重注册冷却`;
    }
    if (descEl) {
      const coolPart = coolingDays > 0
        ? `申请后立即退出所有设备并进入 ${coolingDays} 天冷静期，期间重新登录可自动撤销；期满彻底清除个人数据`
        : "提交后将立即永久清除全部个人数据且不可撤销";
      const cdPart = cooldownDays > 0 ? `，原用户名 ${cooldownDays} 天内不可重注册` : "";
      descEl.textContent = `${coolPart}${cdPart}。`;
    }
  };
  apiRequest("/api/user/deactivation-policy", { fresh: true, signal }).then((res) => {
    if (signal.aborted || !res) return;
    deactPolicy = {
      coolingDays: Number(res.coolingDays ?? 7),
      cooldownDays: Number(res.cooldownDays ?? 30),
      canDeactivate: res.canDeactivate !== false,
      blockReason: String(res.blockReason || "")
    };
    syncDeactPolicyUi();
  }).catch(() => {});

  container.querySelector("#acct-deactivate")?.addEventListener("click", async () => {
    const me = getCloudUser();
    const hasPwd = me?.hasPassword !== false;
    const { coolingDays, cooldownDays } = deactPolicy;
    const desc = coolingDays > 0
      ? `提交后将立即下线全部设备并隐藏排行榜，${coolingDays} 天内重新登录可自动撤销注销并完整保留数据；满 ${coolingDays} 天后系统将彻底清除全部个人数据${cooldownDays > 0 ? `，且原用户名 ${cooldownDays} 天内不可重新注册` : ""}。建议先点击「导出进度」留档。`
      : `当前站点策略为立即注销，提交后将永久清除你的个人资料、刷题进度、错题/收藏/笔记、通行密钥与 API 密钥且无法撤销${cooldownDays > 0 ? `（原用户名 ${cooldownDays} 天内不可重新注册）` : ""}。建议先点击「导出进度」留档。`;
    const form = await openFormDialog({
      title: coolingDays > 0 ? `申请注销我的账号（${coolingDays} 天冷静期）` : "永久注销我的账号",
      description: desc,
      fields: [
        hasPwd
          ? { name: "password", label: "当前登录密码", type: "password", placeholder: "输入当前登录密码完成身份核验", required: true }
          : { name: "confirmUsername", label: `确认用户名（请输入 ${me?.username || ""}）`, placeholder: me?.username || "", required: true },
        { name: "confirmText", label: "二次防误操作确认（请输入：确认注销）", placeholder: "确认注销", required: true }
      ],
      submitText: coolingDays > 0 ? `确认进入 ${coolingDays} 天冷静期` : "确认永久注销",
      danger: true
    });
    if (!form || signal.aborted) return;
    if (String(form.confirmText || "").trim() !== "确认注销") return showToast("请准确输入「确认注销」", "bad");
    try {
      const res = await apiRequest("/api/user/deactivate", { method: "POST", body: JSON.stringify(form) });
      if (signal.aborted) return;
      clearApiCache();
      sessionRemovePrefix("qs_");
      showToast(res.msg || "注销申请已提交，7 天内重新登录可随时撤销", "ok");
      await ctx.onAuthChanged?.();
      ctx.onNavigate?.("home");
    } catch (err) {
      if (!signal.aborted) showToast(err.message || "账号注销申请失败", "bad");
    }
  }, { signal });

  Promise.all([
    apiRequest("/api/stats/detail", { signal }).catch(() => null),
    navigator.storage?.estimate?.().catch(() => null)
  ]).then(([st, est]) => {
    if (signal.aborted) return;
    const banks = Array.isArray(st?.bankMastery) ? st.bankMastery : [];
    const wrong = banks.reduce((s, b) => s + Number(b.wrongCount || 0), 0);
    const notes = banks.reduce((s, b) => s + Number(b.notesCount || 0), 0);
    const mastered = banks.reduce((s, b) => s + Number(b.masteredCount || 0), 0);
    const usage = Number(est?.usage || 0);
    const kb = usage >= 1048576 ? `${(usage / 1048576).toFixed(2)} MB` : (usage ? `${(usage / 1024).toFixed(1)} KB` : "约 0 KB");
    const setTxt = (id, v) => { const el = container.querySelector(id); if (el) el.textContent = v; };
    setTxt("#acct-asset-mastered", `${mastered} 题`);
    setTxt("#acct-asset-wrong", `${wrong} 题`);
    setTxt("#acct-asset-notes", `${notes} 条`);
    setTxt("#acct-asset-storage", kb);
  });
};
