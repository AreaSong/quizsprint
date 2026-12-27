import assert from "node:assert/strict";
import test from "node:test";
import { parseBenchProgressLine, parseBenchStepLine } from "../lib/services/bench-runner.mjs";
import { normalizeBaselineEntry } from "../lib/services/host-metrics.mjs";
import { APP_VERSION, APP_VERSION_META, parseVersionStage, readChangelogPreview, SEMVER_STAGE_RE } from "../lib/core/version.mjs";
import { computeNextVersion, detectBumpKindFromCommits } from "../scripts/bump-version.mjs";

test("bench parser and baseline normalizer support mixed load and ultra steady verify", () => {
  const step = parseBenchStepLine("  综合   1200 人 | RPS  1420.5 | 错误  0.0% | P50   120ms | P95   340ms | 出网  4.2Mbps | PASS [稳态复核] | 集群CPU 165.0% 整机CPU 82.0% 内存 54.0% Lag 18.0ms");
  assert.equal(step?.phase, "mixed");
  assert.equal(step?.users, 1200);
  assert.equal(step?.refine, "稳态复核");
  assert.equal(step?.verdict, "pass");
  const prog = parseBenchProgressLine("[5/5] 环节 C · 综合混合并发");
  assert.equal(prog?.phaseIdx, 5);
  const norm = normalizeBaselineEntry({ label: "极致定标", precision: "ultra", suite: "mixed", reservePct: 2, maxMixedUsers: 1180, crashMixedUsers: 1920 });
  assert.equal(norm.precision, "ultra");
  assert.equal(norm.suite, "mixed");
  assert.equal(norm.reservePct, 5);
  assert.equal(norm.maxMixedUsers, 1180);
  assert.equal(norm.crashMixedUsers, 1920);
});
import { parseVersionStage as parseFrontendStage, renderVersionStageBadgeHtml } from "../public/js/core/version-stage.js";
import { buildChangelogShellHtml } from "../public/js/features/shell/changelog-render.js";
import { renderModalShellHtml } from "../public/js/ui/modal-shell.js";

test("buildChangelogShellHtml renders working admin/user audience segmented toggle", () => {
  const html = buildChangelogShellHtml({ version: "1.0.0-beta.1" }, [], 0, 0, false, {
    audience: "public",
    hasAudienceToggle: true
  });
  assert.match(html, /class="qs-seg-btn js-cl-aud"[^>]*data-aud="admin"/);
  assert.match(html, /class="qs-seg-btn js-cl-aud is-active"[^>]*data-aud="public"/);
});

test("dual changelog physically isolates public user notes from admin engineering notes", () => {
  const pubLog = readChangelogPreview(process.cwd(), { isAdmin: false });
  const adminLog = readChangelogPreview(process.cwd(), { isAdmin: true });
  assert.match(pubLog, /1\.0\.0-beta\.1/);
  assert.match(adminLog, /1\.0\.0-beta\.1/);
  assert.equal(pubLog.includes("modal-shell.js"), false, "user changelog must not leak source filenames");
  assert.equal(pubLog.includes("renderModalShellHtml"), false, "user changelog must not leak function names");
  assert.match(adminLog, /modal-shell\.js/, "admin changelog should retain engineering details");
});

test("renderModalShellHtml emits standard size classes, close icon, and maximizable flag", () => {
  const xl = renderModalShellHtml({ title: "硬件明细", subtitle: "DEV-1", size: "xl", bodyHtml: "<p>ok</p>" });
  assert.match(xl, /modal-card modal-shell modal-size-xl/);
  assert.match(xl, /data-modal-maximizable="1"/);
  assert.match(xl, /qs-modal-close/);
  assert.match(xl, /DEV-1/);
  const sm = renderModalShellHtml({ title: "小确认", size: "sm", bodyHtml: "<p>ok</p>" });
  assert.match(sm, /modal-size-sm/);
  assert.match(sm, /data-modal-maximizable="0"/);
});

test("SEMVER_STAGE_RE accepts stable and staged prerelease versions", () => {
  for (const ok of ["1.0.0", "1.0.0-alpha.1", "1.0.0-beta.1", "2.1.3-rc.2"]) {
    assert.equal(SEMVER_STAGE_RE.test(ok), true, `should accept ${ok}`);
  }
  for (const bad of ["1.0", "1.0.0-beta", "1.0.0-dev.1", "v1.0.0", "1.0.0-beta.x"]) {
    assert.equal(SEMVER_STAGE_RE.test(bad), false, `should reject ${bad}`);
  }
});

test("backend and frontend parseVersionStage stay consistent across stages", () => {
  const cases = [
    ["1.0.0-beta.1", "beta", "公测版", "公测", true],
    ["2.0.0-alpha", "alpha", "内测版", "内测", true],
    ["1.0.0-rc.1", "rc", "候选版", "候选", true],
    ["1.0.0", "stable", "正式版", "正式", false]
  ];
  for (const [ver, stage, stageLabel, shortLabel, isPrerelease] of cases) {
    const be = parseVersionStage(ver);
    const fe = parseFrontendStage(ver);
    assert.equal(be.stage, stage);
    assert.equal(be.stageLabel, stageLabel);
    assert.equal(be.shortLabel, shortLabel);
    assert.equal(be.isPrerelease, isPrerelease);
    assert.equal(fe.stage, be.stage);
    assert.equal(fe.stageLabel, be.stageLabel);
    assert.equal(fe.shortLabel, be.shortLabel);
    assert.equal(fe.isPrerelease, be.isPrerelease);
  }
  assert.equal(APP_VERSION_META.version, APP_VERSION);
  assert.match(renderVersionStageBadgeHtml("1.0.0-beta.1"), /公测/);
  assert.match(renderVersionStageBadgeHtml("2.0.0-alpha"), /内测/);
  assert.equal(renderVersionStageBadgeHtml("1.0.0"), "");
  assert.match(renderVersionStageBadgeHtml("1.0.0", { showStable: true }), /正式/);
});

test("bump-version computes full 4-stage lifecycle transitions and auto commit detection", () => {
  assert.equal(computeNextVersion("1.0.0-alpha.1", "patch").nextVer, "1.0.0-alpha.2");
  assert.equal(computeNextVersion("1.0.0-alpha.2", "promote").nextVer, "1.0.0-beta.1");
  assert.equal(computeNextVersion("1.0.0-beta.1", "auto", { commits: ["新增管理总览看板"] }).nextVer, "1.0.0-beta.2");
  assert.equal(computeNextVersion("1.0.0-beta.2", "promote").nextVer, "1.0.0-rc.1");
  assert.equal(computeNextVersion("1.0.0-rc.1", "patch").nextVer, "1.0.0-rc.2");
  assert.equal(computeNextVersion("1.0.0-rc.2", "promote").nextVer, "1.0.0");
  assert.equal(computeNextVersion("1.0.0", "patch").nextVer, "1.0.1");
  assert.equal(computeNextVersion("1.0.0", "minor").nextVer, "1.1.0");
  assert.equal(computeNextVersion("1.0.0", "major").nextVer, "2.0.0");
  assert.equal(computeNextVersion("1.0.0", "minor-beta").nextVer, "1.1.0-beta.1");
  assert.equal(computeNextVersion("1.0.0", "major-alpha").nextVer, "2.0.0-alpha.1");
  assert.equal(computeNextVersion("1.0.0", "auto", { commits: ["修复分页样式"] }).nextVer, "1.0.1");
  assert.equal(computeNextVersion("1.0.0", "auto", { commits: ["feat: 新增题库导出"] }).nextVer, "1.1.0");
  assert.equal(detectBumpKindFromCommits(["feat!: 不兼容协议升级"]).kind, "major");
});
