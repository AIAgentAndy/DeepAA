import {test, expect} from "vitest";
import {bindingDraft, applyBindings} from "../src/lib/agent-bindings";
import {directoryEntry} from "../src/lib/agent-directory";
import {getAgentReadiness, servableBindingsForModel} from "../src/lib/proxy-management-domain";
import {parseGatewayAgents} from "../src/proxy/gateway-agents";
import {fixture} from "./helpers/agent-binding-fixture";
test("无价拒绝与候选", () => {
  const {config, target, keys} = fixture();
  delete target.pricing!.modelVendors!.alpha;
  const cmd = bindingDraft(directoryEntry(config, "codex")!, target, config, keys);
  expect(() =>
    applyBindings(
      config,
      {bindings: [{...cmd, routes: [{modelId: "alpha", wireApi: "responses"}], defaultModel: "alpha"}]},
      keys,
    ),
  ).toThrow();
  applyBindings(config, {bindings: [cmd]}, keys);
  expect(getAgentReadiness(config, "codex").reasons).toEqual([]);
});
test("旧授权草稿保持专用密钥，其他身份拒绝", () => {
  const {config, target, keys} = fixture();
  keys[0].agentScope = keys[1].agentScope = ["gateway:helpdesk"];
  config.gatewayAgents![0].grants.push({
    targetId: "relay",
    credentialId: "b2",
    routes: [{modelId: "alpha", wireApi: "responses"}],
  });
  const own = bindingDraft(directoryEntry(config, "helpdesk")!, target, config, keys);
  expect(own.credentialId).toBe("b2");
  expect(() => applyBindings(config, {bindings: [{...own, id: "codex"}]}, keys)).toThrow();
});
test("含点键名可回读", () => {
  const {config, target, keys} = fixture();
  keys[0].id = "demo.one";
  const input = bindingDraft(directoryEntry(config, "helpdesk")!, target, config, keys);
  applyBindings(config, {bindings: [input]}, keys);
  expect(parseGatewayAgents(config.gatewayAgents)).toHaveLength(1);
});
test("移除默认后未指定新默认，后续编辑同一供应商也不切默认", () => {
  const {config, target, keys} = fixture();
  const client = directoryEntry(config, "helpdesk")!;
  const a = bindingDraft(client, target, config, keys);
  const b = bindingDraft(client, config.targets[1], config, keys);
  applyBindings(config, {bindings: [a, b]}, keys);
  for (const batch of [
    [{...a, remove: true}, b],
    [b, {...a, remove: true}],
  ]) {
    const copy = structuredClone(config);
    const k = structuredClone(keys);
    applyBindings(copy, {bindings: batch}, k);
    expect(copy.agentConnections.helpdesk?.defaultTargetId).toBeUndefined();
    applyBindings(copy, {bindings: [b]}, k);
    expect(copy.agentConnections.helpdesk?.defaultTargetId).toBeUndefined();
  }
});
test("同批移除最后一个旧绑定并切换新绑定时保留 CLI 的用户设置", () => {
  const {config, target, keys} = fixture();
  config.agentConnections.codex = {
    enabled: false,
    cliSyncEnabled: false,
    boundTargetIds: ["relay"],
    defaultTargetId: "relay",
  };
  const client = directoryEntry(config, "codex")!;
  const a = bindingDraft(client, target, config, keys);
  const b = bindingDraft(client, config.targets[1], config, keys);
  applyBindings(
    config,
    {
      bindings: [
        {...a, remove: true},
        {...b, makeDefault: true},
      ],
    },
    keys,
  );
  expect(config.agentConnections.codex).toMatchObject({
    enabled: false,
    cliSyncEnabled: false,
    defaultTargetId: "other",
  });
});
test("显式 passthrough 不能分配给不支持透传的预设", () => {
  const {config, target, keys} = fixture();
  target.credentialMode = "passthrough";
  const input = bindingDraft(directoryEntry(config, "opencode")!, target, config, keys);
  expect(input.routes).toEqual([]);
});
test("多协议预设不能把确认选择的一条协议隐式扩为多条", () => {
  const {config, target, keys} = fixture();
  const input = bindingDraft(directoryEntry(config, "opencode")!, target, config, keys);
  input.routes = [{modelId: "alpha", wireApi: "responses"}];
  try {
    applyBindings(config, {bindings: [input]}, keys);
  } catch (error) {
    expect((error as Error).message).toBe("GATEWAY_ROUTE_UNAVAILABLE");
    return;
  }
  expect(
    servableBindingsForModel(target, "alpha")
      .filter((b) => b.agent === "opencode")
      .map((b) => b.wireApi),
  ).toEqual(["responses"]);
});
test("批量替换按最终 16 个目标计数", () => {
  const {config, target, keys} = fixture();
  const agent = directoryEntry(config, "helpdesk")!;
  const rows = [];
  config.targets = [];
  keys.length = 0;
  for (let k = 0; k < 17; k++) {
    const t = {...structuredClone(target), id: "provider" + k};
    const key = {id: "key" + k, targetId: t.id, kind: "api_key", agentScope: ["codex"]};
    config.targets.push(t);
    keys.push(key);
    rows.push(bindingDraft(agent, t, config, keys));
  }
  applyBindings(config, {bindings: rows.slice(0, 16)}, keys);
  const toReplace = structuredClone(config);
  expect(() => applyBindings(toReplace, {bindings: [rows[16]]}, structuredClone(keys))).toThrow();
  applyBindings(config, {bindings: [rows[16], {...rows[2], remove: true}]}, keys);
  expect(config.agentConnections.helpdesk?.boundTargetIds).toHaveLength(16);
  expect(parseGatewayAgents(config.gatewayAgents)[0].grants).toHaveLength(16);
});
test("两个自定义身份和 CLI 共用普通凭据，撤回一个只收它自己的适用", () => {
  const {config, target, keys} = fixture();
  config.gatewayAgents!.push({...structuredClone(config.gatewayAgents![0]), id: "support", tokenHash: "b".repeat(64)});
  const clients = ["helpdesk", "support", "codex"].map((id) =>
    bindingDraft(directoryEntry(config, id)!, target, config, keys),
  );
  expect(keys[0].agentScope).toEqual(["codex"]);
  applyBindings(config, {bindings: clients}, keys);
  expect(new Set(keys[0].agentScope)).toEqual(new Set(["codex", "custom:helpdesk", "custom:support"]));
  applyBindings(config, {bindings: [{...clients[1], remove: true}]}, keys);
  expect(new Set(keys[0].agentScope)).toEqual(new Set(["codex", "custom:helpdesk"]));
  expect(config.gatewayAgents!.map((a) => a.grants.length)).toEqual([1, 0]);
});
test("未勾选身份的 API Key 可经确认授权，OAuth 不会误分配，且同一目标同一身份多个默认拒绝", () => {
  const {config, target, keys} = fixture();
  keys[0].kind = "oauth";
  keys[1].agentScope = [];
  const entry = directoryEntry(config, "helpdesk")!;
  const a = bindingDraft(entry, target, config, keys);
  expect(a.credentialIds).toEqual(["b2"]);
  expect(keys[1].agentScope).toEqual([]);
  const b = bindingDraft(entry, config.targets[1], config, keys);
  expect(() =>
    applyBindings(
      config,
      {
        bindings: [
          {...a, makeDefault: true},
          {...b, makeDefault: true},
        ],
      },
      keys,
    ),
  ).toThrow();
  expect(() => applyBindings(config, {bindings: [{...a, credentialIds: ["b1"], credentialId: "b1"}]}, keys)).toThrow();
  expect(keys[1].agentScope).toEqual([]);
});
test("非默认已选密钥移除后及时收回", () => {
  const {config, target, keys} = fixture();
  const entry = directoryEntry(config, "helpdesk")!;
  const a = bindingDraft(entry, target, config, keys);
  applyBindings(config, {bindings: [{...a, credentialIds: ["b1", "b2"]}]}, keys);
  applyBindings(config, {bindings: [a]}, keys);
  expect(keys[1].agentScope).toEqual(["codex"]);
  expect(keys[0].agentScope).toEqual(["codex", "custom:helpdesk"]);
});

import {
  collectFallbackCandidateOptions,
  pruneRevokedAgentFallbacks,
  resolveProxyOnboardingStartStep,
  validateTargetModelFallbacks,
} from "../src/lib/proxy-management-domain";

test("仅关联自定义身份的供应商可完成接入，备份链必须在两端命中同一个授权协议", () => {
  const {config, target, keys} = fixture();
  const client = directoryEntry(config, "helpdesk")!;
  const first = bindingDraft(client, target, config, keys);
  const second = bindingDraft(client, config.targets[1], config, keys);
  applyBindings(config, {bindings: [first, second]}, keys);
  expect(resolveProxyOnboardingStartStep({config, target, credentials: []})).toBeNull();
  target.supportedModelFallbacks = {alpha: ["alpha_other"]};
  expect(collectFallbackCandidateOptions(target, config.targets, "alpha", config.gatewayAgents)).toMatchObject([
    {agents: ["helpdesk"], targetId: "other"},
  ]);
  expect(validateTargetModelFallbacks(target, config.targets, config.gatewayAgents)).toEqual([]);
  const changed = structuredClone(config);
  changed.gatewayAgents![0].grants[1].routes[0].wireApi = "chat_completions";
  expect(validateTargetModelFallbacks(changed.targets[0], changed.targets, changed.gatewayAgents)).toHaveLength(1);
  expect(
    collectFallbackCandidateOptions(changed.targets[0], changed.targets, "alpha", changed.gatewayAgents),
  ).toHaveLength(0);
  const paused = structuredClone(config);
  paused.gatewayAgents![0].enabled = false;
  pruneRevokedAgentFallbacks(config, paused);
  expect(paused.targets[0].supportedModelFallbacks).toEqual({alpha: ["alpha_other"]});
  expect(collectFallbackCandidateOptions(paused.targets[0], paused.targets, "alpha", paused.gatewayAgents)).toEqual([]);
  const removed = structuredClone(config);
  applyBindings(removed, {bindings: [{...second, remove: true}]}, structuredClone(keys));
  removed.targets[0].supportedModelFallbacks!.beta = ["alpha_other"];
  pruneRevokedAgentFallbacks(config, removed);
  expect(removed.targets[0].supportedModelFallbacks).toEqual({beta: ["alpha_other"]});
  expect(validateTargetModelFallbacks(removed.targets[0], removed.targets, removed.gatewayAgents)).toHaveLength(1);
  delete removed.targets[0].supportedModelFallbacks;
  removed.targets[0].supportedModelFallbacks = {alpha: ["alpha_other"]};
  pruneRevokedAgentFallbacks(config, removed);
  expect(removed.targets[0].supportedModelFallbacks).toBeUndefined();
});
test("撤销自定义身份时保留其他身份仍在使用的故障转移链", () => {
  const {config, target, keys} = fixture();
  const bindings = ["helpdesk", "codex"].flatMap((id) =>
    config.targets.map((item) => bindingDraft(directoryEntry(config, id)!, item, config, keys)),
  );
  applyBindings(config, {bindings}, keys);
  target.supportedModelFallbacks = {alpha: ["alpha_other"]};
  const next = structuredClone(config);
  applyBindings(next, {bindings: [{...bindings[1], remove: true}]}, keys);
  pruneRevokedAgentFallbacks(config, next);
  expect(next.targets[0].supportedModelFallbacks).toEqual({alpha: ["alpha_other"]});
  expect(validateTargetModelFallbacks(next.targets[0], next.targets, next.gatewayAgents)).toEqual([]);
});

import {selectDefaultCredential} from "../src/lib/agent-bindings";
test("旧专属密钥只能显式作为默认，切回普通后不再作为候选，不能把旧专属藏在非默认项中", () => {
  const {config, target, keys} = fixture();
  keys[0].agentScope = ["gateway:helpdesk"];
  const client = directoryEntry(config, "helpdesk")!;
  const row = bindingDraft(client, target, config, keys);
  expect(row.credentialIds).toEqual(["b2"]);
  const legacy = selectDefaultCredential(row, "b1", keys);
  applyBindings(config, {bindings: [legacy]}, keys);
  expect(target.development?.defaultCredentials?.helpdesk).toBe("b1");
  expect(() => applyBindings(config, {bindings: [{...legacy, credentialId: "b2"}]}, keys)).toThrow(
    "GATEWAY_KEY_REQUIRED",
  );
  const ordinary = selectDefaultCredential(legacy, "b2", keys);
  expect(ordinary.credentialIds).toEqual(["b2"]);
  applyBindings(config, {bindings: [ordinary]}, keys);
  expect(bindingDraft(client, target, config, keys).credentialIds).toEqual(["b2"]);
});
