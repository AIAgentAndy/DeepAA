import {JSDOM} from "jsdom";
import {act} from "react";
import {expect, test, vi} from "vitest";
import {ConversationExportViewer} from "../src/components/conversation-export-viewer";
import {ObservedAgentProvider} from "../src/components/observed-agent";

vi.hoisted(() => vi.stubEnv("NODE_ENV", "test"));
vi.mock("next/navigation", () => ({usePathname: () => "/export"}));

/** 只返回一个摘要。延迟页和确认弹层测试均不得请求任何模型正文。 */
function summaries(id: string) {
  return new Response(
    [
      {
        type: "page_start",
        nextCursor: "more",
        hasMore: true,
        processedCount: 1,
        candidateCount: 2,
        candidateCountExact: true,
      },
      {
        type: "exchange_summary",
        exchangeId: "ex-" + id,
        agentName: id,
        capturedAt: "2026-10-01T04:00:00Z",
        targetName: "供应商" + id,
        model: "alpha",
        httpStatus: 200,
      },
      {type: "page_end", contentCompleteness: "complete"},
    ]
      .map((value) => JSON.stringify(value))
      .join("\n"),
  );
}
test("交互内容更换 Agent 时撤销旧分页和导出确认，只取当前身份的有界摘要", async () => {
  const dom = new JSDOM("<body><div></div></body>", {url: "http://example.invalid/export", pretendToBeVisual: true});
  for (const k of [
    "window",
    "document",
    "navigator",
    "Node",
    "HTMLElement",
    "Event",
    "MouseEvent",
    "localStorage",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ] as const)
    vi.stubGlobal(k, dom.window[k]);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const requests: URL[] = [];
  let delayed: AbortSignal | undefined;
  let resolveLate!: (response: Response) => void;
  const oldPage = new Promise<Response>((resolve) => {
    resolveLate = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, options: RequestInit) => {
      const url = new URL(input, "http://example.invalid");
      requests.push(url);
      if (url.pathname === "/api/gateway-agents/labels")
        return Response.json({items: [{id: "ticket", label: "工单助手"}]});
      if (url.pathname === "/api/export/download")
        return Response.json({preflight: {ok: true, candidateExchangeCount: 2, declaredBodyBytes: 260, pageCount: 1}});
      if (url.searchParams.has("cursor")) {
        delayed = options.signal ?? undefined;
        return oldPage;
      }
      return summaries(url.searchParams.get("agent") ?? "none");
    }),
  );
  const {createRoot} = await import("react-dom/client");
  const root = createRoot(document.querySelector("div")!);
  /** 同一挂载实例切换 URL，覆盖浏览器前进后退时保留状态的场景。 */
  async function open(id: string) {
    await act(async () =>
      root.render(
        <ObservedAgentProvider>
          <ConversationExportViewer mode="fullPage" initialQuery={"agent=" + id + "&session=s-" + id} />
        </ObservedAgentProvider>,
      ),
    );
  }
  /** 驱动真实按钮，检查列表翻页和用户主动请求的预检。 */
  async function press(title: string) {
    const button = Array.from(document.querySelectorAll("button")).find((item) => item.textContent?.trim() === title);
    expect(button?.disabled).toBe(false);
    await act(async () => button!.click());
  }
  try {
    await open("ticket");
    expect(document.body.textContent).toContain("工单助手");
    await press("加载更多（更早）");
    expect(delayed?.aborted).toBe(false);
    await press("导出完整 JSONL");
    expect(document.body.textContent).toContain("确认完整导出");
    await open("research");
    expect(delayed?.aborted).toBe(true);
    await act(async () => resolveLate(summaries("stale")));
    expect(document.body.textContent).not.toContain("确认完整导出");
    expect(document.body.textContent).not.toContain("供应商stale");
    expect(document.body.textContent).toContain("供应商research");
    const content = requests.filter((url) => url.pathname === "/api/export/content");
    expect(content.length).toBeGreaterThan(1);
    for (const url of content) {
      expect(url.searchParams.get("summaryOnly")).toBe("1");
      expect(url.searchParams.get("exchangeLimit")).toBe("25");
    }
    expect(
      requests.filter((url) => url.pathname === "/api/export/download").map((url) => url.searchParams.get("preflight")),
    ).toEqual(["1"]);
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
