import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {expect, test, vi} from "vitest";
import {createServer} from "node:http";
import {createHash} from "node:crypto";
import {mkdir, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {POST} from "../src/app/api/gateway-agents/check/route";
import {getLaunchNonceStore} from "../src/lib/development-launch/security";
import {checkAgentConnection} from "../src/lib/gateway-agents/check";
const token = "daa_gw_" + "f".repeat(64);
const target = {
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  id: "example",
  name: "样例",
  openaiUrl: "https://example.org",
  enabled: true,
  supportedModels: ["demo"],
  supportedModelScopes: {demo: ["helper"]},
  supportedModelWireApis: {demo: ["responses"]},
  pricing: {modelVendors: {demo: {vendor: "x", priceEntryId: "p"}}},
};
const profile = {
  id: "helper",
  enabled: true,
  label: "示例",
  tokenHash: createHash("sha256").update(token).digest("hex"),
  grants: [{targetId: target.id, credentialId: "k", routes: [{modelId: "demo", wireApi: "responses" as const}]}],
};
/** 回环模型目录只读验证。URL 严格绑定当前测试随机端口。 */
test("实际路由拒绝跨站、旧 nonce 和错误令牌，仅 GET 当前回环目录，重定向不能跟随", async () => {
  const dir = await mkdtemp(join(tmpdir(), "deepaa-check-"));
  const records: string[] = [];
  let redirect = false;
  const server = createServer((req, res) => {
    records.push([req.method, req.url, req.headers.authorization === "Bearer " + token].join("/"));
    if (redirect) {
      res.writeHead(302, {location: "/never"});
      res.end();
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({candidateCount: 1, limited: false, processedCount: 1, data: [{id: "demo_example"}]}));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as {port: number}).port;
  const origin = "http://127.0.0.1:" + port;
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", (url: string, opts: RequestInit) => {
    if (url !== origin + "/helper/v1/models") throw new Error("意外请求");
    return real(url, opts);
  });
  try {
    vi.stubEnv("DEEPAA_DATA_DIR", dir);
    await mkdir(dir, {recursive: true});
    await writeFile(
      join(dir, "proxy-config.json"),
      JSON.stringify({
        version: 3,
        revision: 1,
        localProxyBaseUrl: origin,
        agentConnections: {},
        targets: [target],
        gatewayAgents: [profile],
      }),
    );
    const nonce = getLaunchNonceStore().issue();
    /** 以相同的回环来源发送连接检查请求，独立覆盖 nonce、来源和凭据校验。 */
    const invoke = (n: string, t = token, s = "same-origin") =>
      POST(
        new Request(origin + "/api/gateway-agents/check", {
          method: "POST",
          headers: {host: "127.0.0.1:" + port, origin, "sec-fetch-site": s, "content-type": "application/json"},
          body: JSON.stringify({nonce: n, id: "helper", token: t, address: "https://example.invalid"}),
        }),
      );
    expect((await invoke(nonce, token, "cross-site")).status).toBe(403);
    const result = await invoke(nonce);
    const payload = await result.json();
    expect(payload).toMatchObject({candidateCount: 1, processedCount: 1, limited: false});
    expect(JSON.stringify(payload).includes(token)).toBe(false);
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect((await invoke(nonce)).status).toBe(403);
    expect((await invoke(payload.nonce, "wrong")).status).toBe(400);
    expect(records).toEqual(["GET//helper/v1/models/true"]);
    redirect = true;
    expect((await invoke(getLaunchNonceStore().issue())).status).toBe(400);
    expect(records).toEqual(["GET//helper/v1/models/true", "GET//helper/v1/models/true"]);
  } finally {
    await rm(dir, {recursive: true, force: true});
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
test("200/201 受限告知，流式超限及时终止，错 ID 和重复 ID 拒绝", async () => {
  const addr = "http://127.0.0.1:45678";
  const routes = Array.from({length: 128}, (_, index) => ({modelId: "m" + index, wireApi: "responses" as const}));
  const item = {
    ...profile,
    grants: [
      {targetId: "a", credentialId: "ka", routes},
      {targetId: "b", credentialId: "kb", routes: routes.slice(0, 73)},
    ],
  };
  const data = item.grants.flatMap((g) => g.routes.map((r) => ({id: r.modelId + "_" + g.targetId}))).slice(0, 200);
  /** 以受限目录作为数据源，核对分页标志及候选总数，避免误报完整成功。 */
  const run = () =>
    checkAgentConnection(item, token, addr, async () => Response.json({data, candidateCount: 201, limited: true}));
  expect(await run()).toEqual({candidateCount: 201, processedCount: 200, limited: true});
  data[1] = data[0];
  await expect(run()).rejects.toThrow();
  data[1] = {id: "other"};
  await expect(run()).rejects.toThrow();
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    /** 不断返回固定大小的数据块，模拟没有 Content-Length 的过大响应。 */
    pull(c) {
      c.enqueue(new Uint8Array(65536));
    },
    /** 记录是否在超出字节预算后主动取消正文读取。 */
    cancel() {
      cancelled = true;
    },
  });
  await expect(checkAgentConnection(profile, token, addr, async () => new Response(stream))).rejects.toThrow();
  expect(cancelled).toBe(true);
});
