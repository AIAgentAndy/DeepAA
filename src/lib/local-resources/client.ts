import type {DirectoryGrant, LocalDocument} from "./links";

const API = "/api/local-resources";
const CHANGE = "deepaa:document-access";
interface Control {roots: DirectoryGrant[]; nonce: string; cancelled: boolean}

export class PreviewError extends Error {
  constructor(message: string, readonly path?: string) {
    super(message);
  }
}

/** 错误正文只来自同源固定格式接口，授权提示只能由服务端确认的路径触发。 */
async function send(url: string, init?: RequestInit) {
  const response = await fetch(url, {cache: "no-store", redirect: "error", ...init});
  if (!response.ok) {
    const {code, message, path} = await response.json();
    throw new PreviewError(message, code === "permission" ? path : undefined);
  }
  return response;
}

/** 每次授权操作重新取单次 nonce，避免多个标签页竞争同一令牌。 */
export async function loadGrants(signal?: AbortSignal): Promise<Control> {
  return (await send(API, {signal})).json();
}

async function mutate(action: "once" | "choose" | "revoke", id?: string, signal?: AbortSignal) {
  const {nonce} = await loadGrants(signal);
  return send(API, {method: "POST", signal, headers: {"Content-Type": "application/json"},
    body: JSON.stringify({action, id, nonce})});
}

/** 同页和其它标签页只广播变更信号，不在浏览器保存目录或授权。 */
export async function manageGrants(action: "choose" | "revoke", id?: string): Promise<Control> {
  const result: Control = await (await mutate(action, id)).json();
  if (!result.cancelled) {
    window.dispatchEvent(new Event(CHANGE));
    try { localStorage.setItem(CHANGE, String(Date.now())); } catch { /* 不支持本地存储时，后续请求仍按最新权限校验。 */ }
  }
  return result;
}

export function watchGrants(update: () => void) {
  const onStorage = (event: StorageEvent) => { if (event.key === CHANGE) update(); };
  window.addEventListener(CHANGE, update);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE, update);
    window.removeEventListener("storage", onStorage);
  };
}

let running = 0;
const waiting = new Set<() => void>();

/** 同页包括全屏共享两条读取通道，离开视图后移除等待任务。 */
export async function loadLocalResource(id: string, once: boolean, signal: AbortSignal): Promise<LocalDocument | {
  blob: Blob; width: number; height: number;
}> {
  signal.throwIfAborted();
  if (running >= 2) {
    await new Promise<void>(resolve => {
      const resume = () => {
        waiting.delete(resume);
        signal.removeEventListener("abort", resume);
        resolve();
      };
      waiting.add(resume);
      signal.addEventListener("abort", resume, {once: true});
    });
  }
  signal.throwIfAborted();
  running++;
  try {
    const response = once ? await mutate("once", id, signal) : await send(API + "?id=" + encodeURIComponent(id), {signal});
    if (response.headers.get("Content-Type")?.startsWith("image/")) {
      return {blob: await response.blob(), width: Number(response.headers.get("X-Image-Width")),
        height: Number(response.headers.get("X-Image-Height"))};
    }
    return await response.json() as LocalDocument;
  } finally {
    running--;
    waiting.values().next().value?.();
  }
}
