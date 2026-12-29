import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
const tempDir = mkdtempSync(join(tmpdir(), "deepaa-limit-"));
import {JSDOM} from "jsdom";
import {act} from "react";
import {test, beforeAll, afterAll, expect, vi} from "vitest";
import {ObservedAgentProvider} from "../src/components/observed-agent";
import {DashboardContent} from "../src/components/dashboard-content";
import {getDeepaaDatabase, closeAllDeepaaDatabasesForTests} from "../src/lib/db/connection";
import {GET} from "../src/app/api/analytics/dashboard/route";
vi.hoisted(() => vi.stubEnv("NODE_ENV", "test"));
const router = vi.hoisted(() => ({replace: vi.fn(), push: vi.fn()}));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(),
}));
let root, dom, content;
const start = "2026-12-28T16:00:00.000Z",
  end = "2026-12-29T16:00:00.000Z";
beforeAll(async () => {
  vi.stubEnv("DEEPAA_DATA_DIR", tempDir);
  const db = getDeepaaDatabase();
  db.exec(`WITH RECURSIVE ids(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM ids WHERE x<81)
 INSERT INTO analytics_hourly_facts(bucket_start_utc,target_id,agent_id,vendor,vendor_family,billing_channel,model,currency,cost_basis,request_kind,result_class,usage_quality,pricing_status,plan_credit_unit,plan_credit_formula_version,
   request_count,total_tokens,actual_cost_nano,plan_estimated_nano,plan_estimated_pending_request_count,unpriced_request_count,updated_at,last_ledger_created_at)
 SELECT '${start}','relay','agent-'||x,'v','v','plan','model','CNY','vendor','model','success','exact','priced','none','none',1,x,0,1,0,0,'${start}','${start}' FROM ids`);
  content = await (
    await GET(
      new Request(
        "http://test.invalid/api/analytics/dashboard?" + new URLSearchParams({start, end, timezone: "Etc/GMT-8"}),
      ),
    )
  ).json();
  dom = new JSDOM("<body><div></div></body>", {url: "http://test.invalid/", pretendToBeVisual: true});
  for (const key of [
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
  ])
    vi.stubGlobal(key, dom.window[key]);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      /** 测试中不触发布局变化，仅提供图表挂载所需的观察接口。 */
      observe() {}
      /** 卸载模拟图表时无需保留观察对象。 */
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) => {
      if (url === "/api/gateway-agents/labels")
        return Response.json({items: ["agent-80", "agent-81"].map((id) => ({id, label: "同名业务"}))});
      if (url.startsWith("/api/analytics/dashboard?")) return Response.json(content);
      return Response.json({}, {status: 503});
    }),
  );
  const {createRoot} = await import("react-dom/client");
  root = createRoot(document.body.firstChild);
});
afterAll(async () => {
  await act(async () => root.unmount());
  dom.window.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  closeAllDeepaaDatabasesForTests();
  vi.unstubAllEnvs();
  rmSync(tempDir, {recursive: true, force: true});
});
test("仪表盘大于80个身份公开截断，重名两行均按稳定身份跳转", async () => {
  const errors = vi.spyOn(console, "error");
  await act(async () =>
    root.render(
      <ObservedAgentProvider>
        <DashboardContent initialQuery={new URLSearchParams({start, end}).toString()} />
      </ObservedAgentProvider>,
    ),
  );
  expect(document.body.textContent).toContain("Agent 统计受限，仅列出前 80 个身份");
  const anchors = [...document.querySelectorAll("a")].filter((el) => el.textContent?.includes("同名业务"));
  expect(anchors).toHaveLength(2);
  expect(anchors.map((a) => new URL(a.href).searchParams.get("agent"))).toEqual(["agent-81", "agent-80"]);
  expect(errors.mock.calls.filter((c) => c[0].includes("same key"))).toEqual([]);
});
