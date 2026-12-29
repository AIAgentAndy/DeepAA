import type {ProxyConfig, ProxyTarget} from "@/types";
import {agentScopeIncludes} from "@/types";
import {
  boundIds,
  compatibleRoutes,
  directoryEntry,
  keyAssignable,
  keyEligible,
  scopeKey,
  type DirectoryAgent,
  type DirectoryKey,
} from "./agent-directory";
import {
  gatewayOwner,
  GATEWAY_ROUTE_LIMIT,
  GATEWAY_TARGET_LIMIT,
  ACCESS_BATCH_LIMIT,
  parseAgentPatch,
  parseRoute,
  type GatewayAgentPatch,
  type GatewayRoute,
} from "@/proxy/gateway-agents";
import {applyAgentPatch} from "./gateway-agents/grants";
import {eligibleDefaultModelForAgent} from "./proxy-management-domain";

/** 一条命令只替换一个供应商与一个 Agent 的关系，不携带秘密、不镜像其它目标。 */
export interface AgentBinding {
  id: string;
  targetId: string;
  routes: GatewayRoute[];
  credentialIds: string[];
  defaultModel: string;
  credentialId: string;
  makeDefault: boolean;
  remove?: boolean;
  enableTarget?: boolean;
}
export interface AccessPatch {
  create?: Extract<GatewayAgentPatch, {action: "create"}>;
  bindings: AgentBinding[];
}

/** 供应商登录透传由既有静态绑定处理，用户定义的客户端始终使用 API Key。 */
export function needsKey(target: ProxyTarget): boolean {
  return target.billingChannel !== "subscription" && target.credentialMode !== "passthrough";
}

/** UI 和服务端共用同一组有界授权键，重复的模型协议对不允许进入命令。 */
function unique(items: readonly string[]): boolean {
  return new Set(items).size === items.length;
}

/** 单次最多处理 64 条关联，服务端仍要重新核对用户实际选择的每个 ID 和所属关系。 */
export function parseAccessPatch(raw: unknown): AccessPatch {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    Object.keys(raw).some((k) => k !== "create" && k !== "bindings")
  )
    throw new Error("INVALID_REQUEST");
  const input = raw as Record<string, unknown>;
  const create = input.create === undefined ? undefined : parseAgentPatch(input.create);
  if (create && create.action !== "create") throw new Error("INVALID_REQUEST");
  if (
    !Array.isArray(input.bindings) ||
    input.bindings.length > ACCESS_BATCH_LIMIT ||
    (!create && !input.bindings.length)
  )
    throw new Error("INVALID_REQUEST");
  const bindings = input.bindings.map((item: unknown): AgentBinding => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("INVALID_REQUEST");
    const row = item as Record<string, unknown>;
    const {id, targetId, routes, credentialIds, defaultModel, credentialId, makeDefault, remove, enableTarget} = row;
    if (
      Object.keys(row).some(
        (key) =>
          !"id targetId routes credentialIds defaultModel credentialId makeDefault remove enableTarget"
            .split(" ")
            .includes(key),
      ) ||
      typeof id !== "string" ||
      !/^[a-z][a-z0-9-]{0,31}$/u.test(id) ||
      typeof targetId !== "string" ||
      !/^[a-z0-9.-]{1,128}$/u.test(targetId) ||
      typeof defaultModel !== "string" ||
      defaultModel.length > 256 ||
      typeof credentialId !== "string" ||
      credentialId.length > 128 ||
      (enableTarget !== undefined && typeof enableTarget !== "boolean") ||
      typeof makeDefault !== "boolean" ||
      (remove !== undefined && typeof remove !== "boolean") ||
      !Array.isArray(credentialIds) ||
      credentialIds.length > 200 ||
      !credentialIds.every((key) => typeof key === "string" && /^[A-Za-z0-9._-]{1,128}$/u.test(key)) ||
      !unique(credentialIds) ||
      !Array.isArray(routes) ||
      routes.length > GATEWAY_ROUTE_LIMIT
    )
      throw new Error("INVALID_REQUEST");
    const parsed = routes.map(parseRoute);
    if (!unique(parsed.map((route) => JSON.stringify(route)))) throw new Error("INVALID_REQUEST");
    return {
      id,
      targetId,
      routes: parsed,
      credentialIds,
      defaultModel,
      credentialId,
      makeDefault,
      ...(remove ? {remove: true} : {}),
      ...(enableTarget ? {enableTarget: true} : {}),
    };
  });
  if (
    !unique(bindings.map((row) => row.id + "/" + row.targetId)) ||
    !unique(bindings.filter((b) => b.makeDefault && !b.remove).map((b) => b.id))
  )
    throw new Error("INVALID_REQUEST");
  return {bindings, ...(create ? {create} : {})};
}

/** 按用户已有显式设置优先生成向导草稿。只有确认才会给普通密钥增加适用权限。 */
export function bindingDraft(
  entry: DirectoryAgent,
  target: ProxyTarget,
  config: ProxyConfig,
  keys: DirectoryKey[],
): AgentBinding {
  const id = entry.id;
  const targetId = target.id;
  const allowed = compatibleRoutes(target, entry);
  const existing = config.gatewayAgents
    ?.find((item) => item.id === id)
    ?.grants.find((grant) => grant.targetId === targetId);
  const assigned = allowed.filter((r) => agentScopeIncludes(target.supportedModelScopes?.[r.modelId], id));
  const preferred =
    target.development?.defaultModels?.[id] ??
    (entry.kind === "preset" ? eligibleDefaultModelForAgent(target, entry.id) : undefined);
  const model = allowed.find((r) => r.modelId === preferred)?.modelId ?? allowed[0]?.modelId;
  const routes = existing?.routes ?? (assigned.length ? assigned : allowed.filter((r) => r.modelId === model));
  const usable = needsKey(target) ? keys.filter((key) => keyAssignable(key, targetId, entry)) : [];
  // 旧版专用归属仅表示所有者。只有当前授权显式指向它时才算已选，避免撤权后自动接管。
  const scoped = usable.filter((key) =>
    gatewayOwner(key.agentScope) ? key.id === existing?.credentialId : keyEligible(key, targetId, entry),
  );
  const bound = boundIds(config, id).includes(targetId);
  // 只有新增关联可以预选普通密钥。已有身份的陈旧凭据缓存不可被当成补授权指令。
  const candidates =
    bound || scoped.length ? scoped : usable.filter((key) => !gatewayOwner(key.agentScope)).slice(0, 1);
  const credentialIds = candidates.map((key) => key.id);
  const explicit = target.development?.defaultCredentials?.[id] ?? existing?.credentialId;
  return {
    id,
    targetId,
    routes,
    credentialIds,
    defaultModel: routes.find((r) => r.modelId === preferred)?.modelId ?? routes[0]?.modelId ?? "",
    credentialId: credentialIds.find((key) => key === explicit) ?? (bound && explicit ? "" : (credentialIds[0] ?? "")),
    makeDefault: config.agentConnections[id]?.defaultTargetId === targetId,
  };
}

/** 历史专用密钥只作为显式默认使用。切回普通密钥后不保留可自动接管的专用候选。 */
export function selectDefaultCredential(row: AgentBinding, id: string, keys: DirectoryKey[]): AgentBinding {
  const ordinary = row.credentialIds.filter(
    (value) => !keys.some((key) => key.id === value && gatewayOwner(key.agentScope)),
  );
  if (keys.some((key) => key.id === id && gatewayOwner(key.agentScope))) ordinary.push(id);
  return {...row, credentialIds: ordinary, credentialId: id};
}

/** 对单个目标的替换先校验整组选择，防止跨目标密钥、无价模型、协议越权及隐式授予。 */
function validateSelection(target: ProxyTarget, entry: DirectoryAgent, b: AgentBinding, keys: DirectoryKey[]) {
  if (b.remove) return;
  const options = compatibleRoutes(target, entry);
  if (
    !target.enabled ||
    !b.routes.some((r) => r.modelId === b.defaultModel) ||
    b.routes.some((r) => !options.some((o) => o.modelId === r.modelId && o.wireApi === r.wireApi))
  )
    throw new Error("GATEWAY_ROUTE_UNAVAILABLE");
  // 预设按模型整体开放，不允许只提交半组协议令确认摘要与实际网关权限不符。
  if (
    entry.kind === "preset" &&
    options.some(
      (option) =>
        b.routes.some((r) => r.modelId === option.modelId) &&
        !b.routes.some((r) => r.modelId === option.modelId && r.wireApi === option.wireApi),
    )
  )
    throw new Error("GATEWAY_ROUTE_UNAVAILABLE");
  if (needsKey(target) ? !b.credentialIds.includes(b.credentialId) : Boolean(b.credentialId || b.credentialIds.length))
    throw new Error("GATEWAY_KEY_REQUIRED");
  for (const keyId of b.credentialIds) {
    const matches = keys.filter((k) => k.id === keyId);
    if (
      matches.length !== 1 ||
      !keyAssignable(matches[0]!, target.id, entry) ||
      (gatewayOwner(matches[0]?.agentScope) && keyId !== b.credentialId)
    )
      throw new Error("GATEWAY_KEY_REQUIRED");
  }
}

/** 清除或设置这个身份的默认值，不替换同一个目标上的其它 Agent。 */
export function setPairDefaults(target: ProxyTarget, id: string, model: string | undefined, key: string | undefined) {
  const development = (target.development ??= {});
  const models = (development.defaultModels ??= {});
  const credentials = (development.defaultCredentials ??= {});
  if (model) models[id] = model;
  else delete models[id];
  if (key) credentials[id] = key;
  else delete credentials[id];
}

/** 修改草稿中的 scope，保留其它身份；永久专用旧密钥的独占归属不可自动放宽。 */
function updateScopes(target: ProxyTarget, entry: DirectoryAgent, b: AgentBinding, keys: DirectoryKey[]) {
  const scopes = (target.supportedModelScopes ??= {});
  for (const model of target.supportedModels) {
    const others = (scopes[model] ?? []).filter((id) => id !== entry.id);
    if (!b.remove && b.routes.some((route) => route.modelId === model)) others.push(entry.id);
    if (others.length) scopes[model] = others;
    else delete scopes[model];
  }
  const owner = scopeKey(entry);
  for (const key of keys) {
    if (key.targetId !== target.id || gatewayOwner(key.agentScope)) continue;
    const selected = !b.remove && b.credentialIds.includes(key.id);
    if (selected === agentScopeIncludes(key.agentScope, owner)) continue;
    key.agentScope = selected
      ? [...(key.agentScope ?? []), owner]
      : (key.agentScope ?? []).filter((id) => id !== owner);
  }
}

/** 在配置锁内的独立副本上处理全部关联。调用方只在整批校验通过后落盘，默认供应商按身份独立维护。 */
export function applyBindings(config: ProxyConfig, input: AccessPatch, keys: DirectoryKey[]) {
  const patch = parseAccessPatch(input);
  if (patch.create)
    config.gatewayAgents = applyAgentPatch(config.gatewayAgents ?? [], patch.create, config.targets, keys);
  // 先按身份计算最终集合，解绑和补绑的顺序不能影响默认值、CLI 设置或数量门禁。
  for (const id of new Set(patch.bindings.map((b) => b.id))) {
    const edits = patch.bindings.filter((b) => b.id === id);
    const entry = directoryEntry(config, id);
    if (!entry) throw new Error("GATEWAY_NOT_FOUND");
    const connection = config.agentConnections[id];
    const existing = boundIds(config, id);
    const ids = new Set(existing);
    for (const row of edits) {
      if (row.remove) {
        if (!ids.delete(row.targetId)) throw new Error("GATEWAY_NOT_FOUND");
      } else ids.add(row.targetId);
    }
    const boundTargetIds = [...ids];
    if (boundTargetIds.length > GATEWAY_TARGET_LIMIT && entry.kind === "custom") throw new Error("GATEWAY_INVALID");
    const preferred = edits.find((b) => b.makeDefault && !b.remove)?.targetId ?? connection?.defaultTargetId;
    const defaultTargetId = preferred
      ? ids.has(preferred)
        ? preferred
        : undefined
      : !connection
        ? boundTargetIds[0]
        : undefined;
    if (boundTargetIds.length)
      config.agentConnections[id] = {
        ...connection,
        enabled: entry.enabled,
        boundTargetIds,
        defaultTargetId,
        cliSyncEnabled: entry.kind === "preset" ? (connection?.cliSyncEnabled ?? true) : false,
      };
    else delete config.agentConnections[id];
  }
  for (const b of patch.bindings) {
    const entry = directoryEntry(config, b.id)!;
    const target = config.targets.find((item) => item.id === b.targetId);
    if (!target) throw new Error("GATEWAY_NOT_FOUND");
    if (b.enableTarget && !b.remove) target.enabled = true;
    validateSelection(target, entry, b, keys);
    setPairDefaults(target, b.id, b.remove ? undefined : b.defaultModel, b.remove ? undefined : b.credentialId);
    updateScopes(target, entry, b, keys);
    const custom = config.gatewayAgents?.find((a) => a.id === b.id);
    if (custom) {
      custom.grants = custom.grants.filter((grant) => grant.targetId !== b.targetId);
      if (!b.remove) custom.grants.push({targetId: b.targetId, credentialId: b.credentialId, routes: b.routes});
    }
  }
}
