import {createHash} from "node:crypto";
import type {GatewayAgent} from "@/proxy/gateway-agents";
import {buildGatewayModelId} from "@/proxy/gateway-prefix";
import {isLoopbackHostname, resolveGatewayBaseUrl} from "@/lib/local-endpoints";

/** 只允许已配置回环地址，限时读取模型目录并核对集合。令牌不写日志，不跟随重定向、不触发推理。 */
export async function checkAgentConnection(
  agent: GatewayAgent,
  token: string,
  address: string,
  request: typeof fetch = fetch,
) {
  const invalid = new Error("GATEWAY_CHECK_FAILED");
  const original = new URL(address);
  if (original.username || original.password) throw invalid;
  const base = new URL(resolveGatewayBaseUrl(address));
  if (
    !agent.enabled ||
    !agent.grants.length ||
    !/^daa_gw_[a-f0-9]{64}$/u.test(token) ||
    createHash("sha256").update(token).digest("hex") !== agent.tokenHash ||
    !isLoopbackHostname(base.hostname) ||
    base.username ||
    base.password ||
    !base.port ||
    base.pathname !== "/" ||
    base.search ||
    base.hash ||
    !["http:", "https:"].includes(base.protocol)
  )
    throw invalid;
  const response = await request(base.origin + "/" + agent.id + "/v1/models", {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(3500),
    headers: {authorization: "Bearer " + token},
  });
  const budget = 256 * 1024;
  if (!response.ok || Number(response.headers.get("content-length")) > budget || !response.body) {
    await response.body?.cancel();
    throw invalid;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.length;
    if (total > budget) {
      await reader.cancel();
      throw invalid;
    }
    chunks.push(part.value);
  }
  const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
    data?: Array<{id: string}>;
    limited?: boolean;
    candidateCount?: number;
  };
  const expected = new Set(
    agent.grants.flatMap((g) => g.routes.map((route) => buildGatewayModelId(g.targetId, route.modelId))),
  );
  if (
    !Array.isArray(parsed.data) ||
    parsed.data.length !== Math.min(expected.size, 200) ||
    new Set(parsed.data.map((item) => item.id)).size !== parsed.data.length ||
    !parsed.data.every((item) => expected.has(item.id)) ||
    parsed.limited !== expected.size > 200 ||
    (parsed.candidateCount ?? expected.size) !== expected.size
  )
    throw invalid;
  return {processedCount: parsed.data.length, candidateCount: expected.size, limited: parsed.limited};
}
