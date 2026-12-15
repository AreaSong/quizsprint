import { apiRequest, escapeHtml, showToast } from "../../api.js";
import { renderCheckChipHtml } from "../../ui/controls.js";

/** 独立的「规划数据源设置」弹窗（支持本地模式 / 直连公网 / 直连内网、测试连通性与免重启即时生效） */
export const openTodoRemoteConfigModal = async ({ onSaved } = {}) => {
  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  const close = () => {
    document.removeEventListener("keydown", onEsc);
    backdrop.remove();
  };
  const onEsc = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onEsc);
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
  document.body.appendChild(backdrop);

  let mode = "local";
  let cfg = { mode: "local", url: "", hasApiKey: false, apiKeyMask: "", active: false, source: "default" };
  try {
    const res = await apiRequest("/api/admin/todo/remote-config", { fresh: true });
    cfg = res.config || cfg;
    mode = cfg.mode || "local";
  } catch (err) {
    showToast(err.message || "读取数据源配置失败", "bad");
    close();
    return;
  }

  backdrop.innerHTML = `
    <div class="modal-card modal-shell" role="dialog" aria-modal="true" aria-label="规划数据源设置" style="width:min(540px,94vw);">
      <div class="modal-head">
        <div class="row-gap" style="gap:8px;">
          <h3 style="margin:0;">规划数据源设置</h3>
          <span id="qtr-badge" class="qs-tag ${cfg.active ? "qs-tag--warn" : "qs-tag--ok"}">${cfg.active ? (cfg.mode === "lan" ? "已直连内网" : "已直连公网") : "本地模式"}</span>
        </div>
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" id="qtr-close">关闭</button>
      </div>
      <div class="modal-body stack-form">
        <div class="muted-text" style="font-size:0.79rem;line-height:1.6;">
          本机开发时可直接连公网或局域网节点的 <code>#todo</code> 规划与截图，保存即生效无需重启；题库、用户与考试仍严格跑本地库，且配置不入 Git、不进灾备包。
        </div>
        <div class="row-gap" style="justify-content:space-between;flex-wrap:wrap;gap:8px;">
          <span style="font-size:0.82rem;font-weight:600;">连接模式</span>
          <div class="qs-seg" role="tablist" aria-label="规划数据源模式">
            <button type="button" class="qs-seg-btn js-qtr-mode" data-mode="local">本地模式</button>
            <button type="button" class="qs-seg-btn js-qtr-mode" data-mode="public">直连公网</button>
            <button type="button" class="qs-seg-btn js-qtr-mode" data-mode="lan">直连内网</button>
          </div>
        </div>
        <div id="qtr-fields" class="stack-form" style="gap:10px;">
          <label class="field-group" style="margin:0;">
            <span style="font-size:0.78rem;color:var(--ink-2);">远程节点地址</span>
            <input id="qtr-url" type="url" value="${escapeHtml(cfg.url || "")}" placeholder="https://quiz.example.com">
          </label>
          <label class="field-group" style="margin:0;">
            <span style="font-size:0.78rem;color:var(--ink-2);">远程 API Key（推荐 L1 <code>ak_dev_</code> 研发协作密钥）</span>
            <input id="qtr-key" type="password" autocomplete="off" placeholder="${cfg.hasApiKey ? `已保存 ${escapeHtml(cfg.apiKeyMask)}（留空保持不变，填写则覆盖）` : "填入 ak_dev_... 密钥"}">
          </label>
          ${renderCheckChipHtml({
            id: "qtr-autosync",
            checked: cfg.autoSyncLocalFile !== false,
            className: "sec-check-chip",
            wrapAttrs: { style: "justify-content:flex-start;" },
            renderLabel: () => "拉取或修改远程规划后，默认自动同步到本地 <code>TODO.md</code> 与 <code>data/todo-assets/</code>"
          })}
        </div>
        <div id="qtr-status" class="muted-text" style="font-size:0.77rem;">
          ${cfg.active ? `当前已直连：${escapeHtml(cfg.url)}（${cfg.source === "env" ? "来自 .env" : "来自本机设置"}）` : "当前使用本机仓库 TODO.md 与本地规划库"}
        </div>
        <div class="row-gap" style="justify-content:flex-end;gap:8px;padding-top:6px;border-top:1px solid var(--line);flex-wrap:wrap;">
          <button type="button" id="qtr-pull" class="qs-btn qs-btn--ghost qs-btn--sm">立即同步到本地 TODO.md</button>
          <button type="button" id="qtr-test" class="qs-btn qs-btn--secondary qs-btn--sm">测试连通性</button>
          <button type="button" id="qtr-save" class="qs-btn qs-btn--primary qs-btn--sm">保存并生效</button>
        </div>
      </div>
    </div>
  `;

  const fieldsEl = backdrop.querySelector("#qtr-fields");
  const urlEl = backdrop.querySelector("#qtr-url");
  const keyEl = backdrop.querySelector("#qtr-key");
  const autoSyncEl = backdrop.querySelector("#qtr-autosync");
  const pullBtn = backdrop.querySelector("#qtr-pull");
  const testBtn = backdrop.querySelector("#qtr-test");
  const statusEl = backdrop.querySelector("#qtr-status");

  const syncModeUi = () => {
    backdrop.querySelectorAll(".js-qtr-mode").forEach((b) => b.classList.toggle("is-active", b.dataset.mode === mode));
    fieldsEl.hidden = mode === "local";
    testBtn.hidden = mode === "local";
    pullBtn.hidden = mode === "local";
    urlEl.placeholder = mode === "lan" ? "http://192.168.1.10:8787（局域网 / 内网地址）" : "https://quiz.example.com（公网地址）";
  };
  syncModeUi();

  backdrop.querySelector("#qtr-close")?.addEventListener("click", close);
  backdrop.querySelectorAll(".js-qtr-mode").forEach((b) => b.addEventListener("click", () => {
    mode = b.dataset.mode || "local";
    syncModeUi();
  }));

  pullBtn?.addEventListener("click", async () => {
    statusEl.textContent = "正在拉取远程规划与截图并写入本地 TODO.md…";
    try {
      const res = await apiRequest("/api/admin/todo/remote-config/pull-local", {
        method: "POST",
        body: JSON.stringify({ url: urlEl.value.trim(), apiKey: keyEl.value.trim() })
      });
      const msg = `${res.updatedFile ? "已更新本地 TODO.md" : "本地 TODO.md 已是最新"}（共 ${res.total} 项，新下载截图 ${res.downloadedAssets} 张）`;
      statusEl.textContent = msg;
      showToast(msg, "ok");
    } catch (err) {
      statusEl.textContent = err.message || "同步失败";
      showToast(err.message || "同步失败", "bad");
    }
  });

  testBtn?.addEventListener("click", async () => {
    statusEl.textContent = "正在探测远程规划节点连通性…";
    try {
      const res = await apiRequest("/api/admin/todo/remote-config/test", {
        method: "POST",
        body: JSON.stringify({ url: urlEl.value.trim(), apiKey: keyEl.value.trim() })
      });
      statusEl.textContent = `连通成功（${res.latencyMs}ms）：远端共 ${res.total} 项规划（待处理 ${res.open} 项）`;
      showToast(`连通成功（${res.latencyMs}ms）`, "ok");
    } catch (err) {
      statusEl.textContent = err.message || "连通失败";
      showToast(err.message || "连通失败", "bad");
    }
  });

  backdrop.querySelector("#qtr-save")?.addEventListener("click", async () => {
    try {
      const saved = await apiRequest("/api/admin/todo/remote-config", {
        method: "PUT",
        body: JSON.stringify({
          mode,
          url: urlEl.value.trim(),
          apiKey: keyEl.value.trim(),
          autoSyncLocalFile: Boolean(autoSyncEl?.checked)
        })
      });
      showToast(saved.config?.active ? `已切换至远程规划（${saved.config.url}）` : "已切换回本地规划模式", "ok");
      close();
      await onSaved?.(saved.config);
    } catch (err) {
      showToast(err.message || "保存失败", "bad");
    }
  });
};
