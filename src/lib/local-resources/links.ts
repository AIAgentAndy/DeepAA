/** 渲染门槛同时约束服务端引用提取，超出时两端均保留原文。 */
export const MARKDOWN_CHAR_LIMIT = 200_000;
export const MAX_INLINE_IMAGES = 4;
export const RESOURCE_ID = /^[0-9a-f]{32}$/;
export type ResourceKind = "document" | "image";
export interface ResourceLinks {
  links: Record<string, string>;
  candidateCount: number;
  processedCount: number;
  limited: boolean;
}
export interface DirectoryGrant {id: string; path: string}
export interface LocalDocument {
  path: string;
  text: string;
  resources: ResourceLinks;
  rawHref?: string;
}

/** 仅识别可预览后缀，协议、文件真实性和访问权仍由服务端独立判定。 */
export function resourceKind(path: string): ResourceKind | undefined {
  if (/\.(?:md|markdown|mdown|mkd)$/i.test(path)) return "document";
  if (/\.(?:png|jpe?g|webp)$/i.test(path)) return "image";
}

/**
 * Markdown AST 保留原 URL，渲染端常已转义中文和反斜杠。两端都只解一次，
 * 不把远程 file 主机、UNC、协议相对地址或自定义协议当成本机文件。
 */
export function localLink(value: string): string | undefined {
  if (!value || value.length > 8192) return;
  let key: string;
  try {
    key = decodeURIComponent(value.split(/[?#]/, 1)[0]).replaceAll("\\", "/");
  } catch {
    return;
  }
  if (/^file:/i.test(key)) {
    if (!/^file:\/\/(?:localhost)?\//i.test(key)) return;
    key = key.replace(/^file:\/\/(?:localhost)?/i, "").replace(/^\/([A-Za-z]:\/)/, "$1");
  }
  if (!key || key.length > 2048 || key.startsWith("//") || /[\u0000-\u001F\u007F]/.test(key)
    || key.replace(/^[A-Za-z]:\//, "").includes(":")) return;
  return key;
}

/** 只有明确的本机绝对路径能从模型输出独立定位，文档内相对路径另有父目录。 */
export function absoluteLocalLink(key: string): boolean {
  return /^(?:~?\/|[A-Za-z]:\/)/.test(key);
}
