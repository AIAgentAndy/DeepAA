import {afterEach, beforeEach, describe, expect, test, vi} from "vitest";
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {stringify} from "yaml";
import {ensureBuildDependencies, installPlan} from "../scripts/ensure-build-dependencies.mjs";

let root: string;
const command = "node ./scripts/ensure-build-dependencies.mjs";
const manifest = {dependencies: {yaml: "^2.9.0", example: "^1.0.0"}, devDependencies: {"@demo/build": "3.0.0"}};
const lock = {
  lockfileVersion:"9.0",
  importers:{".":{
    dependencies:{yaml:{specifier:"^2.9.0",version:"2.9.0"},example:{specifier:"^1.0.0",version:"1.2.0(yaml@2.9.0)"}},
    devDependencies:{"@demo/build":{specifier:"3.0.0",version:"3.0.0"}},
  }},
  snapshots: {"example@1.2.0(yaml@2.9.0)":{dependencies:{yaml:"2.9.0"}}},
};

function write(relative: string, value: string) {
  const path = join(root, relative);
  mkdirSync(join(path, ".."), {recursive:true});
  writeFileSync(path,value);
}
function packages() {
  write("node_modules/.pnpm/lock.yaml",stringify(lock));
  write("node_modules/.modules.yaml","packageManager: pnpm@10.34.5\n");
  write("node_modules/example/package.json",JSON.stringify({name:"example",version:"1.2.0"}));
  write("node_modules/@demo/build/package.json",JSON.stringify({name:"@demo/build",version:"3.0.0"}));
  symlinkSync(resolve("node_modules/yaml"),join(root,"node_modules/yaml"),"junction");
  write(process.platform==="win32"?"node_modules/.bin/yaml.cmd":"node_modules/.bin/yaml","fixture");
}
beforeEach(() => {
  root=mkdtempSync(join(tmpdir(),"build-deps-"));
  write("package.json",JSON.stringify(manifest));
  write("pnpm-lock.yaml",stringify(lock));
});
afterEach(() => rmSync(root,{recursive:true,force:true}));

describe("只在完整构建前对齐源码依赖", () => {
  test("唯一入口在所有构建步骤之前，不影响普通安装、服务、测试和子构建", () => {
    const {scripts} = JSON.parse(readFileSync("package.json","utf8"));
    expect(Object.keys(scripts).filter(k=>scripts[k].includes(command))).toEqual(["build"]);
    expect(scripts.build).toBe(command+" && pnpm build:proxy && pnpm build:catalog-parser && next build && pnpm normalize:next-trace && pnpm verify:next-trace");
    expect(readFileSync("pnpm-workspace.yaml","utf8")).not.toContain("verifyDepsBeforeRun");
  });
  test("没有 node_modules 或 YAML 解析器时先引导安装，连续构建只装一次", () => {
    const install=vi.fn(() => {packages();return {status:0};});
    ensureBuildDependencies(root,install);
    ensureBuildDependencies(root,install);
    expect(install).toHaveBeenCalledOnce();
    expect(install).toHaveBeenCalledWith("pnpm",["install","--frozen-lockfile","--prod=false","--prefer-offline"],
      expect.objectContaining({env:expect.objectContaining({DEEPAA_SKIP_POSTINSTALL:"1"})}));
  });
  test("锁定版本一致时不调用安装，修改脚本及时间戳也不触发",()=>{
    packages();
    write("package.json",JSON.stringify({...manifest,scripts:{other:"node other.js"}}));
    write("pnpm-lock.yaml","# 仅格式变化\n"+stringify(lock));
    const install = vi.fn();
    ensureBuildDependencies(root,install);
    expect(install).not.toHaveBeenCalled();
  });
  test.each([
    ["缺少生产包", "node_modules/example/package.json", undefined],
    ["开发包缺失", "node_modules/@demo/build/package.json", undefined],
    ["版本满足范围但不匹配锁文件","node_modules/example/package.json",'{"name":"example","version":"1.1.0"}'],
    ["包链接指错","node_modules/example/package.json",'{"name":"wrong","version":"1.2.0"}'],
    ["元数据损坏","node_modules/example/package.json","{"],
    ["安装快照缺失","node_modules/.pnpm/lock.yaml",undefined],
    ["只有间接依赖快照发生变化","node_modules/.pnpm/lock.yaml",stringify({...lock,snapshots:{}})],
  ])("%s 只修复一次，并重新读取实际落盘状态", (_label, file, content) => {
    packages();
    const original=readFileSync(join(root,file),"utf8");
    if (content===undefined) rmSync(join(root,file)); else write(file,content);
    const install=vi.fn(()=>{write(file,original);return {status:0};});
    ensureBuildDependencies(root,install);
    ensureBuildDependencies(root,install);
    expect(install).toHaveBeenCalledOnce();
  });
  test("锁文件缺失或与清单冲突时禁止更新锁文件",()=>{
    packages();
    const install=vi.fn();
    write("package.json",JSON.stringify({...manifest,devDependencies:{"@demo/build":"4.0.0"}}));
    expect(()=>ensureBuildDependencies(root,install)).toThrow(/锁文件/);
    rmSync(join(root,"pnpm-lock.yaml"));
    expect(()=>ensureBuildDependencies(root,install)).toThrow(/pnpm-lock.yaml/);
    expect(install).not.toHaveBeenCalled();
  });
  test("安装退出失败、未成功启动、安装后仍不一致一律阻断构建且不循环安装",()=>{
    for(const result of [{status:1},{status:null,signal:"SIGINT"},{status:null,error:new Error("spawn failed")},{status:0}]) {
      const install=vi.fn(()=>result);
      expect(()=>ensureBuildDependencies(root,install)).toThrow(/安装/);
      expect(install).toHaveBeenCalledOnce();
    }
  });
  test("只用本地已有的兼容 pnpm 维护旧目录，不全局切换，不将元数据作为 shell 代码",()=>{
    expect(installPlan("pnpm/10.34.5","pnpm@12.15.0")).toMatchObject({command:"corepack",args:["pnpm@12.15.0"]});
    expect(installPlan("pnpm/10.34.5","pnpm@10.0.0")).toMatchObject({command:"pnpm",args:[]});
    expect(()=>installPlan("pnpm/10.34.5","pnpm@12.15.0 && exit")).toThrow();
  });
  test("已锁定包的内部版本被改坏时只隔离损坏的实体，失败后恢复，复检通过后清理", () => {
    packages();
    const physical = "node_modules/.pnpm/example@1.2.0_yaml@2.9.0/node_modules/example";
    const entry = join(root,physical,"package.json");
    const broken = JSON.stringify({name:"example",version:"1.0.0"});
    write(physical+"/package.json",broken);
    rmSync(join(root,"node_modules/example"),{recursive:true});
    symlinkSync(join(root,physical),join(root,"node_modules/example"),"junction");
    const fail=vi.fn(()=>{
      expect(existsSync(entry)).toBe(false);
      expect(existsSync(join(root,"node_modules/@demo/build/package.json"))).toBe(true);
      return {status:1};
    });
    expect(()=>ensureBuildDependencies(root,fail)).toThrow(/安装失败/);
    expect(readFileSync(entry,"utf8")).toBe(broken);
    const repair=vi.fn(()=>{
      expect(existsSync(entry)).toBe(false);
      write(physical+"/package.json",JSON.stringify({name:"example",version:"1.2.0"}));
      return {status:0};
    });
    ensureBuildDependencies(root,repair);
    ensureBuildDependencies(root,repair);
    expect(repair).toHaveBeenCalledOnce();
  });
  test("命令垫片缺失时只需重新链接，不移走正常的目标包", () => {
    packages();
    const bin=process.platform==="win32"?"node_modules/.bin/yaml.cmd":"node_modules/.bin/yaml";
    rmSync(join(root,bin));
    const repair=vi.fn(()=>{
      expect(existsSync(join(root,"node_modules/yaml/bin.mjs"))).toBe(true);
      write(bin,"relinked");
      return {status:0};
    });
    ensureBuildDependencies(root,repair);
    expect(repair).toHaveBeenCalledOnce();
  });
  test("只缺少 YAML 模块也能重新引导，兼容管理器不允许在线拉取", () => {
    packages();
    rmSync(join(root,"node_modules/yaml"),{recursive:true});
    write("node_modules/.modules.yaml",JSON.stringify({packageManager:"pnpm@12.15.0"}));
    vi.stubEnv("npm_config_user_agent","pnpm/10.34.5");
    try {
      const repair=vi.fn(()=>{
        symlinkSync(resolve("node_modules/yaml"),join(root,"node_modules/yaml"),"junction");
        return {status:0};
      });
      ensureBuildDependencies(root,repair);
      expect(repair).toHaveBeenCalledWith("corepack",expect.arrayContaining(["pnpm@12.15.0","install"]),
        expect.objectContaining({env:expect.objectContaining({COREPACK_ENABLE_NETWORK:"0"})}));
    } finally { vi.unstubAllEnvs(); }
  });
});
