"use client";
import {useState, useEffect} from "react";
import {SimpleDialog} from "@/components/simple-dialog";
import {AgentIdentityIcon} from "@/components/agent-identity-icon";
import {useGlobalTimeZone} from "@/lib/timezone-preference";
import {formatLocalDateTime} from "@/lib/local-time";
import {topLevelHref} from "@/lib/shared-selection";
import {resolveAnalyticsRange} from "@/lib/analytics/range";
import {formatCnyMoney} from "@/lib/money-display";
import {boundIds, type DirectoryAgent} from "@/lib/agent-directory";
import type {ProxyConfig} from "@/types";
import type {loadAgentOverview} from "@/lib/db/analytics-queries";
import css from "./agent-overview.module.css";

/** 点开后按全局时区加载该身份的今日汇总。关闭、换身份与切时区均终止旧查询。 */
export function AgentOverview({
  entry,
  config,
  onClose,
}: {
  entry: DirectoryAgent;
  config: ProxyConfig;
  onClose: () => void;
}) {
  const {iana} = useGlobalTimeZone();
  const [tick, refresh] = useState(0);
  const [stats, setStats] = useState<ReturnType<typeof loadAgentOverview>>();
  const [error, showError] = useState(false);
  const {id} = entry;
  useEffect(() => {
    setStats(undefined);
    showError(false);
    const {range} = resolveAnalyticsRange({preset: "today", timezone: iana});
    const controller = new AbortController();
    const query = new URLSearchParams({agent: id, start: range.start, end: range.end});
    fetch("/api/gateway-agents/overview?" + query, {signal: controller.signal, cache: "no-store"})
      .then((response) => {
        if (!response.ok) throw new Error("OVERVIEW_UNAVAILABLE");
        return response.json();
      })
      .then((data) => {
        if (!controller.signal.aborted) setStats(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) showError(true);
      });
    return () => controller.abort();
  }, [id, iana, tick]);
  const ids = boundIds(config, id);
  return (
    <SimpleDialog
      icon={<AgentIdentityIcon entry={entry} />}
      title={entry.label}
      description={id + " · 自定义 Agent · 今日观测"}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="secondary-button" onClick={() => refresh((t) => t + 1)}>
            刷新
          </button>
          <a className={css.link} href={"/proxy-management?manageAgent=" + encodeURIComponent(id)}>
            管理接入配置
          </a>
        </>
      }
    >
      <div className={css.body}>
        {error ? (
          <p role="alert">暂时无法读取观测数据，请重试。</p>
        ) : stats ? (
          <>
            <div className={css.metrics}>
              <div>
                模型请求<strong>{stats.requestCount.toLocaleString()}</strong>
              </div>
              <div>
                Token<strong>{stats.totalTokens.toLocaleString()}</strong>
              </div>
              <div>
                今日消费
                <strong>
                  {formatCnyMoney(stats.costNano / 1e9, stats.costNano && stats.costNano < 10000000 ? 6 : 2)}
                </strong>
              </div>
            </div>
            <small>
              最近活动　{stats.lastActivity ? formatLocalDateTime(stats.lastActivity) : "暂无记录"} ·
              小时汇总可能稍有延迟
            </small>
            {stats.limited ? (
              <p role="status">
                受限预览，候选至少 {stats.candidateCount} 行，包含最新 {stats.processedCount - 1} 行汇总。
              </p>
            ) : null}
            {stats.pending || stats.unpriced ? (
              <p>
                费用不完整，{stats.pending} 条套餐估算待补，{stats.unpriced} 条未定价。
              </p>
            ) : null}
          </>
        ) : (
          <p>正在读取今日汇总…</p>
        )}
        <strong>关联供应商</strong>
        {config.targets
          .filter((t) => ids.includes(t.id))
          .map((t) => (
            <div key={t.id} className={css.target}>
              <span>
                {t.name}
                {t.id === config.agentConnections[id]?.defaultTargetId ? " · 默认" : ""}
              </span>
              <span>
                {t.supportedModels.filter((m) => t.supportedModelScopes?.[m]?.includes(id)).length} 个模型 ·{" "}
                {t.development?.defaultModels?.[id]}
              </span>
            </div>
          ))}
        <nav className={css.nav}>
          <a href={topLevelHref("/sessions", {agent: id})}>会话追踪</a>
          <a href={topLevelHref("/export", {agent: id})}>交互内容</a>
          <a href={topLevelHref("/token-pricing", {agent: id})}>Token 价格</a>
        </nav>
      </div>
    </SimpleDialog>
  );
}
