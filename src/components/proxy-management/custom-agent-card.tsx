"use client";
import {useState} from "react";
import {AgentIdentityIcon} from "@/components/agent-identity-icon";
import {confirmDialog} from "@/components/confirm-dialog";
import {bindingDraft, selectDefaultCredential, type AgentBinding} from "@/lib/agent-bindings";
import {boundIds, type DirectoryAgent} from "@/lib/agent-directory";
import type {ProxyConfig, ProxyTarget} from "@/types";
import type {CredentialItem} from "./proxy-management-types";
import type {SaveAccess} from "./agent-access-wizard";
import styles from "./proxy-management.module.css";
import css from "./agent-access.module.css";

/** 复用 Agent 卡片样式和按目标默认项，动态身份只暴露网关管理能力。 */
export function CustomAgentCard({
  entry,
  target,
  config,
  credentials,
  onSave,
  onManage,
  busy,
}: {
  entry: DirectoryAgent;
  target: ProxyTarget;
  config: ProxyConfig;
  credentials: CredentialItem[];
  onSave: SaveAccess;
  onManage: (id: string) => void;
  busy: boolean;
}) {
  const [message, setMessage] = useState("");
  const row = bindingDraft(entry, target, config, credentials);
  const models = [...new Set(row.routes.map((r) => r.modelId))];
  const keys = credentials.filter((key) => key.targetId === target.id && row.credentialIds.includes(key.id));
  const needsSwitch = row.makeDefault && boundIds(config, entry.id).length > 1;
  /** 下拉仅改当前组合，实际读到新配置才显示生效。最后一项撤销仍保留全局身份。 */
  async function change(edit: Partial<AgentBinding>) {
    if (!edit.remove && !row.credentialId) {
      setMessage("凭据未加载或权限已变化，请刷新后重试");
      return;
    }
    if (
      edit.remove &&
      !(await confirmDialog({
        title: "解除供应商关联",
        message: "移除 " + entry.label + " 在 " + target.name + " 的模型访问，保留历史记录与密钥。",
        danger: true,
      }))
    )
      return;
    try {
      const result = await onSave({bindings: [{...row, ...edit}]});
      setMessage(result.warning ?? (result.applied ? "" : "配置已保存，等待网关加载"));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "保存失败");
    }
  }
  return (
    <section aria-label={entry.label} className={styles.card + " " + styles.agentConnectionCard}>
      <header className={styles.agentCardHeaderV5}>
        <div className={styles.agentCardIdentityV5}>
          <AgentIdentityIcon entry={entry} />
          <div className={styles.agentCardIdentityCopyV5}>
            <div className={styles.titleWithBadge}>
              <h3>{entry.label}</h3>
              <span className={styles.badge}>{entry.enabled ? "自定义" : "已停用"}</span>
              {row.makeDefault ? <span className={styles.badgeDefault}>当前默认供应商</span> : null}
            </div>
            <p className={styles.agentCardDescriptionV5}>
              {entry.id} · 已授权 {models.length} 个模型
            </p>
          </div>
        </div>
        <div className={styles.inlineActions}>
          {!row.makeDefault ? (
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={busy}
              onClick={() => void change({makeDefault: true})}
            >
              设为默认供应商
            </button>
          ) : null}
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={busy || needsSwitch}
            title={needsSwitch ? "请先切换默认供应商" : undefined}
            onClick={() => void change({remove: true})}
          >
            解除绑定
          </button>
          <button type="button" className={styles.primaryButton} onClick={() => onManage(entry.id)}>
            接入配置
          </button>
        </div>
      </header>
      <div className={css.columns}>
        <label className={styles.field}>
          <span>默认模型</span>
          <select
            disabled={busy}
            value={target.development?.defaultModels?.[entry.id] ?? ""}
            onChange={(event) => void change({defaultModel: event.target.value})}
          >
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <label className={styles.field}>
          <span>默认密钥</span>
          <select
            disabled={busy}
            value={target.development?.defaultCredentials?.[entry.id] ?? ""}
            onChange={(event) => void change(selectDefaultCredential(row, event.target.value, keys))}
          >
            {keys.map((k) => (
              <option key={k.id} value={k.id}>
                {k.label} · {k.fingerprintSuffix}
              </option>
            ))}
          </select>
        </label>
      </div>
      {message ? (
        <p role="alert" className={styles.errorText}>
          {message}
        </p>
      ) : null}
    </section>
  );
}
