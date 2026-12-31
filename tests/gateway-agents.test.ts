import {mkdtemp, writeFile, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach, expect, test, vi} from "vitest";
import {writePricingConfig} from "../src/lib/pricing";
import {KNOWN_AGENT_IDS, type ProxyTarget} from "../src/types";
import type {CaptureRouting, RawCapturedExchange} from "../src/lib/harness/types";
import {ProxyConfigStore} from "../src/proxy-config";
import {normalizeProxyConfigUpdate} from "../src/app/api/proxy-config/route";
import {parseAgentPatch, parseGatewayAgents, isGatewayClientId} from "../src/proxy/gateway-agents";
import {
  createCredentialMetadata,
  CredentialMetadataRepository,
} from "../src/lib/development-launch/credential-metadata";
import {createDevelopmentPlatformAdapter} from "../src/lib/development-launch/platform";
import * as developmentLaunch from "../src/lib/development-launch/service";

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
const target: ProxyTarget = {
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
  // 凭据元数据与服务共用同一平台，避免在 Linux CI 上探测宿主桌面或调用系统命令。
  const platform = createDevelopmentPlatformAdapter("darwin", {
    homeDir: root,
    async run() {
      throw new Error("网关凭据测试禁止执行平台命令");
    },
  });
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
        platform: platform.platform,
      }),
    );
  }
  const secrets = new Map<string, string>();
  const service = new developmentLaunch.DevelopmentLaunchService({
    platform,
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
  expect(key.store).toBe((await credentials.find("classroom"))?.store);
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
  // 旧孤立 grants 迁移后会被收窄，使用有效 V3 模型集合验证实际序列化写前上限。
  persisted.targets = Array.from({length: 10}, (_, i) => ({
    id: "t" + i,
    name: "demo",
    enabled: true,
    openaiUrl: "https://t" + i + ".example.org",
    supportedModels: Array.from({length: 500}, (_, j) => String(j).padEnd(202, "m")),
  }));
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
  const routing: CaptureRouting = {
    agent: "demo",
    routeMode: "model",
    method: "POST",
    localUrl: "http://127.0.0.1:3211/demo/v1/responses",
    localPath: "/demo/v1/responses",
    wireApi: "responses",
    targetId: "t",
    targetName: "历史供应商",
    targetFormatHint: "openai",
    upstreamUrl: "https://example.org/v1/responses",
    upstreamPath: "/v1/responses",
  };
  // 保留完整的历史记录结构，仅省略旧版尚未写入的 gatewayClient 标记。
  const emptyBody = {bodySizeBytes: 0, bodySha256: "0".repeat(64)};
  const raw: RawCapturedExchange = {
    schemaVersion: 2,
    exchangeId: "ex",
    captureSessionId: "demo-capture",
    sequence: 1,
    capturedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:00:00.010Z",
    durationMs: 10,
    routing,
    request: {...emptyBody, headers: {"x-session-id": "s", "x-deepaa-thread-id": "child", "x-deepaa-turn-id": "a"}},
    response: {...emptyBody, headers: {}, status: 200, statusText: "OK", isStreaming: false},
    bodyStorage: {policy: "inline"},
    captureDiagnostics: [],
    security: {containsSensitiveHeaders: false, headerRedactionAppliedInApi: true, rawBodiesStoredLocally: true},
  };
  expect(capturedClient({...routing, origin: "agent_local_import"})).toBeUndefined();
  expect(capturedClient({...routing, localPath: "/invalid"})).toBeUndefined();
  expect(clientIdentity(raw)).toEqual({session: "s", thread: "child", turn: "a"});
  expect(agentTurnMetadata(raw).turnId).toBe("a");
  const child = resolveAgentPath(raw);
  expect(child.agentName).toBe("demo");
  expect(child.parentAgentThreadId).toBe(child.rootAgentThreadId);
  const fallback = {...raw, request: {...raw.request, headers: {"x-session-id": "bad id", "x-codex-session-id": "fake"}}};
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

test("凭据 API 不得先过滤再授予非法混合范围", async ({onTestFinished}) => {
  // 路由在解析参数前先取服务，测试只替换单例入口，保留实际的请求校验和凭据逻辑。
  const {service} = await fixture();
  const getter = vi.spyOn(developmentLaunch, "getDevelopmentLaunchService").mockReturnValue(service);
  onTestFinished(() => getter.mockRestore());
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

test("统一命令把新关联写到公共默认表，旧授权只读兼容，实际代理按唯一默认选钥", async () => {
  const {configPath, store, credentials, root} = await fixture();
  const {RoutingConfigController} = await import("../src/proxy/routing-config");
  const {decideGatewayRoute} = await import("../src/proxy/gateway-router");
  const {buildGatewayModelId} = await import("../src/proxy/gateway-prefix");
  const {bindingDraft} = await import("../src/lib/agent-bindings");
  const {directoryEntry} = await import("../src/lib/agent-directory");
  const command = {
    agentAccessPatch: {
      create,
      bindings: [
        {
          id,
          targetId,
          credentialId: "cli",
          credentialIds: ["cli"],
          routes: grant.routes,
          defaultModel: modelId,
          makeDefault: true,
        },
      ],
    },
    expectedRevision: 1,
  };
  expect(normalizeProxyConfigUpdate(command)).toEqual(command);
  await store.updateConfig(command);
  await store.reload();
  const config = store.getConfig();
  expect(config.agentConnections[id]).toMatchObject({defaultTargetId: targetId, cliSyncEnabled: false});
  expect(config.targets[0].development?.defaultCredentials?.[id]).toBe("cli");
  expect(config.targets[0].supportedModelScopes?.[modelId]).toContain(id);
  expect(config.targets[0].development?.defaultModels?.[id]).toBe(modelId);
  expect((await credentials.find("cli"))?.agentScope).toEqual(["dsh", "custom:testagent"]);
  const disk = JSON.parse(await readFile(configPath, "utf8"));
  expect(disk.gatewayAgents[0].grants).toBeUndefined();
  const routing = new RoutingConfigController({configPath, watchEnabled: false, statusPath: join(root, "status")});
  await routing.init();
  try {
    const url = "/testagent/v1/responses";
    const model = buildGatewayModelId(targetId, modelId);
    expect(decideGatewayRoute(routing.current(), url, model).credentialId).toBe("cli");
    expect(() => decideGatewayRoute(routing.current(), "/testagent/v1/chat/completions", model)).toThrow();
    const draft = bindingDraft(directoryEntry(config, id)!, config.targets[0], config, await credentials.list());
    await store.updateConfig({
      agentAccessPatch: {bindings: [{...draft, credentialIds: ["cli", "classroom"], credentialId: "classroom"}]},
    });
    await routing.reload();
    expect(decideGatewayRoute(routing.current(), url, model).credentialId).toBe("classroom");
    await store.updateConfig({targetPatch: {id: targetId, target: {name: "仍保留"}}});
    expect(store.getConfig().targets[0].development?.defaultCredentials?.[id]).toBe("classroom");
    await store.updateConfig({agentAccessPatch: {bindings: [{...draft, remove: true}]}});
    await routing.reload();
    expect(() => decideGatewayRoute(routing.current(), url, model)).toThrow();
    expect((await credentials.find("cli"))?.agentScope).toEqual(["dsh"]);
  } finally {
    await routing.close();
  }
});

test("批量操作任一身份不合格，配置与密钥均不变化", async () => {
  const {store, credentials, configPath} = await fixture();
  const before = await readFile(configPath, "utf8");
  const row = {
    id,
    targetId,
    credentialId: "cli",
    credentialIds: ["cli"],
    routes: grant.routes,
    defaultModel: modelId,
    makeDefault: false,
  };
  await expect(
    store.updateConfig({agentAccessPatch: {create, bindings: [row, {...row, id: "ghost"}]}}),
  ).rejects.toThrow();
  expect((await credentials.find("cli"))?.agentScope).toEqual(["dsh"]);
  expect(await readFile(configPath, "utf8")).toBe(before);
});

import {RoutingConfigController} from "../src/proxy/routing-config";
import {decideGatewayRoute} from "../src/proxy/gateway-router";
import {buildGatewayModelId} from "../src/proxy/gateway-prefix";
const row = {
  id,
  targetId,
  credentialId: "cli",
  credentialIds: ["cli"],
  routes: grant.routes,
  defaultModel: modelId,
  makeDefault: true,
};
const command = {agentAccessPatch: {create, bindings: [row]}, expectedRevision: 1};
const endpoint = "/testagent/v1/responses";
const model = buildGatewayModelId(targetId, modelId);
test("仅选择共享密钥后删除，未选择的旧专属密钥不应接管", async () => {
  const {store, service, root, configPath} = await fixture();
  const routing = new RoutingConfigController({configPath, watchEnabled: false, statusPath: join(root, "status")});
  await routing.init();
  try {
    await store.updateConfig(command);
    await routing.reload();
    expect(decideGatewayRoute(routing.current(), endpoint, model).credentialId).toBe("cli");
    await service.deleteCredential({credentialId: "cli", targetId});
    await routing.reload();
    expect(() => decideGatewayRoute(routing.current(), endpoint, model)).toThrow();
  } finally {
    await routing.close();
  }
});
test("旧 API 撤销后删除共享范围", async () => {
  const {store, credentials} = await fixture();
  await store.updateConfig(command);
  await store.updateConfig({gatewayAgentPatch: {action: "revoke", id, targetId}});
  await store.reload();
  expect(store.getConfig().gatewayAgents?.[0]?.grants).toEqual([]);
  expect((await credentials.find("cli"))?.agentScope).toEqual(["dsh"]);
});
test("V3 发布失败后混合自定义和预设关联均回滚", async () => {
  const {store, credentials} = await fixture();
  const before = await credentials.list();
  const probe = vi
    .spyOn(store as unknown as {persist(): Promise<void>}, "persist")
    .mockRejectedValueOnce(new Error("PERSIST_FAIL"));
  const failure = await store
    .updateConfig({agentAccessPatch: {create, bindings: [row, {...row, id: "codex"}]}})
    .catch((e) => e);
  expect(probe).toHaveBeenCalled();
  expect(await credentials.list()).toEqual(before);
  expect(failure.message).toBe("PERSIST_FAIL");
});
test("用户通过目标修改移除自定义 scope 时，动态授权也应收窄", async () => {
  const {store} = await fixture();
  await store.updateConfig(command);
  await store.updateConfig({targetPatch: {id: targetId, target: {supportedModelScopes: {[modelId]: ["dsh"]}}}});
  await store.reload();
  expect(store.getConfig().gatewayAgents?.[0]?.grants).toEqual([]);
});
test("两个自定义 Agent 与预设共享一把密钥，撤销一个不波及其它", async () => {
  const {store, credentials, root, configPath} = await fixture();
  const routing = new RoutingConfigController({configPath, watchEnabled: true, statusPath: join(root, "status")});
  await routing.init();
  routing.start();
  try {
    await store.updateConfig(command);
    await store.updateConfig({
      agentAccessPatch: {
        create: {...create, id: "second", tokenHash: "b".repeat(64)},
        bindings: [
          {...row, id: "second"},
          {...row, id: "codex"},
        ],
      },
    });
    await vi.waitFor(() => expect(routing.current().revision).toBe(3), {timeout: 3000});
    for (const path of [endpoint, "/second/v1/responses", "/codex/v1/responses"])
      expect(decideGatewayRoute(routing.current(), path, model).credentialId).toBe("cli");
    await store.updateConfig({agentAccessPatch: {bindings: [{...row, remove: true}]}});
    await vi.waitFor(() => expect(routing.current().revision).toBe(4), {timeout: 3000});
    expect(() => decideGatewayRoute(routing.current(), endpoint, model)).toThrow();
    for (const path of ["/second/v1/responses", "/codex/v1/responses"])
      expect(decideGatewayRoute(routing.current(), path, model).credentialId).toBe("cli");
    expect((await credentials.find("cli"))?.agentScope).toEqual(["dsh", "codex", "custom:second"]);
  } finally {
    await routing.close();
  }
});
test("真实超限导致统一关联发布失败可完整回滚", async () => {
  const {store, credentials, configPath} = await fixture();
  const disk = JSON.parse(await readFile(configPath, "utf8"));
  for (let i = 0; i < 10; i++)
    disk.targets.push({
      id: "t" + i,
      name: "demo",
      enabled: true,
      openaiUrl: "https://t" + i + ".example.org",
      supportedModels: Array.from({length: 500}, (_, j) => String(j).padEnd(202, "m")),
    });
  const oldText = JSON.stringify(disk);
  expect(Buffer.byteLength(oldText)).toBeLessThan(1024 * 1024);
  await writeFile(configPath, oldText);
  const before = await credentials.list();
  const failure = await store
    .updateConfig({agentAccessPatch: {create, bindings: [row, {...row, id: "codex"}]}})
    .catch((e) => e);
  expect(await readFile(configPath, "utf8")).toBe(oldText);
  expect(await credentials.list()).toEqual(before);
  expect(failure.message).toBe("GATEWAY_CONFIG_LIMIT");
});
test("共享密钥未撤销时仅改目标名保留共享默认引用，已失效后改其它身份不能复活", async () => {
  const {store, credentials, configPath, root} = await fixture();
  const routing = new RoutingConfigController({configPath, watchEnabled: true, statusPath: join(root, "status")});
  await routing.init();
  routing.start();
  try {
    await store.updateConfig(command);
    await store.updateConfig({targetPatch: {id: targetId, target: {name: "新名字"}}});
    await routing.reload();
    expect(decideGatewayRoute(routing.current(), endpoint, model).credentialId).toBe("cli");
    await credentials.remove("cli");
    await store.updateConfig({gatewayAgentPatch: {...create, id: "second", tokenHash: "b".repeat(64)}});
    await routing.reload();
    expect(() => decideGatewayRoute(routing.current(), endpoint, model)).toThrow();
  } finally {
    await routing.close();
  }
});
test("旧配置物化后连续改名默认模型、密钥不丢，撤销后不复活", async () => {
  const {store, configPath, root} = await fixture();
  const disk = JSON.parse(await readFile(configPath, "utf8"));
  disk.gatewayAgents = [
    {
      id,
      label: create.label,
      enabled: true,
      tokenHash: create.tokenHash,
      grants: [{targetId, credentialId: "classroom", routes: grant.routes}],
    },
  ];
  await writeFile(configPath, JSON.stringify(disk));
  await store.reload();
  const routing = new RoutingConfigController({configPath, watchEnabled: true, statusPath: join(root, "status")});
  await routing.init();
  routing.start();
  try {
    expect(decideGatewayRoute(routing.current(), endpoint, model).credentialId).toBe("classroom");
    await store.updateConfig({targetPatch: {id: targetId, target: {name: "新名字"}}});
    await store.reload();
    await vi.waitFor(() => expect(routing.current().revision).toBe(2), {timeout: 3000});
    expect(decideGatewayRoute(routing.current(), endpoint, model).credentialId).toBe("classroom");
    expect(JSON.parse(await readFile(configPath, "utf8")).gatewayAgents[0].grants).toBeUndefined();
    await store.updateConfig({gatewayAgentPatch: {action: "revoke", id, targetId}});
    await store.updateConfig({targetPatch: {id: targetId, target: {name: "第二次改名"}}});
    await vi.waitFor(() => expect(routing.current().revision).toBe(4), {timeout: 3000});
    expect(() => decideGatewayRoute(routing.current(), endpoint, model)).toThrow();
  } finally {
    await routing.close();
  }
});
test("现有共享凭据允许显式多选并在默认失效后只提升仍勾选项", async () => {
  const {store, credentials, service} = await fixture();
  await credentials.upsert(
    createCredentialMetadata({
      id: "cli2",
      targetId,
      agentScope: [],
      label: "cli2",
      secret: "fixture-key-only",
      platform: "darwin",
      now: "2025-01-01T00:00:00Z",
    }),
  );
  await store.updateConfig({agentAccessPatch: {create, bindings: [{...row, credentialIds: ["cli", "cli2"]}]}});
  await service.deleteCredential({credentialId: "cli", targetId});
  await store.reload();
  expect(store.getConfig().targets[0].development?.defaultCredentials?.[id]).toBe("cli2");
});
test("旧 grant 对声明范围外协议应拒绝并保留原授权", async () => {
  const {store} = await fixture();
  await store.updateConfig({agentAccessPatch: {create: {...create, protocols: ["responses"]}, bindings: [row]}});
  const found = await store
    .updateConfig({
      gatewayAgentPatch: {...grant, credentialId: "cli", routes: [{modelId, wireApi: "chat_completions"}]},
    })
    .catch((e) => e);
  expect(found).toBeInstanceOf(Error);
  expect(store.getConfig().gatewayAgents?.[0].grants[0].routes).toEqual(grant.routes);
});
test("统一命令对声明范围外协议应拒绝并保留原授权", async () => {
  const {store} = await fixture();
  await store.updateConfig({agentAccessPatch: {create: {...create, protocols: ["responses"]}, bindings: [row]}});
  await expect(
    store.updateConfig({agentAccessPatch: {bindings: [{...row, routes: [{modelId, wireApi: "chat_completions"}]}]}}),
  ).rejects.toThrow();
  expect(store.getConfig().gatewayAgents?.[0].grants[0].routes).toEqual(grant.routes);
});

const first = {
  id,
  targetId,
  credentialId: "cli",
  credentialIds: ["cli"],
  routes: grant.routes,
  defaultModel: modelId,
  makeDefault: true,
};
const second = {
  ...first,
  credentialId: "back",
  credentialIds: ["back"],
  targetId: "other-provider",
  makeDefault: false,
};
const gatewayModel = buildGatewayModelId(second.targetId, modelId);
/** 使用独立的真实 V3 文件和两个 mock 目标验证撤权时回退链可删除。 */
async function createFallbackOnly() {
  const {store, credentials} = await fixture();
  await store.updateConfig({
    targetPatch: {
      target: {...target, id: second.targetId, openaiUrl: "https://invalid.example.org", supportedModelScopes: {}},
    },
  });
  await credentials.upsert(
    createCredentialMetadata({
      id: "back",
      targetId: second.targetId,
      agentScope: [],
      label: "backup",
      secret: "fake-backup",
      platform: "darwin",
    }),
  );
  await store.updateConfig({agentAccessPatch: {create, bindings: [first, second]}});
  const active = await store.updateConfig({
    targetPatch: {id: targetId, target: {supportedModelFallbacks: {[modelId]: [gatewayModel]}}},
  });
  expect(active.targets[0].supportedModelFallbacks?.[modelId]).toEqual([gatewayModel]);
  return store;
}
test("真实配置更新，移除备份的自定义授权及最后一条备份链", async () => {
  const store = await createFallbackOnly();
  const next = await store.updateConfig({agentAccessPatch: {bindings: [{...second, remove: true}]}});
  expect(next.targets[0].supportedModelFallbacks).toBeUndefined();
  expect(next.gatewayAgents![0].grants.map((grant) => grant.targetId)).toEqual([targetId]);
});
test("真实配置更新，移除主目标的自定义授权及最后一条备份链", async () => {
  const store = await createFallbackOnly();
  const next = await store.updateConfig({
    agentAccessPatch: {
      bindings: [
        {...first, remove: true},
        {...second, makeDefault: true},
      ],
    },
  });
  expect(next.targets[0].supportedModelFallbacks).toBeUndefined();
  expect(next.gatewayAgents![0].grants.map((grant) => grant.targetId)).toEqual([second.targetId]);
});
test("保留主备关系，更改备份协议不应被阻塞", async () => {
  const store = await createFallbackOnly();
  const next = await store.updateConfig({
    agentAccessPatch: {bindings: [{...second, routes: [{modelId, wireApi: "chat_completions"}]}]},
  });
  expect(next.targets[0].supportedModelFallbacks).toBeUndefined();
});

import {resourceChanges} from "../src/lib/agent-resource-scope";
import {bindingDraft} from "../src/lib/agent-bindings";
import {directoryEntry} from "../src/lib/agent-directory";
test("显式选择单把普通密钥后重新打开草稿，不应额外选中旧专属密钥", async () => {
  const {store, credentials} = await fixture();
  const config = await store.updateConfig({agentAccessPatch: {create, bindings: [first]}});
  const draft = bindingDraft(directoryEntry(config, id)!, config.targets[0], config, await credentials.list());
  expect(draft.credentialIds).toEqual(["cli"]);
});
test("权限仅授权普通密钥时，在资源页取消普通密钥不应让旧专属密钥自动接管", async () => {
  const {store, credentials} = await fixture();
  const config = await store.updateConfig({agentAccessPatch: {create, bindings: [first]}});
  const bindings = resourceChanges(config, config.targets[0], await credentials.list(), {key: "cli"}, [id], []);
  const next = await store.updateConfig({agentAccessPatch: {bindings}});
  expect(next.gatewayAgents![0].grants).toEqual([]);
});

import {resolveFailoverPlan, ModelFailoverRegistry} from "../src/proxy/model-failover";
const gatewayPrimary = buildGatewayModelId(targetId, modelId);
test("真实动态快照，故障转移按当前身份和协议过滤，CLI 不继承动态关系", async () => {
  const store = await createFallbackOnly();
  const route = new RoutingConfigController({configPath: store.getConfigPath(), watchEnabled: false});
  await route.init();
  try {
    const snapshot = route.current();
    const pathname = "/testagent/v1/responses";
    const primary = decideGatewayRoute(snapshot, pathname, gatewayPrimary);
    expect(primary.credentialId).toBe("cli");
    expect(decideGatewayRoute(snapshot, pathname, gatewayModel).credentialId).toBe("back");
    expect(() => decideGatewayRoute(snapshot, "/codex/v1/responses", gatewayPrimary)).toThrow();
    expect(() => decideGatewayRoute(snapshot, "/codex/v1/responses", gatewayModel)).toThrow();
    const plan = resolveFailoverPlan({
      registry: new ModelFailoverRegistry(),
      decision: primary,
      snapshot,
      pathname,
      now: Date.now(),
      compactionEvidence: false,
    });
    expect(plan?.attempts.map((a) => a.decision.credentialId)).toEqual(["cli", "cli", "back"]);
    await store.updateConfig({
      agentAccessPatch: {
        create: {...create, id: "separate", tokenHash: "3".repeat(64)},
        bindings: [
          {...first, id: "separate"},
          {...second, id: "separate", routes: [{modelId, wireApi: "chat_completions"}]},
        ],
      },
    });
    await route.reload();
    const other = route.current();
    const subpath = "/separate/v1/responses";
    const original = decideGatewayRoute(other, subpath, gatewayPrimary);
    const rejected = resolveFailoverPlan({
      registry: new ModelFailoverRegistry(),
      decision: original,
      snapshot: other,
      pathname: subpath,
      now: Date.now(),
      compactionEvidence: false,
    });
    expect(rejected).toBeUndefined();
    expect(() => decideGatewayRoute(other, subpath, gatewayModel)).toThrow();
    expect(decideGatewayRoute(other, "/separate/v1/chat/completions", gatewayModel).credentialId).toBe("back");
  } finally {
    await route.close();
  }
});
