import {ProxyConfigStore} from "@/proxy-config";
export const dynamic = "force-dynamic";

/** 数据页只需自定义显示名与已验证缩略图，不下发授权、校验摘要或任何凭据。 */
export async function GET() {
  const store = new ProxyConfigStore();
  await store.init();
  const items = (store.getConfig().gatewayAgents ?? []).map(({id, label, icon}) => ({id, label, icon}));
  return Response.json(
    {items, candidateCount: items.length, processedCount: items.length, limited: false},
    {headers: {"cache-control": "no-store"}},
  );
}
