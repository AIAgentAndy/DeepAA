import {createHash, randomBytes} from "node:crypto";
import {createServer, request as httpRequest, type IncomingHttpHeaders} from "node:http";
import {once} from "node:events";
import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect, test, vi} from "vitest";
import {GatewayModelProbe} from "../src/proxy/gateway-model-probe";
import {consumeGatewayAccess, gatewayModelList} from "../src/proxy/gateway-client-access";
import {ModelFailoverRegistry, resolveFailoverPlan} from "../src/proxy/model-failover";
import {ProxyExchangeStore} from "../src/proxy/exchange-store";
import {startProxy} from "../src/reverse-proxy";
import {decideGatewayRoute} from "../src/proxy/gateway-router";
import {buildGatewayModelId, rewriteModelValueBytes} from "../src/proxy/gateway-prefix";

/** 认证、热加载、原始流和真实出站统一通过随机端口验证，凭据解析使用临时 helper。 */
test("陌生身份和误投令牌在读取正文前拒绝，动态三协议同权且可热撤销", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "agents-http-"));
  const configPath = join(dataDir, "proxy-config.json");
  const credentialHelperPath = join(dataDir, "helper.mjs");
  const hits: IncomingHttpHeaders[] = [];
  let failPrimary = false;
  let incoming = 0;
  const server = createServer(async (req, res) => {
    incoming++;
    const body = [];
    try {
      for await (const chunk of req) body.push(chunk);
    } catch {
      return;
    }
    if (req.aborted) return;
    hits.push(req.headers);
    if (failPrimary && req.headers.authorization === "Bearer provider-dedicated") {
      res.writeHead(502).end("unavailable");
      return;
    }
    res.writeHead(200, {"content-type": "application/json"});
    res.end(JSON.stringify({model: JSON.parse(Buffer.concat(body).toString()).model}));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("端口未分配");
  const url = "http://127.0.0.1:" + address.port;
  const token = "daa_gw_" + randomBytes(32).toString("hex");
  const hash = createHash("sha256").update(token).digest("hex");
  const headers = {authorization: "Bearer " + token};
  const routes = ["responses", "chat_completions", "messages"].map((wireApi) => ({modelId: "alpha", wireApi}));
  const target = {
    id: "vendor",
    enabled: true,
    openaiUrl: url,
    anthropicUrl: url,
    supportedModels: ["alpha", "beta"],
    supportedModelWireApis: {alpha: routes.map((r) => r.wireApi), beta: ["responses"]},
    supportedModelScopes: {alpha: ["codex"]},
    development: {defaultCredentials: {codex: "cli"}},
  };
  const config = {
    version: 3,
    revision: 1,
    targets: [target],
    gatewayAgents: [
      {
        id: "demo",
        label: "演练",
        enabled: true,
        tokenHash: hash,
        grants: [{targetId: "vendor", credentialId: "dedicated", routes}],
      },
    ],
  };
  await writeFile(configPath, JSON.stringify(config));
  await writeFile(credentialHelperPath, 'process.stdout.write("provider-"+process.argv[3])');
  const store = new ProxyExchangeStore({dataDir});
  await store.init();
  const records = vi.spyOn(store, "record");
  const collectors = vi.spyOn(store, "createBodyCollector");
  const proxy = await startProxy(store, {configPath, credentialHelperPath, hostname: "127.0.0.1", port: 0});
  const base = "http://127.0.0.1:" + proxy.port;
  const path = "/demo/v1/";
  const model = buildGatewayModelId(target.id, "alpha");
  /** 小型合成请求，外部客户端的实际模型名必须在网关被还原。 */
  const post = (name: string, auth: Record<string, string>, requested = model) =>
    fetch(base + name, {
      method: "POST",
      headers: {"content-type": "application/json", ...auth},
      body: JSON.stringify({model: requested, input: "test"}),
    });
  try {
    expect((await post("/unknown/v1/responses", {})).status).toBe(404);
    for (const auth of [headers, {"x-api-key": token}, {authorization: "Bearer daa_gw_old"}]) {
      expect((await post("/codex/v1/responses", auth)).status).toBe(401);
    }
    for (const auth of [{}, {authorization: "Bearer bad"}, {...headers, "x-api-key": token}]) {
      expect((await post(path + "responses", auth)).status).toBe(401);
    }
    expect((await post(path + "responses", {...headers, "x-deepaa-thread-id": "bad id"})).status).toBe(400);
    expect((await fetch(base + path + "models")).status).toBe(401);
    const endpoint = base + path + "responses";
    for (const body of [
      JSON.stringify({options: {model}, model: "not-granted"}),
      JSON.stringify({nested: {model}}),
      `{"model":"${model}","model":"other"}`,
    ])
      expect((await fetch(endpoint, {method: "POST", headers, body})).ok).toBe(false);
    expect(collectors).not.toHaveBeenCalled();
    expect(records).not.toHaveBeenCalled();
    expect(hits).toHaveLength(0);
    expect((await fetch(base + path + "models?wireApi=bad", {headers})).status).toBe(400);
    const list = await (await fetch(base + path + "models", {headers})).json();
    expect(list.data.map((entry: {id: string}) => entry.id)).toEqual([model]);
    expect(list.limited).toBe(false);
    expect((await fetch(base + path + "models?wireApi=messages", {headers})).status).toBe(200);
    expect((await post(path + "responses", headers, buildGatewayModelId(target.id, "beta"))).ok).toBe(false);
    expect(() =>
      decideGatewayRoute(proxy.routing.current(), path + "responses", buildGatewayModelId(target.id, "beta")),
    ).toThrow();
    for (const endpoint of ["responses", "chat/completions", "messages"]) {
      const auth = endpoint === "messages" ? {"x-api-key": token} : headers;
      const r = await post(path + endpoint, {
        ...auth,
        "x-deepaa-session-id": "group1",
        cookie: "private",
        "x-deepaa-private": "internal",
      });
      expect(r.status).toBe(200);
      expect((await r.json()).model).toBe("alpha");
    }
    await store.drain();
    expect(records).toHaveBeenCalledTimes(3);
    for (const [input] of records.mock.calls) {
      expect(input.routing).toMatchObject({agent: "demo", gatewayClient: true, clientCredentialId: "dedicated"});
      expect(input.request.headers["x-deepaa-session-id"]).toBe("group1");
      expect(JSON.stringify(input)).not.toContain(token);
      expect(input.request.headers.cookie).toBeUndefined();
    }
    expect(hits).toHaveLength(3);
    expect(hits[2]["x-api-key"]).toBe("provider-dedicated");
    for (const sent of hits) {
      expect(sent.authorization).toBe("Bearer provider-dedicated");
      expect(sent["x-deepaa-session-id"]).toBeUndefined();
      expect(sent["x-deepaa-private"]).toBeUndefined();
      expect(JSON.stringify(sent)).not.toContain(token);
    }
    // 已转发前缀后才发现重复键，必须中断未完成请求并能继续处理下一次调用。
    const partial = httpRequest(endpoint, {method: "POST", headers: {...headers, "content-type": "application/json"}});
    const status = new Promise<number>((resolve) => {
      partial.once("response", (reply) => {
        reply.resume();
        resolve(reply.statusCode ?? 0);
      });
      partial.once("error", () => resolve(0));
    });
    partial.write(`{"model":"${model}","input":"text"`);
    await vi.waitFor(() => expect(incoming).toBe(4), {timeout: 3000});
    partial.end(',"model":"other"}');
    expect([0, 400]).toContain(await status);
    expect((await fetch(base + path + "models", {headers})).status).toBe(200);
    // 配置含未授权、独立授权和订阅三类候选，只有明确授权的普通密钥可作为备份。
    config.revision++;
    const more = ["hidden", "allowed", "sub", "passthrough"];
    Object.assign(target, {supportedModelFallbacks: {alpha: more.map((t) => buildGatewayModelId(t, "alpha"))}});
    for (const t of more) {
      const extra = {
        ...target,
        id: t,
        supportedModelFallbacks: {},
        ...(t === "sub" ? {billingChannel: "subscription"} : {}),
        ...(t === "passthrough" ? {credentialMode: "passthrough"} : {}),
      };
      config.targets.push(extra);
      if (t !== "hidden") config.gatewayAgents[0].grants.push({targetId: t, credentialId: "cred-" + t, routes});
    }
    const rotated = "daa_gw_" + randomBytes(32).toString("hex");
    config.gatewayAgents[0].tokenHash = createHash("sha256").update(rotated).digest("hex");
    await writeFile(configPath, JSON.stringify(config));
    await vi.waitFor(() => expect(proxy.routing.current().revision).toBe(2), {timeout: 4000});
    expect((await post(path + "responses", headers)).status).toBe(401);
    headers.authorization = "Bearer " + rotated;
    const snapshot = proxy.routing.current();
    const client = snapshot.gatewayAgents!.get("demo")!;
    expect(Object.isFrozen(client.grants[0].routes[0])).toBe(true);
    expect(gatewayModelList(snapshot, client, null, 1)).toMatchObject({limited: true, candidateCount: 2});
    const decision = decideGatewayRoute(snapshot, path + "responses", model);
    const plan = resolveFailoverPlan({
      decision,
      snapshot,
      pathname: path + "responses",
      registry: new ModelFailoverRegistry(),
      compactionEvidence: false,
      now: Date.now(),
    });
    expect(plan?.attempts.map((item) => item.decision.credentialId)).toEqual([
      "dedicated",
      "dedicated",
      "cred-allowed",
    ]);
    for (const t of ["hidden", "sub", "passthrough"]) {
      expect((await post(path + "responses", headers, buildGatewayModelId(t, "alpha"))).ok).toBe(false);
    }
    failPrimary = true;
    const from = hits.length;
    expect(await post(path + "responses", headers)).toHaveProperty("status", 200);
    expect(hits.slice(from).map((row) => row.authorization)).toEqual([
      "Bearer provider-dedicated",
      "Bearer provider-dedicated",
      "Bearer provider-cred-allowed",
    ]);
    await store.drain();
    expect(records.mock.calls.at(-1)?.[0].routing).toMatchObject({
      agent: "demo",
      gatewayClient: true,
      targetId: "allowed",
      clientCredentialId: "cred-allowed",
    });
    config.revision++;
    config.gatewayAgents[0].grants = [];
    await writeFile(configPath, JSON.stringify(config));
    await proxy.routing.reload();
    expect((await (await fetch(base + path + "models", {headers})).json()).data).toEqual([]);
    expect((await post(path + "responses", headers)).ok).toBe(false);
    config.revision++;
    config.gatewayAgents[0].enabled = false;
    await writeFile(configPath, JSON.stringify(config));
    await proxy.routing.reload();
    expect((await fetch(base + path + "models", {headers})).status).toBe(401);
    expect(hits).toHaveLength(6);
  } finally {
    await proxy.close({force: true});
    server.close();
    await rm(dataDir, {recursive: true, force: true});
  }
});

test("模型探测只接受顶层，按单字节拆分也识别转义同名键、超限及非法值", () => {
  const probe = new GatewayModelProbe();
  const raw = Buffer.from(
    JSON.stringify({metadata: {model: "inner"}, input: '转义"\\', model: "outer_demo", remaining: [{}]}),
  );
  for (const byte of raw) expect(probe.push(Buffer.from([byte]))).not.toBeNull();
  const found = probe.push(Buffer.alloc(0))!;
  const decoded = JSON.parse(rewriteModelValueBytes(raw, found, "中文模型").toString());
  expect(decoded).toMatchObject({
    model: "中文模型",
    metadata: {model: "inner"},
    input: JSON.parse(raw.toString()).input,
  });
  expect(raw.subarray(found.start, found.end).toString()).toBe('"outer_demo"');
  for (const bad of [
    "[]",
    '{"model":2}',
    '{"model":""}',
    '{"model":"x","mo\\u0064el":"y"}',
    '{"model":"\\x"}',
    '{"model":"' + "a".repeat(2049) + '"}',
  ])
    expect(new GatewayModelProbe().push(Buffer.from(bad))).toBeNull();
  const split = new GatewayModelProbe();
  expect(split.push(Buffer.from('{"model":"allowed","rest":1'))).toBeTruthy();
  expect(split.push(Buffer.from(',"model":"second"}'))).toBeNull();
});

test("多值认证头中的旧令牌不得进入内置路径，兼容会话头仅保留为私有字段", () => {
  const token = "daa_gw_" + "a".repeat(64);
  const client = {
    id: "test",
    label: "测试",
    enabled: true,
    tokenHash: createHash("sha256").update(token).digest("hex"),
    grants: [],
  };
  /** 模拟 Node 保留同名头原始顺序的视图，不在本地启动额外端口。 */
  const request = (...rawHeaders: string[]) => ({headers: {}, rawHeaders}) as import("node:http").IncomingMessage;
  const repeated = request("Authorization", "Bearer other", "Authorization", "Bearer " + token);
  expect(consumeGatewayAccess(repeated)).toBe("unauthorized");
  expect(consumeGatewayAccess(repeated, client)).toBe("unauthorized");
  expect(consumeGatewayAccess(request("x-api-key", token, "x-deepaa-parent-thread-id", "unbound"), client)).toBe(
    "identity",
  );
  const alias = request("x-api-key", token, "x-session-id", "UUID");
  expect(consumeGatewayAccess(alias, client)).toBeUndefined();
  expect(alias.rawHeaders).toEqual(["x-deepaa-session-id", "UUID"]);
});
