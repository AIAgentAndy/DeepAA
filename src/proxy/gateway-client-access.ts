import {createHash, timingSafeEqual} from "node:crypto";
import type {IncomingMessage} from "node:http";
import type {WireApi} from "@/types";
import {GATEWAY_TOKEN_PREFIX, type GatewayAgent} from "./gateway-agents.js";
import {buildGatewayModelId} from "./gateway-prefix.js";
import type {RoutingSnapshot, RoutingTarget} from "./routing-config.js";

const localFields = new Set([
  "x-deepaa-session-id",
  "x-deepaa-thread-id",
  "x-deepaa-parent-thread-id",
  "x-deepaa-turn-id",
]);
const sensitive = new Set(["authorization", "x-api-key", "api-key", "cookie", "proxy-authorization"]);

/** 在正文探测前认证。检查原始多值头，防止 Node 折叠重复头后另一个值仍被转发或捕获。 */
export function consumeGatewayAccess(
  request: IncomingMessage,
  client?: GatewayAgent,
): "unauthorized" | "identity" | undefined {
  const pairs = request.rawHeaders;
  let token: string | undefined;
  const clean: string[] = [];
  const identity = new Map<string, string>();
  for (let i = 0; i < pairs.length; i += 2) {
    const rawName = pairs[i]!;
    const name = rawName.toLowerCase();
    const value = pairs[i + 1]!;
    if (client && (name === "authorization" || name === "x-api-key")) {
      if (token !== undefined) return "unauthorized";
      token = name === "authorization" ? (/^Bearer +(.+)$/iu.exec(value)?.[1] ?? "") : value;
      continue;
    }
    // 包括停用及已轮换的旧令牌，误投内置透传路径一律本地拒绝。
    if (value.includes(GATEWAY_TOKEN_PREFIX)) return "unauthorized";
    if (!client || sensitive.has(name)) continue;
    if (name.startsWith("x-deepaa-") && !localFields.has(name)) continue;
    if (localFields.has(name) || name === "x-session-id") {
      if (identity.has(name) || !/^[a-zA-Z0-9._:-]{1,128}$/u.test(value)) return "identity";
      identity.set(name, value);
    }
    if (name !== "x-session-id") clean.push(rawName, value);
  }
  if (request.url?.includes(GATEWAY_TOKEN_PREFIX)) return "unauthorized";
  if (!client) return undefined;
  if (
    !client.enabled ||
    !token?.startsWith(GATEWAY_TOKEN_PREFIX) ||
    !/^[a-f0-9]{64}$/u.test(token.slice(GATEWAY_TOKEN_PREFIX.length)) ||
    !timingSafeEqual(createHash("sha256").update(token).digest(), Buffer.from(client.tokenHash, "hex"))
  )
    return "unauthorized";
  const session = identity.get("x-deepaa-session-id") ?? identity.get("x-session-id");
  const thread = identity.get("x-deepaa-thread-id");
  const parent = identity.get("x-deepaa-parent-thread-id");
  if ((parent && (!thread || parent === thread)) || (!session && (thread || identity.has("x-deepaa-turn-id"))))
    return "identity";
  // 转发和 Raw 都使用 rawHeaders；同步清除已被 Node 惰性创建的 headers 视图中的秘密。
  if (session && !identity.has("x-deepaa-session-id")) clean.push("x-deepaa-session-id", session);
  delete request.headers["x-session-id"];
  request.rawHeaders = clean;
  for (const header of sensitive) delete request.headers[header];
  return undefined;
}

/** 同一个纯决策同时保护模型目录、正常 POST 和每次故障转移，不继承任何 CLI 凭据。 */
export function gatewayRouteKey(
  client: GatewayAgent,
  target: RoutingTarget,
  modelId: string,
  wireApi: WireApi,
): string | undefined {
  if (
    !client.enabled ||
    target.billingChannel === "subscription" ||
    target.gatewayCredentialMode === "passthrough" ||
    !(wireApi === "messages" ? target.anthropicUrl : target.openaiUrl) ||
    !target.supportedModels.includes(modelId) ||
    !target.modelWireApis.get(modelId)?.includes(wireApi)
  )
    return undefined;
  const grant = client.grants.find((item) => item.targetId === target.id);
  return grant?.routes.some((route) => route.modelId === modelId && route.wireApi === wireApi)
    ? grant.credentialId
    : undefined;
}

/** 仅遍历已授权的有界集合，同一模型多协议合并；返回消费量与截断事实，避免目录冒充全量。 */
export function gatewayModelList(snapshot: RoutingSnapshot, client: GatewayAgent, wire: string | null, limit: number) {
  const seen = new Set<string>();
  const data = [];
  let candidateCount = 0;
  for (const grant of client.grants) {
    const target = snapshot.targetsById.get(grant.targetId);
    if (!target) continue;
    for (const {modelId, wireApi} of grant.routes) {
      if (wire && wire !== wireApi) continue;
      if (!gatewayRouteKey(client, target, modelId, wireApi)) continue;
      const id = buildGatewayModelId(target.id, modelId);
      if (seen.has(id)) continue;
      seen.add(id);
      candidateCount++;
      if (data.length === limit) continue;
      data.push(
        wire === "messages"
          ? {id, display_name: target.name + " · " + modelId, type: "model"}
          : {id, object: "model", created: 0, owned_by: target.id},
      );
    }
  }
  return {object: "list", data, candidateCount, processedCount: candidateCount, limited: candidateCount > data.length};
}
