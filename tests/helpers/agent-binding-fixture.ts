import type {ProxyConfig, ProxyTarget} from "../../src/types";

/** 同时含两种客户端与两把可复用凭据，验证默认值不穿透另一身份。 */
export function fixture() {
  const target: ProxyTarget = {
    id: "relay",
    enabled: true,
    name: "中转",
    openaiUrl: "https://example.org",
    supportedModels: ["alpha", "beta"],
    supportedModelWireApis: {alpha: ["responses", "chat_completions"], beta: ["responses"]},
    pricing: {
      modelVendors: {alpha: {vendor: "vendor", priceEntryId: "a"}, beta: {vendor: "vendor", priceEntryId: "b"}},
    },
  };
  const config: ProxyConfig = {
    version: 3,
    revision: 1,
    localProxyBaseUrl: "http://127.0.0.1:3219",
    updatedAt: "2026-01-01",
    targets: [target, {...structuredClone(target), id: "other"}],
    agentConnections: {},
    gatewayAgents: [
      {id: "helpdesk", label: "工单", enabled: true, tokenHash: "a".repeat(64), grants: [], protocols: ["responses"]},
    ],
  };
  const keys = ["b1", "b2", "other"].map((id) => ({
    id,
    targetId: id === "other" ? id : "relay",
    kind: "api_key",
    agentScope: ["codex"],
  }));
  return {target, config, keys};
}
