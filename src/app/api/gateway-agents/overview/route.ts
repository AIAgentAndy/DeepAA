import {getDeepaaDatabase} from "@/lib/db/connection";
import {loadAgentOverview} from "@/lib/db/analytics-queries";
import {gatewaySessionStatus} from "@/lib/gateway-agents/status";
import {isGatewayClientId} from "@/proxy/gateway-agents";
import {ProxyConfigStore} from "@/proxy-config";
export const dynamic = "force-dynamic";

/** 查询当前自定义身份的小时物化与已关联目标最近会话，不读取 Raw 和供应商凭据。 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const id = params.get("agent");
  if (!isGatewayClientId(id)) return Response.json({error: "INVALID_REQUEST"}, {status: 400});
  const store = new ProxyConfigStore();
  await store.init();
  const config = store.getConfig();
  if (!config.gatewayAgents?.some((agent) => agent.id === id))
    return Response.json({error: "GATEWAY_NOT_FOUND"}, {status: 404});
  try {
    const db = getDeepaaDatabase();
    const data = loadAgentOverview(db, id, params.get("start") ?? "", params.get("end") ?? "");
    const timestamps = (config.agentConnections[id]?.boundTargetIds ?? [])
      .slice(0, 16)
      .map((target) => gatewaySessionStatus(db, id, target).lastSessionAt);
    const lastActivity = [data.lastActivity, ...timestamps].filter(Boolean).sort().at(-1);
    return Response.json({...data, lastActivity}, {headers: {"cache-control": "no-store"}});
  } catch (error) {
    const invalid = error instanceof Error && error.message === "INVALID_RANGE";
    return Response.json({error: invalid ? "INVALID_RANGE" : "OVERVIEW_UNAVAILABLE"}, {status: invalid ? 400 : 503});
  }
}
