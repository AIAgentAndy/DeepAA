import {renderToStaticMarkup} from "react-dom/server";
import {expect, test} from "vitest";
import {GatewayAgentsTab} from "../src/components/proxy-management/gateway-agents-tab";
import {generateGatewayToken, routeChoices} from "../src/lib/gateway-agents/client";
import {createHash} from "node:crypto";
import {createSqliteFixture} from "./helpers/sqlite-fixture";
import {gatewaySessionStatus} from "../src/lib/gateway-agents/status";
import type {ProxyTarget, ProxyConfig} from "../src/types";

const target = {
  id: "model.host",
  name: "课堂供应商",
  enabled: true,
  openaiUrl: "https://example.org",
  supportedModels: ["model_a", "missing"],
  supportedModelWireApis: {model_a: ["responses", "chat_completions", "messages"], missing: ["responses"]},
  pricing: {modelVendors: {model_a: {vendor: "vendor", priceEntryId: "price"}}},
} as ProxyTarget;

/** 只渲染页面，不在测试中连接系统凭据库。 */
function page(registered: boolean) {
  const gatewayAgents = registered
    ? [{id: "testagent", label: "研究助手", enabled: true, tokenHash: "a".repeat(64), grants: []}]
    : [];
  const config = {gatewayAgents, localProxyBaseUrl: "http://127.0.0.1:12345", targets: [target]} as ProxyConfig;
  return renderToStaticMarkup(
    <GatewayAgentsTab
      target={target}
      config={config}
      busy={false}
      credentials={[]}
      onApply={async () => ({applied: true})}
      onCreateKey={async () => undefined}
    />,
  );
}

test("首次注册入口和未授权状态可区分，不展示校验摘要", () => {
  expect(page(false)).toContain("创建 Agent");
  const html = page(true);
  expect(html).toContain("研究助手");
  expect(html).toContain("本目标未授权");
  expect(html).not.toContain("a".repeat(64));
  expect(html).toContain("新建专用密钥");
});
test("只列有 URL、协议及价格的模型，令牌摘要可供网关验证", async () => {
  expect(routeChoices(target).map((item) => item.route.wireApi)).toEqual(["responses", "chat_completions"]);
  const {token, tokenHash} = await generateGatewayToken();
  expect(token).toMatch(/^daa_gw_[a-f0-9]{64}$/u);
  expect(createHash("sha256").update(token).digest("hex")).toBe(tokenHash);
  expect((await generateGatewayToken()).token).not.toEqual(token);
});
test("最近会话查询先走目标和身份索引，单条无正文", async () => {
  const fixture = await createSqliteFixture();
  try {
    const {db} = fixture;
    expect(gatewaySessionStatus(db, "testagent", target.id)).toMatchObject({processedCount: 0, limited: false});
    for (let seq = 0; seq < 4; seq++)
      db.prepare(
        `INSERT INTO agent_sessions
      (id,target_id,target_name,agent_fingerprint_id,agent_name,source,confidence,start_time,end_time)
      VALUES(?,?,'vendor','fp-testagent',?,'session-header','exact','2026-11-01',?)`,
      ).run(String(seq), seq === 2 ? "other" : target.id, seq === 3 ? "other" : "testagent", "2026-11-0" + (seq + 1));
    expect(gatewaySessionStatus(db, "testagent", target.id)).toEqual({
      lastSessionAt: "2026-11-02",
      candidateCount: 1,
      processedCount: 1,
      limited: false,
    });
  } finally {
    await fixture.cleanup();
  }
});

test("状态 API 拒绝内置身份和非法路由，只返回当前配置目录的记录", async () => {
  const {GET} = await import("../src/app/api/gateway-agents/status/route");
  const {closeAllDeepaaDatabasesForTests} = await import("../src/lib/db/connection");
  const fixture = await createSqliteFixture();
  const previous = process.env.DEEPAA_DATA_DIR;
  try {
    process.env.DEEPAA_DATA_DIR = fixture.dataDir;
    for (const query of ["agent=codex&target=t", "agent=demo", "agent=test&target=x_x"]) {
      expect((await GET(new Request("http://127.0.0.1/api/gateway-agents/status?" + query))).status).toBe(400);
    }
    const result = await GET(new Request("http://127.0.0.1/api/gateway-agents/status?agent=demo&target=t"));
    expect(await result.json()).toMatchObject({processedCount: 0, limited: false});
  } finally {
    closeAllDeepaaDatabasesForTests();
    if (previous === undefined) delete process.env.DEEPAA_DATA_DIR;
    else process.env.DEEPAA_DATA_DIR = previous;
    await fixture.cleanup();
  }
});
