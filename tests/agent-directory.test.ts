import {test, expect} from "vitest";
import {
  agentDirectory,
  compatibleRoutes,
  connectedDirectory,
  directoryEntry,
  keyEligible,
  keyAssignable,
} from "../src/lib/agent-directory";
import {KNOWN_AGENT_IDS, type ProxyConfig, type ProxyTarget} from "../src/types";
import {parseGatewayAgents} from "../src/proxy/gateway-agents";

const agent = {
  id: "helpdesk",
  label: "工单助手",
  tokenHash: "a".repeat(64),
  enabled: true,
  grants: [],
  protocols: ["responses"],
};
const target = {
  id: "relay",
  name: "relay",
  enabled: true,
  openaiUrl: "https://example.org",
  supportedModels: ["m"],
  supportedModelWireApis: {m: ["responses", "chat_completions"]},
  pricing: {modelVendors: {m: {vendor: "v", priceEntryId: "m"}}},
} as ProxyTarget;
const config = {
  gatewayAgents: [agent],
  agentConnections: {helpdesk: {boundTargetIds: ["relay"], cliSyncEnabled: false}},
  targets: [target],
} as ProxyConfig;
test("统一目录按已注册身份区分客户端能力，不扩大 CLI 注册表", () => {
  const entries = agentDirectory(config);
  expect(entries.map((a) => a.id)).toEqual([...KNOWN_AGENT_IDS, agent.id]);
  const custom = directoryEntry(config, "helpdesk")!;
  expect(custom.kind).toBe("custom");
  expect(custom.label).toBe("工单助手");
  expect(directoryEntry(config, "typo")).toBeUndefined();
  expect(directoryEntry(config, "codex")!.kind).toBe("preset");
  expect(connectedDirectory(config).map((a) => a.id)).toEqual([agent.id]);
  expect(connectedDirectory({...config, agentConnections: {}})).toHaveLength(0);
  expect(compatibleRoutes(target, custom)).toEqual([{modelId: "m", wireApi: "responses"}]);
  expect(compatibleRoutes({...target, billingChannel: "subscription"}, custom)).toEqual([]);
  expect(compatibleRoutes(target, entries[0])).toHaveLength(1);
});
test("普通密钥可明确共享，旧专用凭据只允许原归属", () => {
  const client = directoryEntry(config, "helpdesk")!;
  const cli = directoryEntry(config, "codex")!;
  const key = {id: "a", targetId: "relay", kind: "api_key", agentScope: ["codex"]};
  expect(keyAssignable(key, "relay", client)).toBe(true);
  expect(keyEligible(key, "relay", client)).toBe(false);
  expect(keyEligible(key, "relay", cli)).toBe(true);
  expect(keyEligible({...key, agentScope: ["custom:helpdesk", "codex"]}, "relay", client)).toBe(true);
  expect(keyEligible({...key, agentScope: ["gateway:helpdesk"]}, "relay", client)).toBe(true);
  expect(keyAssignable({...key, agentScope: ["gateway:helpdesk"]}, "relay", cli)).toBe(false);
  expect(keyAssignable({...key, kind: "oauth"}, "relay", client)).toBe(false);
  expect(keyAssignable({...key, agentScope: ["gateway:other", "codex"]}, "relay", cli)).toBe(false);
  expect(
    connectedDirectory({
      ...config,
      agentConnections: {helpdesk: {enabled: false, boundTargetIds: ["relay"], cliSyncEnabled: false}},
    }),
  ).toEqual([]);
  expect(keyAssignable(key, "other", client)).toBe(false);
});
test("协议声明有界，旧版缺省兼容且拒绝重复和保留身份", () => {
  expect(parseGatewayAgents([agent])[0].protocols).toEqual(["responses"]);
  for (const protocols of [[], ["unknown"], ["messages", "messages"]])
    expect(() => parseGatewayAgents([{...agent, protocols}])).toThrow();
  expect(() => parseGatewayAgents([{...agent, id: "codex"}])).toThrow();
});
