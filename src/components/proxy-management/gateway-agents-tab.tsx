"use client";

import {useEffect, useState} from "react";
import {Copy, KeyRound, Plus, RefreshCw} from "lucide-react";
import {confirmDialog} from "@/components/confirm-dialog";
import {MultiSelectFilter} from "@/components/multi-select-filter";
import {generateGatewayToken, gatewayStatus, routeChoices, routeKey} from "@/lib/gateway-agents/client";
import {dedicatedKey} from "@/lib/gateway-agents/grants";
import {resolveGatewayBaseUrl} from "@/lib/local-endpoints";
import {formatLocalDateTime} from "@/lib/local-time";
import {topLevelHref} from "@/lib/shared-selection";
import {useGlobalTimeZone} from "@/lib/timezone-preference";
import {
  GATEWAY_SCOPE_PREFIX,
  GATEWAY_ROUTE_LIMIT,
  isGatewayClientId,
  type GatewayAgent,
  type GatewayAgentPatch,
} from "@/proxy/gateway-agents";
import {buildGatewayModelId} from "@/proxy/gateway-prefix";
import type {ProxyConfig, ProxyTarget} from "@/types";
import type {CredentialItem} from "./proxy-management-types";
import styles from "./proxy-management.module.css";
import css from "./gateway-agents.module.css";

interface TabProps {
  target: ProxyTarget;
  config: ProxyConfig;
  credentials: CredentialItem[];
  busy: boolean;
  onApply: (patch: GatewayAgentPatch) => Promise<{applied?: boolean}>;
  onCreateKey: (input: {
    label: string;
    secret: string;
    rateMultiplier: number;
    agentScope: string[];
  }) => Promise<string | undefined>;
}

/** 支持手动选择的只读配置值。令牌只由创建或轮换后的内存状态传入。 */
function CopyValue({label, value}: {label: string; value: string}) {
  const [message, setMessage] = useState("");
  useEffect(() => setMessage(""), [value]);
  /** 仅在手动操作时使用剪贴板，拒绝访问时允许从只读框直接复制。 */
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setMessage("已复制");
    } catch {
      setMessage("请手动复制");
    }
  }
  return (
    <div className={css.copy}>
      <label className={styles.field}>
        <span>{label}</span>
        <input readOnly value={value} onFocus={(event) => event.currentTarget.select()} />
      </label>
      <button type="button" className={styles.secondaryButton} onClick={copy} aria-label={"复制" + label}>
        <Copy size={14} />
        {message || "复制"}
      </button>
    </div>
  );
}

/** 状态只代表上次应用版本和当前目标归属的最近会话，不宣称模型可用或代理在线。 */
function AgentStatus({agent, target, revision}: {agent: string; target: string; revision: number}) {
  useGlobalTimeZone();
  const [tick, refresh] = useState(0);
  const [summary, setSummary] = useState("读取接入状态…");
  const [time, setTime] = useState<string | null>();
  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    setSummary("读取接入状态…");
    setTime(undefined);
    gatewayStatus(agent, target, signal)
      .then((status) => {
        if (signal.aborted) return;
        setTime(status.lastSessionAt ?? null);
        setSummary(
          status.appliedRevision === revision
            ? "网关已加载配置"
            : (status.appliedRevision ?? 0) > revision
              ? "已有更新配置，请刷新页面"
              : "尚未确认加载",
        );
      })
      .catch(() => {
        if (!signal.aborted) setSummary("接入状态读取失败");
      });
    return () => controller.abort();
  }, [agent, target, revision, tick]);
  return (
    <div className={css.status}>
      <span>
        {summary}
        {time === undefined ? "" : time ? " · 此目标最近会话 " + formatLocalDateTime(time) : " · 此目标暂无会话记录"}
      </span>
      <button className={styles.textButton} type="button" onClick={() => refresh((t) => t + 1)}>
        <RefreshCw size={13} />
        刷新状态
      </button>
    </div>
  );
}

/** 把单个目标的授权草稿与服务端已生效的配置分开，切换目标或身份时丢弃草稿。 */
function GrantEditor({
  target,
  agent,
  credentials,
  busy,
  onCreateKey,
  submit,
}: Pick<TabProps, "target" | "credentials" | "busy" | "onCreateKey"> & {
  agent: GatewayAgent;
  submit: (patch: GatewayAgentPatch) => Promise<void>;
}) {
  const grant = agent.grants.find((item) => item.targetId === target.id);
  const choices = routeChoices(target);
  const keys = credentials.filter((item) => dedicatedKey(item, target.id, agent.id));
  const [selection, select] = useState<string[]>(() => grant?.routes.map(routeKey) ?? []);
  const [keyId, setKeyId] = useState(grant?.credentialId ?? "");
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState("");
  const [error, setError] = useState("");
  const routes = choices.filter((item) => selection.includes(item.value)).map((item) => item.route);
  const selectedKey = keys.find((item) => item.id === keyId);
  const exceeds = selection.length > GATEWAY_ROUTE_LIMIT;
  /** 保存只创建专用系统凭据，明确提交模型权限后才允许转发。 */
  async function saveKey() {
    setError("");
    try {
      const saved = await onCreateKey({
        label: agent.id + " 专用密钥",
        secret,
        agentScope: [GATEWAY_SCOPE_PREFIX + agent.id],
        rateMultiplier: 1,
      });
      if (saved) setKeyId(saved);
      setCreating(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "创建专用密钥失败");
    } finally {
      setSecret("");
    }
  }
  /** 替换授权覆盖的只是当前目标，只有已明确选中的模型协议对会被发送。 */
  async function saveGrant() {
    if (!selectedKey || !routes.length || exceeds) return;
    if (
      grant &&
      !(await confirmDialog({
        title: "更新授权",
        message: "替换这个供应商的授权，其他供应商保持不变。",
        confirmLabel: "确认更新",
      }))
    )
      return;
    await submit({action: "grant", id: agent.id, targetId: target.id, credentialId: selectedKey.id, routes});
  }
  /** 撤销即时收回引用，保留专用密钥和历史流量。 */
  async function revoke() {
    if (
      await confirmDialog({
        title: "撤销此供应商授权",
        message: agent.id + " 将无法再通过此目标发起新请求，专用密钥仍保留。",
        danger: true,
        confirmLabel: "确认撤销",
      })
    ) {
      await submit({action: "revoke", id: agent.id, targetId: target.id});
    }
  }
  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <div>
          <h3>供应商授权 · {target.name}</h3>
          <p>只允许选定的模型和协议。一个 Agent 可分别授权多个供应商。</p>
        </div>
        <span className={styles.defaultBadge}>{grant ? "已授权 " + grant.routes.length + " 项" : "本目标未授权"}</span>
      </header>
      {!choices.length ? (
        <p className={css.hint}>请先启用普通密钥模式的供应商，并添加有价格映射和明确协议的模型。订阅透传暂不支持。</p>
      ) : null}
      {target.billingChannel !== "subscription" && target.credentialMode !== "passthrough" ? (
        <>
          <div className={css.line}>
            <label className={styles.field}>
              <span>专用 API Key</span>
              <select value={selectedKey?.id ?? ""} disabled={busy} onChange={(event) => setKeyId(event.target.value)}>
                <option value="">选择仅供此 Agent 使用的密钥</option>
                {keys.map((key) => (
                  <option key={key.id} value={key.id}>
                    {key.label} · {key.fingerprintSuffix} · {key.id.slice(-6)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={busy}
              className={styles.secondaryButton}
              onClick={() => {
                setCreating(!creating);
                setError("");
                setSecret("");
              }}
            >
              <KeyRound size={15} />
              {creating ? "取消新增" : "新建专用密钥"}
            </button>
          </div>
          {creating ? (
            <form
              className={css.line}
              onSubmit={(event) => {
                event.preventDefault();
                void saveKey();
              }}
            >
              <label className={styles.field}>
                <span>供应商 API Key</span>
                <input
                  type="password"
                  autoComplete="off"
                  required
                  value={secret}
                  disabled={busy}
                  onChange={(event) => setSecret(event.target.value)}
                />
              </label>
              <button className={styles.secondaryButton} type="submit" disabled={busy || !secret.trim()}>
                保存到系统凭据库
              </button>
            </form>
          ) : null}
          {error ? (
            <p className={styles.errorText} role="alert">
              {error}
            </p>
          ) : null}
          {choices.length ? (
            <div className={css.line}>
              <MultiSelectFilter
                key={String(busy)}
                label="模型与协议"
                options={choices}
                selected={selection}
                onChange={select}
                explicitSelection
                searchPlaceholder="搜索模型或协议"
                triggerMinWidth={218}
              />
              <button
                className={styles.primaryButton}
                type="button"
                disabled={busy || creating || !selectedKey || !routes.length || exceeds}
                onClick={saveGrant}
              >
                {grant ? "更新授权" : "保存授权"}
              </button>
            </div>
          ) : null}
          {exceeds ? (
            <p className={styles.errorText} role="alert">
              每个目标最多选择 {GATEWAY_ROUTE_LIMIT} 项，请缩小选择范围。
            </p>
          ) : null}
        </>
      ) : null}
      {grant ? (
        <button className={styles.dangerTextButton} type="button" disabled={busy} onClick={revoke}>
          撤销此供应商授权
        </button>
      ) : null}
    </section>
  );
}

/** 连接信息只来自已保存授权；展示实际模型串和协议对应的 SDK 基地址。 */
function ConnectionGuide({agent, target, config}: Pick<TabProps, "target" | "config"> & {agent: GatewayAgent}) {
  const base = resolveGatewayBaseUrl(config.localProxyBaseUrl) + "/" + agent.id;
  const routes = agent.grants.find((grant) => grant.targetId === target.id)?.routes ?? [];
  return (
    <section className={styles.card}>
      <header className={styles.cardHeader}>
        <div>
          <h3>连接配置</h3>
          <p>把本地访问令牌填入客户端的 API Key。模型请求和响应会保存在本机。</p>
        </div>
      </header>
      {routes.some((item) => item.wireApi !== "messages") ? (
        <CopyValue value={base + "/v1"} label="OpenAI Base URL" />
      ) : null}
      {routes.some((item) => item.wireApi === "messages") ? (
        <CopyValue value={base} label="Anthropic Base URL" />
      ) : null}
      <CopyValue value={base + "/v1/models"} label="模型目录 GET" />
      {routes.map((route) => (
        <CopyValue
          key={routeKey(route)}
          label={route.wireApi + " 模型"}
          value={buildGatewayModelId(target.id, route.modelId)}
        />
      ))}
      <p className={css.hint}>
        请求使用 Authorization: Bearer 或 x-api-key。多轮对话请传 X-DeepAA-Session-Id，同轮复用
        X-DeepAA-Turn-Id。缺少会话标识时每个请求独立显示。
      </p>
      <div className={css.status}>
        <a href={topLevelHref("/sessions", {agent: agent.id, target: target.id})}>查看会话追踪</a>
        <a href={topLevelHref("/token-pricing", {agent: agent.id, target: target.id})}>查看 Token 价格</a>
      </div>
    </section>
  );
}

/** 自研 Agent 控制台只发送独占命令。令牌在创建或轮换成功后单次显示，不写入浏览器存储。 */
export function GatewayAgentsTab({config, target, credentials, busy, onApply, onCreateKey}: TabProps) {
  const agents = config.gatewayAgents ?? [];
  const [selected, select] = useState(agents[0]?.id);
  const [creating, setCreating] = useState(!agents.length);
  const [id, setId] = useState("");
  const [label, setLabel] = useState("");
  const [token, setToken] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const waiting = busy || pending;
  const agent = agents.find((item) => item.id === selected);
  /** 管理操作共享错误和忙状态，只有保存成功才更新本地一次性展示值。 */
  async function submit(patch: GatewayAgentPatch, issued?: string) {
    setPending(true);
    setError("");
    setMessage("");
    try {
      const result = await onApply(patch);
      if (issued) {
        setToken(issued);
        setCreating(false);
        select(patch.id);
        setId("");
        setLabel("");
      }
      setMessage(result.applied !== true ? "已保存，等待网关加载新版本。" : "已保存，网关已加载新版本。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "更新失败，请刷新再试");
    } finally {
      setPending(false);
    }
  }
  /** 随机令牌只生成在浏览器，命令只携带摘要。旧令牌在网关切换到新版后立即失效。 */
  async function issue(current?: GatewayAgent) {
    if (
      current &&
      !(await confirmDialog({
        title: "轮换访问令牌",
        message: "原令牌将在网关加载配置后失效，请同步更新客户端。",
        danger: true,
        confirmLabel: "确认轮换",
      }))
    )
      return;
    try {
      const {token: issued, tokenHash} = await generateGatewayToken();
      await submit(
        current ? {action: "rotate", id: current.id, tokenHash} : {action: "create", id, label, tokenHash},
        issued,
      );
    } catch {
      setError("无法生成安全令牌，请使用本机回环地址打开管理页面。");
    }
  }
  /** 停用和重新启用都作用于该身份的所有供应商，必须展示范围并由用户确认。 */
  async function toggle(current: GatewayAgent) {
    const action = current.enabled ? "停用" : "启用";
    if (
      await confirmDialog({
        title: action + "自研 Agent",
        message: action + " " + current.id + " 在全部供应商上的访问。",
        danger: current.enabled,
        confirmLabel: "确认" + action,
      })
    ) {
      await submit({action: "setEnabled", id: current.id, enabled: !current.enabled});
    }
  }
  /** 切换时清空一次性内容，防止错误地把旧令牌交给新身份。 */
  function switchAgent(next?: string) {
    setToken("");
    setError("");
    setMessage("");
    setCreating(!next);
    if (next) select(next);
  }
  return (
    <div className={styles.tabStack}>
      <section className={styles.card}>
        <header className={styles.cardHeader}>
          <div>
            <h3>自研 Agent</h3>
            <p>通过本机网关追踪模型请求、用量和费用。身份在所有供应商间通用。</p>
          </div>
          {agents.length ? (
            <button
              type="button"
              className={styles.secondaryButton}
              disabled={waiting}
              onClick={() => switchAgent(creating ? agent?.id : undefined)}
            >
              <Plus size={14} />
              {creating ? "取消创建" : "新增 Agent"}
            </button>
          ) : null}
        </header>
        {creating ? (
          <form
            className={css.line}
            onSubmit={(event) => {
              event.preventDefault();
              void issue();
            }}
          >
            <label className={styles.field}>
              <span>Agent ID</span>
              <input
                value={id}
                maxLength={32}
                required
                placeholder="research-agent"
                onChange={(event) => setId(event.target.value)}
              />
              <small>小写字母开头，可含数字和连字符，创建后固定。</small>
            </label>
            <label className={styles.field}>
              <span>显示名称</span>
              <input
                value={label}
                maxLength={64}
                required
                placeholder="研究助手"
                onChange={(event) => setLabel(event.target.value)}
              />
              <small>仅用于管理页面，可在客户端按 ID 追踪。</small>
            </label>
            <button
              type="submit"
              className={styles.primaryButton}
              disabled={waiting || !isGatewayClientId(id) || !label.trim()}
            >
              创建 Agent
            </button>
          </form>
        ) : agent ? (
          <>
            <div className={css.line}>
              <label className={styles.field}>
                <span>当前 Agent</span>
                <select value={agent.id} disabled={waiting} onChange={(event) => switchAgent(event.target.value)}>
                  {agents.map((item) => (
                    <option value={item.id} key={item.id}>
                      {item.label} · {item.id}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className={styles.secondaryButton} disabled={waiting} onClick={() => issue(agent)}>
                轮换令牌
              </button>
              <button type="button" className={styles.secondaryButton} disabled={waiting} onClick={() => toggle(agent)}>
                {agent.enabled ? "停用 Agent" : "启用 Agent"}
              </button>
            </div>
            <AgentStatus agent={agent.id} target={target.id} revision={config.revision ?? 1} />
            {!agent.enabled ? <p className={css.hint}>已停用，所有目标暂停访问。保存授权后仍需单独启用。</p> : null}
          </>
        ) : null}
        {creating && id && !isGatewayClientId(id) ? (
          <p className={styles.errorText}>ID 格式不正确或名称已保留。</p>
        ) : null}
        {token ? (
          <div className={css.token}>
            <CopyValue label="本地访问令牌" value={token} />
            <div className={css.status}>
              <strong>仅本次显示，请立即安全保存。丢失后需轮换。</strong>
              <button type="button" className={styles.textButton} onClick={() => setToken("")}>
                我已保存，隐藏令牌
              </button>
            </div>
          </div>
        ) : null}
        {message ? (
          <p role="status" className={css.hint}>
            {message}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className={styles.errorText}>
            {error}
          </p>
        ) : null}
      </section>
      {!creating && agent ? (
        <>
          <GrantEditor
            key={agent.id + ":" + config.revision}
            target={target}
            agent={agent}
            credentials={credentials}
            busy={waiting}
            onCreateKey={onCreateKey}
            submit={submit}
          />
          <ConnectionGuide key={agent.id} agent={agent} config={config} target={target} />
        </>
      ) : null}
    </div>
  );
}
