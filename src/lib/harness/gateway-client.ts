import {isGatewayClientId} from "@/proxy/gateway-agents";
import type {CaptureRouting, RawCapturedExchange} from "./types";

/** 只用已持久化的可信路由识别身份，兼容早期已记录路径和 agent 的课堂样本，无需读当前授权。 */
export function capturedClient(routing: CaptureRouting): string | undefined {
  if (!isGatewayClientId(routing.agent) || routing.origin === "agent_local_import" || routing.routeMode !== "model")
    return undefined;
  return routing.gatewayClient || routing.localPath.startsWith("/" + routing.agent + "/v1/")
    ? routing.agent
    : undefined;
}

/** 私有身份信号只接受有界单值，旧客户端 x-session-id 作为显式会话的兼容别名。 */
export function clientIdentity(exchange: RawCapturedExchange) {
  if (!capturedClient(exchange.routing)) return undefined;
  /** 旧 Raw 可能没有经过本地头校验，不把过长值、拼接值作为数据库身份。 */
  const field = (name: string) => {
    const value = exchange.request.headers[name];
    return value && /^[A-Za-z0-9._:-]{1,128}$/u.test(value) ? value : undefined;
  };
  const session = field("x-deepaa-session-id") ?? field("x-session-id");
  return {
    session,
    thread: session && field("x-deepaa-thread-id"),
    parent: session && field("x-deepaa-parent-thread-id"),
    turn: session && field("x-deepaa-turn-id"),
  };
}
