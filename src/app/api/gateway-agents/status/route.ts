import {getDeepaaDatabase} from "@/lib/db/connection";
import {resolveDeepaaDataDir} from "@/lib/data-paths";
import {gatewaySessionStatus} from "@/lib/gateway-agents/status";
import {proxyRoutingStatusPath, readRoutingAppliedStatus} from "@/lib/proxy-routing-status";
import {isGatewayClientId} from "@/proxy/gateway-agents";
import {isValidGatewayTargetId} from "@/proxy/gateway-prefix";

export const dynamic = "force-dynamic";

/** 只读代理写回的版本号与有界 SQLite 时间戳，绝不主动探测上游或读取会话正文。 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const agent = params.get("agent");
  const target = params.get("target");
  if (!isGatewayClientId(agent) || !target || target.length > 128 || !isValidGatewayTargetId(target)) {
    return Response.json({error: "INVALID_REQUEST"}, {status: 400});
  }
  const dir = resolveDeepaaDataDir();
  const status = await readRoutingAppliedStatus(proxyRoutingStatusPath(dir));
  return Response.json(
    {...gatewaySessionStatus(getDeepaaDatabase(dir), agent, target), appliedRevision: status?.appliedRevision},
    {headers: {"cache-control": "no-store"}},
  );
}
