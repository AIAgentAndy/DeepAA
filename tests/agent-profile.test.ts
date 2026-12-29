import {test, expect, vi} from "vitest";
import {createHash} from "node:crypto";
import {parseAgentPatch} from "../src/proxy/gateway-agents";
import {applyAgentPatch} from "../src/lib/gateway-agents/grants";
import {checkAgentConnection} from "../src/lib/gateway-agents/check";
import {agentIcon} from "../src/lib/gateway-agents/icon";
const token = "daa_gw_" + "b".repeat(64);
const profile = {
  id: "helper",
  enabled: true,
  tokenHash: createHash("sha256").update(token).digest("hex"),
  label: "研究",
  grants: [{targetId: "example", credentialId: "ref", routes: [{modelId: "m", wireApi: "responses" as const}]}],
};
test("编辑不变更 ID、令牌和已有授权，非法图标与协议收窄需先处理", async () => {
  const change = {action: "profile" as const, id: "helper", label: "改名", protocols: ["responses" as const]};
  expect(applyAgentPatch([profile], change, [], [])[0]).toEqual({...profile, label: "改名", protocols: ["responses"]});
  expect(() => applyAgentPatch([profile], {...change, protocols: ["messages"]}, [], [])).toThrow(
    "GATEWAY_PROTOCOL_IN_USE",
  );
  for (const icon of [
    "https://example.org/avatar",
    "data:image/svg+xml;base64,aabb",
    "data:image/png;base64,abcd",
    "a".repeat(18000),
  ]) {
    expect(() => parseAgentPatch({...change, icon})).toThrow();
  }
  await expect(agentIcon(new File(["x"], "file.svg", {type: "image/svg+xml"}))).rejects.toThrow();
  await expect(agentIcon(new File([new Uint8Array(1048577)], "a.png", {type: "image/png"}))).rejects.toThrow();
});
test("检查连接仅向可信回环模型目录提交有效密钥，限制响应预算，不调用模型", async () => {
  const local = "http://127.0.0.1:48372";
  const request = vi.fn(async () => Response.json({data: [{id: "m_example"}], candidateCount: 1, limited: false}));
  await expect(checkAgentConnection(profile, token, local, request)).resolves.toMatchObject({
    candidateCount: 1,
    processedCount: 1,
    limited: false,
  });
  expect(request.mock.calls[0][0]).toBe(local + "/helper/v1/models");
  for (const origin of ["https://example.org", "http://127.0.0.1:4511/other", "http://user@localhost:4511"]) {
    await expect(checkAgentConnection(profile, token, origin, request)).rejects.toThrow();
  }
  await expect(checkAgentConnection(profile, "bad", local, request)).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
  await expect(
    checkAgentConnection(profile, token, local, async () => new Response(null, {status: 401})),
  ).rejects.toThrow();
  await expect(
    checkAgentConnection(
      profile,
      token,
      local,
      async () => new Response("{}", {headers: {"content-length": "9999999"}}),
    ),
  ).rejects.toThrow();
  await expect(
    checkAgentConnection(profile, token, local, async () => Response.json({data: [], limited: false})),
  ).rejects.toThrow();
});
