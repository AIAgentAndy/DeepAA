// @vitest-environment jsdom
import {act, type ReactNode} from "react";
import {createRoot, type Root} from "react-dom/client";
import {afterEach, beforeEach, expect, test, vi} from "vitest";
import {LocalDocumentView} from "@/components/local-document-view";
import {DirectoryAccess} from "@/components/local-resources";
import {MarkdownView} from "@/components/markdown-view";
import {loadLocalResource, manageGrants} from "@/lib/local-resources/client";
import {MARKDOWN_CHAR_LIMIT} from "@/lib/local-resources/links";

let root: Root;
let observers: IntersectionObserverCallback[];
const doc = {path:"/project/说明.md", text:"# 测试文档", resources:{links:{}, limited:false, processedCount:0, candidateCount:0}};
const api = vi.fn<typeof fetch>();
const clipboard = vi.fn(async (_path: string) => {});
const revoke = vi.fn();
const control = {nonce:"one", roots:[], cancelled:false};

beforeEach(() => {
  document.body.innerHTML = "<main></main>";
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.stubGlobal("fetch", api.mockReset());
  vi.stubGlobal("matchMedia", () => ({matches:false}));
  Object.defineProperty(navigator, "clipboard", {configurable:true,value:{writeText:clipboard.mockClear()}});
  HTMLDialogElement.prototype.showModal = function() {this.open = true;};
  HTMLDialogElement.prototype.close = function() {this.open = false;};
  observers = [];
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: IntersectionObserverCallback) {observers.push(callback);}
    observe() {}
    disconnect() {}
  });
  URL.createObjectURL = () => "blob:local";
  URL.revokeObjectURL = revoke.mockClear();
  root = createRoot(document.querySelector("main")!);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

/** 每次等待 effect 和异步接口提交完毕，测试只按用户可见信息操作。 */
async function mount(node: ReactNode) {
  await act(async () => root.render(node));
}
async function click(text: string) {
  const value = [...document.querySelectorAll("button")].find(el=>el.textContent===text || el.getAttribute("aria-label")===text);
  expect(value, document.body.textContent ?? "").toBeTruthy();
  await act(async () => value!.click());
}
const permission = () => Response.json({code:"permission", path:doc.path, message:"请授权"},{status:403});

test("仅本次打开时不派发原文权限，切换纯文本仍展示内存原文", async () => {
  api.mockResolvedValueOnce(permission()).mockResolvedValueOnce(Response.json(control)).mockResolvedValueOnce(Response.json(doc));
  await mount(<LocalDocumentView id="doc"/>);
  expect(document.querySelector("dialog")?.textContent).toContain(doc.path);
  await click("取消");
  await click("允许访问");
  await click("仅本次打开");
  expect(JSON.parse(String(api.mock.calls[2][1]?.body))).toEqual({nonce:"one",action:"once",id:"doc"});
  expect(document.querySelector("h1")?.textContent).toBe("测试文档");
  await click("复制路径");
  expect(clipboard).toHaveBeenCalledWith(doc.path);
  await click("查看原文");
  expect(document.querySelector("pre")?.textContent).toBe(doc.text);
  await click("返回预览");
  await act(async () => {window.dispatchEvent(new StorageEvent("storage",{key:"deepaa:document-access"}));});
  expect(document.querySelector("h1")?.textContent).toBe("测试文档");
  expect(api).toHaveBeenCalledTimes(3);
});

test("选择父目录、撤销和跨页变更刷新权限，加载失败可重试", async () => {
  let granted = false;
  const list = () => Response.json({...control, roots:granted ? [{id:"root",path:"/project"}] : []});
  api.mockImplementation(async (url, init) => {
    if (init?.method==="POST") {
      const {action} = JSON.parse(String(init.body));
      granted = action==="choose";
      return list();
    }
    if (String(url).includes("?id=")) return granted ? Response.json({...doc,rawHref:"/original/note.md"}) : permission();
    return list();
  });
  await mount(<LocalDocumentView id="doc"/>);
  await click("选择目录并始终允许");
  expect(document.querySelector("a")?.getAttribute("href")).toBe("/original/note.md");
  await click("授权目录");
  await click("撤销");
  expect(granted).toBe(false);
  await click("完成");
  expect(document.querySelector("h1")).toBeNull();
  api.mockRejectedValueOnce(new TypeError());
  await act(async () => {window.dispatchEvent(new StorageEvent("storage",{key:"deepaa:document-access"}));});
  expect(document.body.textContent).toContain("读取失败");
  api.mockResolvedValueOnce(Response.json({...doc,text:""}));
  await click("重试");
  expect(document.body.textContent).toContain("空文档");
});

test("新增授权处理取消和失败，不把本地目录写入浏览器存储",async()=>{
  api.mockImplementation(async () => Response.json(control));
  await mount(<DirectoryAccess/>);
  await click("授权目录");
  expect(document.body.textContent).toContain("尚未授权");
  api.mockResolvedValueOnce(Response.json(control)).mockResolvedValueOnce(Response.json({...control,cancelled:true}));
  await click("添加目录");
  expect(document.querySelector("dialog")).toBeTruthy();
  api.mockResolvedValueOnce(Response.json({message:"权限不足"},{status:403}));
  await click("添加目录");
  expect(document.body.textContent).toContain("权限不足");
  await click("完成");
  expect(JSON.stringify(localStorage)).not.toContain("/project");
});

test("图片进入视口才发请求，前四张自动、第五张手动，放大和卸载不泄漏对象 URL",async()=>{
  const resources={links:{"图.png":"picture"},limited:true,candidateCount:9,processedCount:5};
  const text=Array.from({length:5},(_,i)=>"!["+(i+1)+"](图.png)").join("\n\n");
  api.mockImplementation(async()=>({ok:true, headers:new Headers({"Content-Type":"image/png","X-Image-Width":"4","X-Image-Height":"2"}), blob:async()=>new Blob(["ok"])}) as Response);
  await mount(<MarkdownView resources={resources} text={text}/>);
  expect(document.body.textContent).toContain("受限");
  expect(observers).toHaveLength(4);
  expect(api).not.toHaveBeenCalled();
  await act(async () => {for(const cb of observers) cb([{isIntersecting:true} as IntersectionObserverEntry],{} as IntersectionObserver);});
  expect(api).toHaveBeenCalledTimes(4);
  await click("已达自动预览上限，点击加载");
  await click("放大查看 5");
  expect(document.querySelector("dialog img")?.getAttribute("src")).toBe("blob:local");
  await click("关闭大图");
  await act(async()=>{document.querySelector("img")?.dispatchEvent(new Event("error"));});
  expect(document.body.textContent).toContain("解码失败");
  await mount(<div/>);
  expect(revoke).toHaveBeenCalledTimes(5);
});

test("文件链接、外链、不可预览路径、代码和超长文档降级", async()=>{
  const resources={links:{"/a.md":"doc","/a.png":"pic"},limited:false,processedCount:2,candidateCount:2};
  await mount(<MarkdownView resources={resources} text={'[本地](file:///a.md) [图片](/a.png) [页内](#a) [失效](/b.pdf) ![坏图](/b.png)\n\n```ts\nlet n = 0\n```'}/>);
  expect(document.querySelector("a")?.getAttribute("href")).toBe("/local-doc/doc");
  expect(document.querySelector('a[href="#a"]')).toBeTruthy();
  expect(document.querySelector("pre")).toBeTruthy();
  expect(document.body.textContent).toContain("无法自动预览");
  expect(document.body.textContent).not.toContain("已达自动预览上限");
  await click("复制代码");
  expect(clipboard).toHaveBeenCalledWith("let n = 0\n");
  clipboard.mockRejectedValueOnce(new Error("denied"));
  await click("复制路径");
  expect(document.body.textContent).toContain("复制失败");
  await mount(<MarkdownView text={"X".repeat(MARKDOWN_CHAR_LIMIT+1)}/>);
  expect(document.querySelector(".markdown-view")).toBeNull();
  expect(document.body.textContent).toContain("纯文本");
});

test("读取队列最多并发两个，未启动的取消项不会占用后续额度", async()=>{
  const release: Array<()=>void>=[];
  api.mockImplementation(()=>new Promise(resolve=>release.push(()=>resolve(Response.json(doc)))));
  const controllers=Array.from({length:4},()=>new AbortController());
  const reads=controllers.map((c,i)=>loadLocalResource(String(i),false,c.signal));
  expect(api).toHaveBeenCalledTimes(2);
  controllers[2].abort();
  await expect(reads[2]).rejects.toHaveProperty("name","AbortError");
  release.shift()!();
  await reads[0];
  expect(api).toHaveBeenCalledTimes(3);
  for (const done of release) done();
  await Promise.all([reads[1],reads[3]]);
  api.mockResolvedValueOnce(Response.json(control)).mockResolvedValueOnce(Response.json(control));
  await manageGrants("choose");
});

test("链接内的图片各自保留预览和跳转入口，点击图片不会触发外层导航",async()=>{
  const resources={links:{"图.png":"picture", "下级.md":"sub"},limited:false,candidateCount:2,processedCount:2};
  await mount(<MarkdownView resources={resources} text="[![缩略图](图.png)](下级.md)"/>);
  expect(document.querySelector("a")?.getAttribute("href")).toBe("/local-doc/sub");
  expect(document.querySelector("a button")).toBeNull();
  expect(document.querySelector(".local-image")).toBeTruthy();
});
