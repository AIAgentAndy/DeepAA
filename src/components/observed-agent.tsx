"use client";

import {createContext, useContext, useEffect, useState, type ReactNode} from "react";
import {usePathname} from "next/navigation";
import {agentDisplayName} from "@/lib/agent-display";
import {AgentIdentityIcon} from "./agent-identity-icon";
import css from "./observed-agent.module.css";

type Badge = {id: string; label: string; icon?: string};
const Names = createContext<ReadonlyMap<string, Badge>>(new Map());

/** 每个数据页共用一次有界目录读取。改名只改变显示，筛选值、历史指纹和链接仍用稳定 ID。 */
export function ObservedAgentProvider({children}: {children: ReactNode}) {
  const path = usePathname();
  const [names, setNames] = useState<ReadonlyMap<string, Badge>>(new Map());
  useEffect(() => {
    if (!["/sessions", "/export", "/token-pricing", "/dashboard", "/"].includes(path)) return;
    const controller = new AbortController();
    fetch("/api/gateway-agents/labels", {signal: controller.signal, cache: "no-store"})
      .then(async (result) => {
        if (!result.ok) return;
        const {items} = (await result.json()) as {items: Badge[]};
        if (!controller.signal.aborted && Array.isArray(items))
          setNames(new Map(items.slice(0, 64).map((item) => [item.id, item])));
      })
      .catch(() => {
        /* 名称增强不影响历史数据回放。 */
      });
    return () => controller.abort();
  }, [path]);
  return <Names.Provider value={names}>{children}</Names.Provider>;
}

/** 用于图表等只接受纯文字的展示面。 */
export function useObservedAgents() {
  return useContext(Names);
}

/** 只替换动态身份展示；保留旧客户端的原有文案与选择行为。 */
export function ObservedAgent({id, fallback}: {id: string; fallback?: string}) {
  const entry = useObservedAgents().get(id);
  return entry ? (
    <span className={css.name} title={id}>
      <AgentIdentityIcon entry={entry} />
      {entry.label}
    </span>
  ) : (
    <>{fallback ?? agentDisplayName(id)}</>
  );
}
