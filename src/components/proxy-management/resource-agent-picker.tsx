"use client";
import {useState} from "react";
import {AgentScopePicker, type AgentScopeOption} from "@/components/agent-scope-picker";
import {confirmDialog} from "@/components/confirm-dialog";
import {isKnownAgentId, type ProxyConfig, type ProxyTarget, type AgentId} from "@/types";
import {agentDirectory, compatibleRoutes, keyAssignable, keyEligible, directoryEntry} from "@/lib/agent-directory";
import {resourceChanges, type AgentResource} from "@/lib/agent-resource-scope";
import type {CredentialItem} from "./proxy-management-types";
import type {SaveAccess} from "./agent-access-wizard";
import styles from "./proxy-management.module.css";

/** 同一个适用下拉支持两类身份；涉及动态项时整批校验保存，纯预设沿用原有级联说明与同步。 */
export function ResourceAgentPicker({
  config,
  target,
  keys,
  resource,
  options,
  value,
  onPreset,
  onAccess,
}: {
  config: ProxyConfig;
  target: ProxyTarget;
  keys: CredentialItem[];
  resource: AgentResource;
  options: AgentScopeOption<AgentId>[];
  value: AgentId[];
  onPreset: (ids: AgentId[]) => Promise<void>;
  onAccess?: SaveAccess;
}) {
  const [message, setMessage] = useState("");
  const key = "key" in resource ? keys.find((k) => k.id === resource.key) : undefined;
  const custom = agentDirectory(config).filter(
    (entry) =>
      entry.kind === "custom" &&
      ("model" in resource
        ? compatibleRoutes(target, entry).some((r) => r.modelId === resource.model)
        : key && keyAssignable(key, target.id, entry) && compatibleRoutes(target, entry).length > 0),
  );
  const extra = custom
    .filter((entry) =>
      "model" in resource
        ? target.supportedModelScopes?.[resource.model]?.includes(entry.id)
        : key && keyEligible(key, target.id, entry),
    )
    .map((entry) => entry.id);
  const selected = [...value, ...extra];
  /** 授权新身份和默认迁移都列出实际值，不能从只勾选一项默默扩大权限。 */
  async function commit(next: string[]) {
    setMessage("");
    try {
      if (!onAccess || custom.every((entry) => next.includes(entry.id) === extra.includes(entry.id))) {
        await onPreset(next.filter(isKnownAgentId));
        return;
      }
      const bindings = resourceChanges(config, target, keys, resource, selected, next);
      const lines = bindings.map((row) => {
        const label = directoryEntry(config, row.id)?.label ?? row.id;
        return row.remove
          ? label + " 将解除此供应商的关联，其他供应商保持不变"
          : label +
              " · " +
              row.routes.map((r) => r.modelId + " / " + r.wireApi).join("、") +
              " · 默认模型 " +
              row.defaultModel +
              " · 默认密钥 " +
              (keys.find((k) => k.id === row.credentialId)?.label ?? "登录透传");
      });
      if (
        !(await confirmDialog({
          title: "确认调整 Agent 适用",
          message: lines.join("\n"),
          danger: bindings.some((b) => b.remove),
        }))
      )
        return;
      const result = await onAccess({bindings});
      setMessage(result.warning ?? (result.applied ? "" : "已保存，等待网关加载"));
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "调整失败");
    }
  }
  if (!options.length && !custom.length) return <small className={styles.scopeEmpty}>无兼容的已接入 Agent</small>;
  return (
    <>
      <AgentScopePicker
        value={selected}
        options={[...options, ...custom.map((entry) => ({id: entry.id, label: entry.label}))]}
        compact={"model" in resource}
        onConfirm={(ids) => void commit(ids)}
      />
      {message ? (
        <small role="alert" className={styles.errorText}>
          {message}
        </small>
      ) : null}
    </>
  );
}
