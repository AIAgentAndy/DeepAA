#!/usr/bin/env node

import {spawnSync} from "node:child_process";
import {randomUUID} from "node:crypto";
import {existsSync, readFileSync, realpathSync, renameSync, rmSync} from "node:fs";
import {createRequire} from "node:module";
import {dirname, join, relative, resolve, sep} from "node:path";
import {fileURLToPath} from "node:url";
import {isDeepStrictEqual} from "node:util";

const script = fileURLToPath(import.meta.url);

/** @typedef {(command: string, args: string[], options: import("node:child_process").SpawnSyncOptions) => {status: number | null, error?: Error}} InstallRunner */

/**
 * 冷启动不能静态导入任何项目依赖。缺失或损坏的本地清单由 pnpm 统一修复。
 * @param {string} path
 * @returns {{name: string, version: string, bin?: string | Record<string, string>} | null}
 */
function readInstalled(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError ||
        (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR"))) return null;
    throw error;
  }
}

/**
 * pnpm 在快照仍有效时会跳过已存在的虚拟包目录。仅在实体确属当前项目且目录名
 * 就是锁定版本时允许隔离，普通的旧版本链接、外部链接和全局 store 一律不动。
 * @param {string} modules
 * @param {string} name
 * @param {string} version
 */
function damagedPackage(modules, name, version) {
  const link = join(modules, name);
  if (!existsSync(link)) return;
  const target = realpathSync(link);
  const store = join(realpathSync(dirname(modules)), "node_modules", ".pnpm");
  const folder = relative(store, target).split(sep)[0];
  const expected = name.replace("/", "+") + "@" + version;
  if ((folder === expected || folder.startsWith(expected + "_")) &&
      join(store, folder, "node_modules", name) === target) return target;
}

/**
 * 校验直接依赖的真实名称、精确版本和命令入口。
 * @param {string} modules
 * @param {string} name
 * @param {string} version
 * @param {string[]} damaged 仅收集虚拟包实体，顶层命令缺失交由 pnpm 重建链接。
 */
function installedPackageMatches(modules, name, version, damaged) {
  const pkg = readInstalled(join(modules, name, "package.json"));
  const bins = typeof pkg?.bin === "string" ? {[name.slice(name.lastIndexOf("/") + 1)]: pkg.bin} : pkg?.bin ?? {};
  if (pkg?.name !== name || pkg.version !== version ||
      Object.values(bins).some(entry => !existsSync(join(modules, name, entry)))) {
    const broken = damagedPackage(modules, name, version);
    if (broken) damaged.push(broken);
    return false;
  }
  return Object.keys(bins).every(command =>
    existsSync(join(modules, ".bin", process.platform === "win32" ? command + ".cmd" : command)));
}

/**
 * 只读根项目的锁、pnpm 安装快照和直接包清单。锁的完整比较覆盖传递依赖变动，
 * 根包版本单独校验，防止安装快照尚在但顶层链接已丢失。跳过不影响依赖的脚本改动。
 * @param {string} root
 * @param {string[]} [damaged]
 */
function dependencyIssue(root, damaged = []) {
  const modules = join(root, "node_modules");
  const wanted = join(root, "pnpm-lock.yaml");
  const snapshot = join(modules, ".pnpm", "lock.yaml");
  if (!existsSync(wanted)) throw new Error("缺少 pnpm-lock.yaml，请先恢复仓库锁文件。");
  if (!existsSync(snapshot)) return "缺少安装快照";

  let parse;
  try {
    // yaml 本身是项目的直接依赖。缺少它时先走冻结安装，安装后再执行相同校验。
    if (existsSync(join(modules, "yaml", "package.json"))) {
      ({parse} = createRequire(import.meta.url)(join(modules, "yaml")));
    }
  } catch {
    return "缺少可用的 yaml 解析器";
  }
  if (typeof parse !== "function") return "缺少可用的 yaml 解析器";
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const lockText = readFileSync(wanted, "utf8");
  const lock = parse(lockText);
  const importer = lock.importers?.["."];
  const issues = [];
  for (const group of ["dependencies", "devDependencies"]) {
    const declared = pkg[group] ?? {};
    const locked = importer?.[group] ?? {};
    if (Object.keys(locked).length !== Object.keys(declared).length ||
        Object.keys(declared).some(name => declared[name] !== locked[name]?.specifier)) {
      throw new Error("package.json 与锁文件不一致，请先核对依赖声明及 pnpm-lock.yaml。");
    }
    for (const [name, entry] of Object.entries(locked)) {
      // pnpm v9 锁格式在精确版本后附带括号包裹的 peer 依赖上下文。
      const version = entry.version.split("(")[0];
      if (!installedPackageMatches(modules, name, version, damaged)) issues.push(name + "@" + version);
    }
  }
  if (issues.length) return "缺失或未对齐 " + issues.join("、");
  const current = readFileSync(snapshot, "utf8");
  if (current === lockText) return;
  try {
    if (!isDeepStrictEqual(parse(current), lock)) return "安装快照与锁文件不一致";
  } catch {
    return "安装快照无法解析";
  }
}

/**
 * 只从安装元数据读取管理器版本。pnpm 10 写 YAML，较新版本也可能写 JSON。
 * @param {string} root
 */
function installedManager(root) {
  const path = join(root, "node_modules", ".modules.yaml");
  if (!existsSync(path)) return undefined;
  const text = readFileSync(path, "utf8");
  return text.trimStart().startsWith("{")
    ? JSON.parse(text).packageManager
    : /^packageManager:\s*(\S+)/m.exec(text)?.[1];
}

/**
 * pnpm 跨大版本可能要求清空整个 node_modules。仅在需要补装且大版本不同时，
 * 借用本机 Corepack 缓存中的原管理器，不下载或全局切换 pnpm。禁止拼接任意命令。
 * @param {string | undefined} agent
 * @param {string | undefined} previous
 */
export function installPlan(agent, previous) {
  const major = /^pnpm\/(\d+)\./.exec(agent ?? "")?.[1];
  if (previous) {
    const match = typeof previous === "string" && /^pnpm@(\d+)\.\d+\.\d+$/.exec(previous);
    if (!match) throw new Error("无法识别本地 pnpm 安装记录，请检查 node_modules/.modules.yaml。");
    if (major && major !== match[1]) return {command: "corepack", args: [previous]};
  }
  return {command: "pnpm", args: []};
}

/**
 * 自动安装沿用锁文件及依赖的正常安装脚本，跳过本项目的桌面注册和服务启动。
 * @param {string} root
 * @param {InstallRunner} run
 * @param {ReturnType<typeof installPlan>} plan
 * @param {string} issue
 */
function install(root, run, {command, args}, issue) {
  const manager = args[0] ?? "pnpm";
  console.log("[build] " + issue + "，使用 " + manager + " 按锁文件补齐依赖。");
  const result = run(command, [...args, "install", "--frozen-lockfile", "--prod=false", "--prefer-offline"], {
    cwd: root,
    stdio: "inherit",
    // Windows 的 .cmd 须经 shell 启动。命令和参数固定，版本号只允许三段数字。
    shell: process.platform === "win32",
    env: {
      ...process.env,
      DEEPAA_SKIP_POSTINSTALL: "1",
      COREPACK_ENABLE_AUTO_PIN: "0",
      ...(command === "corepack" ? {COREPACK_ENABLE_NETWORK: "0"} : {}),
      // macOS 上 sharp 探测全局 libvips 会启动 Homebrew。默认使用随包二进制，保留用户显式选项。
      ...(process.platform === "darwin" && !process.env.SHARP_FORCE_GLOBAL_LIBVIPS &&
        process.env.SHARP_IGNORE_GLOBAL_LIBVIPS === undefined ? {SHARP_IGNORE_GLOBAL_LIBVIPS: "1"} : {}),
    },
  });
  if (result.error || result.status !== 0) {
    const hint = command === "corepack" ? "请确认本机已缓存 " + manager + "，或用该版本构建。" : "请检查以上 pnpm 输出。";
    throw new Error("依赖安装失败，已停止构建。" + hint);
  }
}

/**
 * 只执行一次增量安装。仅在复检通过后清理隔离副本，失败时尽力复原空缺的目录。
 * @param {string} root
 * @param {InstallRunner} [run]
 */
export function ensureBuildDependencies(root, run = spawnSync) {
  /** @type {string[]} */
  const damaged = [];
  const issue = dependencyIssue(root, damaged);
  if (!issue) {
    console.log("[build] 依赖已与锁文件一致，跳过安装。");
    return;
  }
  const plan = installPlan(process.env.npm_config_user_agent, installedManager(root));
  const backups = new Map();
  try {
    for (const path of damaged) {
      const backup = path + ".deepaa-repair-" + randomUUID();
      renameSync(path, backup);
      backups.set(path, backup);
    }
    install(root, run, plan, issue);
    const remaining = dependencyIssue(root);
    if (remaining) throw new Error("安装后依赖仍不完整，已停止构建。" + remaining);
  } catch (error) {
    for (const [path, backup] of backups) {
      if (!existsSync(path) && existsSync(backup)) renameSync(backup, path);
    }
    throw error;
  }
  for (const backup of backups.values()) rmSync(backup, {recursive: true, force: true});
}

if ((import.meta.main ?? (process.argv[1] && resolve(process.argv[1]) === script)) &&
    (!process.env.npm_config_user_agent || process.env.npm_config_user_agent.startsWith("pnpm/"))) {
  try {
    ensureBuildDependencies(resolve(dirname(script), ".."));
  } catch (error) {
    console.error("[build]", error instanceof Error ? error.message : "依赖检查失败。");
    process.exitCode = 1;
  }
}
