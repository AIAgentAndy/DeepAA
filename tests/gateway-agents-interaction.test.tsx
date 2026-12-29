import {JSDOM} from "jsdom";
import {webcrypto} from "node:crypto";
import {act, useState} from "react";
import type {Root} from "react-dom/client";
import {afterAll, afterEach, beforeEach, expect, test, vi} from "vitest";
import {AgentAccessWizard} from "../src/components/proxy-management/agent-access-wizard";
import {applyBindings,type AccessPatch} from "../src/lib/agent-bindings";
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

/** 采用真实领域服务应用向导提交，测试替换的只有网络与凭据库。 */
function Harness({local=false,empty=false}:{local?:boolean;empty?:boolean}){
 const [config,set]=useState({revision:1,targets:[target,{...target,id:"other",name:"其它供应商"}],gatewayAgents:[initial],agentConnections:{}} as ProxyConfig);
 const keys=empty?[]:[{id:"k",label:"主密钥",agentScope:[],kind:"api_key",targetId:target.id},{id:"o",label:"备选",kind:"api_key",targetId:"other",agentScope:[]}] as CredentialItem[];
 return <AgentAccessWizard config={config} credentials={keys} targetId={local?target.id:undefined} busy={false} onSetup={()=>{}} onClose={()=>{}}
  onSave={async patch=>{
    if(failure)throw new Error("配置已过期");
    changes.push(patch);
    const copy=structuredClone(config);
    applyBindings(copy,patch,keys);
    set(copy);
    return {config:copy,applied:!pending};
  }}/>;
}

/** 按可见名称点击实际 UI 中的卡片或复选项。 */
async function choose(text:string){
 const el=Array.from(document.querySelectorAll<HTMLElement>("button,label")).find(el=>el.textContent?.includes(text));
 if(!el)throw new Error("缺少选项 "+text);
 await act(async()=>el.click());
}

test("全局向导一次关联两家并复用两个已有密钥，令牌仅本轮展示",async()=>{
 await act(async()=>root.render(<Harness/>));
 await click("新增自定义 Agent");
 await fill('input[placeholder="SmartTicket"]',"HelpDesk");
 expect(document.querySelector<HTMLInputElement>('input[placeholder="smart-ticket"]')?.value).toBe("help-desk");
 await click("下一步");
 await choose("测试供应商");await choose("其它供应商");await click("下一步");
 await click("核对配置");failure=true;await click("确认接入");
 expect(document.body.textContent).toContain("配置已过期");
 failure=false;await click("确认接入");await waitForToken();
 expect(changes.at(-1)?.bindings.map(item=>item.credentialId)).toEqual(["k","o"]);
 expect(JSON.stringify(changes)).not.toContain("daa_gw_");
 expect(document.body.textContent).toContain("DeepAA API Key");
});

test("供应商同时选择预设和已有自定义身份，也可现场新增并保留原选择",async()=>{
 await act(async()=>root.render(<Harness local/>));
 await choose("Claude Code");await choose("首个应用");
 await click("新增自定义 Agent");
 await fill('input[placeholder="SmartTicket"]',"Worker");
 await click("下一步");
 await click("核对配置");await click("确认接入");await waitForToken();
 expect(changes[0].bindings.map(item=>item.id)).toEqual(["claude","sample","worker"]);
 expect(changes[0].bindings.every(item=>item.targetId===target.id)).toBe(true);
});
test("未准备密钥时阻止提交，显示补齐入口",async()=>{
 await act(async()=>root.render(<Harness local empty/>));
 await choose("首个应用");await click("下一步");
 expect(document.body.textContent).toContain("去补充供应商密钥");
 await click("核对配置");
 expect(changes).toEqual([]);
});

import {ProxyOnboardingWizard} from "../src/components/proxy-management/proxy-onboarding-wizard";
/** 模拟两个独立目标，测试只走本地 React 和真实领域逻辑。 */
function probeConfig() {
  return {revision:1,targets:[structuredClone(target),{...structuredClone(target),id:"other",name:"其它供应商"}],gatewayAgents:[structuredClone(initial)],agentConnections:{}} as ProxyConfig;
}
const probeKeys=[{id:"k",label:"主密钥",agentScope:[],kind:"api_key",targetId:target.id},{id:"o",label:"备选",kind:"api_key",targetId:"other",agentScope:[]}] as CredentialItem[];
test("全局接入已有自定义身份、一批两目标、选第二家默认、无新令牌",async()=>{
 await act(async()=>root.render(<Harness/>));
 await choose("首个应用");
 await choose("测试供应商");await choose("其它供应商");await click("下一步");
 await act(async()=>document.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[1].click());
 await click("核对配置");await click("确认接入");
 expect(changes).toHaveLength(1);
 expect(changes[0].create).toBeUndefined();
 expect(changes[0].bindings.map(row=>[row.id,row.targetId,row.makeDefault,row.credentialId])).toEqual([["sample",target.id,false,"k"],["sample","other",true,"o"]]);
 expect(document.querySelector('input[readonly][value^="daa_gw_"]')).toBeNull();
});
test("首次接入取消唯一默认不应被静默改回",async()=>{
 await act(async()=>root.render(<Harness local/>));
 await choose("首个应用");await click("下一步");
 await choose("设为 首个应用 的默认供应商");await click("核对配置");
 if(document.body.textContent?.includes("核对配置"))return;
 await click("确认接入");
 const cfg=probeConfig();
 applyBindings(cfg,changes[0],structuredClone(probeKeys));
 expect(cfg.agentConnections.sample.defaultTargetId).toBe(changes[0].bindings[0].makeDefault?target.id:undefined);
});
test("仅创建身份选项返回上一步应直接回到目标选择",async()=>{
 await act(async()=>root.render(<Harness/>));
 await click("新增自定义 Agent");await fill('input[placeholder="SmartTicket"]',"DeskManager");await click("下一步");
 await click("仅创建身份，稍后关联");await click("上一步");
 expect(document.body.textContent).toContain("测试供应商");
});
test("外层供应商向导交接控制后，Esc 只收起内层多选",async()=>{
 const config=probeConfig();
 const onClose=vi.fn();
 const inner=<AgentAccessWizard config={config} credentials={probeKeys} targetId={target.id} busy={false} onSetup={()=>{}} onClose={onClose} onSave={async()=>({config})}/>;
 await act(async()=>root.render(<ProxyOnboardingWizard config={config} credentials={probeKeys} target={target} initialStep="agent" agentPanel={inner} busy={false} onClose={onClose} pricingModels={[]}/>));
 await choose("首个应用");await click("下一步");await click("可用密钥");
 const input=document.querySelector('input[role=combobox]')!;
 await act(async()=>input.dispatchEvent(new dom.window.KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true})));
 expect(document.querySelector('[role=listbox]')).toBeNull();
 expect(onClose).not.toHaveBeenCalled();
});
test("保存冲突后刷新若已删所选目标，不应使确认页崩溃",async()=>{
 /** 重现保存期间其它页面删除目标的场景。 */
 function Conflict(){
  const [config,set]=useState(probeConfig);
  return <AgentAccessWizard config={config} credentials={probeKeys} busy={false} onClose={()=>{}} onSetup={()=>{}} onSave={async()=>{
    set({...config,targets:config.targets.slice(1),revision:2});
    throw new Error("配置已刷新");
  }}/>;
 }
 await act(async()=>root.render(<Conflict/>));
 await choose("首个应用");await choose("测试供应商");await click("下一步");await click("核对配置");await click("确认接入");
 expect(document.body.textContent).toContain("配置已刷新");
});
/** 仅调查显式多选和默认切换，不依赖浏览器自动填写。 */
async function setDefault(index:number,value:string){
 const input=document.querySelectorAll('select')[index]!;
 await act(async()=>{
   input.value=value;
   input.dispatchEvent(new Event("change",{bubbles:true}));
 });
}
test("正例 - 全选模型和密钥区分空授权，切换默认并回退确认后保留",async()=>{
 const config=probeConfig();
 const t=config.targets[0];
 t.supportedModels.push("beta");
 t.supportedModelWireApis!.beta=["responses"];
 t.pricing!.modelVendors!.beta={vendor:"vendor",priceEntryId:"b"};
 const keys=structuredClone(probeKeys);
 keys.push({...keys[0],id:"k2",label:"第二把"});
 await act(async()=>root.render(<AgentAccessWizard config={config} credentials={keys} targetId={target.id} busy={false} onSetup={()=>{}} onClose={()=>{}} onSave={async patch=>{
  const copy=structuredClone(config);applyBindings(copy,patch,keys);changes.push(patch);return {config:copy,applied:true};
 }}/>));
 await choose("首个应用");await click("下一步");
 await click("模型与协议");await click("全不选");await click("模型与协议");await click("核对配置");
 expect(document.body.textContent).toContain("请至少选择一个模型");
 await click("模型与协议");await click("全选");await click("模型与协议");await setDefault(0,"beta");
 await click("可用密钥");await click("全不选");await click("可用密钥");await click("核对配置");
 expect(document.body.textContent).toContain("请选择已有密钥");
 await click("可用密钥");await click("全选");await click("可用密钥");await setDefault(1,"k2");
 await click("核对配置");await click("上一步");
 expect([...document.querySelectorAll("select")].map(s=>s.value)).toEqual(["beta","k2"]);
 await click("核对配置");await click("确认接入");
 expect(changes[0].bindings[0]).toMatchObject({defaultModel:"beta",credentialIds:["k","k2"],credentialId:"k2",routes:[{modelId:"demo",wireApi:"messages"},{modelId:"beta",wireApi:"responses"}]});
});
test("正例 - 无可关联目标时仅登记一次身份，关闭不重复提交",async()=>{
 const config={...probeConfig(),targets:[]};
 const close=vi.fn();const setup=vi.fn();
 await act(async()=>root.render(<AgentAccessWizard config={config} credentials={[]} register busy={false} onSetup={setup} onClose={close} onSave={async patch=>{
  const copy=structuredClone(config);applyBindings(copy,patch,[]);changes.push(patch);return {config:copy,applied:false};
 }}/>));
 await fill('input[placeholder="SmartTicket"]',"Sample");await click("下一步");
 expect(document.body.textContent).toContain("ID 已存在");
 await fill('input[placeholder="smart-ticket"]',"你好");await click("下一步");
 expect(document.body.textContent).toContain("ID 格式不正确");
 await fill('input[placeholder="smart-ticket"]',"second");await choose("OpenAI Responses");await click("下一步");await click("先添加供应商");
 expect(setup).toHaveBeenCalledWith("");
 await click("仅创建身份，稍后关联");await click("确认接入");await waitForToken();
 expect(changes[0]).toMatchObject({bindings:[],create:{id:"second",protocols:["chat_completions","messages"]}});
 await click("完成");expect(close).toHaveBeenCalledOnce();expect(changes).toHaveLength(1);
});
test("正例 - 供应商搜索、停用、取消临时登记时不替换现有选择",async()=>{
 const config=probeConfig();config.gatewayAgents!.push({...initial,id:"paused",label:"已暂停",enabled:false});
 await act(async()=>root.render(<AgentAccessWizard config={config} credentials={probeKeys} targetId={target.id} busy={false} onSetup={()=>{}} onClose={()=>{}} onSave={async patch=>{
  changes.push(patch);return {config,applied:true};
 }}/>));
 await fill('input[type=search]',"sample");expect(document.body.textContent).not.toContain("Claude Code");
 await choose("首个应用");await fill('input[type=search]',"");await choose("已暂停");await choose("Claude Code");
 await click("新增自定义 Agent");await fill('input[placeholder="SmartTicket"]',"Temporary");await choose("Anthropic Messages");
 expect(document.body.textContent).toContain("无兼容的已定价模型");
 await choose("Anthropic Messages");await click("下一步");await click("上一步");await click("上一步");
 await click("下一步");await click("核对配置");await click("确认接入");
 expect(changes[0].bindings.map(b=>b.id)).toEqual(["sample","claude"]);expect(changes[0].create).toBeUndefined();
});

test("51 个供应商按 50+1 并入侧栏，入口显示并切换正确上下文", async()=>{
 const {ProxyManagementPage}=await import("../src/components/proxy-management-page");
 const cfg=probeConfig();
 cfg.targets=Array.from({length:51},(_,i)=>({...structuredClone(target),id:"t"+i,name:"供应商"+i,createdAt:"2026-01-01T00:00:"+String(i).padStart(2,"0")+".000Z",billingChannel:"pay_as_you_go"}));
 const overviews:string[][]=[],keys:string[][]=[];
 window.requestIdleCallback=(handler)=>{handler({didTimeout:false,timeRemaining:()=>1200});return 1};
 vi.stubGlobal("fetch",vi.fn(async(url:string)=>{
  const parsed=new URL(url,"http://127.0.0.1");
  const ids=(parsed.searchParams.get("targets")||"").split(",").filter(Boolean);
  if(parsed.pathname==="/api/proxy-sync/overview"){
    overviews.push(ids);
    return Response.json({targets:ids.map(id=>({targetId:id,hasConsoleAccount:true,balance:{amount:10,currency:"CNY",capturedAt:"2026-01-01T00:00:00.000Z"}}))});
  }
  if(parsed.pathname==="/api/development-launch/credentials"&&ids.length){
    keys.push(ids);
    return Response.json({itemsByTarget:Object.fromEntries(ids.map(id=>[id,[{...probeKeys[0],id:"k"+id,targetId:id}]]))});
  }
  return Response.json({items:[],total:0,nonce:"temp",plan:{config:null,quota:{items:[]}},runs:[],warnings:[],errors:[]});
 }));
 await act(async()=>root.render(<ProxyManagementPage initialConfig={cfg}/>));
 expect(overviews.map(x=>x.length)).toEqual([50,1]);
 expect(keys.map(x=>x.length)).toEqual([50,1]);
 expect(document.querySelectorAll('aside span[title^="余额（按量）"]')).toHaveLength(51);
 await choose("接入 Agent");expect(document.querySelector('[role=dialog]')?.getAttribute("aria-label")).toBe("接入 Agent");await click("关闭");
 await choose("Agent 接入");await choose("接入其他 Agent");
 expect(document.querySelector('[role=dialog]')?.getAttribute("aria-label")).toBe("为 供应商0 接入 Agent");
});
