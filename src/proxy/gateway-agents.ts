import {AGENT_REGISTRY, type AgentWireBinding} from "@/lib/agent-registry";
import type {WireApi} from "@/types";
import {isValidGatewayTargetId} from "./gateway-prefix";

/** 动态授权独立于五个内置 CLI 的默认模型、凭据和安装状态。 */
export interface GatewayAgent {
  id: string;
  label: string;
  enabled: boolean;
  tokenHash: string;
  grants: GatewayGrant[];
}
export interface GatewayGrant {
  targetId: string;
  credentialId: string;
  routes: GatewayRoute[];
}
export interface GatewayRoute {
  modelId: string;
  wireApi: WireApi;
}
export type GatewayAgentPatch =
  | {action: "create"; id: string; label: string; tokenHash: string}
  | {action: "rotate"; id: string; tokenHash: string}
  | {action: "setEnabled"; id: string; enabled: boolean}
  | ({action: "grant"; id: string} & GatewayGrant)
  | {action: "revoke"; id: string; targetId: string};

export const GATEWAY_TOKEN_PREFIX = "daa_gw_";
export const GATEWAY_SCOPE_PREFIX = "gateway:";
export const GATEWAY_ROUTE_LIMIT = 128;
export const GATEWAY_BINDINGS: readonly AgentWireBinding[] = [
  {wireApi: "responses", protocol: "openai", gatewayPath: "/v1/responses"},
  {wireApi: "chat_completions", protocol: "openai", gatewayPath: "/v1/chat/completions"},
  {wireApi: "messages", protocol: "anthropic", gatewayPath: "/v1/messages"},
];
const reserved = new Set([
  ...AGENT_REGISTRY.flatMap((item) => [item.id, item.semanticKind]),
  "generic",
  "unknown",
  "curl",
  "openai-sdk",
  "anthropic-sdk",
  "constructor",
  "prototype",
  "v1",
  "api",
]);

/** 限定路径字符、Raw 身份长度及语义命名空间，防止自研客户端顶替内置身份。 */
export function isGatewayClientId(id: unknown): id is string {
  return typeof id === "string" && /^[a-z][a-z0-9-]{0,31}$/u.test(id) && !reserved.has(id);
}

/** 只在凭据专属归属字段使用命名空间，绝不把它放进 CLI 的 AgentId 联合类型。 */
export function gatewayOwner(scope: unknown): string | undefined {
  if (
    !Array.isArray(scope) ||
    scope.length !== 1 ||
    typeof scope[0] !== "string" ||
    !scope[0].startsWith(GATEWAY_SCOPE_PREFIX)
  )
    return undefined;
  const id = scope[0].slice(GATEWAY_SCOPE_PREFIX.length);
  return isGatewayClientId(id) ? id : undefined;
}

/** 所有边界错误使用稳定错误码，不把未校验字段或令牌回显到日志。 */
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("GATEWAY_INVALID");
}

/** 白名单字段严格匹配，拒绝隐藏的附加命令、明文凭据和缺失字段。 */
function fields(value: unknown, names: string): asserts value is Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value));
  const keys = names.split(" ");
  check(Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key)));
}

/** 对有界配置集合先验容量，再迭代验证唯一键，确保单一目标不会有多把候选密钥。 */
function uniqueList<T>(value: unknown, limit: number, parse: (row: unknown) => T, key: (row: T) => string): T[] {
  check(Array.isArray(value) && value.length <= limit);
  const rows = value.map(parse);
  check(new Set(rows.map(key)).size === rows.length);
  return rows;
}

/** 价格中心运行时模型 ID 保持原值，协议必须来自受支持的网关绑定。 */
function parseRoute(value: unknown): GatewayRoute {
  fields(value, "modelId wireApi");
  const {modelId, wireApi} = value;
  const binding = GATEWAY_BINDINGS.find((item) => item.wireApi === wireApi);
  check(
    binding &&
      typeof modelId === "string" &&
      modelId.length > 0 &&
      modelId.length <= 256 &&
      modelId === modelId.trim() &&
      !/[\u0000-\u001f\u007f]/u.test(modelId),
  );
  return {modelId, wireApi: binding.wireApi};
}

/** 与公共模型编码器共享路由 ID 约束，并对齐代理快照的长度上限。 */
function targetKey(id: unknown): string {
  check(typeof id === "string" && id.length <= 128 && isValidGatewayTargetId(id));
  return id;
}

/** 解析单目标完整授权；空授权必须显式走 revoke，避免把空集理解为全部。 */
function parseGrant(value: unknown): GatewayGrant {
  fields(value, "targetId credentialId routes");
  const routes = uniqueList(value.routes, GATEWAY_ROUTE_LIMIT, parseRoute, (item) =>
    JSON.stringify([item.modelId, item.wireApi]),
  );
  const {credentialId} = value;
  check(routes.length > 0 && typeof credentialId === "string" && /^[a-zA-Z0-9_-]{1,128}$/u.test(credentialId));
  return {targetId: targetKey(value.targetId), credentialId, routes};
}

/** 只接收浏览器生成的随机访问令牌摘要；配置中从未保存本地令牌。 */
function tokenDigest(hash: unknown): string {
  check(typeof hash === "string" && /^[0-9a-f]{64}$/u.test(hash));
  return hash;
}

/** 标签只负责管理面展示，改名不参与历史观测身份计算。 */
function agentLabel(value: unknown): string {
  check(typeof value === "string" && value.trim() && value.length <= 64 && !/[\u0000-\u001f\u007f]/u.test(value));
  return value.trim();
}

/** 读取一条持久化身份定义；禁用状态保留授权以便管理员重新检查。 */
function parseDefinition(value: unknown): GatewayAgent {
  fields(value, "id label enabled tokenHash grants");
  check(isGatewayClientId(value.id) && typeof value.enabled === "boolean");
  return {
    id: value.id,
    label: agentLabel(value.label),
    enabled: value.enabled,
    tokenHash: tokenDigest(value.tokenHash),
    grants: uniqueList(value.grants, 16, parseGrant, (grant) => grant.targetId),
  };
}

/** Web 与代理共用同一 V3 解码契约，旧配置无此字段时不增加任何身份。 */
export function parseGatewayAgents(value: unknown): GatewayAgent[] {
  const agents = uniqueList(value === undefined ? [] : value, 64, parseDefinition, (agent) => agent.id);
  check(new Set(agents.map((agent) => agent.tokenHash)).size === agents.length);
  return agents;
}

/** 管理 API 在文件锁之前先处理命令形状；锁内仍需重读配置和凭据归属。 */
export function parseAgentPatch(input: unknown): GatewayAgentPatch {
  check(input && typeof input === "object" && !Array.isArray(input));
  const value = input as Record<string, unknown>;
  check(isGatewayClientId(value.id));
  const {action, id} = value;
  switch (action) {
    case "create":
      fields(value, "action id label tokenHash");
      return {action, id, label: agentLabel(value.label), tokenHash: tokenDigest(value.tokenHash)};
    case "rotate":
      fields(value, "action id tokenHash");
      return {action, id, tokenHash: tokenDigest(value.tokenHash)};
    case "setEnabled":
      fields(value, "action id enabled");
      check(typeof value.enabled === "boolean");
      return {action, id, enabled: value.enabled};
    case "grant": {
      fields(value, "action id targetId credentialId routes");
      const {targetId, credentialId, routes} = value;
      return {action, id, ...parseGrant({targetId, credentialId, routes})};
    }
    case "revoke":
      fields(value, "action id targetId");
      return {action, id, targetId: targetKey(value.targetId)};
    default:
      throw new Error("GATEWAY_INVALID");
  }
}
