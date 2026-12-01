import { apiRequest, escapeHtml, getCloudUser, showToast } from "../api.js";
import { exportMyProgressJson, triggerImportMyProgress } from "../site-shell.js";
import { openMySubmissionsModal } from "./exam-submissions-modal.js";

const renderGuestHtml = () => `
  <div class="panel empty-state">
    <strong style="font-size:1rem;">登录后使用个人中心</strong>
    <p class="muted-text" style="margin:0;">昵称、密码、成绩单、学习进度和排行榜姓名都在这里。</p>
    <button type="button" id="acct-login" class="btn primary tiny">立即登录</button>
  </div>
`;

const renderAccountHtml = (user) => `
  <div class="panel view-frame">
    <div class="view-head">
      <h2 style="margin:0;">个人中心</h2>
      <p class="muted-text" style="margin:6px 0 0;">${escapeHtml(user.nickname || user.username)} · ${escapeHtml(user.username)}</p>
    </div>
    <div class="view-scroll" style="display:flex;flex-direction:column;gap:12px;">
      <section class="panel" style="margin:0;">
        <h3 style="margin:0 0 10px;font-size:1rem;">账号与成绩</h3>
        <div class="row-gap">
          <button type="button" id="acct-nick" class="btn ghost tiny">修改昵称</button>
          <button type="button" id="acct-pwd" class="btn ghost tiny">修改密码</button>
          <button type="button" id="acct-scores" class="btn ghost tiny">我的成绩单</button>
        </div>
      </section>
      <section class="panel" style="margin:0;">
        <h3 style="margin:0 0 10px;font-size:1rem;">学习进度</h3>
        <div class="row-gap">
          <button type="button" id="acct-exp" class="btn ghost tiny">导出学习进度</button>
          <button type="button" id="acct-imp" class="btn ghost tiny">导入学习进度</button>
        </div>
      </section>
      <section class="panel" style="margin:0;">
        <h3 style="margin:0 0 10px;font-size:1rem;">AI 与排行榜</h3>
        <div class="row-gap" style="margin-bottom:10px;">
          <button type="button" id="acct-ai" class="btn ghost tiny">AI 模型设置</button>
        </div>
        <label class="switch-row">
          <span>排行榜隐藏我的姓名</span>
          <input id="acct-hide" type="checkbox" ${user.hideLeaderboard ? "checked" : ""}>
        </label>
        <p class="muted-text" style="margin:8px 0 0;">打开后，其他同学看到的是「甲同学」「乙同学」。你自己的榜单仍显示真名。</p>
      </section>
    </div>
  </div>
  <div id="acct-modal" class="modal-backdrop" hidden></div>
`;

const saveHideLeaderboard = async (input, ctx) => {
  const next = input.checked;
  try {
    await apiRequest("/api/user/profile", { method: "PUT", body: JSON.stringify({ hideLeaderboard: next }) });
    await ctx.onAuthChanged?.();
    showToast(next ? "已在排行榜隐藏姓名" : "排行榜已恢复显示姓名", "ok");
  } catch (err) {
    input.checked = !next;
    showToast(err.message, "bad");
  }
};

const bindAccountActions = (container, ctx) => {
  container.querySelector("#acct-nick")?.addEventListener("click", () => ctx.onChangeNick?.());
  container.querySelector("#acct-pwd")?.addEventListener("click", () => ctx.onChangePwd?.());
  container.querySelector("#acct-scores")?.addEventListener("click", () => {
    openMySubmissionsModal(container.querySelector("#acct-modal")).catch((err) => showToast(err.message, "bad"));
  });
  container.querySelector("#acct-exp")?.addEventListener("click", () => exportMyProgressJson());
  container.querySelector("#acct-imp")?.addEventListener("click", () => {
    triggerImportMyProgress(async () => { await ctx.onAuthChanged?.(); });
  });
  container.querySelector("#acct-ai")?.addEventListener("click", () => ctx.onOpenAi?.());
  container.querySelector("#acct-hide")?.addEventListener("change", (e) => saveHideLeaderboard(e.target, ctx));
};

export const renderAccountView = (container, ctx = {}) => {
  const user = getCloudUser();
  if (!user) {
    container.innerHTML = renderGuestHtml();
    container.querySelector("#acct-login")?.addEventListener("click", () => ctx.onRequireUserLogin?.());
    return;
  }
  container.innerHTML = renderAccountHtml(user);
  bindAccountActions(container, ctx);
};
