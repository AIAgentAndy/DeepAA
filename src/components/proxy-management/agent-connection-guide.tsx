"use client";
import {useEffect, useState} from "react";
import {Copy, RefreshCw} from "lucide-react";
import {gatewayStatus, routeKey} from "@/lib/gateway-agents/client";
import {resolveGatewayBaseUrl} from "@/lib/local-endpoints";
import {formatLocalDateTime} from "@/lib/local-time";
import {topLevelHref} from "@/lib/shared-selection";
import {useGlobalTimeZone} from "@/lib/timezone-preference";
import type {GatewayAgent} from "@/proxy/gateway-agents";
import {buildGatewayModelId} from "@/proxy/gateway-prefix";
import type {ProxyConfig, ProxyTarget} from "@/types";
import styles from "./proxy-management.module.css";
import css from "./gateway-agents.module.css";
export type CheckAccess = (
  id: string,
  token: string,
) => Promise<{processedCount: number; candidateCount: number; limited: boolean}>;

/** 支持手动选择的只读配置值。令牌只由创建或轮换后的内存状态传入。 */
export function CopyValue({label, value}: {label: string; value: string}) {
  const [visible, setVisible] = useState(false);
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
        <input
          type={label === "DeepAA API Key" && !visible ? "password" : "text"}
          autoComplete="off"
          readOnly
          value={value}
          onFocus={(event) => event.currentTarget.select()}
        />
      </label>
      {label === "DeepAA API Key" ? (
        <button type="button" className={styles.textButton} onClick={() => setVisible(!visible)}>
          {visible ? "隐藏" : "显示"}
        </button>
      ) : null}
      <button type="button" className={styles.secondaryButton} onClick={copy} aria-label={"复制" + label}>
        <Copy size={14} />
        {message || "复制"}
      </button>
    </div>
  );
}

/** 状态只代表上次应用版本和当前目标归属的最近会话，不宣称模型可用或代理在线。 */
export function AgentStatus({agent, target, revision}: {agent: string; target: string; revision: number}) {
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

/** 只展示已授权路由。默认模型用于生成配置，客户端仍可显式选择其它已授权模型。 */
export function ConnectionGuide({
  agent,
  target,
  config,
  token,
  onCheck,
}: {
  agent: GatewayAgent;
  target: ProxyTarget;
  config: ProxyConfig;
  token?: string;
  onCheck?: CheckAccess;
}) {
  const [typed, setTyped] = useState("");
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");
  const base = resolveGatewayBaseUrl(config.localProxyBaseUrl) + "/" + agent.id;
  const grant = agent.grants.find((g) => g.targetId === target.id);
  const preferred = target.development?.defaultModels?.[agent.id];
  const model = grant?.routes.find((r) => r.modelId === preferred);
  const url = model?.wireApi === "messages" ? base : base + "/v1";
  const modelId = model ? buildGatewayModelId(target.id, model.modelId) : "";
  const key = token || typed.trim();
  /** 只访问本地目录；禁用、未授权、超时和未知结果不显示验证成功。 */
  async function check() {
    if (!onCheck) return;
    setChecking(true);
    try {
      const result = await onCheck(agent.id, key);
      setMessage(
        result.limited
          ? "目录受限，仅核对 " + result.processedCount + " / " + result.candidateCount + " 个模型"
          : "已验证 · 本地网关认证通过，" + result.processedCount + " 个可用模型。未调用上游。",
      );
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "连接检查失败");
    } finally {
      setChecking(false);
      setTyped("");
    }
  }
  /** 只在用户明确点击后写到系统剪贴板，未提供令牌时不生成虚假配置。 */
  async function copyConfig() {
    try {
      await navigator.clipboard.writeText(JSON.stringify({baseURL: url, apiKey: key, model: modelId}, null, 2));
      setMessage("已复制接入配置，含 DeepAA API Key，请妥善保管。");
    } catch {
      setMessage("浏览器未允许复制，请手动填写。");
    }
  }
  if (!agent.enabled) return <p>已停用，请先启用此 Agent。</p>;
  if (!grant || !model) return <p>请先关联供应商并设置默认模型。</p>;
  return (
    <section className={styles.card}>
      <h3>接入配置 · {target.name}</h3>
      <p className={css.hint}>
        将以下地址和模型填写到客户端，使用此 Agent 自己的 DeepAA API Key。请求和响应保存在本机。
      </p>
      {grant.routes.some((r) => r.wireApi !== "messages") ? (
        <CopyValue label="OpenAI Base URL" value={base + "/v1"} />
      ) : null}
      {grant.routes.some((r) => r.wireApi === "messages") ? (
        <CopyValue label="Anthropic Base URL" value={base} />
      ) : null}
      <CopyValue label={"默认模型 · " + model.wireApi} value={modelId} />
      {!token ? (
        <label className={styles.field}>
          <span>DeepAA API Key · 已隐藏</span>
          <input
            type="password"
            autoComplete="off"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            placeholder="检查连接或复制完整配置时粘贴已有 Key"
          />
        </label>
      ) : null}
      <div className={css.line}>
        <button type="button" disabled={!key} className={styles.secondaryButton} onClick={copyConfig}>
          复制接入配置
        </button>
        {onCheck ? (
          <button type="button" disabled={checking || !key} className={styles.primaryButton} onClick={check}>
            {checking ? "正在检查…" : "检查连接"}
          </button>
        ) : null}
      </div>
      {message ? (
        <p className={css.hint} role="status">
          {message}
        </p>
      ) : null}
      <details>
        <summary>查看可用模型（全部供应商）</summary>
        {agent.grants.map((g) => (
          <details key={g.targetId}>
            <summary>
              {config.targets.find((t) => t.id === g.targetId)?.name} · {g.routes.length} 项
            </summary>
            {g.routes.map((route) => (
              <CopyValue
                key={routeKey(route)}
                value={buildGatewayModelId(g.targetId, route.modelId)}
                label={route.wireApi + " 模型"}
              />
            ))}
          </details>
        ))}
      </details>
      <details>
        <summary>高级配置与开发者说明</summary>
        <CopyValue label="模型目录 GET" value={base + "/v1/models"} />
        <p className={css.hint}>
          用 Bearer 或 x-api-key 认证。多轮请求携带 X-DeepAA-Session-Id，同一轮使用相同的 X-DeepAA-Turn-Id，子线程可传
          X-DeepAA-Thread-Id 和 X-DeepAA-Parent-Thread-Id。没有会话标识时按请求隔离。
        </p>
      </details>
      <div className={css.status}>
        <a href={topLevelHref("/sessions", {agent: agent.id, target: target.id})}>查看会话追踪</a>
        <a href={topLevelHref("/token-pricing", {agent: agent.id, target: target.id})}>查看 Token 价格</a>
      </div>
    </section>
  );
}
