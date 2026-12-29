"use client";
import {useEffect, useState} from "react";
import {Plus} from "lucide-react";
import {confirmDialog} from "@/components/confirm-dialog";
import {AgentIdentityIcon} from "@/components/agent-identity-icon";
import type {ProxyConfig} from "@/types";
import type {GatewayAgentPatch} from "@/proxy/gateway-agents";
import {bindingDraft, type AgentBinding, needsKey} from "@/lib/agent-bindings";
import {boundIds, directoryEntry} from "@/lib/agent-directory";
import {generateGatewayToken} from "@/lib/gateway-agents/client";
import {AgentDialog, type SaveAccess} from "./agent-access-wizard";
import {ProfileFields, BindingFields, type ProfileDraft} from "./agent-access-fields";
import {AgentStatus, ConnectionGuide, CopyValue, type CheckAccess} from "./agent-connection-guide";
import type {CredentialItem} from "./proxy-management-types";
import styles from "./proxy-management.module.css";
import css from "./agent-access.module.css";

interface Props {
  id: string;
  targetId?: string;
  config: ProxyConfig;
  credentials: CredentialItem[];
  busy: boolean;
  onClose: () => void;
  onAdd: () => void;
  onSetup: (id: string) => void;
  onSave: SaveAccess;
  onPatch: (patch: GatewayAgentPatch) => Promise<{applied?: boolean}>;
  onCheck: CheckAccess;
}

/** 以单个身份查看全部供应商。每次编辑仅保存选中的一对，切换默认不会重置其它目标设置。 */
export function AgentManager({
  id,
  targetId,
  config,
  credentials,
  busy,
  onClose,
  onAdd,
  onSetup,
  onSave,
  onPatch,
  onCheck,
}: Props) {
  const entry = directoryEntry(config, id);
  const client = config.gatewayAgents?.find((a) => a.id === id);
  const ids = boundIds(config, id);
  const defaultId = config.agentConnections[id]?.defaultTargetId;
  const [selected, setSelected] = useState(targetId ?? defaultId);
  const target =
    config.targets.find((t) => ids.includes(t.id) && t.id === selected) ??
    config.targets.find((t) => ids.includes(t.id));
  const [pane, show] = useState<"resources" | "profile" | "guide">(targetId && client ? "guide" : "resources");
  const [draft, edit] = useState<AgentBinding>();
  const [version, setVersion] = useState(config.revision);
  const [form, update] = useState<ProfileDraft>({
    id,
    label: entry?.label ?? "",
    protocols: [...(entry?.protocols ?? [])],
    icon: entry?.icon,
  });
  const [issued, setIssued] = useState("");
  const [message, notice] = useState("");
  const [pending, wait] = useState(false);
  const [uploading, setUploading] = useState(false);
  const disabled = busy || pending || uploading;
  // 服务端版本变化（包括 409 重读）时失效旧表单，用户必须基于最新资料编辑。
  useEffect(() => {
    if (client) setProfileFromServer();
    /** 只恢复服务器已验证的基础字段，不使用旧编辑缓存覆盖外部修改。 */
    function setProfileFromServer() {
      if (client)
        update({
          id,
          label: client.label,
          protocols: client.protocols ?? [...(entry?.protocols ?? [])],
          icon: client.icon,
        });
    }
  }, [config.revision, id]);

  if (!entry) return null;
  /** 串行保存，区分“写入成功”和“本机已加载”。冲突时丢弃旧编辑，避免重试覆盖他人改动。 */
  async function save(action: () => Promise<{applied?: boolean; warning?: string}>) {
    wait(true);
    notice("");
    try {
      const result = await action();
      edit(undefined);
      notice(result.warning ?? (result.applied ? "已保存，网关已加载新配置。" : "已保存，等待网关加载。"));
    } catch (cause) {
      notice(cause instanceof Error ? cause.message : "更新失败");
    } finally {
      wait(false);
    }
  }
  /** 轮换范围覆盖此身份的全部供应商；仅在成功后一次性展示。 */
  async function rotate() {
    if (
      !(await confirmDialog({
        title: "轮换 DeepAA API Key",
        message: "原 Key 将对所有供应商失效，请同步更新客户端。",
        danger: true,
        confirmLabel: "确认轮换",
      }))
    )
      return;
    await save(async () => {
      const {token, tokenHash} = await generateGatewayToken();
      const result = await onPatch({action: "rotate", id, tokenHash});
      setIssued(token);
      show("guide");
      return result;
    });
  }
  /** 解除默认目标前要求切换；最后一个目标可以直接解除，身份和历史不删除。 */
  async function unbind(binding: AgentBinding) {
    if (
      !(await confirmDialog({
        title: "解除供应商关联",
        message: "仅撤销当前供应商的访问，保留身份、密钥和历史。",
        danger: true,
        confirmLabel: "确认解除",
      }))
    )
      return;
    await save(() => onSave({bindings: [{...binding, remove: true}]}));
  }
  /** 只在实际准备编辑时关联本次版本，外部变更后不能复用旧草稿。 */
  function begin(binding: AgentBinding) {
    setVersion(config.revision);
    edit(binding);
    notice("");
  }
  return (
    <AgentDialog
      title={entry.label}
      description={
        entry.id + " · " + (entry.kind === "custom" ? "自定义 Agent" : "预设 Agent") + " · " + ids.length + " 个供应商"
      }
      busy={disabled}
      onClose={onClose}
      actions={
        <>
          <button type="button" className={styles.secondaryButton} disabled={disabled} onClick={onClose}>
            关闭
          </button>
          {pane === "profile" ? (
            <button
              className={styles.primaryButton}
              type="button"
              disabled={disabled || !form.label.trim() || !form.protocols.length}
              onClick={() => save(() => onPatch({action: "profile", ...form}))}
            >
              保存基础信息
            </button>
          ) : null}
          {pane === "resources" && draft ? (
            <button
              type="button"
              className={styles.primaryButton}
              disabled={
                disabled ||
                version !== config.revision ||
                !draft.routes.length ||
                !draft.defaultModel ||
                (!!target && needsKey(target) && !draft.credentialId)
              }
              onClick={() => save(() => onSave({bindings: [draft]}))}
            >
              保存关联
            </button>
          ) : null}
        </>
      }
    >
      <nav className={css.row} aria-label="Agent 管理">
        <div className={css.actions}>
          <AgentIdentityIcon entry={entry} />
          {(["resources", "profile", "guide"] as const)
            .filter((item) => client || item === "resources")
            .map((item) => (
              <button
                key={item}
                disabled={disabled}
                type="button"
                className={pane === item ? styles.primaryButton : styles.secondaryButton}
                onClick={() => {
                  show(item);
                  edit(undefined);
                  notice("");
                }}
              >
                {{resources: "供应商与模型", profile: "基础信息", guide: "接入配置"}[item]}
              </button>
            ))}
        </div>
        {entry.enabled ? (
          <button className={styles.textButton} type="button" disabled={disabled} onClick={onAdd}>
            <Plus size={14} />
            关联更多供应商
          </button>
        ) : null}
      </nav>
      {message ? (
        <p role="status" className={css.muted}>
          {message}
        </p>
      ) : null}
      {pane === "resources" ? (
        <>
          {!ids.length ? <p className={css.muted}>尚未关联供应商。通过「关联更多供应商」选择模型和已有密钥。</p> : null}
          {config.targets
            .filter((t) => ids.includes(t.id))
            .map((t) => {
              const value = bindingDraft(entry, t, config, credentials);
              const isDefault = t.id === defaultId;
              return (
                <section className={css.box} key={t.id}>
                  <div className={css.row}>
                    <strong>
                      {t.name} {isDefault ? "· 默认供应商" : ""}
                    </strong>
                    <div className={css.actions}>
                      {!isDefault ? (
                        <button
                          type="button"
                          disabled={disabled || !t.enabled || (needsKey(t) && !value.credentialId)}
                          className={styles.textButton}
                          onClick={() => save(() => onSave({bindings: [{...value, makeDefault: true}]}))}
                        >
                          设为默认供应商
                        </button>
                      ) : null}
                      <button
                        type="button"
                        disabled={disabled}
                        className={styles.textButton}
                        onClick={() => {
                          setSelected(t.id);
                          if (draft?.targetId === t.id) edit(undefined);
                          else begin(value);
                        }}
                      >
                        {draft?.targetId === t.id ? "取消编辑" : "管理"}
                      </button>
                      <button
                        type="button"
                        disabled={disabled || (isDefault && ids.length > 1)}
                        title={isDefault && ids.length > 1 ? "请先切换默认供应商" : undefined}
                        className={styles.dangerTextButton}
                        onClick={() => unbind(value)}
                      >
                        解除关联
                      </button>
                    </div>
                  </div>
                  <span className={css.muted}>
                    {new Set(value.routes.map((r) => r.modelId)).size} 个模型 · 默认模型{" "}
                    {t.development?.defaultModels?.[id] || "待配置"} ·{" "}
                    {needsKey(t)
                      ? "默认密钥 " +
                        (credentials.find((k) => k.id === t.development?.defaultCredentials?.[id])?.label ?? "待配置")
                      : "登录透传"}
                  </span>
                  {draft?.targetId === t.id ? (
                    version === config.revision ? (
                      <BindingFields
                        target={t}
                        agent={entry}
                        credentials={credentials}
                        value={draft}
                        onChange={edit}
                        onSetup={onSetup}
                      />
                    ) : (
                      <p role="alert">配置已刷新，请取消并重新编辑。</p>
                    )
                  ) : null}
                </section>
              );
            })}
        </>
      ) : null}
      {client && pane === "profile" ? (
        <>
          <ProfileFields key={config.revision} onLoading={setUploading} editing value={form} onChange={update} />
          <p className={css.muted}>缩小协议范围前请先解除对应模型授权。修改图标或名称不影响历史 ID。</p>
          <button
            type="button"
            disabled={disabled}
            className={styles.secondaryButton}
            onClick={async () => {
              if (
                await confirmDialog({
                  title: client.enabled ? "停用 Agent" : "启用 Agent",
                  message: "此操作影响该身份在全部供应商上的访问。",
                  danger: client.enabled,
                  confirmLabel: client.enabled ? "确认停用" : "确认启用",
                })
              )
                await save(() => onPatch({action: "setEnabled", id, enabled: !client.enabled}));
            }}
          >
            {client.enabled ? "停用 Agent" : "启用 Agent"}
          </button>
        </>
      ) : null}
      {client && pane === "guide" ? (
        <>
          <div className={css.row}>
            <strong>DeepAA API Key</strong>
            <button type="button" className={styles.secondaryButton} disabled={disabled} onClick={rotate}>
              轮换 Key
            </button>
          </div>
          {issued ? (
            <>
              <CopyValue key={client.tokenHash} label="DeepAA API Key" value={issued} />
              <button className={styles.textButton} onClick={() => setIssued("")}>
                我已保存，隐藏 Key
              </button>
            </>
          ) : null}
          {target ? (
            <>
              <label className={styles.field}>
                <span>查看供应商</span>
                <select value={target.id} onChange={(e) => setSelected(e.target.value)}>
                  {config.targets
                    .filter((t) => ids.includes(t.id))
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                </select>
              </label>
              <AgentStatus agent={id} target={target.id} revision={config.revision ?? 1} />
              <ConnectionGuide
                key={target.id + ":" + client.tokenHash}
                target={target}
                agent={client}
                config={config}
                token={issued}
                onCheck={onCheck}
              />
            </>
          ) : (
            <p>请先关联供应商。</p>
          )}
        </>
      ) : null}
    </AgentDialog>
  );
}
