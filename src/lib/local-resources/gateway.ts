import {basename} from "node:path";
import {resolveDeepaaDataDir} from "@/lib/data-paths";
import {assertLocalMutationRequest, assertLocalReadRequest, DevelopmentLaunchError, LaunchNonceStore, readBoundedJson} from "@/lib/development-launch/security";
import type {DirectorySelection} from "@/lib/development-launch/platform";
import {assertRawStreamRequest, RawStreamGatewayError} from "@/lib/raw-stream-gateway";
import {changeRoots, listRoots, readResource, ResourceError} from "./access";
import {RESOURCE_ID, resourceKind} from "./links";
import {documentLinks, lookupReference} from "./references";

const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};
const nonces = new LaunchNonceStore({ttlMs: 90_000});
const scope = globalThis as typeof globalThis & {deepaaFileReads?: {image: number; document: number}};
const reads = scope.deepaaFileReads ??= {image: 0, document: 0};

/** ID 仅在服务端曾从正文提取并且仍有效时才可解析。 */
function reference(id: unknown) {
  const path = typeof id === "string" && lookupReference(id);
  if (!path) throw new ResourceError("expired", "引用已失效，请回到来源页面重新展开。", 410);
  return path;
}

/** 配置接口不向前端暴露目录 inode。每次写请求使用独立的一次性令牌。 */
async function directoryResponse(dataDir: string, cancelled = false) {
  const roots = (await listRoots(dataDir)).map(({path, id}) => ({path, id}));
  return Response.json({roots, cancelled, nonce: nonces.issue()}, {headers});
}

/** 区分原文、预览和图片。原文地址上的文件名只作校验，不能改变读取的文件。 */
async function content(id: string, dataDir: string, once: boolean, rawName?: string) {
  const path = reference(id);
  const kind = resourceKind(path)!;
  if (rawName !== undefined && (kind !== "document" || rawName !== basename(path))) {
    throw new ResourceError("unknown", "文档不存在。", 404);
  }
  if (reads[kind] >= 2) throw new ResourceError("busy", "本地资源正在加载，请稍后重试。", 429);
  reads[kind]++;
  try {
    const result = await readResource(path, dataDir, once);
    if (result.kind === "image") {
      return new Response(new Uint8Array(result.bytes), {
        headers: {...headers, "Content-Type": result.mime, "Content-Length": String(result.bytes.length),
          "X-Image-Width": String(result.width), "X-Image-Height": String(result.height)},
      });
    }
    if (rawName) {
      return new Response(result.text, {
        headers: {...headers, "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": "inline"},
      });
    }
    return Response.json({
      path, text: result.text, resources: documentLinks(result.text, path),
      rawHref: once ? undefined : "/api/local-resources/" + id + "/" + encodeURIComponent(basename(path)),
    }, {headers});
  } catch (error) {
    // 只在已知引用的本机预览中显示目标，供用户核对；不回传系统报错或原文。
    if (error instanceof ResourceError && error.code === "permission" && !rawName) {
      return Response.json({code: error.code, message: error.message, path}, {headers, status: 403});
    }
    throw error;
  } finally {
    reads[kind]--;
  }
}

/** 统一映射稳定错误码，底层文件系统异常不得携带绝对路径回显。 */
function failure(error: unknown) {
  if (error instanceof ResourceError) {
    return Response.json({code: error.code, message: error.message}, {status: error.status, headers});
  }
  if (error instanceof DevelopmentLaunchError || error instanceof RawStreamGatewayError) {
    return Response.json({code: "invalid_request", message: "请从当前 DeepAA 页面重新操作。"}, {status: error.status, headers});
  }
  const missing = (error as NodeJS.ErrnoException)?.code === "ENOENT";
  return Response.json(missing
    ? {code: "missing", message: "文件不存在，可能已移动或删除。"}
    : {code: "unavailable", message: "无法访问本地资源，请检查系统权限。"},
  {status: missing ? 404 : 409, headers});
}

/** 所有 GET 仅供同源页面，拒绝跨站、Range、篡改主机及路径参数。 */
export async function getResource(request: Request, raw?: {id: string; name: string}) {
  try {
    assertRawStreamRequest(request);
    assertLocalReadRequest(request);
    if (request.headers.has("range")) throw new ResourceError("range", "预览不支持 Range。", 416);
    const params = new URL(request.url).searchParams;
    const dataDir = resolveDeepaaDataDir();
    if (raw) return await content(raw.id, dataDir, false, raw.name);
    if (!params.size) return await directoryResponse(dataDir);
    if (params.size !== 1 || !params.has("id")) throw new ResourceError("query", "参数无效。");
    return await content(params.get("id")!, dataDir, false);
  } catch (error) {
    return failure(error);
  }
}

/** 浏览器只能提交动作与 ID。保存范围来自服务端的原生目录选择器，取消不写盘。 */
export async function postResource(request: Request, pick: () => Promise<DirectorySelection>) {
  try {
    assertRawStreamRequest(request);
    assertLocalMutationRequest(request);
    const body = await readBoundedJson(request);
    if (!nonces.consume(body.nonce)) throw new ResourceError("nonce", "操作已过期，请重试。", 403);
    const dataDir = resolveDeepaaDataDir();
    if (Object.keys(body).some(k => !["nonce", "action", "id"].includes(k))) throw new ResourceError("input", "参数无效。");
    const {action, id} = body;
    if (action === "once" && typeof id === "string") return await content(id, dataDir, true);
    if (action === "choose") {
      const file = id === undefined ? undefined : reference(id);
      const selection = await pick();
      if (selection.cancelled || !selection.path) return await directoryResponse(dataDir, true);
      await changeRoots(dataDir, {selected: selection.path, file});
    } else if (action === "revoke" && typeof id === "string" && RESOURCE_ID.test(id)) {
      await changeRoots(dataDir, {revoke: id});
    } else {
      throw new ResourceError("input", "操作无效。");
    }
    return await directoryResponse(dataDir);
  } catch (error) {
    return failure(error);
  }
}
