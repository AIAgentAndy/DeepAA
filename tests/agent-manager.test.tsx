import {JSDOM} from "jsdom";
import {webcrypto} from "node:crypto";
import {act, useState} from "react";
import type {Root} from "react-dom/client";
import {afterAll, afterEach, beforeEach, expect, test, vi} from "vitest";
import {AgentAccessWizard} from "../src/components/proxy-management/agent-access-wizard";
import {applyBindings, type AccessPatch} from "../src/lib/agent-bindings";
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
const changes: AccessPatch[] = [];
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
import {AgentManager} from "../src/components/proxy-management/agent-manager";
import {AgentEntryBadges} from "../src/components/proxy-management/agent-entry-badges";
import {AppDialogs} from "../src/components/confirm-dialog";
import {createHash} from "node:crypto";
const keys = [
  {id: "k", label: "主密钥", agentScope: ["custom:sample"], kind: "api_key", targetId: target.id},
] as CredentialItem[];
/** 构造独立接入态，保留真实领域逻辑。 */
function baseConfig() {
  const cfg = {
    localProxyBaseUrl: "http://127.0.0.1:48612",
    revision: 1,
    targets: [structuredClone(target)],
    gatewayAgents: [structuredClone(initial)],
    agentConnections: {},
  } as ProxyConfig;
  applyBindings(
    cfg,
    {
      bindings: [
        {
          id: "sample",
          targetId: target.id,
          routes: [{modelId: "demo", wireApi: "messages"}],
          credentialId: "k",
          credentialIds: ["k"],
          defaultModel: "demo",
          makeDefault: true,
        },
      ],
    },
    keys,
  );
  return cfg;
}
/** 管理页包装器用真实 patch 执行轮换、备注修改及启停。 */
function Manager({track, conflict = false}: {track: GatewayAgentPatch[]; conflict?: boolean}) {
  const [config, setConfig] = useState(baseConfig);
  return (
    <>
      <AppDialogs />
      <AgentManager
        id="sample"
        config={config}
        credentials={keys}
        busy={false}
        onAdd={() => {}}
        onClose={() => {}}
        onSetup={() => {}}
        onSave={async () => ({config})}
        onCheck={async () => ({candidateCount: 1, processedCount: 1, limited: false})}
        onPatch={async (patch) => {
          track.push(patch);
          if (conflict && track.length === 1) {
            setConfig({
              ...config,
              revision: 2,
              gatewayAgents: config.gatewayAgents!.map((a) => ({...a, label: "已刷新名称"})),
            });
            throw new Error("配置已刷新");
          }
          setConfig({
            ...config,
            revision: config.revision! + 1,
            gatewayAgents: applyAgentPatch(config.gatewayAgents!, patch, config.targets, keys),
          });
          return {applied: true};
        }}
      />
    </>
  );
}
test("密钥轮换成功只发送摘要，隐藏新密钥后不再带出原输入", async () => {
  const patches: GatewayAgentPatch[] = [];
  await act(async () => root.render(<Manager track={patches} />));
  await click("接入配置");
  await fill("input[type=password]", "legacy");
  await click("轮换 Key");
  await click("取消");
  expect(patches).toHaveLength(0);
  await click("轮换 Key");
  await click("确认轮换");
  await waitForToken();
  const issued = document.querySelector<HTMLInputElement>("input[readonly][type=password]")!.value;
  expect(patches).toEqual([
    {action: "rotate", id: "sample", tokenHash: createHash("sha256").update(issued).digest("hex")},
  ]);
  await click("我已保存，隐藏 Key");
  expect(document.querySelector<HTMLInputElement>("input[type=password]")?.value).toEqual("");
});
test("未绑定的已启用身份能从全局列表进入管理", async () => {
  const config = {...baseConfig(), targets: [], agentConnections: {}, gatewayAgents: [initial]};
  const manage = vi.fn();
  await act(async () =>
    root.render(
      <>
        <AgentEntryBadges config={config} onCustom={manage} onSelect={() => {}} />
        <AgentAccessWizard
          config={config}
          credentials={[]}
          busy={false}
          onClose={() => {}}
          onSetup={() => {}}
          onManage={manage}
          onSave={async () => ({config})}
        />
      </>,
    ),
  );
  const btn = [...document.querySelectorAll("button")].find((b) => b.textContent?.includes("首个应用"))!;
  await act(async () => btn.click());
  expect(manage).toHaveBeenCalledWith("sample");
});
test("配置版本冲突后丢弃过期基础资料，防止以过期值再次覆盖外部修改", async () => {
  const patches: GatewayAgentPatch[] = [];
  await act(async () => root.render(<Manager track={patches} conflict />));
  await click("基础信息");
  await fill('input[placeholder="SmartTicket"]', "我的改名");
  await click("保存基础信息");
  expect(document.body.textContent).toContain("已刷新名称");
  expect(document.querySelector<HTMLInputElement>('input[placeholder="SmartTicket"]')?.value).toEqual("已刷新名称");
});
test("已接入身份可以编辑名称、停用和重新启用，停用后不展示连接配置", async () => {
  const patches: GatewayAgentPatch[] = [];
  await act(async () => root.render(<Manager track={patches} />));
  await click("基础信息");
  await fill('input[placeholder="SmartTicket"]', "新名称");
  await click("保存基础信息");
  expect(document.body.textContent).toContain("新名称");
  await click("停用 Agent");
  await click("确认停用");
  await click("接入配置");
  expect(document.body.textContent).toContain("请先启用此 Agent");
  await click("基础信息");
  await click("启用 Agent");
  await click("确认启用");
  await click("接入配置");
  expect(document.body.textContent).toContain("Anthropic Base URL");
  expect(patches.map((p) => p.action)).toEqual(["profile", "setEnabled", "setEnabled"]);
});
import {agentIcon} from "../src/lib/gateway-agents/icon";
import {readFile} from "node:fs/promises";
import {parseAgentPatch} from "../src/proxy/gateway-agents";
/** 延迟图像解码，以检查缩放期间继续修改名称、协议时的异步合并。 */
test("选择图标后继续改名，解码结束应保留本次改名", async () => {
  const file = new File([await readFile("public/agent-logos/codex.png")], "sample.png", {type: "image/png"});
  const patches: GatewayAgentPatch[] = [];
  let finish!: (arg: unknown) => void;
  const decoder = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  vi.stubGlobal("createImageBitmap", decoder);
  const close = vi.fn();
  const drawImage = vi.fn();
  const icon =
    "data:image/png;base64," +
    Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x30\0\0\0\x30IDAT\0\0\0\0IEND\xae\x42\x60\x82", "binary").toString(
      "base64",
    );
  const canvas = dom.window.HTMLCanvasElement.prototype;
  Object.defineProperty(canvas, "getContext", {value: () => ({drawImage})});
  Object.defineProperty(canvas, "toDataURL", {
    value: function () {
      expect(this.width).toEqual(48);
      expect(this.height).toEqual(48);
      return icon;
    },
  });
  await act(async () => root.render(<Manager track={patches} />));
  await click("基础信息");
  const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(input, "files", {value: [file]});
  await act(async () => input.dispatchEvent(new Event("change", {bubbles: true})));
  await vi.waitFor(() => expect(decoder).toHaveBeenCalled());
  await fill('input[placeholder="SmartTicket"]', "图片处理时改名");
  await act(async () => finish({width: 200, height: 100, close}));
  expect(close).toHaveBeenCalledTimes(1);
  expect(drawImage.mock.calls[0].slice(1)).toEqual([0, 12, 48, 24]);
  expect(document.querySelector("img")?.getAttribute("src")).toEqual(icon);
  expect(document.querySelector<HTMLInputElement>('input[placeholder="SmartTicket"]')?.value).toEqual("图片处理时改名");
});
/** 头部限长检查应在调用浏览器图片解码器之前发生。 */
test("图标尺寸超限的 PNG、JPEG、WebP 不得进入浏览器解码器", async () => {
  const decode = vi.fn();
  vi.stubGlobal("createImageBitmap", decode);
  const png = Buffer.alloc(32);
  png.writeUInt32BE(0x89504e47);
  png.writeUInt32BE(4097, 16);
  png.writeUInt32BE(18, 20);
  const jpg = Buffer.alloc(32);
  jpg.writeUInt32BE(0xffd8ffc0);
  jpg.writeUInt16BE(4097, 9);
  jpg.writeUInt16BE(10, 7);
  const webp = Buffer.alloc(32);
  webp.write("RIFF");
  webp.write("WEBPVP8X", 8);
  webp.writeUInt16LE(4096, 24);
  for (const [type, contents] of [
    ["png", png],
    ["jpeg", jpg],
    ["webp", webp],
  ] as const) {
    await expect(agentIcon(new File([contents], "sample." + type, {type: "image/" + type}))).rejects.toThrow("4096");
  }
  expect(decode).not.toHaveBeenCalled();
});
/** 通过设置页验证全局/单目标入口及深链清理，真实 React + 临时响应，不启动服务。 */
test("设置页 ?manageAgent 和 ?connect 入口与目标卡片均指向正确的管理界面", async () => {
  const {ProxyManagementPage} = await import("../src/components/proxy-management-page");
  const cfg = baseConfig();
  cfg.targets = cfg.targets.map((t) => ({
    ...t,
    createdAt: "2026-01-01T00:00:10.000Z",
    updatedAt: "2026-01-01T00:00:10.000Z",
    billingChannel: "pay_as_you_go",
  }));
  window.requestIdleCallback = (cb) => {
    cb({didTimeout: false, timeRemaining: () => 1200});
    return 1;
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const u = new URL(url, "http://127.0.0.1");
      if (u.pathname === "/api/proxy-sync/overview") return Response.json({targets: []});
      if (u.pathname === "/api/development-launch/credentials")
        return Response.json({itemsByTarget: {[target.id]: keys}, items: keys});
      if (u.pathname === "/api/gateway-agents/status") return Response.json({appliedRevision: 1, lastSessionAt: null});
      return Response.json({
        items: [],
        total: 0,
        nonce: "temp",
        plan: {config: null, quota: {items: []}},
        runs: [],
        warnings: [],
        errors: [],
      });
    }),
  );
  /** 按可见按钮或提示文字驱动实际设置页的管理操作。 */
  const go = async (name: string) => {
    const el = [...document.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === name || b.title === name,
    )!;
    await act(async () => el.click());
  };
  window.history.replaceState(null, "", "/proxy-management?manageAgent=sample");
  await act(async () => root.render(<ProxyManagementPage key="a" initialConfig={cfg} />));
  expect(window.location.search).not.toContain("manageAgent");
  expect(document.querySelector("[role=dialog]")?.getAttribute("aria-label")).toEqual("首个应用");
  await go("关闭");
  await go("管理 首个应用");
  await go("接入配置");
  expect(document.body.textContent).toContain("Anthropic Base URL");
  await go("关闭");
  await go("Agent 接入");
  await go("接入配置");
  expect(document.body.textContent).toContain("Anthropic Base URL");
  await go("关闭");
  window.history.replaceState(null, "", "/proxy-management?connect=1");
  await act(async () => root.render(<ProxyManagementPage key="b" initialConfig={cfg} />));
  expect(window.location.search).not.toContain("connect");
  expect(document.querySelector("[role=dialog]")?.getAttribute("aria-label")).toEqual("接入 Agent");
});

import {ConnectionGuide, CopyValue} from "../src/components/proxy-management/agent-connection-guide";

test("复制配置使用所选供应商的协议与默认模型，目录检查后清空临时输入", async () => {
  const config = baseConfig();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {value: {writeText}, configurable: true});
  const onCheck = vi
    .fn()
    .mockResolvedValueOnce({processedCount: 1, candidateCount: 1, limited: false})
    .mockResolvedValueOnce({processedCount: 200, candidateCount: 210, limited: true})
    .mockRejectedValueOnce(new Error("连接不可用"));
  await act(async () =>
    root.render(
      <ConnectionGuide config={config} target={config.targets[0]} agent={config.gatewayAgents![0]} onCheck={onCheck} />,
    ),
  );
  const field = "input:not([readonly])[type=password]";
  await fill(field, "test-only");
  await click("复制接入配置");
  expect(JSON.parse(writeText.mock.calls[0][0])).toEqual({
    baseURL: "http://127.0.0.1:48612/sample",
    apiKey: "test-only",
    model: "demo_example.org",
  });
  await click("检查连接");
  expect(document.body.textContent).toContain("未调用上游");
  expect(document.querySelector<HTMLInputElement>(field)?.value).toBe("");
  await fill(field, "again");
  await click("检查连接");
  expect(document.body.textContent).toContain("200 / 210");
  await fill(field, "failed");
  await click("检查连接");
  expect(document.body.textContent).toContain("连接不可用");
  writeText.mockRejectedValue(new Error("blocked"));
  await fill(field, "test-only");
  await click("复制接入配置");
  expect(document.body.textContent).toContain("请手动填写");
  await click("复制Anthropic Base URL");
  expect(document.body.textContent).toContain("请手动复制");
});
test("临时 Key 默认遮挡，显式展开和复制相互独立", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {value: {writeText}, configurable: true});
  await act(async () => root.render(<CopyValue label="DeepAA API Key" value="test-only" />));
  expect(document.querySelector("input")?.type).toBe("password");
  await click("显示");
  expect(document.querySelector("input")?.type).toBe("text");
  await click("隐藏");
  await click("复制DeepAA API Key");
  expect(writeText).toHaveBeenCalledWith("test-only");
  expect(document.body.textContent).toContain("已复制");
  expect(document.querySelector("input")?.type).toBe("password");
});
test("管理页编辑、取消和撤销只提交当前一条关系，启停确认与解除确认互不干扰", async () => {
  const config = baseConfig();
  const onSave = vi.fn().mockResolvedValue({config, applied: true});
  const onAdd = vi.fn();
  await act(async () =>
    root.render(
      <>
        <AppDialogs />
        <AgentManager
          id="sample"
          config={config}
          credentials={keys}
          busy={false}
          onSave={onSave}
          onAdd={onAdd}
          onClose={() => {}}
          onSetup={() => {}}
          onCheck={vi.fn()}
          onPatch={vi.fn()}
        />
      </>,
    ),
  );
  await click("关联更多供应商");
  expect(onAdd).toHaveBeenCalledTimes(1);
  await click("管理");
  await click("取消编辑");
  expect(onSave).not.toHaveBeenCalled();
  await click("管理");
  await click("保存关联");
  expect(onSave).toHaveBeenCalledWith({
    bindings: [expect.objectContaining({credentialId: "k", defaultModel: "demo", targetId: target.id})],
  });
  await click("解除关联");
  await click("取消");
  expect(onSave).toHaveBeenCalledTimes(1);
  await click("解除关联");
  await click("确认解除");
  expect(onSave).toHaveBeenLastCalledWith({
    bindings: [expect.objectContaining({remove: true, id: "sample", targetId: target.id})],
  });
});
