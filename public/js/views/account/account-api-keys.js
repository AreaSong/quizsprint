import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";

/** 在个人中心「账号安全」渲染并绑定普通学员个人 API Key（PAT，受站点 allowUserApiKeys 开关控制） */
export const mountAccountApiKeysSection = async (container, signal) => {
  const slot = container.querySelector("#acct-pat-section");
  if (!slot) return;
  let state = { enabled: false, keys: [], scopes: [], latestRaw: "" };

  const render = () => {
    if (!state.enabled && !state.keys.length) {
      slot.hidden = true;
      return;
    }
    slot.hidden = false;
    slot.innerHTML = `
      <div class="acct-sec-head">
        <div>
          <span class="acct-group-lbl">${iconSvg("key", 14)}<span>个人 API 密钥（PAT · 仅限本人学习数据）</span></span>
          <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">用于 Obsidian / Anki / 个人脚本同步本人错题与笔记；严禁考场、刷学时或跨账号访问（每人最多 3 把，最长 90 天）。</div>
        </div>
        ${state.enabled ? '<button type="button" id="acct-pat-create" class="qs-btn qs-btn--secondary qs-btn--sm">+ 新建个人 Key</button>' : '<span class="qs-tag">站点已暂停新建</span>'}
      </div>
      ${state.latestRaw ? `
        <div class="panel" style="padding:10px;margin-bottom:8px;border-color:var(--ok,#16a34a);background:var(--surface-soft);">
          <div style="font-size:0.78rem;font-weight:700;margin-bottom:4px;">个人 Key 已创建（明文仅展示这一次，请立即保存）：</div>
          <div class="row-gap"><code style="flex:1;word-break:break-all;">${escapeHtml(state.latestRaw)}</code><button type="button" id="acct-pat-copy" class="qs-btn qs-btn--primary qs-btn--sm">复制</button></div>
        </div>` : ""}
      <div class="table-wrap">
        <table class="data-table acct-sec-table mobile-card-table" style="margin-top:0;">
          <thead><tr><th>名称 / 前缀</th><th>权限</th><th>有效期</th><th>状态</th><th>操作</th></tr></thead>
          <tbody>
            ${state.keys.map((k) => `
              <tr data-kid="${escapeHtml(k.id)}">
                <td><strong>${escapeHtml(k.name)}</strong> <code style="font-size:0.72rem;">${escapeHtml(k.keyPrefix)}…</code></td>
                <td style="font-size:0.75rem;">${(k.scopes || []).map((s) => `<code>${escapeHtml(s)}</code>`).join(" ")}</td>
                <td class="muted-text" style="font-size:0.75rem;">${escapeHtml((k.expiresAt || "").slice(0, 10) || "-")}</td>
                <td>${k.expired ? '<span class="qs-tag qs-tag--bad">已过期</span>' : (k.enabled ? '<span class="qs-tag qs-tag--ok">启用</span>' : '<span class="qs-tag">停用</span>')}</td>
                <td>
                  <div class="row-gap" style="gap:4px;">
                    <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-pat-toggle">${k.enabled ? "停用" : "启用"}</button>
                    <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-pat-del">吊销</button>
                  </div>
                </td>
              </tr>
            `).join("") || '<tr><td colspan="5" class="muted-text">尚未创建个人 API 密钥</td></tr>'}
          </tbody>
        </table>
      </div>
    `;

    slot.querySelector("#acct-pat-copy")?.addEventListener("click", async () => {
      await navigator.clipboard?.writeText(state.latestRaw).catch(() => {});
      showToast("个人 API Key 已复制", "ok");
    }, { signal });

    slot.querySelector("#acct-pat-create")?.addEventListener("click", async () => {
      const form = await openFormDialog({
        title: "新建个人 API 密钥（PAT）",
        fields: [
          { name: "name", label: "用途备注", placeholder: "如：Obsidian 错题同步", required: true },
          {
            name: "mode",
            label: "权限级别",
            type: "select",
            value: "ro",
            options: [
              { value: "ro", label: "只读同步（锁死仅 GET：读取并导出本人错题/收藏/笔记）" },
              { value: "rw", label: "读写同步（同步本人刷题进度、错题、收藏与笔记）" }
            ]
          },
          {
            name: "ttlDays",
            label: "有效期",
            type: "select",
            value: "30",
            options: [
              { value: "7", label: "7 天" },
              { value: "30", label: "30 天" },
              { value: "90", label: "90 天（最长）" }
            ]
          }
        ],
        submitText: "创建密钥"
      });
      if (!form || signal.aborted) return;
      try {
        const res = await apiRequest("/api/user/api-keys", {
          method: "POST",
          body: JSON.stringify({
            name: form.name.trim(),
            scopes: form.mode === "rw" ? ["self:read", "self:write", "self:export"] : ["self:read", "self:export"],
            allowedMethods: form.mode === "rw" ? ["*"] : ["GET", "HEAD"],
            ttlDays: Number(form.ttlDays || 30)
          })
        });
        if (signal.aborted) return;
        state.latestRaw = res.rawKey || "";
        showToast("个人 API Key 已创建", "ok");
        await load();
      } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
    }, { signal });

    slot.querySelectorAll("tr[data-kid]").forEach((row) => {
      const id = row.dataset.kid;
      const item = state.keys.find((k) => k.id === id);
      if (!item) return;
      row.querySelector(".js-pat-toggle")?.addEventListener("click", async () => {
        try {
          await apiRequest(`/api/user/api-keys/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ enabled: !item.enabled }) });
          if (!signal.aborted) { showToast(item.enabled ? "已停用" : "已启用", "ok"); await load(); }
        } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      }, { signal });
      row.querySelector(".js-pat-del")?.addEventListener("click", async () => {
        const ok = await openConfirmDialog({ title: `吊销密钥「${item.name}」`, message: "吊销后外部脚本将立即失效，确认继续？", confirmText: "吊销", danger: true });
        if (!ok || signal.aborted) return;
        try {
          await apiRequest(`/api/user/api-keys/${encodeURIComponent(id)}`, { method: "DELETE" });
          if (!signal.aborted) { showToast("已吊销个人 API Key", "ok"); await load(); }
        } catch (err) { if (!signal.aborted) showToast(err.message, "bad"); }
      }, { signal });
    });
  };

  const load = async () => {
    try {
      const res = await apiRequest("/api/user/api-keys", { fresh: true });
      if (signal.aborted) return;
      state.enabled = Boolean(res.enabled);
      state.keys = res.keys || [];
      state.scopes = res.scopes || [];
      render();
    } catch { /* ignore */ }
  };

  await load();
};
