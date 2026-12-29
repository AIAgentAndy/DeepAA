import {jsonResponse} from "@/lib/app-state";
import {resolveDeepaaDataDir} from "@/lib/data-paths";
import {getDeepaaDatabase} from "@/lib/db/connection";
import {loadAnalyticsDashboard} from "@/lib/db/analytics-queries";
import {resolveDashboardRange} from "@/lib/analytics/range";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 保留显式 limit；未指定时各维度在查询层分别使用自己的有界默认，避免静默丢弃自定义身份。 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  try {
    const limit=url.searchParams.has("limit")?Number(url.searchParams.get("limit")):undefined;
    if(limit!==undefined&&(!Number.isSafeInteger(limit)||limit<1))return jsonResponse({error:"无效的条数上限"},400);
    const range = resolveDashboardRange({
      start: url.searchParams.get("start") ?? undefined,
      end: url.searchParams.get("end") ?? undefined,
      timezone: url.searchParams.get("timezone") ?? undefined,
      now: url.searchParams.get("now") ?? undefined,
    });
    const data = await loadAnalyticsDashboard(getDeepaaDatabase(resolveDeepaaDataDir()), {
      start: range.range.start,
      end: range.range.end,
      granularity: range.granularity,
      bucketStep: range.bucketStep,
      bucketCount: range.bucketCount,
      timezone: range.timezone,
      now: url.searchParams.get("now") ?? undefined,
      limit,
    });
    return jsonResponse(data);
  } catch (error) {
    return jsonResponse({error: error instanceof Error ? error.message : "Dashboard 查询失败"}, 400);
  }
}
