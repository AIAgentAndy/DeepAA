import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {vi} from "vitest";
import {afterAll, beforeAll, test, expect} from "vitest";
import {mkdir, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {getDeepaaDatabase, closeAllDeepaaDatabasesForTests} from "../src/lib/db/connection";
import {loadAnalyticsDashboard, loadAgentOverview} from "../src/lib/db/analytics-queries";
import {GET as labels} from "../src/app/api/gateway-agents/labels/route";
import {GET as overview} from "../src/app/api/gateway-agents/overview/route";

const start = "2026-12-28T16:00:00.000Z",
  end = "2026-12-29T16:00:00.000Z";
const before = "2026-12-28T15:00:00.000Z",
  next = "2026-12-28T17:00:00.000Z";
const agent = "ticket",
  target = "test-relay";
/** 构造本地汇总请求，允许分别替换身份和时间边界以验证错误响应。 */
const route = (a = agent, s = start, e = end) =>
  overview(
    new Request("http://test.invalid/api/gateway-agents/overview?" + new URLSearchParams({agent: a, start: s, end: e})),
  );
beforeAll(async () => {
  const data = await mkdtemp(join(tmpdir(), "deepaa-analytics-test-"));
  vi.stubEnv("DEEPAA_DATA_DIR", data);
  await mkdir(data, {recursive: true});
  const targets = [
    {
      id: target,
      name: "探针",
      enabled: true,
      openaiUrl: "https://example.invalid",
      supportedModels: ["alpha"],
      supportedModelWireApis: {alpha: ["responses"]},
      pricing: {modelVendors: {alpha: {vendor: "demo", priceEntryId: "a"}}},
    },
  ];
  const gatewayAgents = ["ticket", "ticket-2"].map((id, i) => ({
    id,
    label: "工单系统",
    enabled: true,
    tokenHash: String(i).repeat(64),
    grants: [{targetId: target, credentialId: "t" + i, routes: [{modelId: "alpha", wireApi: "responses"}]}],
  }));
  await writeFile(
    join(data, "proxy-config.json"),
    JSON.stringify({version: 3, revision: 1, targets, gatewayAgents, agentConnections: {}}),
  );
  const db = getDeepaaDatabase();
  const insert = db.prepare(`INSERT INTO analytics_hourly_facts(
   bucket_start_utc,target_id,agent_id,vendor,vendor_family,billing_channel,model,currency,cost_basis,request_kind,result_class,usage_quality,pricing_status,plan_credit_unit,plan_credit_formula_version,
   request_count,total_tokens,actual_cost_nano,plan_estimated_nano,plan_estimated_pending_request_count,unpriced_request_count,updated_at,last_ledger_created_at)
   VALUES(?,? ,?,'vendor','vendor','plan',?,'CNY','vendor','model',?,'exact',?,'none','none',1,10,0,?,?,?,?,?)`);
  for (const [id, t, m, r, amount, p, q] of [
    [agent, before, "m", "success", 50, 0, 0],
    [agent, start, "m", "success", 10, 0, 0],
    [agent, start, "m", "cancelled", 11, 0, 0],
    [agent, start, "m", "reconciled", 12, 0, 0],
    [agent, next, "m", "upstream_error", 9999, 1, 1],
    [agent, start, "unknown", "success", 200000, 1, 1],
    [agent, end, "m", "success", 4000, 0, 0],
    ["ticket-2", start, "m", "success", 750, 0, 0],
  ]) {
    insert.run(t, target, id, m, r, q ? "unpriced" : "priced", amount, p, q, t, t);
  }
});
afterAll(async () => {
  closeAllDeepaaDatabasesForTests();
  const root = process.env.DEEPAA_DATA_DIR;
  vi.unstubAllEnvs();
  if (root?.startsWith(join(tmpdir(), "deepaa-analytics-test-"))) await rm(root, {recursive: true, force: true});
});
test("跨页标签读真实配置，仅有身份、名称和可选图标，允许同名", async () => {
  const r = await labels();
  expect(r.status).toBe(200);
  expect(r.headers.get("cache-control")).toBe("no-store");
  expect(await r.json()).toEqual({
    items: [
      {id: "ticket", label: "工单系统"},
      {id: "ticket-2", label: "工单系统"},
    ],
    candidateCount: 2,
    processedCount: 2,
    limited: false,
  });
});
test("真实概览接口校验身份、窗口、消费与模型口径", async () => {
  expect((await route("codex")).status).toBe(400);
  expect((await route("missing")).status).toBe(404);
  expect((await route(agent, before, "2027-02-01")).status).toBe(400);
  const r = await route();
  expect(r.status).toBe(200);
  expect(r.headers.get("cache-control")).toEqual("no-store");
  expect(await r.json()).toMatchObject({
    requestCount: 4,
    totalTokens: 40,
    costNano: 33,
    lastActivity: next,
    processedCount: 5,
    candidateCount: 5,
    limited: false,
  });
});
test("失败请求不应使单身份消费出现额外的待补/未定价警告", async () => {
  const db = getDeepaaDatabase();
  const view = await loadAnalyticsDashboard(db, {
    start,
    end,
    timezone: "Etc/GMT-8",
    granularity: "hour",
    bucketStep: 1,
    bucketCount: 24,
  });
  const row = view.agents.find((a) => a.agent === agent)!;
  const detail = await (await route()).json();
  expect(row).toMatchObject({requestCount: 4, totalTokens: 40, planEstimatedNano: 33, planEstimatedPending: 0});
  expect(detail).toMatchObject({
    requestCount: row.requestCount,
    totalTokens: row.totalTokens,
    costNano: row.planEstimatedNano + row.actualCostNano,
    pending: row.planEstimatedPending,
    unpriced: 0,
  });
});
test("超预算先读最新 2049 行，活动窗口外与其他身份不计入", async () => {
  const db = getDeepaaDatabase();
  db.exec(`WITH RECURSIVE ids(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM ids WHERE x<2100)
 INSERT INTO analytics_hourly_facts(bucket_start_utc,target_id,agent_id,vendor,vendor_family,billing_channel,model,currency,cost_basis,request_kind,result_class,usage_quality,pricing_status,plan_credit_unit,plan_credit_formula_version,
   request_count,total_tokens,actual_cost_nano,plan_estimated_nano,plan_estimated_pending_request_count,unpriced_request_count,updated_at,last_ledger_created_at)
 SELECT '${next}', '${target}','ticket-2','v','v','plan','m'||x,'CNY','vendor','model','success','exact','priced','none','none',1,1,0,1,0,0,'${next}','${next}' FROM ids`);
  expect(loadAgentOverview(db, "ticket-2", start, end)).toMatchObject({
    requestCount: 2048,
    totalTokens: 2048,
    costNano: 2048,
    lastActivity: next,
    limited: true,
    processedCount: 2049,
    candidateCount: 2049,
  });
});
test("已有 64 个有活动身份时，Agent 分析不得静默丢弃其余身份", async () => {
  const db = getDeepaaDatabase();
  db.exec(`WITH RECURSIVE ids(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM ids WHERE x<62)
 INSERT INTO analytics_hourly_facts(bucket_start_utc,target_id,agent_id,vendor,vendor_family,billing_channel,model,currency,cost_basis,request_kind,result_class,usage_quality,pricing_status,plan_credit_unit,plan_credit_formula_version,
   request_count,total_tokens,actual_cost_nano,plan_estimated_nano,plan_estimated_pending_request_count,unpriced_request_count,updated_at,last_ledger_created_at)
 SELECT '${next}', '${target}','service-'||x,'v','v','plan','model','CNY','vendor','model','success','exact','priced','none','none',1,1,0,1,0,0,'${next}','${next}' FROM ids`);
  const view = await loadAnalyticsDashboard(db, {
    start,
    end,
    timezone: "Etc/GMT-8",
    granularity: "hour",
    bucketStep: 1,
    bucketCount: 24,
  });
  expect({rendered: view.agents.length, limited: view.limited, hasMore: view.hasMore}).toSatisfy(
    (o) => o.rendered === 64 || o.limited || o.hasMore,
  );
});
