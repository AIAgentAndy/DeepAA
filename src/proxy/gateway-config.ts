import {
  GATEWAY_AGENT_LIMIT,
  GATEWAY_TARGET_LIMIT,
  GATEWAY_ROUTE_LIMIT,
  parseGatewayAgents,
  type GatewayAgent,
  type GatewayGrant,
} from "./gateway-agents";
import type {ProxyConfig, ProxyTarget, WireApi} from "@/types";

/** 读取 V3 中未知来源的小对象。只按自有键取值，拒绝原型链上的隐式引用。 */
function own(value: unknown, key: string): unknown {
  return value && typeof value === "object" && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** 两个进程共享读适配器。旧 V3 grants 是旧数据的唯一依据，新 V3 只从公共关系派生临时路由。 */
export function readGatewayProfiles(config: Record<string, unknown>): GatewayAgent[] {
  const raw = config.gatewayAgents;
  if (!Array.isArray(raw)) return parseGatewayAgents(raw);
  if (raw.length > GATEWAY_AGENT_LIMIT) throw new Error("GATEWAY_INVALID");
  const targets = new Map<string, unknown>();
  if (Array.isArray(config.targets))
    for (const target of config.targets) {
      const id = own(target, "id");
      if (typeof id === "string") targets.set(id, target);
    }
  return parseGatewayAgents(
    raw.map((profile) => {
      if (!profile || typeof profile !== "object" || Object.hasOwn(profile, "grants")) return profile;
      const id = own(profile, "id");
      if (typeof id !== "string") throw new Error("GATEWAY_INVALID");
      const connection = own(config.agentConnections, id);
      const ids = own(connection, "boundTargetIds") ?? [];
      if (!Array.isArray(ids) || ids.length > GATEWAY_TARGET_LIMIT || new Set(ids).size !== ids.length)
        throw new Error("GATEWAY_INVALID");
      const grants: GatewayGrant[] = [];
      for (const targetId of ids) {
        const target = targets.get(targetId);
        if (!target) continue;
        const dev = own(target, "development");
        const credentialId = own(own(dev, "defaultCredentials"), id);
        const restrictions = own(own(target, "agentModelProtocols"), id);
        const scopes = own(target, "supportedModelScopes");
        if (typeof credentialId !== "string" || !restrictions || typeof restrictions !== "object") continue;
        const routes: GatewayGrant["routes"] = [];
        for (const [modelId, wires] of Object.entries(restrictions)) {
          const scope = own(scopes, modelId);
          if (!Array.isArray(scope) || !scope.includes(id) || !Array.isArray(wires)) continue;
          for (const wireApi of wires) {
            if (routes.length >= GATEWAY_ROUTE_LIMIT) throw new Error("GATEWAY_INVALID");
            routes.push({modelId, wireApi});
          }
        }
        if (routes.length) grants.push({targetId, credentialId, routes});
      }
      return {...profile, grants};
    }),
  ).map((agent) => ({
    ...agent,
    grants: agent.grants
      .map((grant) => ({
        ...grant,
        routes: grant.routes.filter((r) => !agent.protocols || agent.protocols.includes(r.wireApi)),
      }))
      .filter((grant) => grant.routes.length),
  }));
}

/** 持久化时删除兼容视图，保留公共默认引用及逐模型 wire 限制。代理不能仅凭模型 scope 放宽协议。 */
export function persistedAgentConfig(config: ProxyConfig) {
  if (!config.gatewayAgents?.length) return config;
  return {
    ...config,
    gatewayAgents: config.gatewayAgents.map(({grants: _, ...profile}) => profile),
    targets: config.targets.map((target) => {
      const agentModelProtocols: Record<string, Record<string, WireApi[]>> = Object.create(null);
      for (const agent of config.gatewayAgents ?? []) {
        const grant = agent.grants.find((g) => g.targetId === target.id);
        if (!grant) continue;
        const restrictions: Record<string, WireApi[]> = Object.create(null);
        for (const route of grant.routes) (restrictions[route.modelId] ??= []).push(route.wireApi);
        agentModelProtocols[agent.id] = restrictions;
      }
      return Object.keys(agentModelProtocols).length ? {...target, agentModelProtocols} : target;
    }),
  };
}

/** 仅供 Web 把已验证的动态授权投影回公共配置，严禁从任意 targetPatch 反向生成授权。 */
export function dynamicDefaults(raw: unknown): NonNullable<ProxyTarget["development"]> {
  const dev = own(raw, "development");
  return {defaultModels: own(dev, "defaultModels") as Record<string, string> | undefined};
}
