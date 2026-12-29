import {mkdtemp, writeFile, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach, expect, test} from "vitest";
import {writePricingConfig} from "../src/lib/pricing";
import {KNOWN_AGENT_IDS} from "../src/types";
import {ProxyConfigStore} from "../src/proxy-config";
import {normalizeProxyConfigUpdate} from "../src/app/api/proxy-config/route";
import {parseAgentPatch, parseGatewayAgents, isGatewayClientId} from "../src/proxy/gateway-agents";
import {
  createCredentialMetadata,
  CredentialMetadataRepository,
} from "../src/lib/development-launch/credential-metadata";
import {DevelopmentLaunchService} from "../src/lib/development-launch/service";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, {recursive: true, force: true});
});
const id = "testagent";
const create = {action: "create", id, label: "课堂客户端", tokenHash: "a".repeat(64)} as const;
const modelId = "deepseek-flash";
const targetId = "deepseek.com";
const grant = {
  action: "grant" as const,
  id,
  targetId,
  credentialId: "classroom",
  routes: [{modelId, wireApi: "responses" as const}],
};
const target = {
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  id: targetId,
  name: "隔离供应商",
  openaiUrl: "https://example.org",
  enabled: true,
  supportedModels: [modelId],
  supportedModelScopes: {[modelId]: ["dsh"]},
  supportedModelWireApis: {[modelId]: ["responses", "chat_completions"]},
  pricing: {modelVendors: {[modelId]: {vendor: "sample", priceEntryId: "price"}}},
};

/** 只在独立目录构造 V3 文件与凭据元数据，凭据服务不访问本机系统钥匙串。 */
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "deepaa-custom-"));
  roots.push(root);
  const configPath = join(root, "config.json");
  const developmentCredentialsPath = join(root, "keys.json");
  await writeFile(configPath, JSON.stringify({version: 3, revision: 1, targets: [target], agentConnections: {}}));
  await writePricingConfig(root, {
    version: 2,
    currency: "USD",
    unit: "per_million_tokens",
    models: [
      {
        id: "price",
        vendor: "sample",
        runtimeModelId: modelId,
        patterns: [modelId],
        pricing: {input: 1, output: 2},
        confidence: "official",
      },
    ],
  });
  const store = new ProxyConfigStore({configPath, developmentCredentialsPath});
  await store.init();
  const credentials = new CredentialMetadataRepository(developmentCredentialsPath);
  for (const [key, scope] of [
    ["classroom", "gateway:testagent"],
    ["other", "gateway:other"],
    ["cli", "dsh"],
  ]) {
    await credentials.upsert(
      createCredentialMetadata({
        id: key,
        targetId,
        agentScope: [scope],
        label: key,
        secret: "fixture-key-only",
        platform: "darwin",
      }),
    );
  }
  const secrets = new Map<string, string>();
  const service = new DevelopmentLaunchService({
    configProvider: store,
    credentials,
    credentialStore: {
      /** 夹具只保存随机生成的引用，不访问系统凭据库。 */
      async put(key, _label, value) {
        secrets.set(key, value);
      },
      /** 从测试专用内存表读取，不允许按其它 Agent 回退。 */
      async get(key) {
        return secrets.get(key) ?? "";
      },
      /** 仅删除本次测试构造的引用。 */
      async delete(key) {
        secrets.delete(key);
      },
      /** 在内存实现中存储始终可用。 */
      async isAvailable() {
        return true;
      },
    },
  });
  return {root, store, credentials, service, configPath, developmentCredentialsPath};
}

test("V3 热更新保留 CLI 与网关授权，停用、轮换、撤销及删除相互独立", async () => {
  const {store, service, credentials, configPath} = await fixture();
  expect(store.getConfig().gatewayAgents).toBeUndefined();
  const cli = store.getConfig().targets[0];
  const saved = await store.updateConfig({gatewayAgentPatch: create, expectedRevision: 1});
  expect(saved.targets[0]).toEqual(cli);
  await expect(store.updateConfig({gatewayAgentPatch: create, expectedRevision: 1})).rejects.toThrow(
    "CONFIG_REVISION_CONFLICT",
  );
  await expect(store.updateConfig({gatewayAgentPatch: create})).rejects.toThrow("GATEWAY_ID_TAKEN");
  await expect(store.updateConfig({gatewayAgentPatch: {...grant, id: "none"}})).rejects.toThrow("GATEWAY_NOT_FOUND");
  for (const credentialId of ["other", "cli", "missing"]) {
    await expect(store.updateConfig({gatewayAgentPatch: {...grant, credentialId}})).rejects.toThrow(
      "GATEWAY_KEY_REQUIRED",
    );
  }
  await store.updateConfig({gatewayAgentPatch: grant});
  await store.updateConfig({gatewayAgentPatch: grant});
  await store.updateConfig({gatewayAgentPatch: {action: "setEnabled", id, enabled: false}});
  await store.updateConfig({gatewayAgentPatch: {action: "rotate", id, tokenHash: "b".repeat(64)}});
  await store.reload();
  expect(store.getConfig().gatewayAgents).toEqual([
    {
      id,
      label: create.label,
      enabled: false,
      tokenHash: "b".repeat(64),
      grants: [{targetId, credentialId: "classroom", routes: grant.routes}],
    },
  ]);
  await store.updateConfig({gatewayAgentPatch: {action: "setEnabled", id, enabled: true}});
  const input = {targetId, credentialId: "classroom"};
  await expect(service.updateCredential({...input, agentScope: ["dsh"]})).rejects.toThrow("GATEWAY_KEY_IMMUTABLE");
  await expect(service.deleteCredential(input)).rejects.toThrow("GATEWAY_KEY_IN_USE");
  await store.updateConfig({gatewayAgentPatch: {action: "revoke", id, targetId}});
  expect((await credentials.find("classroom"))?.agentScope).toEqual(["gateway:testagent"]);
  await service.deleteCredential(input);
  expect(await credentials.find("classroom")).toBeUndefined();
  expect(store.getConfig().agentConnections).toEqual({});
  expect(await readFile(configPath, "utf8")).not.toContain("fixture-key");
});

test("目标修改只可收窄授权且不能借用网关专用凭据", async () => {
  const {store} = await fixture();
  await store.updateConfig({gatewayAgentPatch: create});
  await expect(
    store.updateConfig({gatewayAgentPatch: {...grant, routes: [{modelId, wireApi: "messages"}]}}),
  ).rejects.toThrow("GATEWAY_ROUTE_UNAVAILABLE");
  await store.updateConfig({gatewayAgentPatch: grant});
  await expect(
    store.updateConfig({targetPatch: {id: targetId, target: {development: {defaultCredentials: {dsh: "classroom"}}}}}),
  ).rejects.toThrow("GATEWAY_KEY_IMMUTABLE");
  await store.updateConfig({targetPatch: {id: targetId, target: {name: "改名"}}});
  expect(store.getConfig().gatewayAgents?.[0].grants).toHaveLength(1);
  await store.updateConfig({
    targetPatch: {id: targetId, target: {supportedModelWireApis: {[modelId]: ["chat_completions"]}}},
  });
  expect(store.getConfig().gatewayAgents?.[0].grants).toEqual([]);
  await store.updateConfig({gatewayAgentPatch: {...grant, routes: [{modelId, wireApi: "chat_completions"}]}});
  await store.updateConfig({targetPatch: {id: targetId, target: {openaiUrl: "https://new.example.org"}}});
  expect(store.getConfig().gatewayAgents?.[0].grants).toEqual([]);
});

test("注册契约拒绝混合操作、伪造字段、非法身份及无界列表", () => {
  for (const bad of [
    ...KNOWN_AGENT_IDS,
    "claude-code",
    "unknown",
    "curl",
    "generic",
    "openai-sdk",
    "constructor",
    "ABC",
    "..",
    "a".repeat(33),
  ])
    expect(isGatewayClientId(bad)).toBe(false);
  for (const op of [
    null,
    [],
    {...create, token: "secret"},
    {...create, tokenHash: "secret"},
    {...create, label: " "},
    {...grant, routes: []},
    {...grant, routes: [...grant.routes, ...grant.routes]},
    {...grant, routes: Array(129).fill(grant.routes[0])},
    {...grant, credentialId: "../"},
    {...grant, routes: [{modelId, wireApi: "misc"}]},
    {action: "setEnabled", id, enabled: "false"},
    {action: "abc", id},
  ]) {
    expect(() => parseAgentPatch(op)).toThrow();
  }
  for (const op of [
    create,
    grant,
    {action: "revoke", id, targetId},
    {action: "rotate", id, tokenHash: create.tokenHash},
    {action: "setEnabled", id, enabled: true},
  ]) {
    const body = {gatewayAgentPatch: op, expectedRevision: 1};
    expect(normalizeProxyConfigUpdate(body)).toEqual(body);
    expect(() => normalizeProxyConfigUpdate({...body, targetDelete: {id: targetId}})).toThrow();
  }
  const entry = {id, enabled: true, label: "test", tokenHash: create.tokenHash, grants: []};
  for (const invalid of [null, [entry, entry], Array(65).fill(entry), [{...entry, grants: Array(17).fill(grant)}]])
    expect(() => parseGatewayAgents(invalid)).toThrow();
});

test("创建专用凭据不写 CLI，同 ID 目标仍存在时拒绝延迟清理，重新启用须核验价格", async () => {
  const {store, service, credentials, root} = await fixture();
  const input = {targetId, agentScope: ["gateway:testagent"], label: "专用密钥", secret: "fixture-secret-only"};
  await expect(service.createCredential(input)).rejects.toThrow("GATEWAY_NOT_FOUND");
  const before = await store.updateConfig({gatewayAgentPatch: create});
  const key = await service.createCredential(input);
  expect(key.agentScope).toEqual(input.agentScope);
  expect(store.getConfig()).toEqual(before);
  await store.updateConfig({gatewayAgentPatch: {...grant, credentialId: key.id}});
  expect((await service.purgeTargetCredentials(targetId)).removed).toBe(0);
  expect(await credentials.find(key.id)).toBeDefined();
  await store.updateConfig({gatewayAgentPatch: {action: "setEnabled", id, enabled: false}});
  await writePricingConfig(root, {version: 2, currency: "USD", unit: "per_million_tokens", models: []});
  await expect(store.updateConfig({gatewayAgentPatch: {action: "setEnabled", id, enabled: true}})).rejects.toThrow(
    "MODEL_PRICE_ENTRY_NOT_FOUND",
  );
  await store.updateConfig({targetPatch: {id: targetId, target: {enabled: false}}});
  await store.updateConfig({targetDelete: {id: targetId}});
  expect((await service.purgeTargetCredentials(targetId)).removed).toBe(4);
});

test("拒绝错目标、重复 ID 和含非字符串的伪独占密钥", async () => {
  const {store, developmentCredentialsPath} = await fixture();
  await store.updateConfig({gatewayAgentPatch: create});
  const key = JSON.parse(await readFile(developmentCredentialsPath, "utf8")).credentials.find(
    (item: {id: string}) => item.id === "classroom",
  );
  for (const credentials of [
    [key, key],
    [{...key, targetId: "other"}],
    [{...key, agentScope: ["gateway:testagent", null]}],
  ]) {
    await writeFile(developmentCredentialsPath, JSON.stringify({version: 1, credentials}));
    await expect(store.updateConfig({gatewayAgentPatch: grant})).rejects.toThrow();
  }
});

test("容量按独立合法元素核验，超过 1 MiB 时不覆盖旧配置", async () => {
  const routes = Array.from({length: 129}, (_, i) => ({modelId: "m" + i, wireApi: "responses"}));
  expect(() => parseAgentPatch({...grant, routes})).toThrow();
  const grants = Array.from({length: 17}, (_, i) => ({
    credentialId: "key",
    targetId: "t" + i,
    routes: routes.slice(0, 128),
  }));
  const agents = Array.from({length: 65}, (_, i) => ({
    id: "a" + i,
    enabled: true,
    tokenHash: i.toString(16).padStart(64, "0"),
    label: "名字",
    grants: [],
  }));
  expect(() => parseGatewayAgents(agents)).toThrow();
  expect(() => parseGatewayAgents([{...agents[0], grants}])).toThrow();
  expect(parseGatewayAgents(agents.slice(0, 64))).toHaveLength(64);
  const {store, configPath} = await fixture();
  const persisted = JSON.parse(await readFile(configPath, "utf8"));
  persisted.gatewayAgents = agents.slice(0, 8).map((agent) => ({...agent, grants: grants.slice(0, 16)}));
  const source = JSON.stringify(persisted);
  expect(Buffer.byteLength(source)).toBeLessThan(1024 * 1024);
  await writeFile(configPath, source);
  await expect(store.updateConfig({gatewayAgentPatch: create})).rejects.toThrow("GATEWAY_CONFIG_LIMIT");
  expect(await readFile(configPath, "utf8")).toBe(source);
});

test("未标注品牌的历史网关记录按客户端 ID 还原，不采纳第三方伪造的原生头", async () => {
  const {clientIdentity, capturedClient} = await import("../src/lib/harness/gateway-client");
  const {resolveAgentPath} = await import("../src/lib/ingestion/thread-identity");
  const {agentTurnMetadata} = await import("../src/lib/harness/agent");
  const routing = {
    agent: "demo",
    routeMode: "model",
    localPath: "/demo/v1/responses",
    wireApi: "responses",
    targetId: "t",
    upstreamPath: "/v1/responses",
  };
  const raw = {
    routing,
    request: {headers: {"x-session-id": "s", "x-deepaa-thread-id": "child", "x-deepaa-turn-id": "a"}},
    response: {headers: {}},
    exchangeId: "ex",
  };
  expect(capturedClient({...routing, origin: "agent_local_import"})).toBeUndefined();
  expect(capturedClient({...routing, localPath: "/invalid"})).toBeUndefined();
  expect(clientIdentity(raw)).toEqual({session: "s", thread: "child", turn: "a"});
  expect(agentTurnMetadata(raw).turnId).toBe("a");
  const child = resolveAgentPath(raw);
  expect(child.agentName).toBe("demo");
  expect(child.parentAgentThreadId).toBe(child.rootAgentThreadId);
  const fallback = {...raw, request: {headers: {"x-session-id": "bad id", "x-codex-session-id": "fake"}}};
  expect(resolveAgentPath(fallback).confidence).toBe("low");
  expect(agentTurnMetadata(fallback)).toEqual({});
  expect(resolveAgentPath(fallback).agentSessionId).not.toBe(
    resolveAgentPath({...fallback, exchangeId: "other"}).agentSessionId,
  );
});

test("带空白的专用引用不能被普通目标补丁规范化成 CLI 密钥，失败不落盘", async () => {
  const {store, configPath} = await fixture();
  const source = await readFile(configPath, "utf8");
  await expect(
    store.updateConfig({
      targetPatch: {id: targetId, target: {development: {defaultCredentials: {codex: "  classroom "}}}},
    }),
  ).rejects.toThrow("GATEWAY_KEY_IMMUTABLE");
  expect(await readFile(configPath, "utf8")).toBe(source);
  expect(store.getConfig().revision).toBe(1);
});

test("凭据 API 不得先过滤再授予非法混合范围", async () => {
  const {POST, PUT} = await import("../src/app/api/development-launch/credentials/route");
  const {getLaunchNonceStore} = await import("../src/lib/development-launch/security");
  const origin = "http://127.0.0.1:54326";
  for (const handler of [POST, PUT]) {
    const response = await handler(
      new Request(origin + "/api/development-launch/credentials", {
        method: handler === POST ? "POST" : "PUT",
        headers: {"content-type": "application/json", "sec-fetch-site": "same-origin", host: "127.0.0.1:54326", origin},
        body: JSON.stringify({
          nonce: getLaunchNonceStore().issue(),
          targetId: "absent-test-only",
          credentialId: "fixture",
          label: "invalid",
          secret: "test-only",
          agentScope: ["gateway:testagent", null],
        }),
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({error: "GATEWAY_INVALID"});
  }
});
