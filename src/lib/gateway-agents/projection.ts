import type {ProxyConfig, ProxyTarget} from "@/types";
import {setPairDefaults} from "../agent-bindings";
import {dynamicDefaults} from "@/proxy/gateway-config";
import {gatewayRouteAvailable} from "./grants";

/** CLI 归一化只保留内置身份，动态项在验证授权后统一补入，避免失效关系或输入中的陌生 ID 残留。 */
export function projectCustomBindings(config: ProxyConfig, raw: Record<string, unknown>) {
  if (!config.gatewayAgents?.length) return;
  const previous = raw.agentConnections as ProxyConfig["agentConnections"] | undefined;
  const rawTargets = Array.isArray(raw.targets) ? raw.targets : [];
  const targets = new Map(config.targets.map((target, index) => [target.id, {target, raw: rawTargets[index]}]));
  for (const agent of config.gatewayAgents) {
    const old = previous?.[agent.id];
    const active: string[] = [];
    for (const grant of agent.grants) {
      const row = targets.get(grant.targetId);
      if (!row) continue;
      const {target} = row;
      const usable = grant.routes.filter((r) => gatewayRouteAvailable(target, r));
      if (!usable.length) continue;
      grant.routes = usable;
      active.push(target.id);
      const scopes = (target.supportedModelScopes ??= {});
      for (const route of usable) {
        const current = Object.hasOwn(scopes, route.modelId) ? (scopes[route.modelId] ?? []) : [];
        scopes[route.modelId] = [...new Set([...current, agent.id])];
      }
      const pref = dynamicDefaults(row.raw).defaultModels?.[agent.id];
      const model =
        usable.find((r) => r.modelId === pref)?.modelId ??
        target.supportedModels.find((m) => usable.some((r) => r.modelId === m));
      setPairDefaults(target, agent.id, model, grant.credentialId);
    }
    // 修改默认模型或密钥不会改变既有供应商在管理列表中的顺序。
    const order = [...new Set([...(old?.boundTargetIds ?? []).filter((id) => active.includes(id)), ...active])];
    agent.grants = agent.grants
      .filter((g) => active.includes(g.targetId))
      .sort((a, b) => order.indexOf(a.targetId) - order.indexOf(b.targetId));
    if (!active.length) continue;
    const preferred = old?.defaultTargetId;
    config.agentConnections[agent.id] = {
      boundTargetIds: order,
      defaultTargetId: preferred && active.includes(preferred) ? preferred : old ? undefined : active[0],
      cliSyncEnabled: false,
    };
  }
}

/** 普通供应商编辑只收窄授权。URL 改变必须撤回，新建同名目标不得继承旧授权。 */
export function preserveClientDefaults(
  next: ProxyTarget[],
  previous: ProxyTarget[],
  profiles: ProxyConfig["gatewayAgents"],
) {
  for (const agent of profiles ?? []) {
    for (const grant of agent.grants) {
      const prior = previous.find((item) => item.id === grant.targetId);
      const target = next.find((item) => item.id === grant.targetId);
      if (!target || !prior) continue;
      const model = prior.development?.defaultModels?.[agent.id];
      if (model && target.development?.defaultModels?.[agent.id] !== model) {
        target.development = {
          ...target.development,
          defaultModels: {...target.development?.defaultModels, [agent.id]: model},
        };
      }
    }
  }
}
