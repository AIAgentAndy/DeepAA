import type {AgentId, ProxyConfig, ProxyTarget, WireApi} from "@/types";
import {AGENT_REGISTRY, bindingSupportsSubscription} from "./agent-registry";
import {availableWireApisForAgent} from "./provider-preset-capabilities";
import {resolveTargetModelWireApis} from "./proxy-management-domain";
import {
  CUSTOM_SCOPE_PREFIX,
  GATEWAY_BINDINGS,
  gatewayOwner,
  type GatewayAgent,
  type GatewayRoute,
} from "@/proxy/gateway-agents";
import {gatewayRouteAvailable} from "./gateway-agents/grants";

interface Entry {
  label: string;
  enabled: boolean;
  icon?: string;
  protocols: readonly WireApi[];
}
export type DirectoryAgent = Entry & ({kind: "preset"; id: AgentId} | {kind: "custom"; id: string});
export interface DirectoryKey {
  id: string;
  targetId: string;
  kind?: string;
  agentScope?: readonly string[];
  label?: string;
  updatedAt?: string;
}
export const ALL_WIRES = GATEWAY_BINDINGS.map((item) => item.wireApi);
export const WIRE_LABELS: Record<WireApi, string> = {
  responses: "OpenAI Responses",
  chat_completions: "OpenAI Chat Completions",
  messages: "Anthropic Messages",
};

/** 自定义目录项仅暴露呈现和协议能力，不携带令牌摘要、不假造 CLI 策略。 */
export function customEntry(
  item: Pick<GatewayAgent, "id" | "label" | "enabled" | "icon" | "protocols">,
): DirectoryAgent {
  return {
    kind: "custom",
    id: item.id,
    label: item.label,
    enabled: item.enabled,
    icon: item.icon,
    protocols: item.protocols ?? ALL_WIRES,
  };
}

/** 所有接入面共享同一个身份目录，预设能力由静态插件声明，自定义仅来自已验证的 V3 身份。 */
export function agentDirectory(config: Pick<ProxyConfig, "gatewayAgents" | "agentConnections">): DirectoryAgent[] {
  const presets: DirectoryAgent[] = AGENT_REGISTRY.map((item) => ({
    kind: "preset",
    id: item.id,
    label: item.label,
    icon: "/agent-logos/" + item.id + "." + item.logoExt,
    enabled: config.agentConnections[item.id]?.enabled !== false,
    protocols: item.bindings.map((binding) => binding.wireApi),
  }));
  return [...presets, ...(config.gatewayAgents ?? []).map(customEntry)];
}

/** 按稳定身份定位，未知字符串绝不自动注册。 */
export function directoryEntry(config: ProxyConfig, id: string): DirectoryAgent | undefined {
  return agentDirectory(config).find((entry) => entry.id === id);
}

/** 关联事实和默认供应商分离；旧配置只含默认值时也可继续管理。 */
export function boundIds(config: ProxyConfig, id: string): string[] {
  const connection = config.agentConnections[id];
  return [
    ...new Set([
      ...(connection?.boundTargetIds ?? []),
      ...(connection?.defaultTargetId ? [connection.defaultTargetId] : []),
    ]),
  ];
}

/** 顶部只列真正绑定过的身份，未配置或暂停的条目仍可由统一接入入口管理。 */
export function connectedDirectory(config: ProxyConfig): DirectoryAgent[] {
  return agentDirectory(config).filter(
    (entry) =>
      entry.enabled &&
      config.agentConnections[entry.id]?.enabled !== false &&
      boundIds(config, entry.id).some((id) => config.targets.some((t) => t.id === id)),
  );
}

/** 静态协议资格沿用原预设推断；自定义要求目标显式声明。返回候选不扩大任何授权。 */
export function compatibleRoutes(target: ProxyTarget, entry: DirectoryAgent): GatewayRoute[] {
  const wires = entry.kind === "preset" ? availableWireApisForAgent(target, entry.id) : entry.protocols;
  return target.supportedModels.flatMap((modelId) => {
    const price = target.pricing?.modelVendors?.[modelId];
    if (!price?.vendor || !price.priceEntryId) return [];
    const apis =
      entry.kind === "preset"
        ? resolveTargetModelWireApis(target, modelId)
        : (target.supportedModelWireApis?.[modelId] ?? []);
    return apis
      .filter(
        (wireApi) =>
          wires.includes(wireApi) &&
          (entry.kind === "preset"
            ? target.credentialMode !== "passthrough" || bindingSupportsSubscription(entry.id, wireApi)
            : gatewayRouteAvailable(target, {modelId, wireApi})),
      )
      .map((wireApi) => ({modelId, wireApi}));
  });
}

/** 普通密钥可经用户确认添加适用。旧专用密钥不能转为其它身份，OAuth 不供自定义网关使用。 */
export function keyAssignable(key: DirectoryKey, targetId: string, entry: DirectoryAgent): boolean {
  const owner = gatewayOwner(key.agentScope);
  if (!owner && key.agentScope?.some((value) => value.startsWith("gateway:"))) return false;
  return (
    key.targetId === targetId &&
    (entry.kind === "preset" ? !owner : (key.kind ?? "api_key") === "api_key" && (!owner || owner === entry.id))
  );
}

/** 凭据文件的命名空间隔离静态插件与自定义身份，业务 URL 和默认项始终使用原 ID。 */
export function scopeKey(entry: DirectoryAgent): string {
  return entry.kind === "preset" ? entry.id : CUSTOM_SCOPE_PREFIX + entry.id;
}

/** 实际使用前必须同时符合所属目标、凭据种类和显式授权。 */
export function keyEligible(key: DirectoryKey, targetId: string, entry: DirectoryAgent): boolean {
  return (
    keyAssignable(key, targetId, entry) &&
    (gatewayOwner(key.agentScope) === entry.id || !!key.agentScope?.includes(scopeKey(entry)))
  );
}
