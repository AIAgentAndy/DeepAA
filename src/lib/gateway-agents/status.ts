import type {DeepaaDatabase} from "@/lib/db/sqlite-driver";

/** 仅展示该目标归属的最近一个会话结束时间，不能据此推断跨目标的最后一次模型请求。 */
export function gatewaySessionStatus(db: DeepaaDatabase, agent: string, target: string) {
  const lastSessionAt = db
    .prepare(
      `SELECT end_time FROM agent_sessions INDEXED BY idx_sessions_target_agent_latest
     WHERE target_id=? AND agent_name=? ORDER BY end_time DESC,id DESC LIMIT 1`,
    )
    .pluck()
    .get(target, agent) as string | undefined;
  const count = lastSessionAt ? 1 : 0;
  return {lastSessionAt, candidateCount: count, processedCount: count, limited: false};
}
