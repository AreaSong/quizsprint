import { apiRequest, showToast } from "../../api.js";
import { openConfirmDialog, openFormDialog } from "../../ui/dialog.js";

export const copyTextSafe = async (text) => {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  document.execCommand("copy");
  ta.remove();
};

export const readCurrentPageContext = () => {
  const hash = String(window.location.hash || "#banks").split("?")[0] || "#banks";
  return `${hash} · ${window.innerWidth}×${window.innerHeight}`;
};

const readFileAsDataUrl = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result || ""));
  reader.onerror = () => reject(new Error("读取图片失败"));
  reader.readAsDataURL(file);
});

/** 上传或粘贴待办截图到超管隔离存储目录 */
export const uploadTodoScreenshotFile = async (file, signal) => {
  if (!file || !String(file.type || "").startsWith("image/")) {
    throw new Error("仅支持粘贴或上传图片文件");
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error("单张截图不能超过 5MB");
  }
  const dataUrl = await readFileAsDataUrl(file);
  if (signal?.aborted) return null;
  return apiRequest("/api/admin/todo/assets", {
    method: "POST",
    body: JSON.stringify({ dataUrl }),
    signal
  });
};

const emitTodoChanged = (detail) => {
  try { window.dispatchEvent(new CustomEvent("qs:todo-updated", { detail })); } catch { /* ignore */ }
};

export const runTodoMutation = async (payload, { onUpdated, successMsg, signal }) => {
  const res = await apiRequest("/api/admin/todo", {
    method: "PUT",
    body: JSON.stringify(payload),
    signal
  });
  if (signal?.aborted) return;
  if (successMsg) showToast(successMsg, "ok");
  const next = { todo: res.todo || "", todoMeta: res.todoMeta || null };
  emitTodoChanged(next);
  onUpdated?.(next);
};

const stopSummaryKeyToggle = (btn, signal) => {
  btn.addEventListener("keydown", (e) => {
    if (e.key === " " || e.key === "Enter") e.stopPropagation();
  }, { signal });
};

const bindItemActions = ({ stageEl, todoDoc, signal, isBusy, runGuarded, onUpdated }) => {
  stageEl.querySelectorAll(".js-todo-toggle").forEach((btn) => {
    stopSummaryKeyToggle(btn, signal);
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const id = btn.dataset.todoId || "";
      if (!id || isBusy()) return;
      runGuarded(() => runTodoMutation({ action: "toggle", id }, { onUpdated, signal }));
    }, { signal });
  });

  stageEl.querySelectorAll(".js-todo-edit").forEach((btn) => {
    stopSummaryKeyToggle(btn, signal);
    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (isBusy()) return;
      const item = todoDoc?.items?.find((it) => it.id === btn.dataset.todoId);
      if (!item) return;
      const vals = await openFormDialog({
        title: "编辑待办事项",
        submitText: "保存修改",
        maxWidth: 520,
        fields: [
          { name: "group", label: "所属分组", value: item.group, required: true, placeholder: "例如：新需求规划" },
          {
            name: "priority",
            label: "优先级",
            type: "select",
            value: item.priority || "",
            options: [
              { value: "p0", label: "P0 紧急" },
              { value: "p1", label: "P1 高优" },
              { value: "p2", label: "P2 常规" },
              { value: "", label: "无优先级标记" }
            ]
          },
          { name: "title", label: "待办标题", value: item.rawTitle || item.title, required: true },
          { name: "details", label: "补充说明（第一行为主说明，换行自动转为子条目）", type: "textarea", rows: 5, value: item.details.join("\n") },
          { name: "done", label: "已完成", type: "checkbox", value: Boolean(item.done) }
        ]
      });
      if (!vals || signal?.aborted) return;
      runGuarded(() => runTodoMutation({ action: "update", id: item.id, ...vals }, { onUpdated, successMsg: "已更新待办", signal }));
    }, { signal });
  });

  stageEl.querySelectorAll(".js-todo-del").forEach((btn) => {
    stopSummaryKeyToggle(btn, signal);
    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (isBusy()) return;
      const item = todoDoc?.items?.find((it) => it.id === btn.dataset.todoId);
      if (!item) return;
      const ok = await openConfirmDialog({
        title: "删除待办事项",
        message: `确定删除「${item.title}」吗？\n删除后将保存在站内库，写回 TODO.md 前随时可点击「还原仓库版」撤回。`,
        confirmText: "确认删除",
        danger: true
      });
      if (!ok || signal?.aborted) return;
      runGuarded(() => runTodoMutation({ action: "delete", id: item.id }, { onUpdated, successMsg: "已删除待办", signal }));
    }, { signal });
  });
};

const bindToolbarActions = ({ stageEl, info, signal, isBusy, runGuarded, onUpdated }) => {
  stageEl.querySelector("#cl-todo-raw")?.addEventListener("click", async () => {
    if (isBusy()) return;
    const vals = await openFormDialog({
      title: "编辑 TODO.md 原文",
      description: "保存后先存于站内数据库（不影响生产一键更新）；本地开发时可点击「写回 TODO.md」同步落盘。",
      submitText: "保存原文",
      maxWidth: 680,
      fields: [{ name: "markdown", label: "Markdown 正文", type: "textarea", rows: 14, mono: true, required: true, value: info?.todo || "" }]
    });
    if (!vals || signal?.aborted) return;
    runGuarded(() => runTodoMutation({ action: "save_raw", markdown: vals.markdown }, { onUpdated, successMsg: "已保存待办原文", signal }));
  }, { signal });

  stageEl.querySelector("#cl-todo-copy")?.addEventListener("click", async () => {
    try {
      await copyTextSafe(info?.todo || "");
      if (!signal?.aborted) showToast("已复制最新 TODO.md 内容", "ok");
    } catch {
      if (!signal?.aborted) showToast("复制失败，请使用「编辑原文」手动复制", "bad");
    }
  }, { signal });

  stageEl.querySelector("#cl-todo-sync-file")?.addEventListener("click", async () => {
    if (isBusy()) return;
    const ok = await openConfirmDialog({
      title: "写回仓库 TODO.md",
      message: "将把当前最新待办直接写入服务器/本地仓库根目录的 TODO.md 文件。\n\n提示：本地开发环境下写回后，IDE 与 AI 对话即可直接读取最新清单；若是使用「在线更新」拉取 Git 的生产服务器，写回后请记得先提交或改用「复制 Markdown」。",
      confirmText: "确认写回"
    });
    if (!ok || signal?.aborted) return;
    runGuarded(async () => {
      const res = await apiRequest("/api/admin/todo/sync-file", { method: "POST", signal });
      if (signal?.aborted) return;
      showToast("已双向同步写回仓库 TODO.md", "ok");
      const next = { todo: res.todo || "", todoMeta: res.todoMeta || null };
      emitTodoChanged(next);
      onUpdated?.(next);
    });
  }, { signal });

  stageEl.querySelector("#cl-todo-discard")?.addEventListener("click", async () => {
    if (isBusy()) return;
    const ok = await openConfirmDialog({
      title: "还原为仓库 TODO.md 版本",
      message: "将丢弃尚未写回文件的网页端临时修改，恢复与仓库当前 TODO.md 一致，确定继续吗？",
      confirmText: "确认还原",
      danger: true
    });
    if (!ok || signal?.aborted) return;
    runGuarded(() => runTodoMutation({ action: "discard" }, { onUpdated, successMsg: "已还原为仓库 TODO.md 版本", signal }));
  }, { signal });
};

/** 绑定超管待办视图的双向交互事件（勾选、增删改、原文编辑、复制与写回 TODO.md） */
export const bindTodoStageActions = ({ stageEl, info, todoDoc, signal, onUpdated }) => {
  let busy = false;
  const isBusy = () => busy;
  const runGuarded = async (fn) => {
    if (busy) return;
    busy = true;
    try { await fn(); }
    catch (err) { if (!signal?.aborted) showToast(err.message || "待办操作失败", "bad"); }
    finally { busy = false; }
  };

  stageEl.querySelector("#cl-todo-add-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (busy) return;
    const title = stageEl.querySelector("#cl-todo-title")?.value.trim();
    if (!title) return;
    const group = stageEl.querySelector("#cl-todo-group")?.value.trim() || "新需求规划";
    const priority = stageEl.querySelector("#cl-todo-pri")?.value || "";
    runGuarded(() => runTodoMutation({ action: "add", group, priority, title }, { onUpdated, successMsg: "已添加到待办清单", signal }));
  }, { signal });

  bindItemActions({ stageEl, todoDoc, signal, isBusy, runGuarded, onUpdated });
  bindToolbarActions({ stageEl, info, signal, isBusy, runGuarded, onUpdated });
};
