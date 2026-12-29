/**
 * 生产构建后的隔离验收。仅使用临时 HOME、临时数据库、随机回环端口和内存模拟供应商。
 * 浏览器不会生成系统密钥，专用凭据由夹具预置，后端创建路径另有 Fake Store 集成测试。
 */
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as delay} from "node:timers/promises";
import {fileURLToPath} from "node:url";
import {chromium} from "playwright";

const root = fileURLToPath(new URL("../", import.meta.url));
const sandbox = await mkdtemp(join(tmpdir(), "deepaa-agents-"));
const data = join(sandbox, "data");
const helper = join(sandbox, "helper.mjs");
const host = "127.0.0.1";
const targetId = "deepseek.com";
const agents = [
  {id: "testagent", name: "课堂助手", model: "deepseek-flash", wire: "responses", path: "responses"},
  {id: "research-agent", name: "研究助手", model: "research-chat", wire: "chat_completions", path: "chat/completions"},
];
const children = [];
const hits = [];
const issues = [];
let browser;
let page;
let db;

/** 构造无真实账户信息的可计费响应，请求上限也在接收过程中检查。 */
const upstream = createServer(async (req, res) => {
  try {
    const agent = agents.find((item) => req.url === "/v1/" + item.path);
    assert.ok(agent);
    assert.equal(req.headers.authorization, "Bearer upstream-" + agent.id);
    assert.equal(req.headers["x-deepaa-session-id"], undefined);
    let body = "";
    for await (const chunk of req) {
      body += chunk.toString();
      assert.ok(Buffer.byteLength(body) < 8192);
    }
    assert.equal(JSON.parse(body).model, agent.model);
    hits.push(agent.id);
    res.writeHead(200, {"content-type": "application/json"});
    res.end(
      JSON.stringify(
        agent.wire === "responses"
          ? {
              object: "response",
              id: "resp_" + hits.length,
              model: agent.model,
              status: "completed",
              usage: {input_tokens: 100, output_tokens: 20, total_tokens: 120},
              output: [{type: "message", role: "assistant", content: [{type: "output_text", text: "演练结果"}]}],
            }
          : {
              object: "chat.completion",
              id: "chat_" + hits.length,
              model: agent.model,
              usage: {prompt_tokens: 100, completion_tokens: 20, total_tokens: 120},
              choices: [{index: 0, message: {role: "assistant", content: "演练完成"}, finish_reason: "stop"}],
            },
      ),
    );
  } catch {
    res.writeHead(422).end();
  }
});

/** 只让内核分配端口，绝不绑定正式端口。 */
async function listen(server) {
  server.listen(0, host);
  await once(server, "listening");
  const port = server.address().port;
  assert.ok(![3210, 3211].includes(port));
  return port;
}

/** 分配临时服务端口，调用方核验各端口互异。 */
async function unusedPort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** 仅追踪本脚本启动的两个子进程。 */
function launch(entry, args, env) {
  const child = spawn(process.execPath, [join(root, entry), ...args], {
    cwd: root,
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  children.push(child);
  child.stderr.on("data", (chunk) => {
    if (/TypeError|ReferenceError|uncaughtException/.test(chunk.toString())) issues.push("子进程运行异常");
  });
}

/** 只释放本轮明确持有的子进程句柄，不通过端口或进程名称终止服务。 */
async function closeChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit", {signal: AbortSignal.timeout(6000)});
  child.kill("SIGTERM");
  await exited.catch(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
}

/** 有界等待代理加载、Web 就绪及异步派生，失败只回报步骤名称。 */
async function until(step, probe) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    try {
      if (await probe()) return;
    } catch {}
    await delay(200);
  }
  throw new Error("超时 " + step);
}

/** 读取单个授予范围的模型目录，不查询生产实例。 */
async function models(base, agent, token) {
  const response = await fetch(base + "/" + agent.id + "/v1/models", {
    headers: {authorization: "Bearer " + token},
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) return response.status;
  const result = await response.json();
  assert.equal(result.limited, false);
  return result.data.map((item) => item.id);
}

/** 以同一个外部会话 ID 发送模型调用，验证内部会话仍按身份隔离。 */
async function ask(base, agent, token, turn = "one", model = agent.model) {
  const prompt = "演练 " + agent.id + " " + turn;
  const response = await fetch(base + "/" + agent.id + "/v1/" + agent.path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + token,
      "x-deepaa-session-id": "shared-session",
      "x-deepaa-turn-id": turn,
    },
    body: JSON.stringify({
      model: model + "_" + targetId,
      [agent.wire === "responses" ? "input" : "messages"]: [{role: "user", content: prompt}],
    }),
    signal: AbortSignal.timeout(7000),
  });
  await response.arrayBuffer();
  return response.status;
}

/** 通过真实控件创建身份，明文令牌只在内存传递，截图前隐藏。 */
async function register(agent, index) {
  if (index) await page.getByRole("button", {name: "新增 Agent", exact: true}).click();
  await page.getByLabel("Agent ID", {exact: false}).fill(agent.id);
  await page.getByLabel("显示名称", {exact: false}).fill(agent.name);
  await page.getByRole("button", {name: "创建 Agent", exact: true}).click();
  const token = await page.getByLabel("本地访问令牌", {exact: true}).inputValue();
  assert.match(token, /^daa_gw_[a-f0-9]{64}$/u);
  await page.getByRole("button", {name: "我已保存，隐藏令牌"}).click();
  return token;
}

/** 只勾选一个明确的模型协议对，复用网站多选器的收起提交行为。 */
async function authorize(agent) {
  const keys = page.getByRole("combobox", {name: "专用 API Key", exact: true});
  await keys.selectOption("fixture-" + agent.id);
  assert.equal(await keys.locator("option").count(), 2);
  await page.getByRole("button", {name: "模型与协议", exact: true}).click();
  await page.getByText(agent.model + " · " + agent.wire, {exact: true}).click();
  await page.getByRole("heading", {name: "连接配置"}).click();
  await page.getByRole("button", {name: "保存授权", exact: true}).click();
  await page.getByText("已授权 1 项", {exact: true}).waitFor();
  assert.equal(await page.getByLabel(agent.wire + " 模型", {exact: true}).inputValue(), agent.model + "_" + targetId);
}

/** 写入两个伪凭据、配置和固定价格，三者仅在此目录有效。 */
async function seed(proxy, provider) {
  await mkdir(join(data, "config"), {recursive: true});
  await writeFile(
    join(data, "config", "development-credentials.json"),
    JSON.stringify({
      version: 1,
      credentials: agents.map(({id, name}) => ({
        id: "fixture-" + id,
        account: "fixture-" + id,
        label: name + "专用密钥",
        store: process.platform === "win32" ? "windows-credential-manager" : "macos-keychain",
        kind: "api_key",
        targetId,
        agentScope: ["gateway:" + id],
        fingerprintSuffix: "****",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })),
    }),
    {mode: 0o600},
  );
  await writeFile(
    helper,
    `const [op,key]=process.argv.slice(2);
if(op==="get" && key.startsWith("fixture-"))process.stdout.write("upstream-"+key.slice(8));
else process.exit(1);`,
  );
  await writeFile(
    join(data, "config", "model-pricing.json"),
    JSON.stringify({
      version: 2,
      unit: "per_million_tokens",
      currency: "CNY",
      models: agents.map((item) => ({
        id: "price-" + item.id,
        vendor: "demo",
        currency: "CNY",
        runtimeModelId: item.model,
        patterns: [item.model],
        pricing: {input: 1, output: 2},
        confidence: "official",
      })),
    }),
  );
  await writeFile(
    join(data, "proxy-config.json"),
    JSON.stringify({
      version: 3,
      revision: 1,
      agentConnections: {},
      localProxyBaseUrl: proxy,
      targets: [
        {
          id: targetId,
          name: "演练供应商",
          enabled: true,
          openaiUrl: provider,
          supportedModels: agents.map((item) => item.model),
          supportedModelWireApis: Object.fromEntries(agents.map((item) => [item.model, [item.wire]])),
          pricing: {
            modelVendors: Object.fromEntries(
              agents.map((item) => [item.model, {vendor: "demo", priceEntryId: "price-" + item.id}]),
            ),
          },
        },
      ],
    }),
  );
}

try {
  const [providerPort, proxyPort, webPort] = await Promise.all([listen(upstream), unusedPort(), unusedPort()]);
  assert.equal(new Set([providerPort, proxyPort, webPort]).size, 3);
  const web = "http://" + host + ":" + webPort;
  const proxy = "http://" + host + ":" + proxyPort;
  await seed(proxy, "http://" + host + ":" + providerPort);
  const env = {
    PATH: process.env.PATH,
    LANG: process.env.LANG,
    HOME: sandbox,
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    DEEPAA_CATALOG_PATH: join(sandbox, "offline.jsonl"),
    DEEPAA_DATA_DIR: data,
    DEEPAA_CREDENTIAL_HELPER: helper,
    CODEX_CLI_DIR: join(sandbox, "codex"),
    DSH_CLI_DIR: join(sandbox, "dsh"),
    ZCODE_CLI_DIR: join(sandbox, "zcode"),
    PROXY_HOST: host,
    PROXY_PORT: String(proxyPort),
    PORT: String(webPort),
  };
  launch("dist/proxy/proxy-server.mjs", [], env);
  launch("node_modules/next/dist/bin/next", ["start", "--hostname", host, "--port", String(webPort)], env);
  await until(
    "独立服务启动",
    async () =>
      (await fetch(web + "/api/proxy-config", {signal: AbortSignal.timeout(2000)})).ok &&
      (await models(proxy, agents[0], "invalid")) === 404,
  );
  browser = await chromium.launch({channel: "chrome", headless: true});
  page = await browser.newPage({viewport: {width: 1440, height: 960}});
  page.setDefaultTimeout(10000);
  page.on("pageerror", (err) => issues.push(err.name));
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/config-sync")
      issues.push("触发了 CLI 同步");
  });
  await page.route("**/*", (route) =>
    route
      .request()
      .url()
      .startsWith(web + "/")
      ? route.continue()
      : route.abort(),
  );
  await page.goto(web + "/proxy-management?target=" + targetId);
  await page.getByRole("tab", {name: "密钥与模型"}).click();
  assert.equal(await page.getByLabel("模型发现密钥").locator("option").count(), 1);
  await page.getByRole("tab", {name: "自研 Agent"}).click();
  const tokens = [];
  for (const [index, agent] of agents.entries()) {
    const token = await register(agent, index);
    tokens.push(token);
    assert.deepEqual(await models(proxy, agent, token), []);
    await authorize(agent);
    await until("热加载授权", async () => (await models(proxy, agent, token))[0] === agent.model + "_" + targetId);
    assert.equal(await ask(proxy, agent, token), 200);
  }
  assert.equal(await ask(proxy, agents[0], tokens[1]), 401);
  assert.ok((await ask(proxy, agents[0], tokens[0], "other", agents[1].model)) >= 400);
  assert.equal(await ask(proxy, agents[0], tokens[0], "two"), 200);
  db = new DatabaseSync(join(data, "deepaa.sqlite"), {readOnly: true});
  await until(
    "3 次真实代理采集进入账本",
    () => db.prepare("SELECT exchange_id FROM usage_ledger ORDER BY created_at DESC LIMIT 4").all().length === 3,
  );
  const rows = db
    .prepare(
      "SELECT agent_name,agent_session_id,agent_turn_id,total_tokens,actual_cost_nano FROM usage_ledger ORDER BY created_at DESC LIMIT 4",
    )
    .all();
  assert.equal(new Set(rows.map((item) => item.agent_session_id)).size, 2);
  assert.equal(new Set(rows.map((item) => item.agent_turn_id)).size, 3);
  assert.equal(rows.filter((item) => item.agent_name === agents[0].id).length, 2);
  for (const row of rows) {
    assert.equal(row.total_tokens, 120);
    assert.equal(row.actual_cost_nano, 140000);
  }
  await page.getByRole("button", {name: "刷新状态"}).click();
  await page.getByText(/此目标最近会话/).waitFor();
  await mkdir(join(root, "test-results"), {recursive: true});
  await page.screenshot({path: join(root, "test-results", "gateway-agents.png")});
  await page.locator('[role="tabpanel"]').screenshot({path: join(root, "test-results", "agent-settings.png")});
  await page.getByRole("link", {name: "查看 Token 价格"}).click();
  await page.locator('.st-l3[title="research-agent"]').first().waitFor();
  assert.equal(await page.locator('.st-l3[title="testagent"]').count(), 0);
  await page.locator('.token-model-cell[title="research-chat"]').first().waitFor();
  await page.getByText("shared-session", {exact: true}).first().waitFor();
  await page.screenshot({path: join(root, "test-results", "gateway-token-pricing.png")});
  console.log("价格页隔离与会话外部编号通过");
  await page.goto(web + "/proxy-management?target=" + targetId);
  await page.getByRole("tab", {name: "自研 Agent"}).click();
  await page.getByRole("combobox", {name: "当前 Agent", exact: true}).selectOption(agents[1].id);
  await page.getByRole("button", {name: "轮换令牌"}).click();
  await page.getByRole("button", {name: "确认轮换"}).click();
  const rotated = await page.getByLabel("本地访问令牌", {exact: true}).inputValue();
  await until("旧令牌失效", async () => (await models(proxy, agents[1], tokens[1])) === 401);
  tokens[1] = rotated;
  await page.getByRole("button", {name: "我已保存，隐藏令牌"}).click();
  await page.getByRole("button", {name: "停用 Agent"}).click();
  await page.getByRole("button", {name: "确认停用"}).click();
  await until("停用后新令牌也失效", async () => (await models(proxy, agents[1], rotated)) === 401);
  await page.getByRole("button", {name: "启用 Agent"}).click();
  await page.getByRole("button", {name: "确认启用"}).click();
  await until("启用后权限复原", async () => (await models(proxy, agents[1], rotated)).length === 1);
  console.log("浏览器轮换、暂停、恢复通过");
  await page.getByRole("link", {name: "查看会话追踪"}).click();
  await page.getByText("演练 research-agent one", {exact: false}).first().waitFor();
  await page.goto(web + "/proxy-management?target=" + targetId);
  await page.getByRole("tab", {name: "自研 Agent"}).click();
  await page.getByRole("combobox", {name: "当前 Agent", exact: true}).selectOption(agents[1].id);
  await page.getByRole("button", {name: "撤销此供应商授权"}).click();
  await page.getByRole("button", {name: "确认撤销", exact: true}).click();
  await until("热撤销", async () => (await models(proxy, agents[1], tokens[1])).length === 0);
  assert.ok((await ask(proxy, agents[1], tokens[1])) >= 400);
  assert.equal(hits.length, 3);
  assert.equal((await models(proxy, agents[0], tokens[0])).length, 1);
  const config = await (await fetch(web + "/api/proxy-config")).json();
  assert.deepEqual(config.agentConnections, {});
  for (const token of tokens) assert.ok(!JSON.stringify(config).includes(token));
  assert.deepEqual(issues, []);
  console.log(
    "通过：双身份自助接入、授权隔离、3 次调用 / 360 Token / 420000 纳元、2 会话 3 轮、页面下钻、撤销及 CLI 零同步。",
  );
} catch (error) {
  if (page)
    console.error(
      "控件",
      await page
        .locator("[role=tabpanel] select")
        .evaluateAll((items) => items.map((e) => [e.options.length, e.labels?.[0]?.firstChild?.textContent]))
        .catch(() => []),
      "当前页面提示",
      await page
        .getByRole("alert")
        .allTextContents()
        .catch(() => []),
    );
  throw error;
} finally {
  db?.close();
  await browser?.close();
  await Promise.all(children.map(closeChild));
  upstream.close();
  await rm(sandbox, {recursive: true, force: true});
}
