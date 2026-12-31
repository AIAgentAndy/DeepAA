/**
 * 生产构建后的隔离浏览器验收。只创建一个合成响应，让真实 Worker 派生，
 * 用受控目录代替系统文件选择操作。默认不写截图，不访问在线实例。
 */
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createHash} from "node:crypto";
import {once} from "node:events";
import {mkdir, mkdtemp, realpath, rm, writeFile} from "node:fs/promises";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {join, resolve} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {chromium} from "playwright";
import sharp from "sharp";
import {changeRoots} from "../src/lib/local-resources/access.ts";
import {createSqliteFixture} from "./helpers/sqlite-fixture.ts";

const home = await realpath(await mkdtemp(join(tmpdir(), "deepaa-doc-")));
const fixture = await createSqliteFixture();
const docs = join(home, "项目 A", "docs");
const exchangeId = "local-doc-smoke";
let browser;
let server;
const host = "127.0.0.1";

/** 随机回环端口，任何时候都不绑定用户的两个正式端口。 */
async function freePort() {
  const listener = createServer().listen(0, host);
  await once(listener, "listening");
  const {port} = listener.address();
  await new Promise(resolve => listener.close(resolve));
  assert.ok(port !== 3210 && port !== 3211);
  return port;
}

/** 构造合法的 V2 响应，测试源和图片均为合成数据。 */
async function seed(port) {
  await mkdir(join(docs, "P0"), {recursive: true});
  await writeFile(join(docs, "架构说明.md"), [
    "# 架构说明", "", "此文档用于本地浏览器验收。", "", "[子文档](P0/账户.md)", "",
    "```mermaid", "flowchart LR", " A[输入] --> B[展示]", "```", "", "![示意图](示意图.png)",
  ].join("\n"));
  await writeFile(join(docs, "P0", "账户.md"), "# 账户模块");
  await writeFile(join(home, "单次.md"), "# 单次查看");
  await sharp({create: {width: 480, height: 120, channels: 3, background: "#16786a"}}).png().toFile(join(docs, "示意图.png"));
  await changeRoots(fixture.dataDir, {selected: docs});
  const md = "[架构说明](<" + docs + "/架构说明.md>)\n\n![示意图](<" + docs + "/示意图.png>)\n\n[单次查看](" + encodeURI(home) + "/单次.md)";
  const wire = payload => {
    const rawBody = JSON.stringify(payload);
    return {rawBody, bodySizeBytes: Buffer.byteLength(rawBody), bodySha256: createHash("sha256").update(rawBody).digest("hex")};
  };
  const time = new Date().toISOString();
  await fixture.writeV2Lines([{
    schemaVersion: 2, exchangeId, captureSessionId: "doc-smoke", sequence: 1, capturedAt: time, completedAt: time, durationMs: 30,
    routing: {
      targetId: "doc-smoke", targetName: "文档验收", targetFormatHint: "openai",
      localUrl: "http://" + host + ":" + port + "/codex/v1/responses", localPath: "/codex/v1/responses",
      upstreamUrl: "https://unit.invalid/v1/responses", upstreamPath: "/v1/responses", method: "POST",
    },
    request: {headers: {"user-agent": "codex-cli/0.1.0", "x-codex-session-id": "doc-check"},
      ...wire({model: "gpt-5", input: [{type: "message", role: "user", content: [{type: "input_text", text: "请查看说明"}]}]})},
    response: {status: 200, statusText: "OK", headers: {"content-type": "application/json"}, isStreaming: false,
      ...wire({object: "response", status: "completed", model: "gpt-5",
        output: [{type: "message", role: "assistant", content: [{type: "output_text", text: md}]}],
        usage: {input_tokens: 10, output_tokens: 50, total_tokens: 60}})},
    bodyStorage: {policy: "inline"}, captureDiagnostics: [],
    security: {containsSensitiveHeaders: false, headerRedactionAppliedInApi: true, rawBodiesStoredLocally: true},
  }]);
}

/** 限时只按 exchange 主键查询单行，发现失败不读其它会话。 */
async function findStep() {
  const sql = fixture.db.prepare("SELECT id FROM agent_steps WHERE exchange_id = ? LIMIT 1");
  for (let i = 0; i < 100; i++) {
    const step = sql.get(exchangeId);
    if (step) return step.id;
    assert.equal(server.exitCode, null);
    await delay(250);
  }
  throw Error("临时 Worker 未派生目标 Step");
}

try {
  const port = await freePort();
  await seed(port);
  const base = "http://" + host + ":" + port;
  server = spawn(process.execPath, [resolve("node_modules/next/dist/bin/next"), "start", "--hostname", host, "--port", String(port)], {
    env: {PATH: process.env.PATH, HOME: home, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
      DEEPAA_DATA_DIR: fixture.dataDir, DEEPAA_CATALOG_PATH: resolve("data/defaults/llm_catalog.jsonl"),
      CODEX_CLI_DIR: join(home, "codex"), DSH_CLI_DIR: join(home, "dsh"), ZCODE_CLI_DIR: join(home, "zcode")},
    stdio: ["ignore", "ignore", "inherit"],
  });
  const step = await findStep();
  browser = await chromium.launch({channel: "chrome", headless: true, args: ["--disable-extensions"]});
  const context = await browser.newContext({viewport: {width: 1440, height: 950}});
  context.setDefaultTimeout(9000);
  let reads = 0;
  const errors = [];
  context.on("page", tab => tab.on("pageerror", error => errors.push(error.message.slice(0, 100))));
  await context.route(/^https?:/, route => {
    const url = new URL(route.request().url());
    if (url.origin !== base || url.pathname.startsWith("/Users/")) {
      errors.push("非预期网络访问 " + url.origin);
      return route.abort();
    }
    if (url.pathname === "/api/local-resources" && url.searchParams.has("id")) reads++;
    return route.continue();
  });
  const page = await context.newPage();
  const link = (tab, name) => tab.getByRole("link", {name, exact: true});
  const button = (tab, name) => tab.getByRole("button", {name, exact: true});
  async function follow(tab, name) {
    const [next] = await Promise.all([context.waitForEvent("page"), link(tab, name).click()]);
    return next;
  }
  await page.goto(base + "/export?step=" + step + "&scope=step&exchangeLimit=1&pageMaxBytes=1048576");
  // Step 深链自动展开本步新增，内部 assistant 文本仍保持折叠。
  const summary = page.locator(".category-assistant summary").first();
  await summary.waitFor();
  assert.equal(reads, 0);
  await summary.click();
  const inline = page.locator(".resource-zoom img");
  await inline.waitFor();
  const previewWidth = (await inline.boundingBox()).width;
  await button(page, "放大查看 示意图").click();
  await page.locator("dialog.image img").waitFor();
  assert.ok((await page.locator("dialog.image img").boundingBox()).width > previewWidth, "小图打开后应放大");
  await page.keyboard.press("Escape");
  await page.locator("dialog.image").waitFor({state: "detached"});
  const doc = await follow(page, "架构说明");
  await doc.locator("h1").waitFor();
  assert.equal(await doc.title(), "架构说明.md · DeepAA");
  await doc.locator(".md-mermaid svg").waitFor();
  await doc.locator(".resource-zoom img").waitFor();
  assert.equal(new URL(page.url()).pathname, "/export");
  const raw = await follow(doc, "查看原文");
  await raw.locator("pre").waitFor();
  assert.ok((await raw.locator("pre").textContent()).startsWith("# 架构说明"));
  await raw.close();
  const sub = await follow(doc, "子文档");
  await sub.getByText("账户模块", {exact: true}).waitFor();
  await sub.close();
  await doc.setViewportSize({width: 390, height: 844});
  await button(doc, "切换为深色主题").or(button(doc, "切换为浅色主题")).click();
  assert.ok(await doc.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const single = await follow(page, "单次查看");
  await button(single, "仅本次打开").click();
  await single.locator("h1").waitFor();
  await single.reload();
  await button(single, "仅本次打开").waitFor();
  await single.close();
  await button(page, "全屏查看").first().click();
  await page.locator(".conv-fullscreen-body .resource-zoom img").waitFor();
  await page.locator(".conv-fullscreen-body .resource-zoom").click();
  await page.locator("dialog.image img").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("dialog.image").waitFor({state:"detached"});
  await button(page, "退出全屏").click();
  await button(page, "授权目录").click();
  await button(page, "撤销").click();
  await button(page, "完成").click();
  await button(doc, "仅本次打开").waitFor();
  await button(page, "允许访问").waitFor();
  assert.deepEqual(errors, []);
  console.log("通过：真实 Step、折叠零访问、图片放大、全屏、文档、原文、相对路径、主题、手机宽度、单次授权及跨页撤权。");
} finally {
  await browser?.close();
  if (server && server.exitCode === null && server.signalCode === null) {
    const exit = once(server, "exit");
    server.kill("SIGTERM");
    const guard = setTimeout(() => server.kill("SIGKILL"), 5000);
    await exit;
    clearTimeout(guard);
  }
  await fixture.cleanup();
  await rm(home, {recursive: true, force: true});
}
