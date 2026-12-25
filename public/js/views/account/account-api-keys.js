import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { formatShanghaiDateTime } from "../../core/shanghai-time.js";
import { bindModalBackdropClose, openConfirmDialog, openFormDialog, openStaticModal } from "../../ui/dialog.js";
import { iconSvg } from "../../ui/icons.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";

const SCOPE_CN = {
  "self:read": "只读",
  "self:export": "导出",
  "self:write": "读写"
};
const MAX_PAT_KEYS = 3;
const fmtShort = (ts) => (ts ? (formatShanghaiDateTime(ts) || "").slice(0, 16) : "尚未使用");

const formatExpiryHtml = (expiresAt, expired) => {
  const dateStr = (expiresAt || "").slice(0, 10) || "-";
  if (!expiresAt || expired) return `<span class="muted-text">${escapeHtml(dateStr)}</span>`;
  const days = Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 86400000);
  if (!Number.isFinite(days) || days < 0) return `<span class="muted-text">${escapeHtml(dateStr)}</span>`;
  const cls = days <= 7 ? "qs-tag qs-tag--warn" : "muted-text";
  return `${escapeHtml(dateStr)} <span class="${cls}" style="font-size:0.7rem;">剩 ${days} 天</span>`;
};

const buildSnippets = (origin) => ({
  curl: `curl -sS -H "Authorization: Bearer <你的个人Key>" \\\n  "${origin}/api/user/progress"`,
  js: `const res = await fetch("${origin}/api/user/progress", {\n  headers: { Authorization: "Bearer <你的个人Key>" }\n});\nconst data = await res.json();`,
  py: `import requests\nres = requests.get(\n  "${origin}/api/user/progress",\n  headers={"Authorization": "Bearer <你的个人Key>"}\n)\nprint(res.json())`
});

const openPatGuideModal = (modalEl, signal) => {
  if (!modalEl) return;
  const origin = location.origin || "http://127.0.0.1:8787";
  const snippets = buildSnippets(origin);
  let lang = "curl";
  const mc = new AbortController();
  modalEl.innerHTML = `
    <div class="modal-card" style="max-width:560px;width:min(94vw,560px);">
      <div class="modal-head" style="margin-bottom:12px;">
        <h3 style="margin:0;font-size:0.98rem;">个人 API 密钥（PAT）接入示例</h3>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-close-pat-guide">关闭</button>
      </div>
      <div style="display:flex;flex-direction:column;gap:12px;font-size:0.8125rem;">
        <div class="muted-text">在 HTTP 请求头携带 <code>Authorization: Bearer &lt;你的个人Key&gt;</code> 即可同步个人学习数据：</div>
        <div style="padding:10px 12px;border-radius:8px;background:var(--surface-soft);border:1px solid var(--line);">
          <div class="row-gap" style="justify-content:space-between;margin-bottom:8px;flex-wrap:wrap;gap:8px;">
            ${renderSegmentedHtml({
              items: [{ value: "curl", label: "curl" }, { value: "js", label: "JavaScript" }, { value: "py", label: "Python" }],
              activeValue: "curl", dataAttr: "pat-lang", ariaLabel: "切换代码示例语言"
            })}
            <button type="button" id="acct-pat-guide-copy" class="qs-btn qs-btn--secondary qs-btn--sm">复制代码</button>
          </div>
          <pre id="acct-pat-guide-code" style="margin:0;font-size:0.75rem;line-height:1.55;overflow-x:auto;white-space:pre-wrap;word-break:break-all;">${escapeHtml(snippets.curl)}</pre>
        </div>
        <div class="acct-kbd-list">
          <div class="acct-kbd-row"><span class="acct-kbd-desc">获取个人学习统计与掌握度（只读）</span><code style="font-size:0.74rem;">GET /api/stats</code></div>
          <div class="acct-kbd-row"><span class="acct-kbd-desc">导出本人刷题进度、错题与笔记（导出）</span><code style="font-size:0.74rem;">GET /api/user/progress</code></div>
          <div class="acct-kbd-row"><span class="acct-kbd-desc">同步本人刷题进度与笔记（读写）</span><code style="font-size:0.74rem;">POST /api/user/progress</code></div>
        </div>
      </div>
    </div>
  `;
  openStaticModal(modalEl);
  const close = bindModalBackdropClose(modalEl, () => { mc.abort(); modalEl.hidden = true; modalEl.innerHTML = ""; }, { signal });
  modalEl.querySelector(".js-close-pat-guide")?.addEventListener("click", close, { signal: mc.signal });
  modalEl.querySelectorAll("[data-pat-lang]").forEach((btn) => btn.addEventListener("click", () => {
    lang = btn.dataset.patLang || "curl";
    modalEl.querySelectorAll("[data-pat-lang]").forEach((b) => b.classList.toggle("is-active", b.dataset.patLang === lang));
    const codeEl = modalEl.querySelector("#acct-pat-guide-code");
    if (codeEl) codeEl.textContent = snippets[lang] || snippets.curl;
  }, { signal: mc.signal }));
  modalEl.querySelector("#acct-pat-guide-copy")?.addEventListener("click", () => {
    navigator.clipboard?.writeText(snippets[lang] || snippets.curl).then(() => showToast("示例代码已复制", "ok")).catch(() => showToast("复制失败", "bad"));
  }, { signal: mc.signal });
};

/** 在个人中心「AI 与密钥」渲染并绑定普通学员个人 API Key（PAT，受站点 allowUserApiKeys 开关控制） */
export const mountAccountApiKeysSection = async (container, signal) => {
  const slot = container.querySelector("#acct-pat-section");
  if (!slot) return;
  let state = { enabled: false, keys: [], scopes: [], latestId: "", latestRaw: "" };

  const render = () => {
    if (!state.enabled && !state.keys.length) {
      slot.hidden = true;
      return;
    }
    slot.hidden = false;
    const reached = state.keys.length >= MAX_PAT_KEYS;
    slot.innerHTML = `
      <div class="acct-sec-head">
        <div>
          <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
            <span class="acct-group-lbl">${iconSvg("key", 14)}<span>个人 API 密钥（PAT · 仅限本人学习数据）</span></span>
            <span class="qs-tag ${reached ? "qs-tag--warn" : ""}">${state.keys.length} / ${MAX_PAT_KEYS} 把</span>
          </div>
          <div class="muted-text" style="font-size:0.75rem;margin-top:2px;">用于 Obsidian / Anki / 个人脚本同步本人错题与笔记（每人最多 ${MAX_PAT_KEYS} 把，最长 90 天）。</div>
        </div>
        <div class="row-gap" style="gap:6px;flex-wrap:wrap;">
          <button type="button" id="acct-pat-guide" class="qs-btn qs-btn--secondary qs-btn--sm">接入示例</button>
          ${state.enabled ? `<button type="button" id="acct-pat-create" class="qs-btn qs-btn--primary qs-btn--sm" ${reached ? "disabled" : ""}>${reached ? `已达上限 (${MAX_PAT_KEYS}/${MAX_PAT_KEYS})` : "+ 新建个人 Key"}</button>` : '<span class="qs-tag">站点已暂停新建</span>'}
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table acct-sec-table mobile-card-table" style="margin-top:0;table-layout:fixed;width:100%;">
          <thead><tr><th style="width:22%;">名称</th><th>密钥</th><th style="width:118px;">权限</th><th style="width:136px;">最近使用</th><th style="width:154px;">有效期</th><th style="width:72px;">状态</th><th style="width:116px;">操作</th></tr></thead>
          <tbody>
            ${state.keys.map((k) => {
              const isJustCreated = Boolean(state.latestRaw && k.id === state.latestId);
              const keyCellHtml = isJustCreated
                ? `<div class="row-gap" style="gap:6px;flex-wrap:wrap;min-height:24px;"><code style="font-size:0.74rem;word-break:break-all;color:var(--ok,#16a34a);">${escapeHtml(state.latestRaw)}</code><button type="button" id="acct-pat-copy" class="qs-btn qs-btn--primary qs-btn--sm" style="height:24px;padding:0 8px;">复制</button><span class="qs-tag qs-tag--ok">仅本次可见</span></div>`
                : `<div class="row-gap" style="min-height:24px;"><code class="muted-text" style="font-size:0.75rem;letter-spacing:0.04em;" title="出于安全规范，密钥明文仅在创建后刷新前显示一次，刷新后自动星号隐藏">${escapeHtml(k.keyPrefix)}••••••••••••</code></div>`;
              return `
              <tr data-kid="${escapeHtml(k.id)}">
                <td data-label="名称" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(k.name)}"><strong>${escapeHtml(k.name)}</strong></td>
                <td data-label="密钥">${keyCellHtml}</td>
                <td data-label="权限"><div class="row-gap" style="gap:4px;flex-wrap:wrap;">${(k.scopes || []).map((s) => `<span class="qs-tag" title="${escapeHtml(s)}">${escapeHtml(SCOPE_CN[s] || s)}</span>`).join("")}</div></td>
                <td data-label="最近使用" class="muted-text" style="font-size:0.75rem;white-space:nowrap;">${escapeHtml(fmtShort(k.lastUsedAt))}</td>
                <td data-label="有效期" style="font-size:0.75rem;white-space:nowrap;">${formatExpiryHtml(k.expiresAt, k.expired)}</td>
                <td data-label="状态">${k.expired ? '<span class="qs-tag qs-tag--bad">已过期</span>' : (k.enabled ? '<span class="qs-tag qs-tag--ok">启用</span>' : '<span class="qs-tag">停用</span>')}</td>
                <td data-label="操作">
                  <div class="row-gap" style="gap:4px;">
                    <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm js-pat-toggle">${k.enabled ? "停用" : "启用"}</button>
                    <button type="button" class="qs-btn qs-btn--danger-ghost qs-btn--sm js-pat-del">吊销</button>
                  </div>
                </td>
              </tr>`;
            }).join("") || '<tr><td colspan="7" class="muted-text">尚未创建个人 API 密钥</td></tr>'}
          </tbody>
        </table>
      </div>
      <div class="muted-text" style="font-size:0.73rem;padding:8px 18px 12px;border-top:1px solid color-mix(in srgb, var(--line) 65%, transparent);">
        安全边界：只读（拉取统计与错题）/ 导出（备份个人进度与笔记）/ 读写（同步刷题进度）；系统强制拦截考场提交、刷学时与跨账号访问。
      </div>
    `;

    slot.querySelector("#acct-pat-guide")?.addEventListener("click", () => {
      openPatGuideModal(container.querySelector("#acct-modal"), signal);
    }, { signal });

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
        state.latestId = res.key?.id || "";
        state.latestRaw = res.rawKey || "";
        showToast("个人 API Key 已创建，请在表格「密钥」列及时复制保存", "ok");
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
