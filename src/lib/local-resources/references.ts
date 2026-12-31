import {randomBytes} from "node:crypto";
import {homedir} from "node:os";
import {dirname, isAbsolute, resolve} from "node:path";
import {fromMarkdown} from "mdast-util-from-markdown";
import {isMacRuntime, isWindowsRuntime} from "../runtime-platform";
import {sameLogicalConversationItem, type ItemIdentity} from "../export-item-identity";
import type {ExportContentEvent} from "../export-content-events";
import {absoluteLocalLink, localLink, MARKDOWN_CHAR_LIMIT, RESOURCE_ID, resourceKind, type ResourceLinks} from "./links";

interface FileReference {path: string; expires: number}
const MAX_REFERENCES = 2048;
const MAX_LINKS = 128;
const MAX_LINK_BYTES = 48 * 1024;
// 同一 Next 进程的导出路由和资源路由可能属于不同 bundle，不在客户端回传可篡改的文件路径。
const scope = globalThis as typeof globalThis & {deepaaDocumentRefs?: Map<string, FileReference>};
const refs = scope.deepaaDocumentRefs ??= new Map<string, FileReference>();

/** 引用只证明来源，不授予读取权限。每次读取仍检查最新授权和实际文件。 */
export function lookupReference(id: string): string | undefined {
  const ref = RESOURCE_ID.test(id) ? refs.get(id) : undefined;
  if (ref && ref.expires > Date.now()) return ref.path;
  refs.delete(id);
}

/** 有界按创建顺序逐出，不留正文、文件句柄或永久可转发的路径令牌。 */
function register(path: string): string {
  if (refs.size >= MAX_REFERENCES) refs.delete(refs.keys().next().value!);
  const id = randomBytes(16).toString("hex");
  refs.set(id, {path, expires: Date.now() + 60 * 60_000});
  return id;
}

/** 纯词法定位。异平台的路径不可误落到 Web 工作目录。 */
function locate(key: string, parent?: string): string | undefined {
  if (key.startsWith("~/")) return resolve(homedir(), key.slice(2));
  if (absoluteLocalLink(key)) {
    // macOS 选择器返回 /private 下的真实路径。只收敛系统固定别名，不探测模型指向的文件。
    if (isMacRuntime() && /^\/(?:tmp|var)\//.test(key)) return resolve("/private" + key);
    if (isWindowsRuntime() ? /^[a-z]:\//i.test(key) : key.startsWith("/")) return resolve(key);
    return;
  }
  if (parent && isAbsolute(parent)) return resolve(dirname(parent), key);
}

/**
 * 只对有界的当前正文提取真实 Markdown 节点，代码示例、普通文字不赋予引用。
 * 辅助解析失败不能中断原 NDJSON。按独立键计数，避免同图或同文档重复出现挤掉后续链接。
 */
export function documentLinks(input: string | readonly string[], parent?: string): ResourceLinks {
  const result: ResourceLinks = {links: Object.create(null), candidateCount: 0, processedCount: 0, limited: false};
  const texts = typeof input === "string" ? [input] : input;
  if (texts.reduce((size, t) => size + t.length, 0) > MARKDOWN_CHAR_LIMIT) return {...result, limited: true};
  const seen = new Set<string>();
  let bytes = 0;
  try {
    const queue = texts.flatMap(text => text.includes("[") ? fromMarkdown(text).children : []).reverse();
    while (queue.length) {
      const node = queue.pop()!;
      // 图片自身也可能用作链接的内容，外层 URL 类型不应阻断子节点提取。
      if ("children" in node) {
        for (let i = node.children.length - 1; i >= 0; i--) queue.push(node.children[i]);
      }
      if (node.type === "link" || node.type === "image" || node.type === "definition") {
        const key = localLink(node.url);
        if (!key || !resourceKind(key) || (!parent && !absoluteLocalLink(key)) || seen.has(key)) continue;
        seen.add(key);
        result.candidateCount++;
        const path = locate(key, parent);
        const cost = Buffer.byteLength(JSON.stringify(key));
        if (!path || Buffer.byteLength(path) > 4096 || result.processedCount >= MAX_LINKS || bytes + cost > MAX_LINK_BYTES) {
          result.limited = true;
          continue;
        }
        bytes += cost;
        result.links[key] = register(path);
        result.processedCount++;
      }
    }
  } catch {
    result.limited = true;
  }
  return result;
}

/**
 * 仅单步显式展开时旁路消费已经发出的文本片段。合并 SSE 分片，不重新读 raw，
 * 不收集输入、工具、推理、摘要。超预算立即丢弃缓存，原流继续原样发送。
 */
export function trackAssistantReferences() {
  let active: number | undefined;
  let previous: ItemIdentity | undefined;
  const texts: string[] = [];
  let length = 0;
  let limited = false;
  return (event: ExportContentEvent): ExportContentEvent => {
    if (event.type === "item_start" && !limited) {
      active = event.category === "assistant" && event.side === "output" ? event.itemOrdinal : undefined;
      if (active === undefined) previous = undefined;
      else {
        const next: ItemIdentity = {...event, stepDiff: "unique"};
        if (!previous || !sameLogicalConversationItem(previous, next)) {
          if (texts.length >= MAX_LINKS) limited = true;
          else texts.push("");
        }
        previous = next;
      }
    } else if (event.type === "text_chunk" && event.itemOrdinal === active && !limited) {
      length += event.value.length;
      if (length > MARKDOWN_CHAR_LIMIT) {
        limited = true;
        texts.pop();
      } else texts[texts.length - 1] += event.value;
    } else if (event.type === "exchange_end") {
      const resources = documentLinks(texts);
      if (limited) resources.limited = true;
      if (resources.limited || resources.candidateCount) return {...event, resources};
    }
    return event;
  };
}
