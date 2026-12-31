import {afterEach, beforeEach, describe, expect, test, vi} from "vitest";
import {mkdir, mkdtemp, open, readFile, realpath, rename, rm, stat, symlink, truncate, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {basename, join} from "node:path";
import sharp from "sharp";
import {changeRoots, listRoots, readResource} from "@/lib/local-resources/access";
import {documentLinks, lookupReference, trackAssistantReferences} from "@/lib/local-resources/references";
import {localLink, MARKDOWN_CHAR_LIMIT} from "@/lib/local-resources/links";
import {getResource, postResource} from "@/lib/local-resources/gateway";
import {GET as getRaw} from "@/app/api/local-resources/[id]/[name]/route";
import {GET, POST} from "@/app/api/local-resources/route";
import type {ExportContentEvent} from "@/lib/export-content-events";

// 观测真实 open 调用，证明拒绝发生在读取目标正文以前。
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {...actual, open: vi.fn(actual.open)};
});

let box: string;
let data: string;
let root: string;
let doc: string;
const origin = "http://127.0.0.1:43127";
const headers = {host: "127.0.0.1:43127", "sec-fetch-site": "same-origin"};
const url = origin + "/api/local-resources";

beforeEach(async () => {
  box = await realpath(await mkdtemp(join(tmpdir(), "reader-check-")));
  data = join(box, "state");
  root = join(box, "项目");
  doc = join(root, "说明 文档.md");
  await mkdir(root);
  await writeFile(doc, "# 示例\n\n![图片](流程.png)\n\n[下级](子目录/详情.md)");
  vi.stubEnv("DEEPAA_DATA_DIR", data);
  vi.clearAllMocks();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  await rm(box, {force: true, recursive: true});
});

function linkId(path = doc) {
  const key = path.replaceAll("\\", "/");
  return documentLinks("[说明](<" + key + ">)").links[key];
}
function request(query = "") {
  return new Request(url + query, {headers});
}
async function token() {
  return (await (await GET(request())).json()).nonce;
}
function command(body: object) {
  return new Request(url, {method: "POST", headers: {...headers, origin, "content-type": "application/json"}, body: JSON.stringify(body)});
}

describe("本地资源的来源和预算", () => {
  test("中英文、空格、Windows、file 和编码只解析一次，拒绝协议走私和 UNC", () => {
    expect(localLink("file:///Users/a/%E4%B8%AD%20A.md#part")).toBe("/Users/a/中 A.md");
    expect(localLink("file:///C:/work/a.md")).toBe("C:/work/a.md");
    expect(localLink("D:%5Cdemo%5Ca.png")).toBe("D:/demo/a.png");
    expect(localLink("file://localhost/tmp/%252e%252e/a.md")).toBe("/tmp/%2e%2e/a.md");
    for (const bad of ["file://external/x.md", "file:////server/share/a.md", "https://example.org/a.md", "a%00.png", "file:%", "x".repeat(9000), "javascript:alert(1)", "%2F%2Fserver/x.png"]) {
      expect(localLink(bad)).toBeUndefined();
    }
  });

  test("只登记实际链接和引用式定义，拒绝把工具、输入、代码示例和相对模型路径变为授权", () => {
    const current = doc.replaceAll("\\", "/");
    const message = "[查看][a]\n\n[a]: <" + current + ">\n\n`[代码](/tmp/b.md)`\n\n[相对](b.md)\n\n![外链](https://unit.invalid/a.png)";
    const links = documentLinks(message);
    expect(Object.keys(links.links)).toEqual([current]);
    expect(lookupReference(links.links[current])).toBe(doc);
    expect(documentLinks("![子图](./image.png)", doc).processedCount).toBe(1);
    const track = trackAssistantReferences();
    const start = {type: "item_start", exchangeId: "e", itemOrdinal: 0, jsonPath: "$", side: "input", category: "user_real"} as const;
    const text = {type: "text_chunk", exchangeId: "e", itemOrdinal: 0, value: "[秘密](/tmp/b.md)"} as const;
    track(start);
    track(text);
    track({...start, side: "output", category: "reasoning"});
    track(text);
    track({...start, side: "output", category: "assistant", itemOrdinal: 1});
    track({...text, itemOrdinal: 1, value: message.slice(0, 10)});
    track({...text, itemOrdinal: 1, value: message.slice(10)});
    const end = track({type: "exchange_end", exchangeId: "e"});
    expect(end).toMatchObject({resources: {limited: false, processedCount: 1, candidateCount: 1}});
    expect(JSON.stringify(end)).not.toContain("b.md");
    expect(open).not.toHaveBeenCalled();
  });

  test("超出正文、条数或引用字节预算时发出受限信息，超大分片继续原样下发", () => {
    const track = trackAssistantReferences();
    track({type: "item_start", exchangeId: "e", itemOrdinal: 1, jsonPath: "$", side: "output", category: "assistant"});
    const chunk: ExportContentEvent = {type: "text_chunk", exchangeId: "e", itemOrdinal: 1, value: "a".repeat(MARKDOWN_CHAR_LIMIT + 1)};
    expect(track(chunk)).toBe(chunk);
    expect(track({type: "exchange_end", exchangeId: "e"})).toMatchObject({resources:{limited:true, processedCount:0}});
    expect(documentLinks(chunk.value)).toMatchObject({limited:true});
    // ~/ 在各平台都指向测试沙箱，避免 Windows 先拒绝无盘符的路径，掩盖真正的预算边界。
    const list = (count: number, size: number) => Array.from({length: count}, (_, i) =>
      "[doc](~/" + "a".repeat(size) + "/" + i + ".md)").join("\n");
    expect(documentLinks(list(130, 5))).toMatchObject({candidateCount:130,processedCount:128,limited:true});
    const limited = documentLinks(list(80, 1000));
    expect(limited).toMatchObject({candidateCount: 80, limited: true});
    expect(limited.processedCount).toBeGreaterThan(0);
    expect(limited.processedCount).toBeLessThan(limited.candidateCount);
    expect(Buffer.byteLength(JSON.stringify(limited))).toBeLessThan(60 * 1024);
    expect(open).not.toHaveBeenCalled();
  });

  test("引用过期后禁止通过旧 URL 读取", async () => {
    vi.useFakeTimers({toFake:["Date"]});
    const id = linkId();
    vi.setSystemTime(Date.now() + 3600001);
    expect((await GET(request("?id=" + id))).status).toBe(410);
  });

  test("嵌套图片和重复引用按独立资源键记预算，分离不同消息的代码围栏", () => {
    const nested = documentLinks("[![图](pic.png)](next.md) [![外](b.png)](https://example.org) " +
      "[重复](pic.png) ".repeat(140) + "[末尾](last.md)", doc);
    expect(nested).toMatchObject({candidateCount:4, processedCount:4, limited:false});
    expect(Object.keys(nested.links)).toEqual(["next.md","pic.png","b.png","last.md"]);
    const track = trackAssistantReferences();
    const file = doc.replaceAll("\\","/");
    for (const [n,value] of ["```md\n", "[下", "级](<" + file + ">)"].entries()) {
      track({type:"item_start",exchangeId:"e",itemOrdinal:n,jsonPath:"$",side:"output",category:"assistant",
        logicalId:n === 0 ? "a" : "b"});
      track({type:"text_chunk",exchangeId:"e",itemOrdinal:n,value});
    }
    expect(track({type:"exchange_end",exchangeId:"e"})).toMatchObject({resources:{processedCount:1}});
  });

  test("数据目录取别名也不允许从真实目录读取私有文档",async()=>{
    await mkdir(data);
    const alias = join(box, "alias");
    await symlink(data,alias,"dir");
    const file = join(data, "private.md");
    await writeFile(file,"私有文件");
    await expect(readResource(file, alias, true)).rejects.toMatchObject({code:"forbidden"});
    expect(open).not.toHaveBeenCalled();
  });
});

describe("访问授权与单个文件的真实 IO", () => {
  test("越权路径和超大文件均在文件打开前拒绝", async () => {
    await changeRoots(data, {selected: root});
    await truncate(doc, 1024 * 1024 + 1);
    const image = join(root, "big.jpeg");
    await writeFile(image, "");
    await truncate(image, 8 * 1024 * 1024 + 1);
    vi.clearAllMocks();
    for (const file of [doc, image]) {
      await expect(readResource(file,data)).rejects.toMatchObject({status:413});
      expect(vi.mocked(open).mock.calls.some(([p]) => p === file)).toBe(false);
    }
    for (const path of [join(root, ".ssh", "a.md"), join(root,"credentials.md"), join(data,"x.png")]) {
      await expect(readResource(path, data, true)).rejects.toMatchObject({code:"forbidden"});
    }
    await expect(readResource(join(root + "-other", "a.md"),data)).rejects.toMatchObject({code:"permission"});
    await expect(readResource(join(root,"a.svg"),data)).rejects.toMatchObject({status:415});
    await expect(readResource(join(root,"a.html"),data)).rejects.toMatchObject({status:415});
  });

  test("拒绝文件及祖先软链接、替换目录和内容伪装", async () => {
    const outside = join(box, "other");
    await mkdir(outside);
    await writeFile(join(outside, "external.md"), "# 外部");
    await symlink(join(outside,"external.md"), join(root,"foreign.md"));
    await symlink(outside, join(root,"link"), "dir");
    await changeRoots(data,{selected:root});
    for(const f of ["foreign.md", "link/external.md"]) {
      await expect(readResource(join(root,f),data)).rejects.toMatchObject({code:"unsafe"});
    }
    for(const value of [Buffer.from("x\0y"), Buffer.from([0xff])]) {
      await writeFile(doc, value);
      await expect(readResource(doc, data)).rejects.toMatchObject({code:"encoding"});
    }
    await rename(root, root+"-old");
    await mkdir(root);
    await writeFile(doc, "# replacement");
    await expect(readResource(doc, data)).rejects.toMatchObject({code:"permission"});
  });

  test("图片格式、前缀和像素三道检查，支持三种正常格式", async () => {
    const png = join(root, "流程.png");
    await changeRoots(data, {selected:root});
    for (const format of ["jpeg","webp","png"] as const) {
      const bytes = await sharp({create:{width:8,height:8,channels:3,background:"red"}})[format]().toBuffer();
      const path = join(root,"流程."+format);
      await writeFile(path,bytes);
      const res = await GET(request("?id="+linkId(path)));
      expect(res.headers.get("content-type")).toBe("image/"+format);
      expect(Buffer.from(await res.arrayBuffer())).toEqual(bytes);
    }
    const large = await sharp({create:{width:4100,height:4000,channels:3,background:"#fff"}}).png().toBuffer();
    // 人工合成 2x2 双帧 APNG。部分 libvips 版本无法从 pages 区分 PNG 动画。
    const animation = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAACAAAAAgAAAAAAAAAAAAEACgAA6FTcAAAAAAtJREFUeJxjYEAHAAASAAF38foAAAAAGmZjVEwAAAABAAAAAgAAAAIAAAAAAAAAAAABAAoAAHMnNtQAAAAPZmRBVAAAAAJ4nGNgQAcAABIAAfFQN58AAAAASUVORK5CYII=", "base64");
    for (const value of [Buffer.from("<svg/>"),Buffer.from("89504e470d0a1a0a","hex"),large,animation]) {
      await writeFile(png,value);
      await expect(readResource(png,data)).rejects.toMatchObject({code:"image_type"});
    }
  });

  test("单次访问不扩大范围，原生目录授权可持久化、去重和撤销，原文名不能替换", async () => {
    const id = linkId();
    const query = "?id="+id;
    const get = () => GET(request(query));
    expect((await get()).status).toBe(403);
    const nonce = await token();
    const once = {nonce,id,action:"once"};
    const payload = await (await POST(command(once))).json();
    expect(payload.text).toContain("# 示例");
    expect(payload.rawHref).toBeUndefined();
    expect(payload.resources.processedCount).toBe(2);
    expect((await POST(command(once))).status).toBe(403);
    expect((await get()).status).toBe(403);
    const pick = async () => ({path:root,cancelled:false});
    const grant = async () => postResource(command({id,nonce:await token(),action:"choose"}),pick);
    await grant();
    const {roots} = await (await grant()).json();
    expect(roots).toHaveLength(1);
    expect(roots[0].path).toBe(root);
    const cfg = join(data,"config","document-roots.json");
    expect(JSON.parse(await readFile(cfg,"utf8"))[0].id).toBe(roots[0].id);
    if (process.platform!=="win32") expect((await stat(cfg)).mode & 0o777).toBe(0o600);
    const response = await get();
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    const {rawHref} = await response.json();
    const raw = await getRaw(new Request(origin + rawHref,{headers}), {params:Promise.resolve({id,name:basename(doc)})});
    expect(raw.headers.get("content-type")).toContain("text/plain");
    expect(await raw.text()).toEqual(payload.text);
    expect((await getResource(request(),{id,name:"other.md"})).status).toBe(404);
    await POST(command({action:"revoke",id:roots[0].id,nonce:await token()}));
    expect(await listRoots(data)).toEqual([]);
    expect((await get()).status).toBe(403);
    expect((await getResource(request(),{id,name:basename(doc)})).status).toBe(403);
  });

  test("跨站、伪造主机、直接路径、超大请求、错误 ID 和取消全部不产生授权", async () => {
    const pick = vi.fn(async () => ({cancelled:true}));
    const invalidHeaders: Record<string, string>[] = [{"sec-fetch-site":"cross-site"}, {host:"evil.invalid"}, {range:"bytes=0-1"}];
    for (const h of invalidHeaders) {
      expect((await GET(new Request(url,{headers:{...headers,...h}}))).ok).toBe(false);
    }
    expect((await GET(request("?path=/tmp/x.md"))).status).toBe(400);
    expect((await GET(request("?id=bogus"))).status).toBe(410);
    expect((await POST(command({action:"choose",path:root,nonce:await token()}))).status).toBe(400);
    expect((await POST(command({action:"choose",id:"missing",nonce:await token()}))).status).toBe(410);
    expect((await POST(command({action:"invalid",nonce:await token()}))).status).toBe(400);
    expect((await POST(command({path:"x".repeat(65536)}))).status).toBe(413);
    const res=await postResource(command({action:"choose",nonce:await token()}),pick);
    expect((await res.json()).cancelled).toBe(true);
    expect(pick).toHaveBeenCalledOnce();
    await expect(changeRoots(data,{selected:root,file:join(box,"other.md")})).rejects.toMatchObject({code:"outside"});
    expect(await listRoots(data)).toEqual([]);
    const missing = await POST(command({action:"once",id:linkId(join(root,"unknown.md")),nonce:await token()}));
    expect(missing.status).toBe(404);
    expect(await missing.text()).not.toContain(root);
    await writeFile(join(data,"config","document-roots.json"),"{");
    await expect(listRoots(data)).rejects.toMatchObject({code:"invalid_config"});
  });
});
