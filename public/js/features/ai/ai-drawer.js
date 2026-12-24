import { escapeHtml, showToast } from "../../api.js";
import { aiStreamRequest } from "../../api-ext.js";
import { bindModalBackdropClose, openStaticModal } from "../../ui/dialog.js";
import { renderRichMarkdown } from "../../ui/markdown.js";

let drawerEl = null;
let activeAbort = null;
let drawerMessages = [];
let drawerQuestion = null;

const ensureDrawer = () => {
  if (drawerEl) return drawerEl;
  drawerEl = document.createElement("div");
  drawerEl.id = "global-ai-drawer";
  drawerEl.className = "modal-backdrop";
  drawerEl.hidden = true;
  drawerEl.innerHTML = `
    <div class="modal-card ai-drawer-card">
      <div class="modal-head">
        <div>
          <h3 style="margin:0;">AI 单题助教</h3>
          <p class="muted-text" id="aid-sub" style="margin:2px 0 0;font-size:.8rem;"></p>
        </div>
        <div class="row-gap">
          <button type="button" id="aid-clear" class="btn ghost tiny">清空</button>
          <button type="button" id="aid-close" class="btn ghost tiny">关闭</button>
        </div>
      </div>
      <div id="aid-q-box" class="aid-q-preview"></div>
      <div class="row-gap wrap" style="margin:8px 0;">
        <button type="button" class="btn soft-active tiny js-aid-quick" data-prompt="请给出本题的详细解析、核心考点和易错点提醒。">深度解析</button>
        <button type="button" class="btn soft-active tiny js-aid-quick" data-prompt="请结合我的作答，分析我为什么会做错，以及如何避免再次踩坑。">分析我的错因</button>
        <button type="button" class="btn soft-active tiny js-aid-quick" data-prompt="请围绕这道题的同一考点，给我出一道新的同类变式练习题（先给题干和选项，最后折叠或另起一段给答案解析）。">出同类变式题</button>
      </div>
      <div id="aid-log" class="aid-log"></div>
      <div class="aid-input-row">
        <textarea id="aid-input" class="input" rows="2" placeholder="输入你的追问（Enter 发送，Shift+Enter 换行）..."></textarea>
        <div class="row-gap" style="flex-direction:column;">
          <button type="button" id="aid-send" class="btn primary tiny">发送</button>
          <button type="button" id="aid-stop" class="btn danger tiny" hidden>停止</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(drawerEl);

  const closeDrawer = bindModalBackdropClose(drawerEl, () => {
    activeAbort?.abort();
    activeAbort = null;
    drawerEl.hidden = true;
  }, { reusable: true });
  drawerEl.querySelector("#aid-close").addEventListener("click", closeDrawer);
  drawerEl.querySelector("#aid-clear").addEventListener("click", () => {
    activeAbort?.abort();
    drawerMessages = [];
    renderLog();
  });
  drawerEl.querySelector("#aid-stop").addEventListener("click", () => {
    activeAbort?.abort();
    activeAbort = null;
    syncBusy(false);
  });
  drawerEl.querySelectorAll(".js-aid-quick").forEach((btn) => btn.addEventListener("click", () => sendPrompt(btn.dataset.prompt)));
  drawerEl.querySelector("#aid-send").addEventListener("click", () => {
    const inp = drawerEl.querySelector("#aid-input");
    const txt = inp.value.trim();
    if (!txt) return;
    inp.value = "";
    sendPrompt(txt);
  });
  drawerEl.querySelector("#aid-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      drawerEl.querySelector("#aid-send").click();
    }
  });
  return drawerEl;
};

const syncBusy = (busy) => {
  if (!drawerEl) return;
  drawerEl.querySelector("#aid-send").disabled = busy;
  drawerEl.querySelector("#aid-stop").hidden = !busy;
};

const renderLog = () => {
  const log = drawerEl?.querySelector("#aid-log");
  if (!log) return;
  if (!drawerMessages.length) {
    log.innerHTML = `<div class="muted-text" style="text-align:center;padding:24px 8px;">点击上方快捷按钮或直接提问，支持实时流式回答。</div>`;
    return;
  }
  log.innerHTML = drawerMessages.map((m) => `
    <div class="chat-msg ${m.role === "user" ? "is-user" : "is-ai"} ${m.isError ? "is-err" : ""}">
      <div class="chat-bubble">${m.role === "user" ? escapeHtml(m.content) : renderRichMarkdown(m.content || "思考中...")}</div>
    </div>
  `).join("");
  log.scrollTop = log.scrollHeight;
};

const sendPrompt = async (text) => {
  if (!drawerQuestion) return;
  activeAbort?.abort();
  const ac = new AbortController();
  activeAbort = ac;
  const userMsg = { role: "user", content: text };
  const aiMsg = { role: "assistant", content: "" };
  drawerMessages.push(userMsg, aiMsg);
  syncBusy(true);
  renderLog();

  try {
    const cleanHistory = drawerMessages.slice(0, -1).filter((m) => !m.isError);
    const fullReply = await aiStreamRequest("/api/ai/chat/stream", { question: drawerQuestion, messages: cleanHistory }, {
      signal: ac.signal,
      onDelta: (_d, full) => {
        aiMsg.content = full;
        renderLog();
      }
    });
    if (!aiMsg.content && fullReply) aiMsg.content = fullReply;
    if (!aiMsg.content) aiMsg.content = "（模型未返回正文）";
  } catch (err) {
    if (err?.name === "AbortError") {
      aiMsg.content = aiMsg.content ? `${aiMsg.content}\n\n*（已手动停止生成）*` : "已停止生成";
    } else {
      aiMsg.isError = true;
      aiMsg.content = `请求失败：${err.message || "未知错误"}`;
      showToast(err.message || "AI 请求失败", "bad");
    }
  } finally {
    if (activeAbort === ac) activeAbort = null;
    syncBusy(false);
    renderLog();
  }
};

/** 在考试复盘、我的学习或搜题页一键打开全局单题 AI 助教抽屉 */
export const openQuestionAiDrawer = (question, { autoPrompt = "" } = {}) => {
  const el = ensureDrawer();
  activeAbort?.abort();
  drawerQuestion = {
    title: question?.title || "",
    options: question?.options || [],
    answers: question?.answers || question?.expected || [],
    analysis: question?.analysis || "",
    userSelected: question?.userSelected || question?.selected || [],
    userNote: question?.userNote || question?.note || ""
  };
  drawerMessages = [];
  el.querySelector("#aid-sub").textContent = drawerQuestion.userSelected?.length
    ? `已附带你的作答上下文（${drawerQuestion.userSelected.join(" / ").slice(0, 40)}）`
    : "基于当前试题上下文提供流式 1v1 辅导";
  el.querySelector("#aid-q-box").innerHTML = `
    <div style="font-weight:600;margin-bottom:4px;">${escapeHtml(String(drawerQuestion.title).slice(0, 140))}</div>
    ${drawerQuestion.answers?.length ? `<div class="muted-text" style="font-size:.78rem;">参考答案：${escapeHtml(drawerQuestion.answers.join(" | ").slice(0, 120))}</div>` : ""}
  `;
  openStaticModal(el);
  syncBusy(false);
  renderLog();
  if (autoPrompt) sendPrompt(autoPrompt);
};
