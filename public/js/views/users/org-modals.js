import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { openConfirmDialog } from "../../ui/dialog.js";
import { buildOrgHierarchy, mountOrgTreeMultiPicker, ORG_TYPE_BADGE } from "../../ui/org-picker.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";

const SAMPLE_ORG_PATHS = [
  "计算机与软件学院/软件工程/2024级/软工2401班",
  "计算机与软件学院/软件工程/2024级/软工2402班",
  "计算机与软件学院/人工智能/2024级/智科2401班",
  "电子信息工程学院/通信工程/2024级/通信2401班",
  "电子信息工程学院/自动化/2024级/自动2401班",
  "经济管理学院/大数据管理与应用/2024级/数管2401班"
].join("\n");

/** 创建轻量可关闭弹窗容器（支持点击遮罩与 Esc 关闭） */
const createModalBox = () => {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  const onKey = (e) => { if (e.key === "Escape") close(); };
  const close = () => { document.removeEventListener("keydown", onKey); backdrop.remove(); };
  document.addEventListener("keydown", onKey);
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
  document.body.appendChild(backdrop);
  return { backdrop, close };
};

/** 批量四级组织建树弹窗（每行 学院/专业/年级/班级） */
export const openOrgBatchModal = ({ units = [], isSuperAdmin = false, onCreated } = {}) => {
  const { backdrop, close } = createModalBox();
  const { ordered } = buildOrgHierarchy(units);
  const parents = ordered.filter((u) => u.inScope && u.type !== "class");
  backdrop.innerHTML = `
    <div class="modal-card modal-shell" style="max-width:560px;">
      <div class="modal-head">
        <h3>批量建树 · 四级组织架构</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" id="ob-close">关闭</button>
      </div>
      <div class="modal-body stack-form">
        <div class="row-gap" style="justify-content:space-between;align-items:flex-start;gap:8px;">
          <div class="muted-text" style="font-size:0.78rem;flex:1;">每行输入一条组织路径，使用 <code>/</code> 分隔各级（例如：<code>学院/专业/年级/班级</code>）。已存在的同级节点将自动复用，不会重复创建。</div>
          <button type="button" id="ob-fill-sample" class="qs-btn qs-btn--ghost qs-btn--sm" style="flex:none;">填入示例</button>
        </div>
        <label style="font-size:0.82rem;">挂载起始上级（可选）
          <select id="ob-parent" style="margin-top:4px;width:100%;">
            ${isSuperAdmin ? '<option value="">（从顶级「学院」开始建树）</option>' : ""}
            ${parents.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.pathLabel || p.name)}（${escapeHtml(ORG_TYPE_BADGE[p.type] || "")}）</option>`).join("")}
          </select>
        </label>
        <textarea id="ob-paths" rows="7" placeholder="计算机学院/软件工程/2024级/1班&#10;计算机学院/软件工程/2024级/2班&#10;计算机学院/人工智能/2024级/1班"></textarea>
      </div>
      <div class="modal-foot">
        <button type="button" id="ob-cancel" class="qs-btn qs-btn--ghost">取消</button>
        <button type="button" id="ob-submit" class="qs-btn qs-btn--primary">立即批量建树</button>
      </div>
    </div>
  `;
  backdrop.querySelector("#ob-close").addEventListener("click", close);
  backdrop.querySelector("#ob-cancel").addEventListener("click", close);
  backdrop.querySelector("#ob-fill-sample").addEventListener("click", () => {
    const ta = backdrop.querySelector("#ob-paths");
    if (ta) { ta.value = SAMPLE_ORG_PATHS; ta.focus(); }
  });
  backdrop.querySelector("#ob-submit").addEventListener("click", async () => {
    const raw = backdrop.querySelector("#ob-paths").value.trim();
    const paths = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (!paths.length) return showToast("请输入至少一条组织路径", "bad");
    const baseParentId = backdrop.querySelector("#ob-parent")?.value || "";
    try {
      const res = await apiRequest("/api/admin/orgs/batch", { method: "POST", body: JSON.stringify({ paths, baseParentId }) });
      showToast(`批量建树完成：新建 ${res.createdCount || 0} 个，复用 ${res.reusedCount || 0} 个`, "ok");
      close();
      await onCreated?.();
    } catch (err) { showToast(err.message, "bad"); }
  });
};

/** 节点下属成员查看弹窗 */
export const openOrgMembersModal = async (unit) => {
  const { backdrop, close } = createModalBox();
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
