import {JSDOM} from "jsdom";
import {act} from "react";
import {test, beforeEach, afterEach, expect, vi} from "vitest";
import {ProxyResourcesTab} from "../src/components/proxy-management/proxy-resources-tab";
import {CustomAgentCard} from "../src/components/proxy-management/custom-agent-card";
import {applyBindings, bindingDraft} from "../src/lib/agent-bindings";
import {directoryEntry} from "../src/lib/agent-directory";
import {resourceChanges} from "../src/lib/agent-resource-scope";
vi.hoisted(() => vi.stubEnv("NODE_ENV", "test"));
const confirm = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/components/confirm-dialog", () => ({confirmDialog: confirm}));
let root, dom;
beforeEach(async () => {
  dom = new JSDOM("<body><div></div></body>", {url: "http://127.0.0.1/"});
  for (const name of [
    "window",
    "document",
    "navigator",
    "Node",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLSelectElement",
    "Event",
    "MouseEvent",
    "localStorage",
  ])
    vi.stubGlobal(name, dom.window[name]);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({items: [], models: [], total: 0})),
  );
  const {createRoot} = await import("react-dom/client");
  root = createRoot(document.body.firstChild);
  confirm.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  dom.window.close();
  vi.unstubAllGlobals();
});
/** 自设两家供应商与多协议模型，明确只开放其一，保留另一身份自己的默认项。 */
function data() {
  const target = {
    id: "a",
    name: "供应甲",
    enabled: true,
    openaiUrl: "https://example.invalid",
    supportedModels: ["m1", "m2"],
    supportedModelWireApis: {m1: ["responses", "chat_completions"], m2: ["responses"]},
    pricing: {modelVendors: {m1: {vendor: "demo", priceEntryId: "m1"}, m2: {vendor: "demo", priceEntryId: "m2"}}},
  };
  const config = {
    version: 3,
    revision: 9,
    agentConnections: {},
    targets: [target, {...structuredClone(target), id: "b", name: "供应乙"}],
    gatewayAgents: [{id: "alpha", label: "甲服务", enabled: true, tokenHash: "a".repeat(64), grants: []}],
  };
  const keys = ["ka", "ka2", "kb"].map((id) => ({
    id,
    kind: "api_key",
    targetId: id === "kb" ? "b" : "a",
    label: "密钥 " + id,
    fingerprintSuffix: "1234",
    agentScope: ["codex"],
  }));
  const entry = directoryEntry(config, "alpha");
  const a = {
    ...bindingDraft(entry, target, config, keys),
    routes: [
      {modelId: "m1", wireApi: "responses"},
      {modelId: "m2", wireApi: "responses"},
    ],
    credentialIds: ["ka", "ka2"],
  };
  const b = bindingDraft(entry, config.targets[1], config, keys);
  const c = bindingDraft(directoryEntry(config, "codex"), target, config, keys);
  applyBindings(config, {bindings: [a, b, c]}, keys);
  return {config, target, entry, keys};
}
/** 显式等待受控下拉应用服务端结果。 */
async function select(i, value) {
  const el = document.querySelectorAll("select")[i];
  await act(async () => {
    el.value = value;
    el.dispatchEvent(new Event("change", {bubbles: true}));
  });
}
test("卡片切换两组默认，保留其它供应商、现有协议和共享密钥", async () => {
  const {config, target, entry, keys} = data();
  const initial = structuredClone(config.targets[1]);
  /** 用保存后的目标重新渲染接入卡，校验默认值与另一供应商相互独立。 */
  const render = () =>
    root.render(
      <CustomAgentCard
        config={config}
        target={target}
        entry={entry}
        credentials={keys}
        busy={false}
        onSave={async (patch) => {
          applyBindings(config, patch, keys);
          render();
          return {applied: true, config};
        }}
        onManage={() => {}}
      />,
    );
  await act(async () => render());
  expect(document.body.textContent).not.toContain("CLI");
  expect(document.body.textContent).not.toContain("kb");
  expect([...document.querySelectorAll("button")].find((b) => b.textContent === "解除绑定").disabled).toBeTruthy();
  await select(0, "m2");
  await select(1, "ka2");
  expect(target.development).toMatchObject({
    defaultModels: {alpha: "m2", codex: "m1"},
    defaultCredentials: {alpha: "ka2", codex: "ka"},
  });
  expect(config.targets[1]).toEqual(initial);
  expect(config.gatewayAgents[0].grants.find((g) => g.targetId === "a")).toEqual({
    targetId: "a",
    credentialId: "ka2",
    routes: [
      {modelId: "m1", wireApi: "responses"},
      {modelId: "m2", wireApi: "responses"},
    ],
  });
  expect(keys[0].agentScope).toEqual(["codex", "custom:alpha"]);
});
/** 仅验证当前受测卡片及资源表，不请求任何外部服务。 */
test("编辑密钥草稿时仅保存适用不会清空待提交名称", async () => {
  const {config, target, entry, keys} = data();
  /** 从真实绑定操作更新资源页，检查模型与密钥适用的双向同步。 */
  const render = () =>
    root.render(
      <ProxyResourcesTab
        config={config}
        target={target}
        credentials={keys}
        pricingModels={[]}
        connectedAgents={["codex"]}
        busy={false}
        onAccess={async (patch) => {
          applyBindings(config, patch, keys);
          render();
          return {applied: true, config};
        }}
      />,
    );
  await act(async () => render());
  const row = document.querySelectorAll("article")[1];
  await act(async () => [...row.querySelectorAll("button")].find((b) => b.textContent === "编辑").click());
  const input = document.querySelector('input[aria-label="密钥名称"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "待提交");
    input.dispatchEvent(new Event("input", {bubbles: true}));
  });
  expect(input.value).toBe("待提交");
  await act(async () => row.querySelector(".agent-scope-trigger").click());

  await act(async () =>
    [...document.querySelectorAll(".agent-scope-opt")].find((b) => b.textContent?.trim().startsWith("甲服务")).click(),
  );
  await act(async () => document.querySelector(".agent-scope-confirm").click());
  expect(keys[1].agentScope).toEqual(["codex"]);
  expect(document.querySelector('input[aria-label="密钥名称"]')?.value).toEqual("待提交");
});

test("凭据尚未加载时取消一个模型，不能误撤销整个供应商", () => {
  const {config, target} = data();
  let output;
  try {
    output = resourceChanges(config, target, [], {model: "m1"}, ["codex", "alpha"], ["codex"]);
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return;
  }
  expect(output[0].remove).not.toEqual(true);
});
test("凭据重载失败后，单改模型不可改密钥或授权未选密钥", async () => {
  const {config, target, entry, keys} = data();
  const stale = [
    {...keys[0], id: "wrong", label: "未选择", agentScope: ["codex"]},
    ...keys.map((key) => ({...key, agentScope: ["codex"]})),
  ];
  const save = vi.fn(async (patch) => {
    applyBindings(config, patch, [stale[0], ...keys]);
    return {config, applied: true};
  });
  await act(async () =>
    root.render(
      <CustomAgentCard
        config={config}
        target={target}
        entry={entry}
        credentials={stale}
        busy={false}
        onSave={save}
        onManage={() => {}}
      />,
    ),
  );
  await select(0, "m2");
  expect(target.development.defaultCredentials.alpha).toBe("ka");
  expect(stale[0].agentScope).toEqual(["codex"]);
});
test("模型适用取消后默认迁移，仅影响指定自定义身份", async () => {
  const {config, target, keys} = data();
  /** 模拟最后一条授权被撤掉后资源页重新读取配置的状态。 */
  const render = () =>
    root.render(
      <ProxyResourcesTab
        config={config}
        target={target}
        credentials={keys}
        pricingModels={[]}
        connectedAgents={["codex"]}
        busy={false}
        onAccess={async (patch) => {
          applyBindings(config, patch, keys);
          render();
          return {applied: true, config};
        }}
      />,
    );
  await act(async () => render());
  const row = document.querySelector("tbody tr");
  await act(async () => row.querySelector(".agent-scope-trigger").click());
  await act(async () =>
    [...document.querySelectorAll(".agent-scope-opt")].find((b) => b.textContent?.trim().startsWith("甲服务")).click(),
  );
  await act(async () => document.querySelector(".agent-scope-confirm").click());
  expect(target.development.defaultModels).toEqual({alpha: "m2", codex: "m1"});
  expect(document.querySelectorAll("tbody tr")[1].textContent).toContain("甲服务 默认");
  expect(target.supportedModelScopes.m1).toEqual(["codex"]);
  expect(confirm.mock.calls[0][0].message).toContain("默认模型 m2");
});
