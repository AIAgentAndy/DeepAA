import {expect, test} from "vitest";
import {bindingDraft, applyBindings, parseAccessPatch} from "../src/lib/agent-bindings";
import {directoryEntry} from "../src/lib/agent-directory";
import {fixture} from "./helpers/agent-binding-fixture";

test("共享供应商时各身份可选多把密钥、各有唯一默认，换目标恢复默认项", () => {
  const {config, target, keys} = fixture();
  const client = directoryEntry(config, "helpdesk")!;
  const a = bindingDraft(client, target, config, keys);
  const b = bindingDraft(directoryEntry(config, "codex")!, target, config, keys);
  expect(a.credentialId).toBe("b1");
  a.credentialIds = ["b1", "b2"];
  a.credentialId = "b2";
  a.defaultModel = "beta";
  a.routes.push({modelId: "beta", wireApi: "responses"});
  const patch = parseAccessPatch({bindings: [a, b]});
  applyBindings(config, patch, keys);
  expect(target.development?.defaultCredentials).toEqual({codex: "b1", helpdesk: "b2"});
  expect(target.development?.defaultModels).toEqual({codex: "alpha", helpdesk: "beta"});
  expect(target.supportedModelScopes?.alpha).toEqual(expect.arrayContaining(["codex", "helpdesk"]));
  expect(keys[0].agentScope).toEqual(["codex", "custom:helpdesk"]);
  const add = bindingDraft(client, config.targets[1], config, keys);
  applyBindings(config, {bindings: [add]}, keys);
  expect(config.agentConnections.helpdesk?.defaultTargetId).toBe("relay");
  expect(config.agentConnections.helpdesk?.boundTargetIds).toEqual(["relay", "other"]);
  expect(config.agentConnections.helpdesk?.cliSyncEnabled).toBe(false);
  expect(bindingDraft(client, target, config, keys)).toMatchObject({credentialId: "b2", defaultModel: "beta"});
  applyBindings(config, {bindings: [{...add, makeDefault: true}]}, keys);
  expect(config.agentConnections.helpdesk?.defaultTargetId).toBe("other");
  applyBindings(config, {bindings: [{...a, remove: true}]}, keys);
  expect(target.development?.defaultModels).toEqual({codex: "alpha"});
  expect(keys[0].agentScope).toEqual(["codex"]);
});
test("权限不能越过凭据、模型、协议与注册边界", () => {
  const {config, keys, target} = fixture();
  const a = bindingDraft(directoryEntry(config, "helpdesk")!, target, config, keys);
  for (const invalid of [
    {id: "not-added"},
    {targetId: "unknown"},
    {credentialId: "other"},
    {credentialIds: ["other"], credentialId: "other"},
    {defaultModel: "beta"},
    {routes: [{modelId: "alpha", wireApi: "messages"}]},
    {routes: []},
  ]) {
    expect(() =>
      applyBindings(structuredClone(config), {bindings: [{...a, ...invalid}]}, structuredClone(keys)),
    ).toThrow();
  }
  for (const invalid of [
    null,
    {},
    {bindings: []},
    {bindings: [a, a]},
    {bindings: [{...a, makeDefault: "yes"}]},
    {bindings: [{...a, secret: "no"}]},
  ])
    expect(() => parseAccessPatch(invalid)).toThrow();
});

test("无价模型不作候选，保留旧凭据和协议，解除默认不受批次顺序影响", () => {
  const {config, target, keys} = fixture();
  delete target.pricing!.modelVendors!.alpha;
  expect(bindingDraft(directoryEntry(config, "codex")!, target, config, keys).defaultModel).toBe("beta");
  const entry = directoryEntry(config, "helpdesk")!;
  keys.forEach((key) => (key.agentScope = ["gateway:helpdesk"]));
  config.gatewayAgents![0].grants = [
    {targetId: "relay", credentialId: "b2", routes: [{modelId: "beta", wireApi: "responses"}]},
  ];
  const first = bindingDraft(entry, target, config, keys);
  expect(first.credentialId).toBe("b2");
  const other = bindingDraft(entry, config.targets[1], config, keys);
  expect(other.credentialIds).toEqual([]);
  other.credentialIds = ["other"];
  other.credentialId = "other";
  applyBindings(config, {bindings: [first, other]}, keys);
  for (const list of [
    [{...first, remove: true}, other],
    [other, {...first, remove: true}],
  ]) {
    const copy = structuredClone(config);
    applyBindings(copy, {bindings: list}, structuredClone(keys));
    expect(copy.agentConnections.helpdesk?.defaultTargetId).toBeUndefined();
  }
});
