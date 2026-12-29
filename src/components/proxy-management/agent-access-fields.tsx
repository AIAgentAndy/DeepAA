"use client";
import {useState, useEffect, useRef, type Dispatch, type SetStateAction} from "react";
import {agentIcon} from "@/lib/gateway-agents/icon";
import {AgentIdentityIcon} from "@/components/agent-identity-icon";
import {MultiSelectFilter} from "@/components/multi-select-filter";
import {
  compatibleRoutes,
  keyAssignable,
  keyEligible,
  type DirectoryAgent,
  WIRE_LABELS,
  ALL_WIRES,
} from "@/lib/agent-directory";
import {type AgentBinding, needsKey, selectDefaultCredential} from "@/lib/agent-bindings";
import {routeKey} from "@/lib/gateway-agents/client";
import {gatewayOwner, isGatewayClientId} from "@/proxy/gateway-agents";
import type {ProxyTarget, WireApi} from "@/types";
import type {CredentialItem} from "./proxy-management-types";
import styles from "./proxy-management.module.css";
import css from "./agent-access.module.css";

export interface ProfileDraft {
  id: string;
  label: string;
  protocols: WireApi[];
  icon?: string;
}

/** 创建时按可识别的英文词生成路径，非拉丁名称保留手工输入入口。 */
function suggestedId(name: string) {
  return name
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, 32);
}

/** 注册和后续编辑共用同一张基础信息表，既有 ID 固定，防止历史链路分裂。 */
export function ProfileFields({
  value,
  onChange,
  editing = false,
  onLoading,
}: {
  value: ProfileDraft;
  onChange: Dispatch<SetStateAction<ProfileDraft>>;
  editing?: boolean;
  onLoading?: (pending: boolean) => void;
}) {
  const [iconError, showError] = useState("");
  const [loading, setLoading] = useState(false);
  const sequence = useRef(0);
  useEffect(
    () => () => {
      sequence.current++;
      onLoading?.(false);
    },
    [onLoading],
  );
  /** 清除文件控件的原路径；失败保留旧图标，不覆盖已有身份。 */
  async function upload(file: File) {
    const current = ++sequence.current;
    setLoading(true);
    onLoading?.(true);
    showError("");
    try {
      const icon = await agentIcon(file);
      if (current === sequence.current) onChange((latest) => ({...latest, icon}));
    } catch (cause) {
      if (current === sequence.current) showError(cause instanceof Error ? cause.message : "图片解码失败");
    } finally {
      if (current === sequence.current) {
        setLoading(false);
        onLoading?.(false);
      }
    }
  }
  return (
    <div className={css.stack}>
      <div className={css.row}>
        <div className={css.actions}>
          <AgentIdentityIcon entry={{label: value.label, icon: value.icon}} />
          <label className={styles.secondaryButton}>
            {loading ? "缩放中…" : "上传图标"}
            <input
              hidden
              type="file"
              aria-label="上传图标"
              accept="image/png,image/jpeg,image/webp"
              disabled={loading}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void upload(file);
              }}
            />
          </label>
          {value.icon ? (
            <button
              type="button"
              className={styles.textButton}
              disabled={loading}
              onClick={() => onChange({...value, icon: undefined})}
            >
              移除图标
            </button>
          ) : null}
        </div>
        <small className={css.muted}>可选 · PNG、JPG、WebP，最多 1 MiB</small>
      </div>
      {iconError ? (
        <span className={styles.errorText} role="alert">
          {iconError}
        </span>
      ) : null}
      <div className={css.columns}>
        <label className={styles.field}>
          <span>Agent 名称</span>
          <input
            autoFocus
            placeholder="SmartTicket"
            maxLength={64}
            value={value.label}
            onChange={(event) => {
              const label = event.target.value;
              onChange({
                ...value,
                label,
                id: !editing && (!value.id || value.id === suggestedId(value.label)) ? suggestedId(label) : value.id,
              });
            }}
          />
        </label>
        <label className={styles.field}>
          <span>Agent ID</span>
          <input
            placeholder="smart-ticket"
            maxLength={32}
            value={value.id}
            readOnly={editing}
            onChange={(event) => onChange({...value, id: event.target.value})}
          />
        </label>
      </div>
      <p className={css.muted}>ID 用于网关地址和历史统计，创建后固定。以小写字母开头，支持数字和连字符。</p>
      {value.id && !isGatewayClientId(value.id) ? (
        <span role="alert" className={styles.errorText}>
          ID 格式不正确或名称已保留。
        </span>
      ) : null}
      <fieldset className={css.protocols}>
        <legend>客户端支持的协议</legend>
        {ALL_WIRES.map((wire) => (
          <label key={wire}>
            <input
              type="checkbox"
              checked={value.protocols.includes(wire)}
              onChange={(e) =>
                onChange({
                  ...value,
                  protocols: e.target.checked ? [...value.protocols, wire] : value.protocols.filter((v) => v !== wire),
                })
              }
            />
            {WIRE_LABELS[wire]}
          </label>
        ))}
      </fieldset>
    </div>
  );
}

/** 组合键稳定区分同名模型的不同供应商与协议，便于局部保存与逐对确认。 */
export function pairKey(row: Pick<AgentBinding, "targetId" | "id">) {
  return row.id + "/" + row.targetId;
}

/** 每个供应商与身份组合独立编辑，预设按模型整组选，自定义保留逐协议限制。 */
export function BindingFields({
  agent,
  target,
  credentials,
  value,
  onChange,
  onSetup,
}: {
  agent: DirectoryAgent;
  target: ProxyTarget;
  credentials: CredentialItem[];
  value: AgentBinding;
  onChange: (v: AgentBinding) => void;
  onSetup: (id: string) => void;
}) {
  const compatible = compatibleRoutes({...target, enabled: true}, agent);
  const keys = credentials.filter((key) => keyAssignable(key, target.id, agent));
  const ordinary = keys.filter((key) => !gatewayOwner(key.agentScope));
  const dedicated = keys.filter((key) => gatewayOwner(key.agentScope));
  const preset = agent.kind === "preset";
  const modelChoices = preset
    ? [...new Set(compatible.map((r) => r.modelId))].map((modelId) => ({value: modelId, label: modelId}))
    : compatible.map((route) => ({value: routeKey(route), label: route.modelId + " · " + route.wireApi}));
  const models = [...new Set(value.routes.map((r) => r.modelId))];
  const selectedKeys = ordinary.filter((key) => value.credentialIds.includes(key.id));
  /** 保留有效的显式默认项，被移出集合时只从剩余已勾选项中预选。 */
  function chooseModels(ids: string[]) {
    const routes = compatible.filter((route) => ids.includes(preset ? route.modelId : routeKey(route)));
    onChange({
      ...value,
      routes,
      defaultModel: routes.some((r) => r.modelId === value.defaultModel)
        ? value.defaultModel
        : (routes[0]?.modelId ?? ""),
    });
  }
  /** 密钥多选只产生草稿，已有凭据补授权随最终确认统一提交。 */
  function chooseKeys(ids: string[]) {
    onChange({
      ...value,
      credentialIds: dedicated.some((k) => k.id === value.credentialId) ? [...ids, value.credentialId] : ids,
      credentialId:
        ids.includes(value.credentialId) || dedicated.some((k) => k.id === value.credentialId)
          ? value.credentialId
          : (ids[0] ?? ""),
    });
  }
  return (
    <section className={css.box} aria-label={agent.label + " · " + target.name}>
      <strong>
        {agent.label} · {target.name}
      </strong>
      {!target.enabled ? <span className={css.warning}>确认时将同时启用该供应商。</span> : null}
      <div className={css.columns}>
        <div className={css.stack}>
          <MultiSelectFilter
            label={preset ? "可用模型" : "模型与协议"}
            options={modelChoices}
            selected={preset ? models : value.routes.map(routeKey)}
            onChange={chooseModels}
            explicitSelection
            triggerMinWidth={210}
          />
          <label className={styles.field}>
            <span>默认模型</span>
            <select value={value.defaultModel} onChange={(e) => onChange({...value, defaultModel: e.target.value})}>
              {!models.length ? <option value="">请至少选择一个模型</option> : null}
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
        </div>
        {needsKey(target) ? (
          <div className={css.stack}>
            {ordinary.length ? (
              <MultiSelectFilter
                label="可用密钥"
                options={ordinary.map((k) => ({value: k.id, label: k.label + " · " + k.fingerprintSuffix}))}
                selected={selectedKeys.map((k) => k.id)}
                explicitSelection
                triggerMinWidth={210}
                onChange={chooseKeys}
              />
            ) : (
              <button className={styles.secondaryButton} type="button" onClick={() => onSetup(target.id)}>
                去补充供应商密钥
              </button>
            )}
            <label className={styles.field}>
              <span>默认密钥</span>
              <select
                value={value.credentialId}
                onChange={(e) => onChange(selectDefaultCredential(value, e.target.value, keys))}
              >
                {!value.credentialId ? <option value="">请选择已有密钥</option> : null}
                {selectedKeys.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.label} · {k.fingerprintSuffix}
                  </option>
                ))}
                {dedicated.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.label} · 旧版专用 · {k.fingerprintSuffix}
                  </option>
                ))}
              </select>
            </label>
            {dedicated.length ? (
              <small className={css.muted}>旧版专用密钥仅在明确设为默认时使用，不会自动接管。</small>
            ) : null}
          </div>
        ) : (
          <p className={css.muted}>本机登录透传，无需系统密钥。</p>
        )}
      </div>
      {selectedKeys.some((k) => !keyEligible(k, target.id, agent)) ? (
        <p className={css.muted}>
          确认后将允许 {agent.label} 复用{" "}
          {selectedKeys
            .filter((k) => !keyEligible(k, target.id, agent))
            .map((k) => k.label)
            .join("、")}
          。
        </p>
      ) : null}
    </section>
  );
}
