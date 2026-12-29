"use client";
import {useState, useEffect, type ReactNode} from "react";
import {X, Check, Plus} from "lucide-react";
import {AgentIdentityIcon} from "@/components/agent-identity-icon";
import {
  agentDirectory,
  compatibleRoutes,
  customEntry,
  boundIds,
  ALL_WIRES,
  keyAssignable,
  type DirectoryAgent,
} from "@/lib/agent-directory";
import {bindingDraft, needsKey, type AgentBinding, type AccessPatch} from "@/lib/agent-bindings";
import {generateGatewayToken} from "@/lib/gateway-agents/client";
import {
  GATEWAY_AGENT_LIMIT,
  GATEWAY_TARGET_LIMIT,
  ACCESS_BATCH_LIMIT,
  GATEWAY_ROUTE_LIMIT,
  isGatewayClientId,
} from "@/proxy/gateway-agents";
import type {ProxyConfig, ProxyTarget} from "@/types";
import type {CredentialItem} from "./proxy-management-types";
import {BindingFields, ProfileFields, pairKey, type ProfileDraft} from "./agent-access-fields";
import {CopyValue, ConnectionGuide, type CheckAccess} from "./agent-connection-guide";
import styles from "./proxy-management.module.css";
import css from "./agent-access.module.css";

export type SaveAccess = (command: AccessPatch) => Promise<{config: ProxyConfig; applied?: boolean; warning?: string}>;
export interface AccessContext {
  targetId?: string;
  agentId?: string;
  register?: boolean;
}
interface AccessProps extends AccessContext {
  config: ProxyConfig;
  credentials: CredentialItem[];
  busy: boolean;
  onClose: () => void;
  onSave: SaveAccess;
  onSetup: (targetId: string) => void;
  onManage?: (id: string) => void;
  onCheck?: CheckAccess;
}

/** 与供应商接入向导共用弹窗风格，避免多选弹层 Esc 同时关闭整个向导。 */
export function AgentDialog({
  title,
  description,
  children,
  actions,
  busy,
  onClose,
}: {
  title: string;
  description: string;
  children: ReactNode;
  actions: ReactNode;
  busy: boolean;
  onClose: () => void;
}) {
  useEffect(() => {
    /** 保存中或可关闭子层仍在时，外层不处理退出。 */
    function onKey(event: KeyboardEvent) {
      if (
        event.key === "Escape" &&
        !busy &&
        !document.querySelector(".msf-panel, .app-confirm-backdrop, [role=listbox]")
      )
        onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [busy, onClose]);
  return (
    <div className={styles.wizardBackdrop}>
      <section role="dialog" aria-modal="true" aria-label={title} className={styles.wizard + " " + css.dialog}>
        <header className={styles.wizardHeader}>
          <div>
            <h2>{title}</h2>
            <p>{description}</p>
          </div>
          <button type="button" className={styles.iconButton} aria-label="关闭" disabled={busy} onClick={onClose}>
            <X size={17} />
          </button>
        </header>
        <div className={styles.wizardBody + " " + css.stack}>{children}</div>
        <footer className={styles.wizardFooter}>{actions}</footer>
      </section>
    </div>
  );
}

/** 当前目标只能关联有共同协议、有效价格和模型的身份，透传通道保留原客户端边界。 */
function unavailable(entry: DirectoryAgent, target: ProxyTarget) {
  if (!entry.enabled) return "已停用";
  if (entry.kind === "custom" && !needsKey(target)) return "暂不支持登录透传";
  if (!compatibleRoutes({...target, enabled: true}, entry).length) return "无兼容的已定价模型";
  return "";
}

/** 统一向导。供应商入口固定目标、多选身份；全局入口固定身份、多选目标。 */
export function AgentAccessWizard({
  config,
  credentials,
  agentId,
  targetId,
  register,
  busy,
  onClose,
  onSave,
  onSetup,
  onManage,
  onCheck,
}: AccessProps) {
  const [initialRevision] = useState(config.revision);
  const [step, setStep] = useState<"pick" | "create" | "targets" | "bindings" | "confirm" | "done">(
    register ? "create" : agentId ? "targets" : "pick",
  );
  const [search, filter] = useState("");
  const [selected, setSelected] = useState<string[]>(agentId ? [agentId] : []);
  const [selectedTargets, chooseTargets] = useState<string[]>(targetId ? [targetId] : []);
  const [profile, setProfile] = useState<ProfileDraft>({id: "", label: "", protocols: [...ALL_WIRES]});
  const [creating, setCreating] = useState(register ?? false);
  const [drafts, setDrafts] = useState<AgentBinding[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{config: ProxyConfig; token?: string; message: string}>();
  const waiting = busy || pending;
  const target = config.targets.find((t) => t.id === targetId);
  const catalog = agentDirectory(config);
  const proposed = customEntry({...profile, enabled: true});
  const entries = selected.map((id) => catalog.find((a) => a.id === id) ?? proposed);
  const primary = entries[0];
  const linked = primary ? boundIds(config, primary.id) : [];
  const targetCount = new Set([...linked, ...selectedTargets]).size;
  const atCapacity = (config.gatewayAgents?.length ?? 0) >= GATEWAY_AGENT_LIMIT;
  const targetLimit = primary?.kind === "custom" ? GATEWAY_TARGET_LIMIT : ACCESS_BATCH_LIMIT;
  const count = primary?.kind === "custom" ? targetCount : selectedTargets.length;
  const validId = isGatewayClientId(profile.id) && !catalog.some((e) => e.id === profile.id);
  const [uploading, setUploading] = useState(false);
  const ok = !uploading && !!profile.label.trim() && validId && profile.protocols.length > 0;
  const grantable =
    drafts.length &&
    drafts.every((b) => {
      const t = config.targets.find((t) => t.id === b.targetId);
      return (
        t &&
        b.routes.length <= GATEWAY_ROUTE_LIMIT &&
        b.routes.some((r) => r.modelId === b.defaultModel) &&
        (!needsKey(t) || b.credentialIds.includes(b.credentialId))
      );
    });
  const issued = result?.config.gatewayAgents?.find((c) => c.id === profile.id);
  /** 进入编辑前建立每对关系的独立草稿，缺口留给用户补齐，不复制上一个身份的默认。 */
  function prepare(ids: string[], list: DirectoryAgent[]) {
    const next = list.flatMap((entry) =>
      ids.map((id) => {
        const t = config.targets.find((item) => item.id === id)!;
        const binding = bindingDraft(entry, {...t, enabled: true}, config, credentials);
        if (!t.enabled) binding.enableTarget = true;
        if (!config.agentConnections[entry.id]?.defaultTargetId && ids[0] === id) binding.makeDefault = true;
        return binding;
      }),
    );
    setDrafts(next);
    setError("");
    setStep("bindings");
  }
  /** 一个 Agent 同时只能选择一个默认供应商；其它 Agent 的默认选择保持不变。 */
  function update(row: AgentBinding) {
    setDrafts((current) =>
      current.map((b) =>
        pairKey(b) === pairKey(row) ? row : b.id === row.id && row.makeDefault ? {...b, makeDefault: false} : b,
      ),
    );
  }
  /** 单次提交整批关联和可选新身份，失败不在页面暴露未生效的令牌。 */
  async function finish() {
    if (waiting) return;
    setPending(true);
    setError("");
    try {
      const issued = creating ? await generateGatewayToken() : undefined;
      const payload: AccessPatch = {
        bindings: drafts,
        ...(issued ? {create: {action: "create", ...profile, tokenHash: issued.tokenHash}} : {}),
      };
      const saved = await onSave(payload);
      setResult({
        config: saved.config,
        token: issued?.token,
        message: saved.warning ?? (saved.applied ? "网关已加载新配置。" : "已保存，等待网关加载新配置。"),
      });
      setStep("done");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败，请重试");
    } finally {
      setPending(false);
    }
  }
  /** 从供应商现场新增时保留之前勾选的其它 Agent，不重复注册已有身份。 */
  function addCreated() {
    const picked = target ? [...selected.filter((id) => catalog.some((e) => e.id === id)), profile.id] : [profile.id];
    setSelected(picked);
    setCreating(true);
    if (target)
      prepare(
        [target.id],
        picked.map((id) => catalog.find((e) => e.id === id) ?? proposed),
      );
    else {
      chooseTargets([]);
      setStep("targets");
    }
  }
  /** 进入统一供应商选择，已绑定目标留在管理页，追加操作不触碰它们。 */
  function pick(item: DirectoryAgent) {
    if (target) {
      setSelected((current) =>
        current.includes(item.id) ? current.filter((id) => id !== item.id) : [...current, item.id],
      );
      return;
    }
    setCreating(false);
    setSelected([item.id]);
    chooseTargets([]);
    setStep("targets");
  }
  /** 回退时保留有效的选择，取消临时登记时丢弃尚未保存的新身份。 */
  function back() {
    setError("");
    if (step === "confirm") {
      setStep(drafts.length ? "bindings" : "targets");
      return;
    }
    if (step === "bindings" && !target) {
      setStep("targets");
      return;
    }
    if (creating && step !== "create") {
      setStep("create");
      return;
    }
    if (step === "create") {
      setCreating(false);
      setSelected(selected.filter((id) => catalog.some((a) => a.id === id)));
    }
    setStep("pick");
  }
  /** 按名称和 ID 过滤；已绑定的身份保留可见说明，不能重复勾选。 */
  function group(kind: DirectoryAgent["kind"]) {
    const items = catalog.filter(
      (a) => a.kind === kind && (a.label + " " + a.id).toLowerCase().includes(search.trim().toLowerCase()),
    );
    return (
      <>
        <strong>{kind === "preset" ? "预设 Agent" : "自定义 Agent"}</strong>
        <div className={css.grid}>
          {items.map((item) => {
            const ids = boundIds(config, item.id);
            const locked = !target
              ? ""
              : ids.includes(target.id)
                ? "已接入"
                : item.kind === "custom" && ids.length >= GATEWAY_TARGET_LIMIT
                  ? "已达供应商上限"
                  : selected.length >= ACCESS_BATCH_LIMIT && !selected.includes(item.id)
                    ? "请分批接入"
                    : unavailable(item, target);
            const names = config.targets.filter((t) => ids.includes(t.id)).map((t) => t.name);
            return (
              <button
                type="button"
                className={css.tile}
                key={item.id}
                disabled={!!locked}
                aria-pressed={selected.includes(item.id)}
                onClick={() =>
                  !target && onManage && (item.kind === "custom" || ids.length || !item.enabled)
                    ? onManage(item.id)
                    : pick(item)
                }
              >
                <AgentIdentityIcon entry={item} />
                <span>
                  <strong>{item.label}</strong>
                  <small>
                    {locked || (!item.enabled ? "已停用" : names.length ? "已关联 " + names.join("、") : "待接入")}
                  </small>
                </span>
                {selected.includes(item.id) ? <Check size={16} /> : null}
              </button>
            );
          })}
        </div>
      </>
    );
  }
  if (
    !result &&
    ((!pending && initialRevision !== config.revision) ||
      drafts.some((row) => !config.targets.some((t) => t.id === row.targetId)))
  ) {
    return (
      <AgentDialog
        title="接入范围已变更"
        description="配置已刷新，请重新选择 Agent 和供应商。"
        busy={waiting}
        onClose={onClose}
        actions={
          <button type="button" className={styles.primaryButton} onClick={onClose}>
            返回
          </button>
        }
      >
        <p role="alert" className={styles.errorText}>
          {error || "当前草稿已失效，没有覆盖其他窗口的配置。"}
        </p>
      </AgentDialog>
    );
  }
  const title =
    step === "done"
      ? "接入配置已保存"
      : step === "create"
        ? "新增自定义 Agent"
        : target
          ? "为 " + target.name + " 接入 Agent"
          : step === "pick"
            ? "接入 Agent"
            : "为 " + primary?.label + " 关联供应商";
  const nextLabel = step === "confirm" ? "确认接入" : step === "bindings" ? "核对配置" : "下一步";
  return (
    <AgentDialog
      title={title}
      description={
        step === "done"
          ? result!.message
          : (
              {
                pick: "选择已有身份，或新增兼容网关的客户端。",
                create: "填写客户端信息，支持第三方工具及自己开发的应用。",
                targets: "选择一个或多个供应商。只会修改本次所选的关系。",
                bindings: "逐项选择模型和密钥。默认值分别保存在各供应商下。",
                confirm: "检查本次将授予的全部权限，未列出的供应商保持原样。",
              } as const
            )[step]
      }
      busy={waiting}
      onClose={onClose}
      actions={
        <>
          {step !== "done" && step !== "pick" ? (
            <button className={styles.secondaryButton} type="button" disabled={waiting} onClick={back}>
              上一步
            </button>
          ) : (
            <span />
          )}
          {step === "done" ? (
            <button className={styles.primaryButton} onClick={onClose}>
              完成
            </button>
          ) : step === "pick" && !target ? (
            <button className={styles.secondaryButton} onClick={onClose}>
              关闭
            </button>
          ) : (
            <button
              className={styles.primaryButton}
              type="button"
              disabled={
                waiting ||
                (step === "pick" && !selected.length) ||
                (step === "create" && (!ok || (!!target && !!unavailable(proposed, target)))) ||
                (step === "targets" && !selectedTargets.length) ||
                (step === "bindings" && !grantable)
              }
              onClick={() => {
                if (step === "create") addCreated();
                else if (step === "pick" || step === "targets") prepare(selectedTargets, entries);
                else if (step === "bindings") setStep("confirm");
                else void finish();
              }}
            >
              {waiting ? "处理中…" : nextLabel}
            </button>
          )}
        </>
      }
    >
      {step === "pick" ? (
        <>
          <label className={styles.field}>
            <input
              type="search"
              aria-label="搜索 Agent"
              placeholder="搜索名称或 ID"
              value={search}
              onChange={(event) => filter(event.target.value)}
            />
          </label>
          {group("preset")}
          {group("custom")}
          {atCapacity ? <small role="status">已达 {GATEWAY_AGENT_LIMIT} 个自定义 Agent 上限。</small> : null}
          <button
            type="button"
            disabled={atCapacity}
            className={styles.secondaryButton}
            onClick={() => setStep("create")}
          >
            <Plus size={15} />
            新增自定义 Agent
          </button>
        </>
      ) : null}
      {step === "create" ? (
        <>
          <ProfileFields onLoading={setUploading} value={profile} onChange={setProfile} />
          {catalog.some((a) => a.id === profile.id) ? (
            <span className={styles.errorText}>ID 已存在，请选择已有 Agent。</span>
          ) : null}
          {target && unavailable(proposed, target) ? (
            <p className={css.warning}>{unavailable(proposed, target)}</p>
          ) : null}
        </>
      ) : null}
      {step === "targets" && primary ? (
        <>
          <small className={css.muted}>
            {primary.kind === "custom" ? "已关联及本次选择" : "本次选择"} {count} / {targetLimit} 个供应商
          </small>
          {config.targets.map((t) => {
            const locked = linked.includes(t.id)
              ? "已关联"
              : count >= targetLimit && !selectedTargets.includes(t.id)
                ? "已达选择上限"
                : unavailable(primary, t);
            const ready = !needsKey(t) || credentials.some((k) => keyAssignable(k, t.id, primary));
            return (
              <div className={css.row} key={t.id}>
                <label>
                  <input
                    type="checkbox"
                    disabled={!!locked}
                    checked={selectedTargets.includes(t.id)}
                    onChange={(event) =>
                      chooseTargets(
                        event.target.checked ? [...selectedTargets, t.id] : selectedTargets.filter((id) => id !== t.id),
                      )
                    }
                  />
                  {t.name} · {t.id}
                </label>
                <small>{locked || (!ready ? "待配置密钥" : t.enabled ? "可接入" : "确认后启用")}</small>
                {!ready || locked === "无兼容的已定价模型" ? (
                  <button className={styles.textButton} onClick={() => onSetup(t.id)}>
                    完善供应商
                  </button>
                ) : null}
              </div>
            );
          })}
          <button type="button" className={styles.secondaryButton} onClick={() => onSetup("")}>
            {config.targets.length ? "添加其他供应商" : "先添加供应商"}
          </button>
          {creating ? (
            <small className={css.muted}>
              添加或完善供应商会离开向导。需要保留新身份时，可先仅创建身份，稍后从供应商的「Agent 接入」选择它。
            </small>
          ) : null}
          {creating && !selectedTargets.length ? (
            <button
              type="button"
              className={styles.textButton}
              disabled={waiting}
              onClick={() => {
                setDrafts([]);
                setStep("confirm");
              }}
            >
              仅创建身份，稍后关联
            </button>
          ) : null}
        </>
      ) : null}
      {step === "bindings" || step === "confirm"
        ? drafts.map((row) => {
            const entry = entries.find((item) => item.id === row.id)!;
            const t = config.targets.find((item) => item.id === row.targetId)!;
            return step === "bindings" ? (
              <div key={pairKey(row)} className={css.box}>
                <BindingFields
                  credentials={credentials}
                  value={row}
                  onChange={update}
                  agent={entry}
                  target={t}
                  onSetup={onSetup}
                />
                <label>
                  <input
                    type="checkbox"
                    checked={row.makeDefault}
                    disabled={row.makeDefault && !config.agentConnections[row.id]?.defaultTargetId}
                    onChange={(event) => update({...row, makeDefault: event.target.checked})}
                  />
                  设为 {entry.label} 的默认供应商
                </label>
                {row.routes.length > GATEWAY_ROUTE_LIMIT ? (
                  <p role="alert">每个目标最多选择 {GATEWAY_ROUTE_LIMIT} 个模型协议对。</p>
                ) : null}
              </div>
            ) : (
              <section className={css.box} key={pairKey(row)}>
                <strong>
                  {entry.label} · {t.name}
                  {row.makeDefault ? " · 默认供应商" : ""}
                  {row.enableTarget ? " · 将启用" : ""}
                </strong>
                <span>
                  默认模型 {row.defaultModel} ·{" "}
                  {needsKey(t) ? "默认密钥 " + credentials.find((k) => k.id === row.credentialId)?.label : "登录透传"}
                </span>
                <small className={css.muted}>
                  可用模型与协议　{row.routes.map((r) => r.modelId + " / " + r.wireApi).join("、")}
                </small>
                <small className={css.muted}>
                  可用密钥　
                  {row.credentialIds.map((id) => credentials.find((k) => k.id === id)?.label).join("、") || "无需密钥"}
                </small>
              </section>
            );
          })
        : null}
      {step === "confirm" && creating ? (
        <p>
          将创建 {profile.label}（{profile.id}），并生成一把 DeepAA API Key。
        </p>
      ) : null}
      {result ? (
        <>
          <p>已保存 {drafts.length} 组供应商关联。</p>
          {result.token ? (
            <>
              <CopyValue label="DeepAA API Key" value={result.token} />
              <p className={css.warning}>仅本次显示。请安全保存后关闭，遗失可重新生成。</p>
            </>
          ) : null}
          {issued && issued.grants.length ? (
            <ConnectionGuide
              agent={issued}
              config={result.config}
              target={
                result.config.targets.find(
                  (t) => t.id === result.config.agentConnections[issued.id]?.defaultTargetId,
                ) ?? result.config.targets[0]!
              }
              token={result.token}
              onCheck={onCheck}
            />
          ) : null}
        </>
      ) : null}
      {error ? (
        <p role="alert" className={styles.errorText}>
          {error}
        </p>
      ) : null}
    </AgentDialog>
  );
}
