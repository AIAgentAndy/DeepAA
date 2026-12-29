import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
const tempDir = mkdtempSync(join(tmpdir(), "deepaa-limit-"));
import {afterAll, beforeAll, test, expect, vi} from "vitest";
import {getDeepaaDatabase, closeAllDeepaaDatabasesForTests} from "../src/lib/db/connection";
import {GET} from "../src/app/api/analytics/dashboard/route";
const start = "2026-12-28T16:00:00.000Z",
  end = "2026-12-29T16:00:00.000Z";
/** 按临时小时构造服务身份，后续分组不沿用本批影响。 */
function add(n: number, stamp: string) {
  const db = getDeepaaDatabase();
  db.exec(`WITH RECURSIVE ids(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM ids WHERE x<${n})
 INSERT INTO analytics_hourly_facts(bucket_start_utc,target_id,agent_id,vendor,vendor_family,billing_channel,model,currency,cost_basis,request_kind,result_class,usage_quality,pricing_status,plan_credit_unit,plan_credit_formula_version,
   request_count,total_tokens,actual_cost_nano,plan_estimated_nano,plan_estimated_pending_request_count,unpriced_request_count,updated_at,last_ledger_created_at)
 SELECT '${stamp}','relay','agent-'||x,'v','v','plan','model','CNY','vendor','model','success','exact','priced','none','none',1,x,0,1,0,0,'${stamp}','${stamp}' FROM ids`);
}
beforeAll(() => {
  vi.stubEnv("DEEPAA_DATA_DIR", tempDir);
  add(80, start);
  add(81, "2026-12-28T17:00:00.000Z");
});
afterAll(() => {
  closeAllDeepaaDatabasesForTests();
  vi.unstubAllEnvs();
  rmSync(tempDir, {recursive: true, force: true});
});
/** 调用真实仪表盘接口，覆盖缺省与显式上限。 */
async function dashboard(limit?: number, include81 = true) {
  const range = new URLSearchParams({start, end: include81 ? end : "2026-12-28T17:00:00.000Z", timezone: "Etc/GMT-8"});
  if (limit !== undefined) range.set("limit", String(limit));
  const response = await GET(new Request("http://test.invalid/api/analytics/dashboard?" + range));
  expect(response.status).toBe(200);
  return response.json();
}
test("实际 API 达到 80 项时不误报受限", async () => {
  const d = await dashboard(undefined, false);
  expect(d.agents).toHaveLength(80);
  expect(d).toMatchObject({limited: false, agentsLimited: false, hasMore: false});
});
test("实际 API 81 项截断至 80 并标记受限", async () => {
  const d = await dashboard();
  expect(d.agents).toHaveLength(80);
  expect(d).toMatchObject({limited: true, agentsLimited: true, hasMore: true});
});
test.each([1, 49, 50, 60])("实际 API 显式 limit=%i 不应返回更多身份", async (limit) => {
  const d = await dashboard(limit);
  expect(d.agents.length).toBeLessThanOrEqual(limit);
  expect(d).toMatchObject({limited: true, agentsLimited: true, hasMore: true});
});
