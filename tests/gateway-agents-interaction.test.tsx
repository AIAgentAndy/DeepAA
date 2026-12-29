import {JSDOM} from "jsdom";
import {webcrypto} from "node:crypto";
import {act, useState} from "react";
import type {Root} from "react-dom/client";
import {afterAll, afterEach, beforeEach, expect, test, vi} from "vitest";
import {GatewayAgentsTab} from "../src/components/proxy-management/gateway-agents-tab";
import type {GatewayAgent, GatewayAgentPatch} from "../src/proxy/gateway-agents";
import {applyAgentPatch} from "../src/lib/gateway-agents/grants";
import type {ProxyConfig, ProxyTarget} from "../src/types";
import type {CredentialItem} from "../src/components/proxy-management/proxy-management-types";

// 生产环境的 React 不提供 act，须在导入 React 前切换本文件的隔离测试进程。
vi.hoisted(() => vi.stubEnv("NODE_ENV", "test"));
afterAll(() => vi.unstubAllEnvs());

const target = {
  id: "example.org",
  name: "测试供应商",
  openaiUrl: "https://example.org",
  anthropicUrl: "https://example.org",
  enabled: true,
  supportedModels: ["demo"],
  supportedModelWireApis: {demo: ["messages"]},
  pricing: {modelVendors: {demo: {vendor: "vendor", priceEntryId: "a"}}},
} as ProxyTarget;
const initial = {id: "sample", label: "首个应用", enabled: true, tokenHash: "a".repeat(64), grants: []};
const changes: GatewayAgentPatch[] = [];
let root: Root;
let dom: JSDOM;
let failure = false;
let pending = false;

beforeEach(async () => {
  // 保留项目 Node HOME 沙箱，测试内单独安装 DOM，避免浏览器环境外置 fs 依赖。
  dom = new JSDOM("<body></body>", {url: "http://127.0.0.1/"});
  for (const key of ["window", "document", "HTMLElement", "HTMLInputElement", "Event", "navigator", "Node"] as const) {
    vi.stubGlobal(key, dom.window[key]);
  }
  const {createRoot} = await import("react-dom/client");
  changes.length = 0;
  failure = pending = false;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({appliedRevision: 2, lastSessionAt: "2026-10-22T01:00:00Z"})),
  );
  dom.window.confirm = () => true;
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  dom.window.close();
  vi.unstubAllGlobals();
});

/** 模拟控制面仅负责传输，状态变更复用真实授权领域逻辑，避免在测试里重写业务。 */
function Harness({seed = [], enabled = true}: {seed?: GatewayAgent[]; enabled?: boolean}) {
  const [agents, save] = useState(seed);
  const [keys, setKeys] = useState<CredentialItem[]>([]);
  const config = {revision: 1, targets: [target], gatewayAgents: agents} as ProxyConfig;
  return (
    <GatewayAgentsTab
      config={config}
      credentials={keys}
      target={{...target, enabled}}
      busy={false}
      onApply={async (patch) => {
        if (failure) throw new Error("配置已过期");
        changes.push(patch);
        save(applyAgentPatch(agents, patch, [target], keys));
        return {applied: !pending};
      }}
      onCreateKey={async (data) => {
        if (failure) throw new Error("保存密钥失败");
        setKeys([
          {
            id: "dedicated",
            targetId: target.id,
            label: data.label,
            agentScope: data.agentScope,
            kind: "api_key",
          } as CredentialItem,
        ]);
        return "dedicated";
      }}
    />
  );
}

/** 按可见操作名称驱动真实 React 按钮。 */
async function click(name: string) {
  const button = Array.from(document.querySelectorAll("button")).find(
    (el) => el.textContent === name || el.getAttribute("aria-label") === name,
  );
  if (!button) throw new Error("找不到按钮 " + name);
  await act(async () => button.click());
}

/** 修改受控输入并触发浏览器原生 input 事件。 */
async function fill(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", {bubbles: true}));
  });
}

/** 等待 WebCrypto 的异步摘要和随后触发的 React 更新完成。 */
async function waitForToken() {
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(document.querySelector<HTMLInputElement>('input[readonly][value^="daa_gw_"]')).toBeTruthy();
  });
}

test("无密钥且未启用的供应商可先建专用密钥，授权前不能转发", async () => {
  await act(async () => root.render(<Harness seed={[initial]} enabled={false} />));
  expect(document.body.textContent).toContain("已有更新配置");
  await click("新建专用密钥");
  await fill('input[type="password"]', "fixture-value");
  failure = true;
  await click("保存到系统凭据库");
  expect(document.body.textContent).toContain("保存密钥失败");
  await click("取消新增");
  expect(document.querySelector('input[type="password"]')).toBeNull();
  expect(changes).toEqual([]);
});

test("从创建到显式全选、更新、暂停、恢复、轮换与撤销，令牌不进入命令", async () => {
  await act(async () => root.render(<Harness />));
  await fill('input[placeholder="research-agent"]', "codex");
  expect(document.body.textContent).toContain("名称已保留");
  await fill('input[placeholder="research-agent"]', "research");
  await fill('input[placeholder="研究助手"]', "分析工具");
  await click("创建 Agent");
  await waitForToken();
  expect(JSON.stringify(changes)).not.toContain("daa_gw_");
  await click("复制本地访问令牌");
  expect(document.body.textContent).toContain("请手动复制");
  await click("我已保存，隐藏令牌");
  await click("新建专用密钥");
  await fill('input[type="password"]', "fixture-value");
  await click("保存到系统凭据库");
  await click("模型与协议");
  await click("全选");
  await click("模型与协议");
  pending = true;
  await click("保存授权");
  expect(document.body.textContent).toContain("等待网关加载");
  expect(document.body.textContent).toContain("Anthropic Base URL");
  expect(changes.at(-1)).toMatchObject({routes: [{modelId: "demo", wireApi: "messages"}]});
  failure = true;
  await click("更新授权");
  expect(document.body.textContent).toContain("配置已过期");
  failure = false;
  await click("更新授权");
  await click("停用 Agent");
  await click("启用 Agent");
  await click("轮换令牌");
  await waitForToken();
  await click("撤销此供应商授权");
  expect(changes.map((item) => item.action)).toEqual([
    "create",
    "grant",
    "grant",
    "setEnabled",
    "setEnabled",
    "rotate",
    "revoke",
  ]);
  await click("新增 Agent");
  await click("取消创建");
  expect(document.querySelector('input[readonly][value^="daa_gw_"]')).toBeNull();
});

test("切换 Agent 只读取对应状态，加载失败后允许重试且不误报空会话", async () => {
  vi.stubGlobal("fetch", async () => new Response(null, {status: 500}));
  await act(async () => root.render(<Harness seed={[initial, {...initial, id: "second"}]} />));
  expect(document.body.textContent).toContain("读取失败");
  expect(document.body.textContent).not.toContain("暂无会话");
  vi.stubGlobal("fetch", async () => Response.json({appliedRevision: 1}));
  await click("刷新状态");
  expect(document.body.textContent).toContain("网关已加载配置");
  const picker = document.querySelector("select")!;
  await act(async () => {
    picker.value = "second";
    picker.dispatchEvent(new Event("change", {bubbles: true}));
  });
  expect(document.querySelector('input[value*="/second/v1/models"]')).toBeTruthy();
});
