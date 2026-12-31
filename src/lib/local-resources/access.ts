import {randomBytes} from "node:crypto";
import {constants} from "node:fs";
import {lstat, mkdir, open, realpath, unlink} from "node:fs/promises";
import {homedir} from "node:os";
import {dirname, isAbsolute, join, parse, relative, sep} from "node:path";
import sharp from "sharp";
import {atomicWriteFile, readFileBounded} from "@/proxy/atomic-file";
import {RESOURCE_ID, resourceKind, type DirectoryGrant} from "./links";

const ROOTS_BYTES = 64 * 1024;
const MAX_ROOTS = 32;
const DOCUMENT_BYTES = 1024 * 1024;
const IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_PIXELS = 16_000_000;

export class ResourceError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
  }
}

interface Root extends DirectoryGrant {identity: string}

/** 路径组件边界必须完全匹配，避免同前缀的兄弟目录被顺带授权。 */
function contains(root: string, file: string) {
  const rest = relative(root, file);
  return rest !== ".." && !rest.startsWith(".." + sep) && !isAbsolute(rest);
}

/** 禁止整盘、主目录以及隐藏配置、设备、凭据和 DeepAA 私有存储。 */
async function checkPath(path: string, dataDir: string) {
  const root = parse(path).root;
  const parts = path.slice(root.length).split(sep);
  // 数据根允许软链。未授权时只解析受信配置根，不能借此探测目标文件。
  const privateRoot = await realpath(dataDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return dataDir;
    throw error;
  });
  if (!root || path === root || path === homedir() || contains(dataDir, path) || contains(privateRoot, path)
    || path.startsWith("\\\\") || path.startsWith("//") || path.length > 4096
    || parts.some(p => p.startsWith(".") || /[:\u0000-\u001f]|[. ]$/.test(p)
      || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p)
      || /^(?:secrets?|credentials?|passwords?|id_rsa|id_ed25519)(?:[._-]|$)/i.test(p))) {
    throw new ResourceError("forbidden", "该路径不允许预览，请核对文件或选择更具体的目录。", 403);
  }
}

/** 配置文件只接受服务端系统选择器产生的目录，损坏或不安全时拒绝默认放行。 */
export async function listRoots(dataDir: string): Promise<Root[]> {
  const file = join(dataDir, "config", "document-roots.json");
  try {
    if ((await lstat(dirname(file))).isSymbolicLink() || !(await lstat(file)).isFile()) throw new Error();
    const roots: unknown = JSON.parse((await readFileBounded(file, ROOTS_BYTES)).toString("utf8"));
    if (Array.isArray(roots) && roots.length <= MAX_ROOTS && roots.every(r =>
      typeof r?.path === "string" && isAbsolute(r.path) && RESOURCE_ID.test(r.id) && typeof r.identity === "string")) {
      return roots;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
  }
  throw new ResourceError("invalid_config", "授权目录配置无法读取，请检查本地配置。", 409);
}

/** 按目录身份冻结授权，目录被替换后需重新选择。 */
async function directoryIdentity(path: string) {
  const entry = await lstat(path, {bigint: true});
  if (!entry.isDirectory() || await realpath(path) !== path) throw new ResourceError("directory", "请选择实际目录。");
  return entry.dev + ":" + entry.ino;
}

/** 选择器在锁外运行；只在短事务内交叉检查最新授权、去重并原子落盘。 */
export async function changeRoots(dataDir: string, edit: {selected: string; file?: string} | {revoke: string}) {
  const config = join(dataDir, "config", "document-roots.json");
  await mkdir(dirname(config), {recursive: true});
  if ((await lstat(dirname(config))).isSymbolicLink()) throw new ResourceError("invalid_config", "配置目录不可用。");
  const lock = await open(config + ".lock", "wx", 0o600).catch(() => {
    throw new ResourceError("busy", "授权配置正在更新或不可写，请稍后再试。", 409);
  });
  try {
    let roots = await listRoots(dataDir);
    if ("selected" in edit) {
      const path = await realpath(edit.selected);
      await checkPath(path, dataDir);
      if (edit.file && !contains(path, edit.file)) throw new ResourceError("outside", "所选目录未包含当前文件。");
      const identity = await directoryIdentity(path);
      roots = roots.filter(r => r.path !== path);
      roots.push({path, identity, id: randomBytes(16).toString("hex")});
    } else {
      roots = roots.filter(r => r.id !== edit.revoke);
    }
    const payload = JSON.stringify(roots);
    if (roots.length > MAX_ROOTS || Buffer.byteLength(payload) > ROOTS_BYTES) {
      throw new ResourceError("root_limit", "授权目录已达上限，请先移除不再使用的目录。");
    }
    await atomicWriteFile(config, payload);
  } finally {
    await lock.close();
    await unlink(config + ".lock");
  }
}

/** 自动访问先按本地授权表筛选，未授权的模型引用甚至不能探测目标是否存在。 */
async function checkAccess(file: string, dataDir: string, once: boolean) {
  await checkPath(file, dataDir);
  if (once) return;
  for (const root of await listRoots(dataDir)) {
    if (contains(root.path, file) && await directoryIdentity(root.path).catch(() => "") === root.identity) return;
  }
  throw new ResourceError("permission", "选择仅本次打开，或允许访问包含该文件的目录。", 403);
}

/** 先查类型、实体和字节数，打开后重验 inode，读取上限不受并发追加影响。 */
async function readFileSafely(path: string, maxBytes: number) {
  const before = await lstat(path, {bigint: true});
  const unsafe = () => new ResourceError("unsafe", "仅支持普通文件，不能通过链接访问。", 403);
  if (!before.isFile() || before.nlink !== 1n || await realpath(path) !== path) throw unsafe();
  if (before.size > maxBytes) throw new ResourceError("too_large", "文件超过 " + (maxBytes / 1024 / 1024) + " MiB 预览上限。", 413);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const actual = await handle.stat({bigint: true});
    if (!actual.isFile() || actual.dev !== before.dev || actual.ino !== before.ino || actual.nlink !== 1n ||
        actual.size !== before.size || await realpath(path) !== path) throw unsafe();
    const bytes = Buffer.alloc(Number(actual.size));
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await handle.read(bytes, offset, Math.min(65536, bytes.length - offset), offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await handle.stat({bigint: true});
    if (offset !== bytes.length || after.size !== actual.size || after.mtimeNs !== actual.mtimeNs) {
      throw new ResourceError("changed", "文件正在更新，请重试。", 409);
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

/** libvips 不一定报告 APNG 帧数。按块长跳过图像数据，拒绝动画块和畸形边界。 */
function staticPng(bytes: Buffer): boolean {
  let offset = 8;
  for (let i = 0; i < 4096 && offset + 12 <= bytes.length; i++) {
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    if (type === "acTL" || type === "fcTL" || type === "fdAT") return false;
    offset += 12 + bytes.readUInt32BE(offset);
    if (type === "IEND") return offset === bytes.length;
  }
  return false;
}

/** 仅把白名单栅格格式送入元数据探测器，禁止伪装 SVG、超大像素和多帧解码。 */
async function imageType(bytes: Buffer, path: string) {
  const invalid = new ResourceError("image_type", "图片损坏、格式不匹配或超过 1600 万像素限制。", 415);
  const format = /\.png$/i.test(path) ? "png" : /\.webp$/i.test(path) ? "webp" : "jpeg";
  const magic = format === "png" ? bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
    : format === "jpeg" ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (!magic || (format === "png" && !staticPng(bytes))) throw invalid;
  const meta = await sharp(bytes, {limitInputPixels: MAX_PIXELS}).metadata().catch(() => undefined);
  if (!meta || meta.format !== format || (meta.pages ?? 1) !== 1 || meta.width * meta.height > MAX_PIXELS) throw invalid;
  return {mime: "image/" + format, width: meta.width, height: meta.height};
}

/** 一次授权只在当前调用栈生效，子链接、刷新和原文 URL 均重新核验。 */
export async function readResource(path: string, dataDir: string, once = false) {
  const kind = resourceKind(path);
  if (!kind) throw new ResourceError("unsupported", "暂不支持此类文件。", 415);
  await checkAccess(path, dataDir, once);
  const bytes = await readFileSafely(path, kind === "document" ? DOCUMENT_BYTES : IMAGE_BYTES);
  if (kind === "image") return {kind, bytes, ...await imageType(bytes, path)} as const;
  const invalid = new ResourceError("encoding", "仅支持 UTF-8 编码的 Markdown 文本。", 415);
  if (bytes.includes(0)) throw invalid;
  try {
    return {kind, text: new TextDecoder("utf-8", {fatal: true}).decode(bytes)} as const;
  } catch {
    throw invalid;
  }
}
