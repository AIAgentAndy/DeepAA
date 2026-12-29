import type {DeepaaDatabase} from "./sqlite-driver";

type QuotaScope = {targetId: string; credentialId?: string | null} | {afterTargetId: string};

/**
 * 同一次成功同步的全部窗口共用 captured_at 且在同一事务写入。
 * 只在最新非空批次内挑选窗口，失败或空响应沿用上次快照，历史窗口留作审计。
 * 派生缓存按目标逐个跳到索引首行，避免遍历各目标的历史快照。
 */
export function latestPlanQuotaBatch(db: DeepaaDatabase, scope: QuotaScope) {
  const seek = "afterTargetId" in scope;
  const credential = seek ? undefined : scope.credentialId;
  const key = seek ? scope.afterTargetId : scope.targetId;
  return db.prepare(`
    SELECT target_id AS targetId, captured_at AS capturedAt, provider_type AS providerType
    FROM plan_quota_snapshots INDEXED BY idx_plan_quota_target_time
    WHERE target_id ${seek ? ">" : "="} ?
      ${credential === undefined ? "" : "AND credential_id IS ?"}
    ORDER BY target_id ASC, captured_at DESC, id DESC LIMIT 1
  `).get(key, ...(credential === undefined ? [] : [credential])) as
    {targetId: string; capturedAt: string; providerType: string} | undefined;
}
