// auto-team-vip 回归测试（v1.3.4：teamStatus 本地增强 + VIP 类型与天数展示）。
// 只测无网络、无宿主的纯逻辑与清单契约，不发真实请求。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import * as team from "../auto-team-vip/index.js";

test("auto-team-vip exports the teamStatus helpers used by echo-boot-guard", () => {
  assert.equal(typeof team.activate, "function");
  assert.equal(typeof team.deactivate, "function");
  assert.equal(typeof team.buildTeamStatus, "function");
  assert.equal(typeof team.applyTeamInfoToState, "function");
  assert.equal(typeof team.vipRewardText, "function");
  assert.match(readFileSync(new URL("../auto-team-vip/index.js", import.meta.url), "utf8"), /storage\.set\("teamStatus"/);
});

test("auto-team-vip vipRewardText keeps reward duration and shows the concrete VIP type", () => {
  assert.equal(team.vipRewardText("获得3天VIP"), "3天畅听VIP");
  assert.equal(team.vipRewardText("获得7天VIP"), "7天畅听VIP");
  assert.equal(team.vipRewardText("获得3天畅听VIP"), "3天畅听VIP");
  assert.equal(team.vipRewardText("获得3天概念VIP"), "3天概念VIP");
  assert.equal(team.vipRewardText("获得4天svip"), "4天概念VIP");
  assert.equal(team.vipRewardText("svip"), "概念VIP");
  assert.equal(team.vipRewardText("TVIP"), "畅听VIP");
  assert.equal(team.vipRewardText("获得12小时VIP"), "12小时畅听VIP");
  assert.equal(team.vipRewardText("升级奖励"), "升级奖励");
  assert.equal(team.vipRewardText(""), "");
  for (const desc of ["获得3天VIP", "获得7天VIP", "获得3天概念VIP"]) {
    assert.match(team.vipRewardText(desc), /\d+(天|小时|分钟)/);
    assert.match(team.vipRewardText(desc), /VIP$/);
    assert.doesNotMatch(team.vipRewardText(desc), /^获得|总/);
  }
});

test("buildTeamStatus reports joined / created details and periodId", () => {
  const s = team.buildTeamStatus({
    joined: { code: "AB12", memberCount: 2, vipDesc: "畅听VIP" },
    created: { code: "CR34", memberCount: 3, vipDesc: "升级奖励" },
  }, "318");
  assert.equal(s.version, 1);
  assert.equal(s.periodId, "318");
  assert.ok(Number(s.targetMembers) > 0);
  assert.equal(s.joined, true);
  assert.equal(s.joinedCode, "AB12");
  assert.equal(s.joinedMemberCount, 2);
  assert.equal(s.joinedVipDesc, "畅听VIP");
  assert.equal(s.created, true);
  assert.equal(s.createdCode, "CR34");
  assert.equal(s.createdMemberCount, 3);
  assert.equal(s.createdVipDesc, "升级奖励");
  assert.ok(s.updatedAt > 0);
});

test("buildTeamStatus only counts a real joined code; created-only is not joined", () => {
  const s = team.buildTeamStatus({ joined: {}, created: { code: "CR34", memberCount: 1 } }, 318);
  assert.equal(s.periodId, "318");
  assert.equal(s.joined, false);
  assert.equal(s.joinedCode, "");
  assert.equal(s.joinedMemberCount, 0);
  assert.equal(s.created, true);
  assert.equal(s.createdCode, "CR34");
  assert.equal(s.createdVipDesc, "");
  assert.equal(team.buildTeamStatus({}, "").joined, false);
});

test("applyTeamInfoToState is a safe no-op before activate (no host state)", async () => {
  await assert.doesNotReject(async () => {
    const r = await team.applyTeamInfoToState({ storage: { set() { throw new Error("must not write"); } } }, { ok: true, joined: { code: "AB12" } }, "318");
    assert.equal(r, undefined);
  });
});

test("auto-team-vip manifest matches the in-repo enhancement", () => {
  const teamManifest = JSON.parse(readFileSync(new URL("../auto-team-vip/manifest.json", import.meta.url), "utf8"));
  assert.equal(teamManifest.id, "auto-team-vip");
  assert.equal(teamManifest.version, "1.3.4");
  assert.equal(teamManifest.main, "index.js");
});
