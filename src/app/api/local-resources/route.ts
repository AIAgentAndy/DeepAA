import {getDevelopmentLaunchService} from "@/lib/development-launch/service";
import {getResource, postResource} from "@/lib/local-resources/gateway";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 只读授权列表或已登记的单个本地资源。 */
export function GET(request: Request) {
  return getResource(request);
}

/** 复用已有 macOS / Windows 目录选择与单飞保护，不接受前端路径。 */
export function POST(request: Request) {
  return postResource(request, () => getDevelopmentLaunchService().selectDirectory());
}
