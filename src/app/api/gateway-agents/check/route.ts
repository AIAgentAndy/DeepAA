import {ProxyConfigStore} from "@/proxy-config";
import {checkAgentConnection} from "@/lib/gateway-agents/check";
import {
  assertLocalMutationRequest,
  developmentLaunchErrorResponse,
  getLaunchNonceStore,
  readBoundedJson,
  requireLaunchNonce,
} from "@/lib/development-launch/security";
export const runtime = "nodejs";

/** 使用本机同源和一次性凭证，网关地址固定取自服务器配置。检查结果只包含计数。 */
export async function POST(request: Request) {
  try {
    assertLocalMutationRequest(request);
    const body = await readBoundedJson(request);
    requireLaunchNonce(body);
    const store = new ProxyConfigStore();
    await store.init();
    const config = store.getConfig();
    const agent = config.gatewayAgents?.find((item) => item.id === body.id);
    if (!agent || typeof body.token !== "string") throw new Error("GATEWAY_CHECK_FAILED");
    const result = await checkAgentConnection(agent, body.token, config.localProxyBaseUrl).catch(() => {
      throw new Error("GATEWAY_CHECK_FAILED");
    });
    return Response.json({...result, nonce: getLaunchNonceStore().issue()}, {headers: {"cache-control": "no-store"}});
  } catch (error) {
    return developmentLaunchErrorResponse(error);
  }
}
