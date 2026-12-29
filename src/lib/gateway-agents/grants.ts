import type {ProxyTarget} from "@/types";
import {
  CUSTOM_SCOPE_PREFIX,
  gatewayOwner,
  parseAgentPatch,
  type GatewayAgent,
  type GatewayAgentPatch,
  type GatewayGrant,
  type GatewayRoute,
} from "@/proxy/gateway-agents";
import {buildGatewayModelId} from "@/proxy/gateway-prefix";

interface KeyMetadata {
  id: string;
  targetId: string;
  kind?: string;
  agentScope?: readonly string[];
}

/** 仅用于旧版独占凭据的兼容判定。新关联可显式选择同一供应商的普通 API Key。 */
export function dedicatedKey(key: KeyMetadata, targetId: string, id: string): boolean {
  return key.targetId === targetId && key.kind === "api_key" && gatewayOwner(key.agentScope) === id;
}

/** 自研可选项和服务端共用，显式协议、目标、模型与价格映射有一项缺失即不可选。 */
export function gatewayRouteAvailable(target: ProxyTarget, route: GatewayRoute): boolean {
  const {wireApi, modelId} = route;
  const mapping = target.pricing?.modelVendors?.[modelId];
  return (
    target.enabled &&
    target.billingChannel !== "subscription" &&
    target.credentialMode !== "passthrough" &&
    Boolean(wireApi === "messages" ? target.anthropicUrl : target.openaiUrl) &&
    target.supportedModels.includes(modelId) &&
    target.supportedModelWireApis?.[modelId]?.includes(wireApi) === true &&
    Boolean(mapping?.vendor && mapping.priceEntryId) &&
    buildGatewayModelId(target.id, modelId).length <= 256
  );
}

/** 只读当前目标的授权事实，禁止其他客户端、失效密钥或空模型范围获得权限。 */
function assertGrant(grant: GatewayGrant, id: string, targets: ProxyTarget[], keys: KeyMetadata[]): void {
  const target = targets.find((item) => item.id === grant.targetId);
  if (!target || !grant.routes.every((route) => gatewayRouteAvailable(target, route)))
    throw new Error("GATEWAY_ROUTE_UNAVAILABLE");
  const matches = keys.filter((key) => key.id === grant.credentialId);
  const key=matches[0];
  if (matches.length!==1||!key||!(dedicatedKey(key,target.id,id)||(key.targetId===target.id&&key.kind==="api_key"&&key.agentScope?.includes(CUSTOM_SCOPE_PREFIX+id))))throw new Error("GATEWAY_KEY_REQUIRED");
}

/** 独立授权命令只改目标 Agent。重启用时复核所有授权，撤销不依赖已删除的外部资源。 */
export function applyAgentPatch(
  agents: GatewayAgent[],
  input: GatewayAgentPatch,
  targets: ProxyTarget[],
  keys: KeyMetadata[],
): GatewayAgent[] {
  const patch = parseAgentPatch(input);
  const next = structuredClone(agents);
  const item = next.find((agent) => agent.id === patch.id);
  if (patch.action === "create") {
    if (item) throw new Error("GATEWAY_ID_TAKEN");
    return [...next, {id: patch.id, label: patch.label, tokenHash: patch.tokenHash, enabled: true, grants: [],...(patch.icon?{icon:patch.icon}:{}),...(patch.protocols?{protocols:patch.protocols}:{})}];
  }
  if (!item) throw new Error("GATEWAY_NOT_FOUND");
  if(patch.action==="profile"){
    if(item.grants.some(grant=>grant.routes.some(route=>!patch.protocols.includes(route.wireApi))))throw new Error("GATEWAY_PROTOCOL_IN_USE");
    item.label=patch.label;
    item.protocols=patch.protocols;
    if(patch.icon)item.icon=patch.icon;else delete item.icon;
  }
  else if (patch.action === "rotate") item.tokenHash = patch.tokenHash;
  else if (patch.action === "setEnabled") {
    if (patch.enabled) for (const grant of item.grants) assertGrant(grant, item.id, targets, keys);
    item.enabled = patch.enabled;
  } else {
    item.grants = item.grants.filter((grant) => grant.targetId !== patch.targetId);
    if (patch.action === "grant") {
      const {targetId, credentialId, routes} = patch;
      if (item.protocols && patch.routes.some(route=>!item.protocols!.includes(route.wireApi))) throw new Error("GATEWAY_ROUTE_UNAVAILABLE");
      assertGrant(patch, item.id, targets, keys);
      item.grants.push({targetId, credentialId, routes});
    }
  }
  return next;
}

/** 普通目标变更只能缩权，防止迁移 URL、重新添加模型或恢复协议后旧授权自动复活。 */
export function narrowAgentGrants(agents: GatewayAgent[], before: ProxyTarget[], after: ProxyTarget[]): GatewayAgent[] {
  return agents.map((agent) => ({
    ...agent,
    grants: agent.grants.flatMap((grant) => {
      const prior = before.find((target) => target.id === grant.targetId);
      const target = after.find((target) => target.id === grant.targetId);
      if (!prior || !target || prior.openaiUrl !== target.openaiUrl || prior.anthropicUrl !== target.anthropicUrl)
        return [];
      const routes = grant.routes.filter((route) => gatewayRouteAvailable(target, route));
      return routes.length ? [{...grant, routes}] : [];
    }),
  }));
}
