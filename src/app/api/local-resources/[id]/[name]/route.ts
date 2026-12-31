import {getResource} from "@/lib/local-resources/gateway";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 使用 Markdown 后缀的原文地址供浏览器及用户自选扩展读取。 */
export async function GET(request: Request, context: {params: Promise<{id: string; name: string}>}) {
  return getResource(request, await context.params);
}
