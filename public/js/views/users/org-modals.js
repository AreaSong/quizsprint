import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { createModalBackdrop } from "../../ui/dialog.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";
import { buildOrgHierarchy, ORG_TYPE_BADGE } from "../../ui/org-picker.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";

const SAMPLE_ORG_PATHS = [
  "计算机与软件学院[CS]/软件工程[SE]/2024级/软工2401班",
  "计算机与软件学院[CS]/软件工程[SE]/2024级/软工2402班",
  "计算机与软件学院[CS]/人工智能[AI]/2024级/智科2401班",
  "电子信息工程学院[EE]/通信工程[CE]/2024级/通信2401班",
  "经济管理学院[EM]/大数据管理与应用[BD]/2024级/数管2401班"
].join("\n");

const SAMPLE_ORG_JSON = JSON.stringify([
  {
    name: "计算机与软件学院",
    code: "CS",
    children: [
      {
        name: "软件工程",
        code: "SE",
        children: [
          {
            name: "2024级",
            code: "2024",
            children: [
              { name: "软工2401班", code: "SE2401" },
              { name: "软工2402班", code: "SE2402" }
            ]
          }
        ]
      },
      {
        name: "人工智能",
        code: "AI",
        children: [
          { name: "2024级", children: ["智科2401班", "智科2402班"] }
        ]
      }
    ]
  },
  {
    name: "电子信息工程学院",
    code: "EE",
    children: [
      {
        name: "通信工程",
        code: "CE",
        children: [
          { name: "2024级", children: ["通信2401班", "通信2402班"] }
        ]
      }
    ]
  }
], null, 2);

/** 批量四级组织建树弹窗（支持 JSON 嵌套树含组织代码 / 路径文本双模式 + 本地 .json 导入） */
export const openOrgBatchModal = ({ units = [], isSuperAdmin = false, onCreated } = {}) => {
  const { backdrop, close } = createModalBackdrop();
  const { ordered } = buildOrgHierarchy(units);
  const parents = ordered.filter((u) => u.inScope && u.type !== "class");
  let mode = "json";

  backdrop.innerHTML = `
    <div class="modal-card modal-shell" style="max-width:640px;">
      <div class="modal-head">
        <h3>批量建树 · 多级组织架构（学校 / 学院 / 专业 / 年级 / 班级）</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" id="ob-close">关闭</button>
      </div>
      <div class="modal-body stack-form">
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
          ${renderSegmentedHtml({
            items: [{ value: "json", label: "JSON 树（推荐）" }, { value: "paths", label: "路径文本" }],
            activeValue: mode, dataAttr: "ob-mode", btnClass: "js-ob-mode", ariaLabel: "批量建树输入格式"
          })}
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <button type="button" id="ob-fill-sample" class="qs-btn qs-btn--ghost qs-btn--sm">填入示例</button>
            <button type="button" id="ob-copy-sample" class="qs-btn qs-btn--ghost qs-btn--sm">复制 JSON 模板</button>
            <button type="button" id="ob-pick-file" class="qs-btn qs-btn--secondary qs-btn--sm">导入 .json</button>
            <input id="ob-file" type="file" accept=".json,application/json,text/plain" hidden>
          </div>
        </div>
        <div id="ob-hint" class="muted-text" style="font-size:0.78rem;line-height:1.5;">
          支持粘贴或导入 JSON 树（单次最多 500 节点），字段：<code>name</code>（必填）、<code>code</code>（组织/专业号，可选）、<code>sortOrder</code>（可选）、<code>children</code>（子节点数组，叶子可简写字符串）。同名同级节点自动复用并补全组织代码。
        </div>
        <label style="font-size:0.82rem;">挂载起始上级（可选）
          <select id="ob-parent" style="margin-top:4px;width:100%;">
            ${isSuperAdmin ? '<option value="">（顶级建树：根节点带 type:"school" 从学校起，否则从学院起）</option>' : ""}
            ${parents.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.pathLabel || p.name)}（${escapeHtml(ORG_TYPE_BADGE[p.type] || "")}）</option>`).join("")}
          </select>
        </label>
        <textarea id="ob-paths" rows="11" style="font-family:var(--font-mono,monospace);font-size:0.8rem;" placeholder="${escapeHtml(SAMPLE_ORG_JSON)}"></textarea>
      </div>
      <div class="modal-foot">
        <button type="button" id="ob-cancel" class="qs-btn qs-btn--ghost">取消</button>
        <button type="button" id="ob-submit" class="qs-btn qs-btn--primary">立即批量建树</button>
      </div>
    </div>
  `;

  const ta = backdrop.querySelector("#ob-paths");
  const hint = backdrop.querySelector("#ob-hint");
  const fileEl = backdrop.querySelector("#ob-file");

  const syncModeUi = () => {
    backdrop.querySelectorAll(".js-ob-mode").forEach((b) => {
      const on = b.dataset.obMode === mode;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    if (mode === "json") {
      hint.innerHTML = '支持粘贴或导入 JSON 树（单次最多 500 节点），字段：<code>name</code>（必填）、<code>code</code>（组织/专业号，可选）、<code>sortOrder</code>（可选）、<code>children</code>（子节点数组，叶子可简写字符串）。同名同级节点自动复用并补全组织代码。';
      ta.placeholder = SAMPLE_ORG_JSON;
    } else {
      hint.innerHTML = '每行输入一条组织路径，使用 <code>/</code> 分隔各级，支持用 <code>[代码]</code> 附带组织号（如：<code>计算机学院[CS]/软件工程[SE]/2024级/软工2401班</code>）。已存在节点自动复用。';
      ta.placeholder = SAMPLE_ORG_PATHS;
    }
  };

  backdrop.querySelectorAll(".js-ob-mode").forEach((b) => b.addEventListener("click", () => {
    mode = b.dataset.obMode === "paths" ? "paths" : "json";
    syncModeUi();
  }));
  backdrop.querySelector("#ob-close").addEventListener("click", close);
  backdrop.querySelector("#ob-cancel").addEventListener("click", close);
  backdrop.querySelector("#ob-fill-sample").addEventListener("click", () => {
    ta.value = mode === "json" ? SAMPLE_ORG_JSON : SAMPLE_ORG_PATHS;
    ta.focus();
  });
  backdrop.querySelector("#ob-copy-sample").addEventListener("click", () => {
    navigator.clipboard?.writeText(SAMPLE_ORG_JSON)
      .then(() => showToast("已复制标准 JSON 组织树模板", "ok"))
      .catch(() => showToast("复制失败，请点击「填入示例」手动复制", "bad"));
  });
  backdrop.querySelector("#ob-pick-file").addEventListener("click", () => fileEl?.click());
  fileEl?.addEventListener("change", async () => {
    const f = fileEl.files?.[0];
    if (!f) return;
    try {
      const text = await f.text();
      mode = text.trim().startsWith("[") || text.trim().startsWith("{") ? "json" : "paths";
      syncModeUi();
      ta.value = text;
      showToast(`已载入文件：${f.name}`, "ok");
    } catch { showToast("读取文件失败", "bad"); }
    fileEl.value = "";
  });

  backdrop.querySelector("#ob-submit").addEventListener("click", async () => {
    const raw = ta.value.trim();
    if (!raw) return showToast(mode === "json" ? "请先粘贴或导入 JSON 组织树" : "请输入至少一条组织路径", "bad");
    const baseParentId = backdrop.querySelector("#ob-parent")?.value || "";
    const payload = { baseParentId };
    if (raw.startsWith("[") || raw.startsWith("{")) {
      try { payload.tree = JSON.parse(raw); }
      catch (err) { return showToast(`JSON 格式有误：${err.message}`, "bad"); }
    } else if (mode === "json") {
      try { payload.tree = JSON.parse(raw); }
      catch { payload.paths = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean); }
    } else {
      payload.paths = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    }
    try {
      const res = await apiRequest("/api/admin/orgs/batch", { method: "POST", body: JSON.stringify(payload) });
      const upd = res.updatedCount ? `，补全/更新代码 ${res.updatedCount} 个` : "";
      showToast(`批量建树完成：新建 ${res.createdCount || 0} 个，复用 ${res.reusedCount || 0} 个${upd}`, "ok");
      close();
      await onCreated?.();
    } catch (err) { showToast(err.message, "bad"); }
  });
};

/** 节点下属成员查看弹窗 */
export const openOrgMembersModal = async (unit) => {
  const { backdrop, close } = createModalBackdrop();
  backdrop.innerHTML = `
    <div class="modal-card modal-shell" style="max-width:680px;">
      <div class="modal-head"><h3>节点成员 · ${escapeHtml(unit.name)}</h3><button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" id="omm-close">关闭</button></div>
      <div class="modal-body"><p class="muted-text">正在加载下属成员...</p></div>
    </div>`;
  backdrop.querySelector("#omm-close").addEventListener("click", close);
  try {
    const res = await apiRequest(`/api/admin/orgs/${encodeURIComponent(unit.id)}/members`, { fresh: true });
    const list = res.members || [];
    backdrop.querySelector(".modal-body").innerHTML = `
      <div class="muted-text" style="font-size:0.78rem;margin-bottom:8px;">完整路径：${escapeHtml(unit.pathLabel || unit.name)} · 共 <strong>${list.length}</strong> 名下属成员/管理员</div>
      <div class="table-wrap" style="max-height:380px;">
        <table class="data-table mobile-card-table" style="margin-top:0;">
          <thead><tr><th>账号</th><th>姓名/昵称</th><th>所属层级</th><th>身份</th><th>状态</th></tr></thead>
          <tbody>
            ${list.map((m) => `
              <tr>
                <td data-label="账号"><code>${escapeHtml(m.username)}</code></td>
                <td data-label="姓名/昵称">${escapeHtml(m.nickname || m.username)}</td>
                <td data-label="所属层级" class="muted-text" style="font-size:0.78rem;">${escapeHtml(m.orgPath || m.groupName || "-")}</td>
                <td data-label="身份">${m.role === "admin" ? '<span class="qs-tag qs-tag--warn">超管</span>' : '<span class="qs-tag">学员</span>'}</td>
                <td data-label="状态"><span class="qs-tag ${m.disabled ? "qs-tag--bad" : "qs-tag--ok"}">${m.disabled ? "已冻结" : "正常"}</span></td>
              </tr>
            `).join("") || '<tr><td colspan="5" class="muted-text">该节点及下级暂无成员</td></tr>'}
          </tbody>
        </table>
      </div>`;
  } catch (err) {
    backdrop.querySelector(".modal-body").innerHTML = `<p class="muted-text">${escapeHtml(err.message)}</p>`;
  }
};

const renderScopedKeysTable = (keys) => {
  if (!keys.length) return '<tr><td colspan="5" class="muted-text">暂无分级 API Key，可点击上方创建</td></tr>';
  return keys.map((k) => `
    <tr data-kid="${escapeHtml(k.id)}">
      <td data-label="名称"><strong>${escapeHtml(k.name)}</strong><div class="muted-text" style="font-size:0.72rem;"><code>${escapeHtml(k.keyPrefix)}...</code></div></td>
      <td data-label="授权范围"><div class="row-gap" style="gap:4px;flex-wrap:wrap;">${(k.scopeLabels || []).map((n) => `<span class="qs-tag qs-tag--ok">${escapeHtml(n)}</span>`).join("") || '<span class="muted-text">无</span>'}</div></td>
      <td data-label="状态"><span class="qs-tag ${k.enabled ? "qs-tag--ok" : "qs-tag--bad"}">${k.enabled ? "启用" : "停用"}</span></td>
      <td data-label="最近使用" class="muted-text" style="font-size:0.75rem;">${escapeHtml(formatShanghaiDateTime(k.lastUsedAt) || "尚未使用")}</td>
      <td data-label="操作"><div class="row-gap" style="gap:4px;">
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-sk-toggle">${k.enabled ? "停用" : "启用"}</button>
        <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-sk-del">删除</button>
      </div></td>
    </tr>`).join("");
};

export { openScopedKeysModal } from "./scoped-keys-modal.js";
