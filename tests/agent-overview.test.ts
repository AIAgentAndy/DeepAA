import {expect, test} from "vitest";
import {createSqliteFixture} from "./helpers/sqlite-fixture";
import {loadAgentOverview} from "../src/lib/db/analytics-queries";
test("今日概览按身份和小时索引，排除辅助行与失败金额并公开截断", async () => {
  const f = await createSqliteFixture();
  try {
    const start = "2026-12-29T00:00:00.000Z",
      end = "2026-12-29T01:00:00.000Z";
    const write = f.db.prepare(`INSERT INTO analytics_hourly_facts(
   bucket_start_utc,target_id,agent_id,vendor,vendor_family,billing_channel,model,currency,cost_basis,request_kind,result_class,usage_quality,pricing_status,plan_credit_unit,plan_credit_formula_version,
   request_count,total_tokens,actual_cost_nano,plan_estimated_nano,plan_estimated_pending_request_count,updated_at,last_ledger_created_at)
   VALUES(?,'r',?,'vendor','vendor','pay_as_you_go',?,'CNY','vendor','model',?,'exact','priced','none','none',1,10,700,100,0,?,?)`);
    for (const [agent, model, status, time] of [
      ["ticket", "m", "success", start],
      ["ticket", "m", "failed", start],
      ["ticket", "unknown", "success", start],
      ["private", "m", "success", start],
      ["ticket", "m", "success", end],
    ]) {
      write.run(time, agent, model, status, time, time);
    }
    expect(loadAgentOverview(f.db, "ticket", start, end)).toMatchObject({
      requestCount: 2,
      totalTokens: 20,
      costNano: 800,
      limited: false,
    });
    expect(loadAgentOverview(f.db, "ticket", start, end, 1)).toMatchObject({processedCount: 2, limited: true});
    expect(loadAgentOverview(f.db, "empty", start, end).requestCount).toBe(0);
    expect(() => loadAgentOverview(f.db, "ticket", start, "2027-01-21")).toThrow();
    expect(() => loadAgentOverview(f.db, "ticket", "bad", end)).toThrow();
  } finally {
    await f.cleanup();
  }
});
