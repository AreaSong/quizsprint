import { apiRequest, getCloudUser, getGlobalSettings, saveGlobalSettings, showToast } from "../../api.js";
import { bindModalBackdropClose, enhanceModalBackdrop, openStaticModal } from "../../ui/dialog.js";
import { buildChangelogShellHtml, matchesChangelogQuery, parseChangelogVersions, renderChangelogRailHtml, renderContentStageHtml, renderTimelineStageHtml } from "./changelog-render.js";
import { markAllUpdatesRead } from "./update-notice.js";

let activeModalTeardown = null;

/** 零重绘双栏 Release Notes「版本与更新日志」弹窗（首屏精简日志按需自动补全完整历史；管理员支持切换管理详版/用户版） */
export const openChangelogModal = async (info, isAdmin = false, { audience = "admin" } = {}) => {
  const modal = document.getElementById("site-modal");
  if (!modal) return;
  const needFetch = Boolean(info?.changelogTruncated || (isAdmin && !info?.publicChangelog));
  if (needFetch) {
    try {
      const full = await apiRequest("/api/site/changelog", { silent: true });
      if (full?.changelog) {
        info.changelog = full.changelog;
        if (typeof full.publicChangelog === "string") info.publicChangelog = full.publicChangelog;
        if (Array.isArray(full.changelogAdminMarkers)) info.changelogAdminMarkers = full.changelogAdminMarkers;
        info.changelogTruncated = false;
      }
    } catch { /* 网络异常时平滑降级展示已预载的近期摘要 */ }
  }
  const wasMaximized = Boolean(modal.querySelector(".cl-wide-modal.is-maximized"));
  activeModalTeardown?.();
  delete modal.dataset.lockDismiss;
  openStaticModal(modal);
  markAllUpdatesRead(info, getCloudUser());

  const hasAudienceToggle = Boolean(isAdmin && typeof info?.publicChangelog === "string" && info.publicChangelog.trim());
  let activeAudience = hasAudienceToggle && audience === "public" ? "public" : "admin";
  const buildVersionsFor = (aud) => {
    const rawLog = aud === "public" ? info.publicChangelog : (info?.changelog || "");
    return parseChangelogVersions(rawLog, aud === "admin" && isAdmin ? (info?.changelogAdminMarkers || []) : []);
  };
  let versions = buildVersionsFor(activeAudience);
  const calcTotalItems = () => versions.reduce((sum, v) => sum + v.items.length, 0);
  const updates = () => (Array.isArray(info?.contentUpdates) ? info.contentUpdates : []);
  const state = {
    view: "version",
    activeVerId: versions[0]?.id || "",
    searchVerId: "",
    q: "",
    cat: "all",
    expandAll: false
  };

  const modalAc = new AbortController();
  const modalSig = modalAc.signal;
  let stageAc = new AbortController();
  let searchTimer = null;
  let composing = false;

  const teardown = () => {
    clearTimeout(searchTimer);
    stageAc.abort();
    modalAc.abort();
    if (activeModalTeardown === teardown) activeModalTeardown = null;
  };
  activeModalTeardown = teardown;
  const closeModal = bindModalBackdropClose(modal, () => { teardown(); modal.hidden = true; });

  modal.innerHTML = buildChangelogShellHtml(info, versions, calcTotalItems(), updates().length, Boolean(getGlobalSettings().autoPopupUpdates), {
    audience: activeAudience,
    hasAudienceToggle
  });
  if (wasMaximized) modal.querySelector(".cl-wide-modal")?.classList.add("is-maximized");
  enhanceModalBackdrop(modal);

  const railEl = modal.querySelector("#cl-rail");
  const stageEl = modal.querySelector("#cl-stage");
  const qEl = modal.querySelector("#cl-search-q");
  const clearBtn = modal.querySelector("#cl-search-clear");
  const getRailOrder = () => [
    ...versions.map((v) => ({ view: "version", id: v.id })),
    { view: "content", id: "__content__" }
  ];

  const syncRail = () => {
    const ql = String(state.q || "").trim().toLowerCase();
    const isSearching = Boolean(ql);
    if (clearBtn) clearBtn.hidden = !isSearching;
    const archiveEl = railEl?.querySelector("#cl-rail-archive");
    const verBtns = railEl ? [...railEl.querySelectorAll(".js-cl-ver")] : [];
    const contentBtn = railEl?.querySelector(".js-cl-content");
    const cuCntEl = railEl?.querySelector(".js-cu-cnt");
    let archiveNeedsOpen = false;
    verBtns.forEach((btn) => {
      const vid = btn.dataset.ver || "";
      const ver = versions.find((v) => v.id === vid);
      const hitEl = btn.querySelector(".js-ver-hit");
      const active = state.view === "version" && (isSearching ? state.searchVerId === vid : state.activeVerId === vid);
      btn.classList.toggle("is-active", active);
      const inArchive = Boolean(archiveEl && archiveEl.contains(btn));
      if (inArchive && active) archiveNeedsOpen = true;
      if (isSearching && ver) {
        const hits = ver.items.filter((it) => matchesChangelogQuery(it, ql)).length;
        btn.classList.toggle("is-dimmed", hits === 0);
        if (inArchive && hits > 0) archiveNeedsOpen = true;
        if (hitEl) { hitEl.hidden = false; hitEl.textContent = hits > 0 ? `${hits} 命中` : "0"; }
      } else {
        btn.classList.remove("is-dimmed");
        if (hitEl) hitEl.hidden = true;
      }
    });
    if (archiveEl && archiveNeedsOpen) archiveEl.open = true;
    contentBtn?.classList.toggle("is-active", state.view === "content");
    if (cuCntEl) {
      const len = updates().length;
      cuCntEl.textContent = String(len);
      cuCntEl.classList.toggle("qs-tag--ok", len > 0);
    }
  };

  const renderStage = (resetScroll = true) => {
    stageAc.abort();
    stageAc = new AbortController();
    const sig = stageAc.signal;
    stageEl.innerHTML = state.view === "content"
      ? renderContentStageHtml(updates(), isAdmin)
      : renderTimelineStageHtml(versions, state);
    if (resetScroll) {
      const scroller = stageEl.querySelector(".cl-scroll-body");
      if (scroller) scroller.scrollTop = 0;
    }

    const expandBtn = stageEl.querySelector("#cl-expand-all");
    expandBtn?.addEventListener("click", () => {
      const items = [...stageEl.querySelectorAll("details.cl-tl-item")];
      const shouldOpen = items.some((d) => !d.open);
      state.expandAll = shouldOpen;
      items.forEach((d) => { d.open = shouldOpen; });
      expandBtn.textContent = shouldOpen ? "全部收起" : "全部展开";
    }, { signal: sig });

    stageEl.querySelector("#cl-search-all-vers")?.addEventListener("click", () => {
      state.searchVerId = "";
      state.cat = "all";
      syncRail();
      renderStage(true);
    }, { signal: sig });

    stageEl.querySelectorAll(".js-cl-cat").forEach((btn) => btn.addEventListener("click", () => {
      const next = btn.dataset.cat || "all";
      if (state.cat === next) return;
      state.cat = next;
      state.expandAll = false;
      renderStage(true);
    }, { signal: sig }));

    if (isAdmin && state.view === "content") {
      stageEl.querySelector("#cl-cu-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const title = stageEl.querySelector("#cl-cu-title")?.value.trim();
        if (!title) return;
        try {
          const res = await apiRequest("/api/admin/content-updates", {
            method: "POST",
            body: JSON.stringify({ category: stageEl.querySelector("#cl-cu-cat").value, title })
          });
          info.contentUpdates = res.updates || [];
          showToast("已记录到内容更新动态", "ok");
          syncRail();
          renderStage(false);
        } catch (err) { showToast(err.message, "bad"); }
      }, { signal: sig });
      stageEl.querySelectorAll(".js-del-cu").forEach((btn) => btn.addEventListener("click", async () => {
        try {
          const res = await apiRequest(`/api/admin/content-updates/${encodeURIComponent(btn.dataset.cuId)}`, { method: "DELETE" });
          info.contentUpdates = res.updates || [];
          syncRail();
          renderStage(false);
        } catch (err) { showToast(err.message, "bad"); }
      }, { signal: sig }));
    }
  };

  const applySearch = (val) => {
    const next = String(val || "").trim();
    if (next === state.q && state.view === "version") return;
    state.q = next;
    state.searchVerId = "";
    state.cat = "all";
    if (next) state.view = "version";
    syncRail();
    renderStage(true);
  };

  modal.querySelector("#cl-close")?.addEventListener("click", closeModal, { signal: modalSig });
  const audBtns = [...modal.querySelectorAll(".js-cl-aud")];
  audBtns.forEach((btn) => btn.addEventListener("click", () => {
    const nextAud = btn.dataset.aud === "public" ? "public" : "admin";
    if (nextAud === activeAudience) return;
    activeAudience = nextAud;
    audBtns.forEach((b) => {
      const on = (b.dataset.aud || "") === activeAudience;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    const wasArchiveOpen = Boolean(railEl?.querySelector("#cl-rail-archive")?.open);
    versions = buildVersionsFor(activeAudience);
    if (!versions.some((v) => v.id === state.activeVerId)) state.activeVerId = versions[0]?.id || "";
    if (state.searchVerId && !versions.some((v) => v.id === state.searchVerId)) state.searchVerId = "";
    state.cat = "all";
    state.expandAll = false;
    if (railEl) {
      railEl.innerHTML = renderChangelogRailHtml(versions, calcTotalItems(), updates().length);
      const nextArchive = railEl.querySelector("#cl-rail-archive");
      if (nextArchive && wasArchiveOpen) nextArchive.open = true;
    }
    syncRail();
    renderStage(true);
  }, { signal: modalSig }));

  railEl?.addEventListener("click", (e) => {
    const verBtn = e.target.closest(".js-cl-ver");
    if (verBtn) {
      const vid = verBtn.dataset.ver || versions[0]?.id || "";
      state.view = "version";
      state.cat = "all";
      if (state.q) {
        state.searchVerId = state.searchVerId === vid ? "" : vid;
      } else {
        if (state.activeVerId === vid && stageEl.childElementCount > 0) return;
        state.activeVerId = vid;
        state.expandAll = false;
      }
      syncRail();
      renderStage(true);
      return;
    }
    if (e.target.closest(".js-cl-content")) {
      if (state.view === "content") return;
      state.view = "content";
      syncRail();
      renderStage(true);
    }
  }, { signal: modalSig });

  qEl?.addEventListener("compositionstart", () => { composing = true; }, { signal: modalSig });
  qEl?.addEventListener("compositionend", () => { composing = false; clearTimeout(searchTimer); applySearch(qEl.value); }, { signal: modalSig });
  qEl?.addEventListener("input", () => {
    if (composing) return;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => applySearch(qEl.value), 120);
  }, { signal: modalSig });
  qEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); clearTimeout(searchTimer); applySearch(qEl.value); }
    else if (e.key === "Escape" && qEl.value) { e.preventDefault(); e.stopPropagation(); qEl.value = ""; clearTimeout(searchTimer); applySearch(""); }
  }, { signal: modalSig });
  clearBtn?.addEventListener("click", () => {
    if (qEl) { qEl.value = ""; qEl.focus(); }
    clearTimeout(searchTimer);
    applySearch("");
  }, { signal: modalSig });

  modal.querySelector("#cl-auto-pop")?.addEventListener("change", (e) => {
    const s = getGlobalSettings();
    s.autoPopupUpdates = Boolean(e.target.checked);
    saveGlobalSettings(s);
    showToast(s.autoPopupUpdates ? "已开启：有新更新时将自动弹出提示" : "已关闭：有新更新时仅显示红点提醒", "ok");
  }, { signal: modalSig });

  window.addEventListener("keydown", (e) => {
    if (modal.hidden) { teardown(); return; }
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const railOrder = getRailOrder();
    const curIdx = railOrder.findIndex((r) => (r.view === "version" ? state.view === "version" && state.activeVerId === r.id : state.view === r.view));
    const nextIdx = (curIdx + (e.key === "ArrowDown" ? 1 : -1) + railOrder.length) % railOrder.length;
    const target = railOrder[nextIdx];
    state.view = target.view;
    state.cat = "all";
    if (target.view === "version") {
      if (state.q) state.searchVerId = target.id;
      else { state.activeVerId = target.id; state.expandAll = false; }
    }
    syncRail();
    renderStage(true);
    modal.querySelector(".cl-rail-item.is-active")?.scrollIntoView({ block: "nearest" });
  }, { signal: modalSig });

  syncRail();
  renderStage(true);
};
