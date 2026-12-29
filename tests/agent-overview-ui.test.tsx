import {JSDOM} from "jsdom";
import {act} from "react";
import {beforeEach, afterEach, expect, test, vi} from "vitest";
import {DashboardLauncher} from "../src/components/dashboard/dashboard-launcher";
import {ObservedAgent, ObservedAgentProvider} from "../src/components/observed-agent";
import {writeGlobalTimeZone} from "../src/lib/timezone-preference";
import {KNOWN_AGENT_IDS} from "../src/types";
vi.hoisted(() => vi.stubEnv("NODE_ENV", "test"));
const push = vi.hoisted(() => vi.fn());
let page = "/dashboard";
vi.mock("next/navigation", () => ({
  useRouter: () => ({push}),
  usePathname: () => page,
  useSearchParams: () => new URLSearchParams(),
}));
let dom, root, requests, config, metrics;
const icon = "data:image/png;base64,YQ==";
const ticket = {id: "ticket", label: "工单助手", enabled: true, icon};
const now = "2026-12-29T01:02:03.000Z";
const bind = {boundTargetIds: ["test-relay"], defaultTargetId: "test-relay", cliSyncEnabled: false};
const target = {
  id: "test-relay",
  name: "测试供应商",
  enabled: true,
  openaiUrl: "https://example.invalid",
  anthropicUrl: "https://example.invalid",
  supportedModels: ["alpha", "beta"],
  supportedModelWireApis: {alpha: ["responses", "chat_completions", "messages"]},
  supportedModelScopes: {alpha: ["ticket", ...KNOWN_AGENT_IDS], beta: ["codex"]},
  development: {defaultModels: {ticket: "alpha"}},
  pricing: {modelVendors: {alpha: {vendor: "demo", priceEntryId: "a"}}},
};
const result = {
  requestCount: 23,
  totalTokens: 120,
  costNano: 2410000000,
  limited: true,
  processedCount: 2049,
  candidateCount: 2049,
  lastActivity: now,
  pending: 2,
  unpriced: 3,
};
beforeEach(async () => {
  dom = new JSDOM("<body><div></div></body>", {url: "http://test.invalid/"});
  for (const key of ["window", "document", "navigator", "Node", "HTMLElement", "Event", "MouseEvent", "localStorage"])
    vi.stubGlobal(key, dom.window[key]);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      /** 模拟浏览器布局观察，确保本测试只受汇总查询和用户交互驱动。 */
      observe() {}
      /** 卸载观测弹窗后释放测试观察器。 */
      disconnect() {}
    },
  );
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(now));
  writeGlobalTimeZone("UTC+8");
  push.mockClear();
  requests = [];
  page = "/dashboard";
  config = {
    targets: [target],
    agentConnections: {ticket: bind, byebye: bind},
    gatewayAgents: [
      ticket,
      {id: "free", label: "未绑定", enabled: true},
      {id: "byebye", label: "已停用", enabled: false},
    ],
  };
  metrics = async () => Response.json(result);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, options) => {
      requests.push({url, options});
      if (url === "/api/proxy-config") return Response.json(config);
      if (url === "/api/dashboard/launcher-recent") return Response.json({});
      if (url.startsWith("/api/gateway-agents/overview?")) return metrics();
      if (url === "/api/gateway-agents/labels") return Response.json({items: [ticket, {id: "free", label: "🌷花店"}]});
      return Response.json({}, {status: 503});
    }),
  );
  const {createRoot} = await import("react-dom/client");
  root = createRoot(document.body.firstChild);
});
afterEach(async () => {
  await act(async () => root.unmount());
  dom.window.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
/** 等待组件的同步渲染和异步副作用完成后再读取断言目标。 */
const render = async (component) => await act(async () => root.render(component));
/** 验证交互入口存在并等待点击触发的视图更新。 */
const click = async (element) => {
  expect(element).toBeTruthy();
  await act(async () => element.click());
};
/** 用用户可见标题定位目标操作，避免测试依赖样式名称。 */
const button = (title) => [...document.querySelectorAll("button")].find((b) => b.textContent.includes(title));
/** 从页面发出的请求中筛选按身份加载的汇总，排除无关初始化调用。 */
const queries = () => requests.filter((r) => r.url.startsWith("/api/gateway-agents/overview?"));
/** 检查最近一次汇总查询的身份和日期窗口。 */
const params = () => new URL(queries().at(-1).url, "http://demo.invalid").searchParams;
test("预设已经全部接入和零供应商时，接入更多始终可用", async () => {
  for (const id of KNOWN_AGENT_IDS) config.agentConnections[id] = bind;
  await render(<DashboardLauncher key="populated" />);
  expect(document.querySelectorAll("button[title^='一键启动']")).toHaveLength(5);
  await click(button("接入更多 Agent"));
  expect(push).toHaveBeenCalledWith("/proxy-management?connect=1");
  config = {targets: [], agentConnections: {}};
  await render(<DashboardLauncher key="blank" />);
  await click(button("接入更多 Agent"));
  expect(push.mock.calls).toHaveLength(2);
  expect(button("新建供应商")).toBeTruthy();
});
test("自定义仅点击后读概览，显示受限与费用提示、管理链接和三数据页链接，切区重查与关闭取消", async () => {
  await render(<DashboardLauncher />);
  expect(queries()).toHaveLength(0);
  expect(button("未绑定")).toBeUndefined();
  expect(button("已停用")).toBeUndefined();
  expect(button("工单助手").querySelector("img").src).toEqual(icon);
  await click(button("工单助手"));
  expect(queries()).toHaveLength(1);
  expect(Object.fromEntries(params())).toEqual({agent: "ticket", start: "2026-12-28T16:00:00.000Z", end: now});
  const dialog = document.querySelector("[role=dialog]");
  expect(dialog.querySelector("img").src).toBe(icon);
  for (const text of [
    "工单助手",
    "23",
    "120",
    "2.41",
    "受限预览",
    "2048",
    "2 条套餐估算待补",
    "3 条未定价",
    "1 个模型 · alpha",
    "测试供应商 · 默认",
    "2026/12/29 09:02:03",
  ])
    expect(dialog.textContent).toContain(text);
  expect([...dialog.querySelectorAll("a")].map((el) => el.getAttribute("href"))).toEqual([
    "/sessions?agent=ticket",
    "/export?agent=ticket",
    "/token-pricing?agent=ticket",
    "/proxy-management?manageAgent=ticket",
  ]);
  await act(async () => writeGlobalTimeZone("UTC-8"));
  expect(queries()).toHaveLength(2);
  expect(queries()[0].options.signal.aborted).toBe(true);
  expect(Object.fromEntries(params())).toEqual({agent: "ticket", start: "2026-12-28T08:00:00.000Z", end: now});
  expect(dialog.textContent).toContain("2026/12/28 17:02:03");
  await click(dialog.querySelector("[aria-label=关闭]"));
  expect(queries()[1].options.signal.aborted).toBe(true);
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(requests.some((r) => r.url.includes("development-launch"))).toBe(false);
});
test("503 提示重试，刷新后以新响应取代旧响应", async () => {
  metrics = async () => new Response(null, {status: 503});
  await render(<DashboardLauncher />);
  await click(button("工单助手"));
  expect(document.querySelector("[role=alert]")?.textContent).toContain("暂时无法");
  let finish;
  metrics = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  await click(button("刷新"));
  expect(document.body.textContent).toContain("正在读取");
  metrics = async () => Response.json(result);
  await click(button("刷新"));
  await act(async () => finish(Response.json({...result, requestCount: 999})));
  expect(document.body.textContent).not.toContain("999");
  expect(document.body.textContent).toContain("23");
});
test("跨数据页标签单次请求，保留预设、动态图标和 Unicode 首字符，管理页不起请求", async () => {
  for (const path of ["/sessions", "/export", "/token-pricing", "/dashboard", "/proxy-management"]) {
    page = path;
    await render(
      <ObservedAgentProvider>
        <ObservedAgent id="ticket" />
        <ObservedAgent id="free" />
        <ObservedAgent id="codex" />
      </ObservedAgentProvider>,
    );
    expect(document.body.textContent).toContain("工单助手🌷🌷花店Codex");
    expect(document.querySelector("span[title=ticket] img").src).toEqual(icon);
  }
  expect(requests).toHaveLength(4);
});
test("跨标签页修改全局时区时，应按新的日界线重读概览", async () => {
  await render(<DashboardLauncher />);
  await click(button("工单助手"));
  await act(async () => {
    localStorage.setItem("deepaa.timezone", "UTC-8");
    window.dispatchEvent(
      new window.StorageEvent("storage", {key: "deepaa.timezone", oldValue: "UTC+8", newValue: "UTC-8"}),
    );
  });
  expect(params().get("start")).toEqual("2026-12-28T08:00:00.000Z");
});
