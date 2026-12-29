import {GATEWAY_TOKEN_PREFIX, type GatewayRoute} from "@/proxy/gateway-agents";
import type {ProxyTarget} from "@/types";
import {gatewayRouteAvailable} from "./grants";

/** 同一模型在不同 wire 下是独立权限。稳定序列键供多选控件比对，禁止按名称合并。 */
export function routeKey(route: GatewayRoute): string {
  return JSON.stringify([route.modelId, route.wireApi]);
}

/** 页面只展示当前供应商已显式声明且可计价的条目，管理 API 在锁内独立复核。 */
export function routeChoices(target: ProxyTarget) {
  return target.supportedModels.flatMap((modelId) =>
    (target.supportedModelWireApis?.[modelId] ?? [])
      .map((wireApi) => ({modelId, wireApi}))
      .filter((route) => gatewayRouteAvailable(target, route))
      .map((route) => ({route, value: routeKey(route), label: modelId + " · " + route.wireApi})),
  );
}

/** 将浏览器安全随机字节编码为大小写固定的十六进制，便于各语言客户端直接使用。 */
function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** 只在回环安全上下文生成一次性展示值。网络请求只传摘要，关闭面板后必须重新轮换。 */
export async function generateGatewayToken() {
  const token = GATEWAY_TOKEN_PREFIX + hex(crypto.getRandomValues(new Uint8Array(32)));
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return {token, tokenHash: hex(new Uint8Array(hash))};
}

/** 每次只查询当前选中的 Agent 与目标，切换时中止旧请求，避免状态串行显示。 */
export async function gatewayStatus(agent: string, target: string, signal: AbortSignal) {
  const result = await fetch("/api/gateway-agents/status?" + new URLSearchParams({agent, target}), {
    signal,
    cache: "no-store",
  });
  if (!result.ok) throw new Error("暂时无法读取接入状态");
  return (await result.json()) as {lastSessionAt?: string; appliedRevision?: number};
}
