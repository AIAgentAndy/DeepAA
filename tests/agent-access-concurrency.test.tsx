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

import {ProxyManagementPage} from "../src/components/proxy-management-page";
vi.mock("@/components/proxy-management/proxy-overview-tab", () => ({ProxyOverviewTab: () => null}));
vi.mock("@/components/proxy-management/proxy-target-sidebar", () => ({ProxyTargetSidebar: () => null}));
vi.mock("@/components/proxy-management/agent-entry-badges", () => ({AgentEntryBadges: () => null}));
/** 模拟供应商页面真实状态和异步重拉，外部响应全部在测试内构造。 */
async function page({
  conflict = false,
  refresh = false,
  oldSingle = false,
  concurrent = false,
  delayedConfirm = false,
} = {}) {
  const {config, target, entry, keys} = data();
  for (const t of config.targets) t.createdAt = "2026-11-01T00:00:00.00" + (t.id === "a" ? "0" : "1") + "Z";
  delete config.agentConnections.codex;
  const initial = structuredClone(config),
    old = structuredClone(keys);
  let writes = 0,
    batches = 0,
    reads = 0,
    lateResolve,
    afterResolve,
    unlock;
  const lock = new Promise((resolve) => {
    unlock = resolve;
  });
  const late = new Promise((resolve) => {
    lateResolve = resolve;
  });
  const reload = new Promise((resolve) => {
    afterResolve = resolve;
  });
  /** 按照实际批量接口的目标维度拆分密钥，模拟异步刷新返回的元数据。 */
  const shape = (keys) => ({
    itemsByTarget: {a: keys.filter((k) => k.targetId === "a"), b: keys.filter((k) => k.targetId === "b")},
  });
  window.requestIdleCallback = (cb) => {
    cb();
    return 1;
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      if (url.startsWith("/api/development-launch/credentials?targetId=")) {
        if (oldSingle) return late;
        return Response.json({items: old.filter((k) => k.targetId === "a")});
      }
      if (url.startsWith("/api/development-launch/credentials?targets=")) {
        batches++;
        if (batches === 1) return oldSingle ? Response.json(shape(old)) : late;
        return reload;
      }
      if (url.startsWith("/api/proxy-config")) {
        if (init?.method === "PUT") {
          writes++;
          const {agentAccessPatch, expectedRevision} = JSON.parse(init.body);
          if (expectedRevision !== config.revision)
            return Response.json({error: "CONFIG_REVISION_CONFLICT"}, {status: 409});
          applyBindings(config, agentAccessPatch, keys);
          config.revision++;
          if (concurrent && writes === 1) await lock;
          if (conflict) return Response.json({error: "CONFIG_REVISION_CONFLICT"}, {status: 409});
          return Response.json({config, applied: true, appliedRevision: config.revision});
        }
        reads++;
        return Response.json(config);
      }
      return Response.json({items: [], models: [], targets: [], total: 0, nonce: "test"});
    }),
  );
  await act(async () => root.render(<ProxyManagementPage initialConfig={initial} />));
  await act(async () => document.querySelector("#proxy-tab-resources").click());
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
  expect(writes).toBe(1);
  expect(reads).toBe(conflict ? 1 : 0);
  expect(keys[1].agentScope).toEqual(["codex"]);
  if (concurrent) {
    let accept;
    if (delayedConfirm)
      confirm.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            accept = resolve;
          }),
      );
    const modelRow = document.querySelector("tbody tr");
    await act(async () => modelRow.querySelector(".agent-scope-trigger")?.click());
    const option = [...document.querySelectorAll(".agent-scope-opt")].find((b) =>
      b.textContent?.trim().startsWith("甲服务"),
    );
    if (option) {
      await act(async () => option.click());
      await act(async () => document.querySelector(".agent-scope-confirm")?.click());
    }
    await act(async () => {
      unlock();
    });
    if (delayedConfirm) {
      await act(async () => {
        afterResolve(Response.json(shape(keys)));
      });
      expect(keys[1].agentScope).toEqual(["codex"]);
      if (accept)
        await act(async () => {
          accept(true);
        });
    }
    return {keys, writes: () => writes};
  }
  expect(batches).toBe(2);
  await act(async () => {
    afterResolve(refresh ? Response.json(shape(keys)) : Response.json({}, {status: 503}));
  });
  await act(async () => {
    lateResolve(Response.json(oldSingle ? {items: old.filter((k) => k.targetId === "a")} : shape(old)));
  });
  return {keys, writes: () => writes};
}
test.each([
  {oldSingle: false, conflict: false},
  {oldSingle: true, conflict: false},
  {oldSingle: true, conflict: true},
  {oldSingle: false, conflict: true},
])("重拉失败不会复活备用密钥 %o", async (mode) => {
  const {keys, writes} = await page(mode);
  await act(async () => document.querySelector("#proxy-tab-agent").click());
  const card = document.querySelector("section[aria-label=甲服务]");
  expect(card).toBeTruthy();
  const controls = card.querySelectorAll("select");
  expect(controls[1].options.length).toEqual(0);
  await act(async () => {
    controls[0].value = "m2";
    controls[0].dispatchEvent(new Event("change", {bubbles: true}));
  });
  expect(writes()).toBe(1);
  expect(card.textContent).toContain("请刷新");
  expect(keys[1].agentScope).toEqual(["codex"]);
});
test("慢速重拉成功保留草稿", async () => {
  await page({refresh: true});
  expect(document.querySelector('input[aria-label="密钥名称"]')?.value).toEqual("待提交");
});
test("慢速重拉成功排除旧备用授权", async () => {
  const {keys, writes} = await page({refresh: true});
  await act(async () => document.querySelector("#proxy-tab-agent").click());
  const controls = document.querySelector("section[aria-label=甲服务]").querySelectorAll("select");
  expect([...controls[1].options].map((o) => o.value)).toEqual(["ka"]);
  await act(async () => {
    controls[0].value = "m2";
    controls[0].dispatchEvent(new Event("change", {bubbles: true}));
  });
  expect(writes()).toBe(2);
  expect(keys[1].agentScope).toEqual(["codex"]);
});

test("保存进行中，同时修改另一模型，不能重新授权备用密钥", async () => {
  const {keys, writes} = await page({concurrent: true});
  expect(keys[1].agentScope).toEqual(["codex"]);
});

test("第二次授权确认框在前一次撤销密钥成功后才点确定，不得复活旧授权", async () => {
  const {keys, writes} = await page({concurrent: true, delayedConfirm: true});
  expect(keys[1].agentScope).toEqual(["codex"]);
});
