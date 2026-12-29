import {bindingDraft, needsKey, type AgentBinding} from "./agent-bindings";
import {boundIds, compatibleRoutes, directoryEntry, type DirectoryKey} from "./agent-directory";
import type {ProxyConfig, ProxyTarget} from "@/types";

export type AgentResource = {model: string} | {key: string};

/** 从资源行反推最小受影响关联。只变更该行，保留其它模型的协议子集和同一目标下其它 Agent 的默认。 */
export function resourceChanges(
  config: ProxyConfig,
  target: ProxyTarget,
  keys: DirectoryKey[],
  resource: AgentResource,
  current: string[],
  next: string[],
): AgentBinding[] {
  const edits: AgentBinding[] = [];
  for (const id of new Set([...current, ...next])) {
    if (current.includes(id) === next.includes(id)) continue;
    const entry = directoryEntry(config, id);
    if (!entry) throw new Error("Agent 已发生变化，请刷新");
    const bound = boundIds(config, id).includes(target.id);
    const adding = next.includes(id);
    const row = bindingDraft(entry, target, config, keys);
    if (bound && needsKey(target) && !row.credentialId) throw new Error("凭据未加载或权限已变化，请刷新后重试");
    if ("model" in resource) {
      const other = bound ? row.routes.filter((route) => route.modelId !== resource.model) : [];
      row.routes = adding
        ? [...other, ...compatibleRoutes(target, entry).filter((route) => route.modelId === resource.model)]
        : other;
      if (!row.routes.some((r) => r.modelId === row.defaultModel))
        row.defaultModel = target.supportedModels.find((m) => row.routes.some((r) => r.modelId === m)) ?? "";
    } else {
      const other = bound ? row.credentialIds.filter((key) => key !== resource.key) : [];
      row.credentialIds = adding ? [...other, resource.key] : other;
      if (!row.credentialIds.includes(row.credentialId)) row.credentialId = row.credentialIds[0] ?? "";
    }
    if (!row.routes.length || (needsKey(target) && !row.credentialIds.length)) {
      if (adding) throw new Error("请先在 Agent 接入页补齐可用模型和供应商密钥");
      row.remove = true;
    }
    if (!bound && !adding) continue;
    edits.push(row);
  }
  return edits;
}
