/**
 * 额度差分估算策略（纯函数层）。
 *
 * 设计文档：docs/额度差分估算回填机制设计文档.md（2026-09-29 用户确认）。
 * 职责：快照配对校验、周期价值计算（时间份额假设）、按请求市价份额分摊；
 * 全部无 IO、可穷举单测。编排与落库见 ./backfill.ts。
 *
 * 核心公式：
 *   周期价值（CNY）= 月费(CNY) × 窗口天数/30 × (ΔUsed ÷ Total)
 *   每行估算 nano = 周期价值 nano × (本行 reference_cost ÷ Σ周期内待补写行 reference_cost)
 * 满耗极限自检：一周用满 → 周期成本 = 月费×7/30，一个月各周累计 = 月费。
 */

/** 已通过配对校验的快照（backfill 聚合批次后的形态）。 */
export interface PairedQuotaSnapshot {
  windowLabel: string;
  used: number;
  total: number;
  resetAt: string;
  capturedAt: string;
}

/** 周期内待补写账本行（backfill 归集后传入）。 */
export interface BackfillCandidate {
  exchangeId: string;
  capturedAt: string;
  referenceCostNano: number;
}

export interface QuotaDeltaAllocationInput {
  monthlyFee: number;
  feeCurrency: "CNY" | "USD";
  /** 月费 USD 时的入账汇率（CNY 月费传 1）。 */
  fxUsdCny: number;
  windowDays: number;
  /** 周期起点快照（早）。 */
  earlier: PairedQuotaSnapshot;
  /** 周期终点快照（晚），须与 earlier 同窗口同 reset_at。 */
  later: PairedQuotaSnapshot;
  /** 待补写行（含无市价行，策略内过滤），按 capturedAt 升序。 */
  candidates: ReadonlyArray<BackfillCandidate>;
  /** 单次回填行数上限（防大事务），超出按 capturedAt 顺延下轮。 */
  maxRows: number;
  /**
   * 本差分段全部应归属行的市价聚合（2026-10-09 截断守恒）：分母 = pending 行 +
   * 本段（periodFrom/periodTo 相同）已补写行，跨轮重跑份额稳定、总额守恒。
   * 缺省回退「当前候选集内市价总和」（纯函数单测口径）。
   */
  marketTotalNano?: number;
}

export interface QuotaDeltaRowAllocation {
  exchangeId: string;
  capturedAt: string;
  referenceCostNano: number;
  /** 本行市价占周期内待补写行市价总和的份额（0~1）。 */
  share: number;
  nano: number;
}

export type QuotaDeltaAllocation =
  | {
      status: "skip";
      reason: "non_positive_delta" | "no_market_cost" | "no_candidates";
      windowLabel: string;
      periodFrom: string;
      periodTo: string;
    }
  | {
      status: "estimated";
      windowLabel: string;
      periodFrom: string;
      periodTo: string;
      currency: "CNY" | "USD";
      /** 入账汇率（CNY=1）。 */
      fx: number;
      monthlyFee: number;
      windowDays: number;
      usedFrom: number;
      usedTo: number;
      total: number;
      deltaUsed: number;
      /** 周期价值（人民币 nano）。 */
      periodValueNano: number;
      rows: QuotaDeltaRowAllocation[];
      /** 因行数上限顺延到下轮的行数（含无市价不参与者之外的待补写行）。 */
      deferredRows: number;
    };

/** 上游以整秒表示重置时刻，观测偶有秒级往返偏移，不能因此多结算一轮。 */
const RESET_TOLERANCE_MS = 5_000;

/** 同一窗口、重置时刻在容差内、观测严格递增才可计算差分。 */
export function canPairQuotaSnapshots(
  earlier: {windowLabel: string; resetAt: string | null | undefined},
  later: {windowLabel: string; resetAt: string | null | undefined; capturedAt: string},
  earlierCapturedAt: string,
): boolean {
  if (earlier.windowLabel !== later.windowLabel) return false;
  if (!earlier.resetAt || !later.resetAt || earlierCapturedAt >= later.capturedAt) return false;
  return Math.abs(Date.parse(earlier.resetAt) - Date.parse(later.resetAt)) <= RESET_TOLERANCE_MS;
}

/** 单个同步批次。缺少锚窗或该批有更长窗口时用空值隔开两段历史。 */
export interface QuotaBatch {
  capturedAt: string;
  used: number | null;
  total: number | null;
  resetAt: string | null;
}

/**
 * 仅保留最新连续的一段证据。用本周期首批的重置时刻吸收小幅抖动，避免逐批漂移。
 * 下批观测已跨过旧终点且属于不重叠的新窗口，才允许闭旧窗和开新窗。
 * 其余变化（停用、提前改期、闲置时终点滑动）只重建基线，不虚构已耗百分比。
 */
export function continuousQuotaHistory(
  rows: readonly QuotaBatch[], windowLabel: string, windowDays: number,
) {
  const duration = windowDays * 86_400_000;
  const batches: PairedQuotaSnapshot[] = [];
  let interruptedAt: string | undefined;
  for (const row of rows) {
    const {used, total, capturedAt, resetAt} = row;
    const observed = Date.parse(capturedAt);
    const end = resetAt ? Date.parse(resetAt) : NaN;
    if (!resetAt || !(end > observed && end - duration <= observed + RESET_TOLERANCE_MS)
      || used === null || used < 0 || total === null || !(total > 0)) {
      batches.length = 0;
      interruptedAt = capturedAt;
      continue;
    }
    const next = {windowLabel, used, total, capturedAt, resetAt};
    const previous = batches.at(-1);
    if (previous) {
      const oldEnd = Date.parse(previous.resetAt);
      if (canPairQuotaSnapshots(previous, next, previous.capturedAt)) {
        next.resetAt = previous.resetAt;
      } else if (observed >= oldEnd && end - duration >= oldEnd - RESET_TOLERANCE_MS) {
        // 相邻周期的边界也可能相差一两秒，统一到旧终点，消除重复或遗漏区间。
        if (Math.abs(end - duration - oldEnd) <= RESET_TOLERANCE_MS) {
          next.resetAt = new Date(oldEnd + duration).toISOString();
        }
      } else {
        batches.length = 0;
        interruptedAt = previous.capturedAt;
      }
    }
    batches.push(next);
  }
  return {batches, interruptedAt};
}

export function computeQuotaDeltaAllocation(input: QuotaDeltaAllocationInput): QuotaDeltaAllocation {
  const {earlier, later} = input;
  const base = {
    windowLabel: later.windowLabel,
    periodFrom: earlier.capturedAt,
    periodTo: later.capturedAt,
  };
  const deltaUsed = later.used - earlier.used;
  if (!(deltaUsed > 0) || !(later.total > 0)) {
    return {status: "skip", reason: "non_positive_delta", ...base};
  }
  const marketRows = input.candidates.filter(row => row.referenceCostNano > 0);
  if (marketRows.length === 0) {
    return {status: "skip", reason: input.candidates.length === 0 ? "no_candidates" : "no_market_cost", ...base};
  }
  /* 行数上限：按 capturedAt 升序取前 N（candidates 已升序），其余顺延下轮。
     份额分母优先用全量聚合（截断续跑守恒）；缺省回退候选集内总和。
     deferredRows 只统计本轮未更新的 pending 行（聚合含已补写行，不参与该口径）。 */
  const bounded = marketRows.slice(0, input.maxRows);
  const marketTotal = input.marketTotalNano !== undefined && input.marketTotalNano > 0
    ? input.marketTotalNano
    : bounded.reduce((sum, row) => sum + row.referenceCostNano, 0);
  const deferredRows = marketRows.length - bounded.length;
  const fx = input.feeCurrency === "USD" ? (Number.isFinite(input.fxUsdCny) && input.fxUsdCny > 0 ? input.fxUsdCny : 1) : 1;
  const feeCny = input.monthlyFee * fx;
  const periodValueNano = Math.round(feeCny * 1e9 * (input.windowDays / 30) * (deltaUsed / later.total));
  const rows: QuotaDeltaRowAllocation[] = bounded.map(row => {
    const share = row.referenceCostNano / marketTotal;
    return {
      exchangeId: row.exchangeId,
      capturedAt: row.capturedAt,
      referenceCostNano: row.referenceCostNano,
      share,
      nano: Math.round(periodValueNano * share),
    };
  });
  return {
    status: "estimated",
    ...base,
    currency: input.feeCurrency,
    fx,
    monthlyFee: input.monthlyFee,
    windowDays: input.windowDays,
    usedFrom: earlier.used,
    usedTo: later.used,
    total: later.total,
    deltaUsed,
    periodValueNano,
    rows,
    deferredRows,
  };
}

/** 普通差分和闭窗残差共用份额及段键，但残差只能展示末次观测和假设的中点。 */
export function buildQuotaDeltaDetail(
  allocation: Extract<QuotaDeltaAllocation, {status: "estimated"}>,
  row: QuotaDeltaRowAllocation,
  residualPercent?: number,
): string {
  return JSON.stringify({
    ...(residualPercent === undefined ? {
      consumedBasis: "quota_delta", usedFrom: allocation.usedFrom, usedTo: allocation.usedTo,
      deltaUsed: allocation.deltaUsed,
    } : {
      consumedBasis: "reset_residual", usedTo: allocation.usedFrom, midpointPercent: residualPercent,
    }),
    monthlyFee: allocation.monthlyFee,
    currency: allocation.currency,
    windowLabel: allocation.windowLabel,
    windowDays: allocation.windowDays,
    total: allocation.total,
    periodFrom: allocation.periodFrom,
    periodTo: allocation.periodTo,
    requestCount: allocation.rows.length,
    shareOfMarketCost: row.share,
    fxUsdCny: allocation.currency === "USD" ? allocation.fx : undefined,
  });
}
