import {test, expect} from "vitest";
import {renderToStaticMarkup} from "react-dom/server";
import {AgentAccessWizard} from "../src/components/proxy-management/agent-access-wizard";
import type {ProxyConfig} from "../src/types";
const config = {
  agentConnections: {},
  gatewayAgents: [{id: "ticket", label: "工单系统", enabled: true, grants: [], tokenHash: "0".repeat(64)}],
  targets: [
    {
      id: "bigmodel",
      name: "智谱",
      enabled: true,
      openaiUrl: "https://example.org",
      supportedModels: ["alpha"],
      supportedModelWireApis: {alpha: ["responses"]},
      pricing: {modelVendors: {alpha: {vendor: "demo", priceEntryId: "a"}}},
    },
  ],
} as ProxyConfig;
test("供应商入口同时列出现有两类身份并支持现场新增", () => {
  const html = renderToStaticMarkup(
    <AgentAccessWizard
      config={config}
      credentials={[]}
      targetId="bigmodel"
      busy={false}
      onClose={() => {}}
      onSave={async () => ({config})}
      onSetup={() => {}}
    />,
  );
  for (const name of ["Codex", "工单系统", "新增自定义 Agent", "智谱", "预设 Agent"]) expect(html).toContain(name);
  expect(html).not.toContain("0".repeat(64));
});
test("向导计入已经绑定的目标，达到容量后两个入口均提示原因", () => {
  const full = structuredClone(config);
  full.agentConnections.ticket = {boundTargetIds: Array.from({length: 16}, (_, i) => "t" + i), cliSyncEnabled: false};
  const props = {
    config: full,
    credentials: [],
    busy: false,
    onClose: () => {},
    onSave: async () => ({config: full}),
    onSetup: () => {},
  };
  const globalEntry = renderToStaticMarkup(<AgentAccessWizard {...props} agentId="ticket" />);
  expect(globalEntry.replace(/<!--.*?-->/g, "")).toContain("16 / 16");
  expect(globalEntry).toContain("已达选择上限");
  const supplierEntry = renderToStaticMarkup(<AgentAccessWizard {...props} targetId="bigmodel" />);
  expect(supplierEntry).toContain("已达供应商上限");
});
