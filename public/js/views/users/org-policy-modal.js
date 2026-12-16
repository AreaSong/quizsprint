import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { createModalBackdrop } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";

export const FEATURE_POLICY_ITEMS = [
  {
    key: "allowUserAi",
    title: "AI 助教与智能解析",
    desc: "控制该组织学员在刷题、搜题与个人中心是否可使用 AI 问答与解析功能",
    type: "bool",
    trueLabel: "允许使用",
    falseLabel: "禁用 AI"
  },
  {
    key: "allowUser2fa",
    title: "学员自助两步验证 (2FA)",
    desc: "是否在个人中心向普通学员开放离线扫码绑定 TOTP 令牌入口",
    type: "bool",
    trueLabel: "允许自助绑定",
    falseLabel: "关闭入口"
  },
  {
    key: "progressTransferMode",
    title: "学习进度备份与恢复",
    desc: "控制学员导出/导入个人刷题进度 JSON（带服务端 HMAC 防篡改签名）",
    type: "enum",
    options: [
      { value: "self_signed", label: "本号签名可导可回" },
      { value: "export_only", label: "仅允许导出备份" },
      { value: "off", label: "禁用导入与导出" }
    ]
  },
  {
    key: "allowUserBankReset",
    title: "单题库清空二刷",
    desc: "允许学员在个人中心重置单个题库的练习进度以重新刷题",
    type: "bool",
    trueLabel: "允许重置",
    falseLabel: "禁止重置"
  },
  {
    key: "allowUserHideLeaderboard",
    title: "排行榜匿名隐藏",
    desc: "允许学员在个人中心开启「在排行榜中隐藏我的姓名」",
    type: "bool",
    trueLabel: "允许隐藏",
    falseLabel: "强制实名"
  }
];

export const formatFeaturePolicyVal = (item, val) => {
  if (item.type === "bool") return val ? item.trueLabel : item.falseLabel;
  return item.options.find((o) => o.value === val)?.label || String(val ?? "");
};

const toSelectValue = (item, overrideVal) => {
  if (overrideVal === undefined || overrideVal === null) return "__inherit__";
  if (item.type === "bool") return overrideVal ? "true" : "false";
  return String(overrideVal);
};

const parseSelectValue = (item, raw) => {
  if (raw === "__inherit__") return null;
  if (item.type === "bool") return raw === "true";
  return raw;
};

/** 组织级学员功能权限策略配置弹窗（三态继承 + 实时生效预览） */
export const openOrgPolicyModal = async (unit, { onSaved } = {}) => {
  const ac = new AbortController();
  const { signal } = ac;
  const { backdrop, close } = createModalBackdrop({
    onClose: () => ac.abort(),
    html: `
    <div class="modal-card modal-shell" style="max-width:640px;">
      <div class="modal-head">
        <h3>${iconSvg("settings", 16)} 组织功能权限策略 · ${escapeHtml(unit.name)}</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-close>关闭</button>
      </div>
      <div class="modal-body"><p class="muted-text" style="margin:0;">正在读取策略配置...</p></div>
    </div>
  `
  });
  backdrop.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) close(); }, { signal });

  let data;
  try {
    data = await apiRequest(`/api/admin/orgs/${encodeURIComponent(unit.id)}/policy`, { fresh: true, signal });
  } catch (err) {
    if (!signal.aborted) { showToast(err.message || "读取策略失败", "bad"); close(); }
    return;
  }
  if (signal.aborted) return;

  const baseEffective = data.effective || {};
  const globalPol = data.globalPolicy || {};
  const draft = { ...(data.override || {}) };

  const computeEffectiveHint = (item) => {
    if (draft[item.key] !== undefined && draft[item.key] !== null) {
      return { text: formatFeaturePolicyVal(item, draft[item.key]), overridden: true };
    }
    const inheritedVal = data.override?.[item.key] !== undefined ? globalPol[item.key] : baseEffective[item.key];
    return { text: formatFeaturePolicyVal(item, inheritedVal), overridden: false };
  };

  const renderRows = () => FEATURE_POLICY_ITEMS.map((item) => {
    const selVal = toSelectValue(item, draft[item.key]);
    const hint = computeEffectiveHint(item);
    const opts = item.type === "bool"
      ? `<option value="__inherit__" ${selVal === "__inherit__" ? "selected" : ""}>继承上级 / 全站默认</option>
         <option value="true" ${selVal === "true" ? "selected" : ""}>强制：${item.trueLabel}</option>
         <option value="false" ${selVal === "false" ? "selected" : ""}>强制：${item.falseLabel}</option>`
      : `<option value="__inherit__" ${selVal === "__inherit__" ? "selected" : ""}>继承上级 / 全站默认</option>
         ${item.options.map((o) => `<option value="${o.value}" ${selVal === o.value ? "selected" : ""}>强制：${o.label}</option>`).join("")}`;
    return `
      <div class="org-pol-row">
        <div class="org-pol-info">
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <strong>${item.title}</strong>
            <span class="qs-tag ${hint.overridden ? "qs-tag--warn" : ""}" data-pol-hint="${item.key}">${hint.overridden ? "独立覆写" : "继承"}：${escapeHtml(hint.text)}</span>
          </div>
          <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">${item.desc}</div>
        </div>
        <select class="org-pol-select" data-pol-key="${item.key}">${opts}</select>
      </div>
    `;
  }).join("");

  const renderBody = () => {
    const card = backdrop.querySelector(":scope > .modal-card");
    const innerHtml = `
      <div class="modal-head">
        <h3>${iconSvg("settings", 16)} 组织功能权限策略 · ${escapeHtml(unit.name)}</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-close>关闭</button>
      </div>
      <div class="modal-body stack-form" style="gap:10px;">
        <div class="muted-text" style="font-size:0.7813rem;line-height:1.5;">
          当前节点：<strong>${escapeHtml(unit.pathLabel || unit.name)}</strong>。独立覆写项将自动向下继承至全部子专业/年级/班级；超级管理员始终不受限制。
        </div>
        <div class="org-pol-list">${renderRows()}</div>
      </div>
      <div class="modal-foot">
        <button type="button" id="op-reset" class="qs-btn qs-btn--ghost qs-btn--sm">全部恢复继承</button>
        <div class="row-gap" style="gap:6px;">
          <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" data-close>取消</button>
          <button type="button" id="op-save" class="qs-btn qs-btn--primary qs-btn--sm">保存组织策略</button>
        </div>
      </div>
    `;
    if (card) {
      card.style.maxWidth = "660px";
      card.innerHTML = innerHtml;
      delete card.dataset.qsModalEnhanced;
    } else {
      backdrop.innerHTML = `<div class="modal-card modal-shell" style="max-width:660px;">${innerHtml}</div>`;
    }

    const syncHintFor = (item) => {
      const hint = computeEffectiveHint(item);
      const tag = backdrop.querySelector(`[data-pol-hint="${item.key}"]`);
      if (tag) {
        tag.textContent = `${hint.overridden ? "独立覆写" : "继承"}：${hint.text}`;
        tag.classList.toggle("qs-tag--warn", hint.overridden);
      }
    };

    backdrop.querySelectorAll("[data-pol-key]").forEach((sel) => sel.addEventListener("change", () => {
      const item = FEATURE_POLICY_ITEMS.find((x) => x.key === sel.dataset.polKey);
      if (!item) return;
      const val = parseSelectValue(item, sel.value);
      if (val === null) delete draft[item.key];
      else draft[item.key] = val;
      syncHintFor(item);
    }, { signal }));

    backdrop.querySelector("#op-reset")?.addEventListener("click", () => {
      for (const item of FEATURE_POLICY_ITEMS) {
        delete draft[item.key];
        const sel = backdrop.querySelector(`[data-pol-key="${item.key}"]`);
        if (sel) sel.value = "__inherit__";
        syncHintFor(item);
      }
    }, { signal });

    backdrop.querySelector("#op-save")?.addEventListener("click", async () => {
      const payload = {};
      for (const item of FEATURE_POLICY_ITEMS) payload[item.key] = draft[item.key] === undefined ? null : draft[item.key];
      try {
        await apiRequest(`/api/admin/orgs/${encodeURIComponent(unit.id)}/policy`, {
          method: "PUT",
          body: JSON.stringify(payload),
          signal
        });
        if (signal.aborted) return;
        showToast(`已保存「${unit.name}」功能权限策略`, "ok");
        close();
        await onSaved?.();
      } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
    }, { signal });
  };

  renderBody();
};
