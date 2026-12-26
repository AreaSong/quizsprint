/**
 * 独立 #recovery 账号找回中心页面纯视图模板（渐进式连锁核验：答够分随时提前通关）。
 */
import { escapeHtml } from "../../api.js";
import { iconSvg } from "../../ui/icons.js";
import { renderSegmentedHtml } from "../../ui/primitives.js";

const STEPS = [
  { num: 1, label: "确认账号", desc: "输入登录用户名并完成人机验证" },
  { num: 2, label: "身份核验", desc: "优先自助恢复或按资料验证身份" },
  { num: 3, label: "重置 / 完成", desc: "立即设置新密码或等待邮箱答复" }
];

export const renderRecoveryPageStepper = (cur) => `
  <div class="rec-vsteps" aria-label="找回步骤">
    ${STEPS.map((s) => {
      const cls = cur > s.num ? "is-done" : (cur === s.num ? "is-active" : "");
      return `
        <div class="rec-vstep ${cls}">
          <i class="rec-vstep-dot">${cur > s.num ? "✓" : s.num}</i>
          <div class="rec-vstep-body">
            <span class="rec-vstep-title">${s.label}</span>
            <span class="rec-vstep-sub">${s.desc}</span>
          </div>
        </div>
      `;
    }).join("")}
  </div>
`;

const renderAcctBar = (savedUser, backId, backLabel) => `
  <div class="rec-subhead">
    <span class="muted-text" style="font-size:0.82rem;">当前账号：<code>${escapeHtml(savedUser)}</code></span>
    <button type="button" class="auth-link-btn" id="${backId}">${backLabel}</button>
  </div>
`;

export const renderRecoveryPageStageHtml = (st) => {
  const { stage, savedUser, caps, manualKind, evDraft, savedNote, savedContact, autoResetScore, doneTitle, doneMsg, doneSelfResolved, hasSelf } = st;

  if (stage === "lookup") {
    return `
      <h3 class="rec-main-title">确认需要找回的账号</h3>
      <p class="muted-text rec-lead">输入您的登录用户名并完成人机验证，系统将自动匹配最快的恢复方式。</p>
      <form id="qs-rec-lookup-form" class="stack-form" style="gap:14px;" novalidate>
        <label>
          <span>登录用户名</span>
          <input id="qs-lookup-user" value="${escapeHtml(savedUser)}" maxlength="64" required placeholder="请输入您的登录用户名">
        </label>
        <div id="qs-lookup-captcha" hidden></div>
        <div class="rec-form-foot" style="justify-content:space-between;">
          <span class="muted-text" style="font-size:0.74rem;">支持恢复密钥、老设备快速验证与邮箱复核</span>
          <button type="submit" id="qs-lookup-btn" class="qs-btn qs-btn--primary qs-btn--sm" style="min-width:96px;height:36px;">下一步 →</button>
        </div>
      </form>
    `;
  }

  if (stage === "choose") {
    const quickLabels = [caps.hasPasskey ? "通行密钥" : "", caps.hasOAuth ? "第三方账号" : ""].filter(Boolean).join(" / ");
    return `
      ${renderAcctBar(savedUser, "qs-rec-reuser", "← 更换账号")}
      <p class="muted-text rec-lead">已检测到该账号配置了以下快捷恢复方式，请优先选择：</p>
      <div class="rec-choice-list">
        ${caps.hasRecoveryKey ? `
          <button type="button" class="rec-choice-card" data-go-stage="self_pwd">
            <span class="rec-choice-ico">${iconSvg("lock", 18)}</span>
            <span class="rec-choice-body">
              <strong>凭离线恢复密钥立即重置密码</strong>
              <span class="muted-text">使用此前保存的 QSRK 恢复密钥，10 秒自助改密</span>
            </span>
            <span class="rec-choice-arrow" aria-hidden="true">›</span>
          </button>
        ` : ""}
        ${quickLabels ? `
          <button type="button" class="rec-choice-card" id="qs-rec-quick-login">
            <span class="rec-choice-ico">${iconSvg("key", 18)}</span>
            <span class="rec-choice-body">
              <strong>使用已绑定的${quickLabels}登录</strong>
              <span class="muted-text">返回登录页免密快捷进入后，在个人中心修改密码</span>
            </span>
            <span class="rec-choice-arrow" aria-hidden="true">›</span>
          </button>
        ` : ""}
        ${caps.totpEnabled ? `
          <button type="button" class="rec-choice-card" data-go-stage="self_2fa">
            <span class="rec-choice-ico">${iconSvg("key", 18)}</span>
            <span class="rec-choice-body">
              <strong>两步验证（2FA）无法使用</strong>
              <span class="muted-text">使用 8 位备用恢复码应急登录或一步自助解绑 2FA</span>
            </span>
            <span class="rec-choice-arrow" aria-hidden="true">›</span>
          </button>
        ` : ""}
      </div>
      <div class="rec-fallback-bar">
        <div class="auth-alt-divider" style="width:100%;margin:0 0 8px;"><span>以上方式均不可用？</span></div>
        <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm" id="qs-rec-to-round1" style="width:100%;">通过身份信息申诉找回 →</button>
      </div>
    `;
  }

  if (stage === "self_pwd") {
    return `
      ${renderAcctBar(savedUser, "qs-rec-back-choose", "← 返回方案列表")}
      <form id="qs-rec-self-pwd" class="stack-form" style="gap:11px;" novalidate>
        <label>
          <span>离线账号恢复密钥</span>
          <input id="qs-rk-key" maxlength="19" required placeholder="QSRK-XXXX-XXXX-XXXX" style="font-family:ui-monospace,monospace;letter-spacing:0.06em;">
        </label>
        <div class="auth-two-col">
          <label>
            <span>设置新密码</span>
            <div class="auth-pwd-wrap">
              <input id="qs-rk-pwd" type="password" autocomplete="new-password" required placeholder="至少 4 位">
              <button type="button" id="qs-rk-pwd-eye" class="qs-btn qs-btn--ghost qs-btn--sm auth-eye-btn" title="显示/隐藏密码" aria-label="显示或隐藏密码"></button>
            </div>
          </label>
          <label>
            <span>确认新密码</span>
            <div class="auth-pwd-wrap">
              <input id="qs-rk-pwd2" type="password" autocomplete="new-password" required placeholder="再次输入">
              <button type="button" id="qs-rk-pwd2-eye" class="qs-btn qs-btn--ghost qs-btn--sm auth-eye-btn" title="显示/隐藏确认密码" aria-label="显示或隐藏确认密码"></button>
            </div>
          </label>
        </div>
        <button type="submit" id="qs-rk-submit" class="qs-btn qs-btn--primary" style="width:100%;margin-top:2px;">验证恢复密钥并重置密码</button>
      </form>
      <div class="rec-fallback-bar">
        <button type="button" class="qs-btn qs-btn--ghost qs-btn--sm" id="qs-rec-to-round1" style="width:100%;">恢复密钥遗失？通过身份信息申诉找回 →</button>
      </div>
    `;
  }

  if (stage === "self_2fa") {
    return `
      ${renderAcctBar(savedUser, "qs-rec-back-choose", "← 返回方案列表")}
      <p class="muted-text rec-lead">使用开启 2FA 时保存的 <b>8 位备用恢复码</b>，可在下方一步自助解绑，或返回登录页应急登录。</p>
      <form id="qs-rec-self-2fa" class="stack-form" style="gap:11px;" novalidate>
        <label>
          <span>当前登录密码</span>
          <div class="auth-pwd-wrap">
            <input id="qs-r2-pwd" type="password" autocomplete="current-password" required placeholder="请输入账号登录密码">
            <button type="button" id="qs-r2-pwd-eye" class="qs-btn qs-btn--ghost qs-btn--sm auth-eye-btn" title="显示/隐藏密码" aria-label="显示或隐藏密码"></button>
          </div>
        </label>
        <label>
          <span>8 位备用恢复码</span>
          <input id="qs-r2-code" maxlength="10" required placeholder="例如 ABCD-EFGH" style="font-family:ui-monospace,monospace;letter-spacing:0.12em;">
        </label>
        <button type="submit" id="qs-r2-submit" class="qs-btn qs-btn--primary" style="width:100%;margin-top:2px;">验证并自助解绑 2FA</button>
      </form>
      <div class="rec-fallback-bar">
        <div class="auth-alt-divider" style="width:100%;margin:0 0 8px;"><span>其他方式</span></div>
        <div class="rec-fallback-btns">
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm" id="qs-rec-back-login">返回用恢复码登录</button>
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm" id="qs-rec-to-round1-2fa">恢复码全丢？人工解绑 →</button>
        </div>
      </div>
    `;
  }

  if (stage === "round1") {
    return `
      ${renderAcctBar(savedUser, hasSelf ? "qs-rec-back-choose" : "qs-rec-reuser", hasSelf ? "← 返回方案列表" : "← 更换账号")}
      <h3 class="rec-main-title">验证基础资料</h3>
      <p class="muted-text rec-lead">请先填写您记得的账号基础信息，验证通过后即可直接设置新密码。</p>
      <form id="qs-rec-r1-form" class="stack-form" style="gap:12px;" novalidate>
        ${caps.totpEnabled ? `
          <div>
            <span class="muted-text" style="display:block;font-size:0.76rem;margin-bottom:5px;font-weight:600;">申请类型</span>
            ${renderSegmentedHtml({
              items: [{ value: "reset_password", label: "重置登录密码" }, { value: "reset_2fa", label: "解除 2FA 绑定" }],
              activeValue: manualKind,
              className: "qs-seg--sm",
              dataAttr: "rec-mkind"
            })}
          </div>
        ` : ""}
        <label><span>账号昵称 / 姓名</span><input id="qs-ev-nick" value="${escapeHtml(evDraft.nickname)}" maxlength="40" placeholder="例如：张三"></label>
        <div class="auth-two-col">
          <label><span>学号 / 工号（选填）</span><input id="qs-ev-stuno" value="${escapeHtml(evDraft.studentNo)}" maxlength="40" placeholder="若绑定过请填写"></label>
          <label><span>所在班级（选填）</span><input id="qs-ev-group" value="${escapeHtml(evDraft.groupName)}" maxlength="60" placeholder="如：软工 2401 班"></label>
        </div>
        <div class="rec-form-foot">
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm" id="qs-r1-back">上一步</button>
          <button type="submit" id="qs-r1-next" class="qs-btn qs-btn--primary qs-btn--sm">验证并继续 →</button>
        </div>
      </form>
    `;
  }

  if (stage === "round2") {
    const osOpts = ["", "Windows", "macOS", "iPhone", "Android", "iPad"];
    return `
      ${renderAcctBar(savedUser, "qs-r2-back", "← 返回上一轮")}
      <h3 class="rec-main-title">补充常用设备与学习记录</h3>
      <p class="muted-text rec-lead">${st.isNewDeviceHint ? "当前未识别到历史常用设备，补充以下记忆可大幅加快管理员复核。" : "基础信息已记录，再补充常用设备或刷题记忆，验证通过即可直接改密。"}</p>
      <form id="qs-rec-r2-form" class="stack-form" style="gap:12px;" novalidate>
        <label>
          <span>常用登录设备系统</span>
          <select id="qs-ev-os">${osOpts.map((o) => `<option value="${o}" ${evDraft.commonOs === o ? "selected" : ""}>${o || "不确定 / 跳过"}</option>`).join("")}</select>
        </label>
        <label><span>最近刷过的题库名称（选填）</span><input id="qs-ev-bank" value="${escapeHtml(evDraft.recentBank)}" maxlength="60" placeholder="例如：计算机网络、数据结构"></label>
        <label><span>记忆中的某道错题 / 收藏 / 笔记关键词（选填）</span><input id="qs-ev-kw" value="${escapeHtml(evDraft.studyKeyword)}" maxlength="60" placeholder="例如：TCP 三次握手、某段自写笔记词"></label>
        <div class="rec-form-foot">
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm" id="qs-r2-prev">上一轮</button>
          <button type="submit" id="qs-r2-next" class="qs-btn qs-btn--primary qs-btn--sm">验证并继续 →</button>
        </div>
      </form>
    `;
  }

  if (stage === "round3") {
    return `
      ${renderAcctBar(savedUser, "qs-r3-back", "← 返回上一轮")}
      <h3 class="rec-main-title">提交管理员复核</h3>
      <p class="muted-text rec-lead">系统已打包您的核验记录，请留下常用电子邮箱，管理员审核后将发邮件答复。</p>
      <form id="qs-rec-r3-form" class="stack-form" style="gap:11px;" novalidate>
        <label>
          <span>接收回复的电子邮箱</span>
          <input id="qs-rec-contact" type="email" value="${escapeHtml(savedContact)}" maxlength="100" required autocomplete="email" placeholder="例如：name@qq.com 或校园邮箱">
        </label>
        <label>
          <span class="auth-lbl-row">
            <span>确认电子邮箱</span>
            <span id="qs-rec-contact2-err" class="auth-field-err"></span>
          </span>
          <input id="qs-rec-contact2" type="email" value="${escapeHtml(st.savedContact2 || "")}" maxlength="100" required autocomplete="email" placeholder="请再次输入邮箱以防输错">
        </label>
        <label><span>补充说明（选填）</span><textarea id="qs-rec-note" rows="2" maxlength="300" placeholder="其他可协助核验的补充说明">${escapeHtml(savedNote)}</textarea></label>
        <div class="rec-form-foot">
          <button type="button" class="qs-btn qs-btn--secondary qs-btn--sm" id="qs-r3-prev">上一轮</button>
          <button type="submit" id="qs-r3-submit" class="qs-btn qs-btn--primary qs-btn--sm">提交管理员复核</button>
        </div>
      </form>
    `;
  }

  if (stage === "auto_reset") {
    return `
      <h3 class="rec-main-title" style="color:var(--ok);">✓ 身份验证通过</h3>
      <p class="muted-text rec-lead">已确认您的本人身份，请立即为 <code>${escapeHtml(savedUser)}</code> 设置新的登录密码。</p>
      <form id="qs-auto-reset-form" class="stack-form" style="gap:12px;" novalidate>
        <label>
          <span>设置新密码</span>
          <div class="auth-pwd-wrap">
            <input id="qs-ar-pwd" type="password" autocomplete="new-password" required placeholder="至少 4 位">
            <button type="button" id="qs-ar-pwd-eye" class="qs-btn qs-btn--ghost qs-btn--sm auth-eye-btn" title="显示/隐藏密码" aria-label="显示或隐藏密码"></button>
          </div>
        </label>
        <label>
          <span>确认新密码</span>
          <div class="auth-pwd-wrap">
            <input id="qs-ar-pwd2" type="password" autocomplete="new-password" required placeholder="再次输入新密码">
            <button type="button" id="qs-ar-pwd2-eye" class="qs-btn qs-btn--ghost qs-btn--sm auth-eye-btn" title="显示/隐藏确认密码" aria-label="显示或隐藏确认密码"></button>
          </div>
        </label>
        <div class="rec-form-foot">
          <button type="submit" id="qs-ar-submit" class="qs-btn qs-btn--primary" style="width:100%;">保存新密码并下线旧会话</button>
        </div>
      </form>
    `;
  }

  if (stage === "rejected") {
    return `
      <div class="rec-done-box">
        <div class="rec-done-ico" style="border-color:var(--bad);color:var(--bad);">${iconSvg("alert", 22)}</div>
        <strong>身份核验未通过</strong>
        <p class="muted-text">您填写的资料与账号 <code>${escapeHtml(savedUser)}</code> 的历史记录不匹配，暂无法继续找回。请仔细核对用户名或所填信息后重试。</p>
        <div class="row-gap" style="gap:8px;margin-top:8px;">
          <button type="button" id="qs-rej-retry" class="qs-btn qs-btn--secondary qs-btn--sm">返回修改信息</button>
          <button type="button" id="qs-rej-reuser" class="qs-btn qs-btn--primary qs-btn--sm">更换账号</button>
        </div>
      </div>
    `;
  }

  return `
    <div class="rec-done-box">
      <div class="rec-done-ico">${iconSvg("check", 22)}</div>
      <strong>${escapeHtml(doneTitle)}</strong>
      <p class="muted-text">${escapeHtml(doneMsg)}</p>
      <button type="button" id="qs-rec-done-login" class="qs-btn qs-btn--primary qs-btn--sm" style="margin-top:8px;">${doneSelfResolved ? "立即去登录" : "返回首页登录"}</button>
    </div>
  `;
};
