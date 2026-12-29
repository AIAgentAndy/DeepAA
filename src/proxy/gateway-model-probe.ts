import type {ModelTokenMatch} from "./gateway-prefix.js";

/**
 * 自研 Agent 的授权边界是唯一的顶层 model。按字节增量扫描，仅暂存键与模型字符串，
 * 不尝试物化消息和工具。即便另一个 model 跨越后续 TCP 分片也能在交给上游前拦截。
 */
export class GatewayModelProbe {
  private offset = 0;
  private depth = 0;
  private quoted = false;
  private escaped = false;
  private key = false;
  private waitingValue = false;
  private seenRoot = false;
  private start = 0;
  private token: number[] = [];
  private found?: ModelTokenMatch;

  /** 返回绝对字节区间；null 表示根结构、值或字段唯一性有歧义，应立即停止转发。 */
  push(chunk: Buffer): ModelTokenMatch | null | undefined {
    for (const byte of chunk) {
      const offset = this.offset++;
      if (this.quoted) {
        if (this.depth === 1 && (this.key || this.waitingValue) && this.token.length <= 2048) this.token.push(byte);
        if (this.escaped) this.escaped = false;
        else if (byte === 92) this.escaped = true;
        else if (byte === 34) {
          this.quoted = false;
          if (this.depth === 1 && (this.key || this.waitingValue) && !this.completeString()) return null;
        }
        continue;
      }
      if (byte === 32 || byte === 9 || byte === 10 || byte === 13) continue;
      if (!this.depth && (this.seenRoot || byte !== 123)) return null;
      if (byte === 34) {
        this.quoted = true;
        this.start = offset;
        if (this.depth === 1) this.token = [byte];
      } else if (this.depth === 1 && this.waitingValue && byte !== 58) {
        return null;
      } else if (byte === 123 || byte === 91) {
        this.seenRoot = true;
        if (++this.depth === 1) this.key = true;
      } else if (byte === 125 || byte === 93) {
        this.depth--;
      } else if (this.depth === 1 && byte === 44) {
        this.key = true;
      }
    }
    return this.found;
  }

  /** 只解码至多 2048 字节的顶层键或模型值，包含 JSON Unicode 转义的同名键同等处理。 */
  private completeString(): boolean {
    if (this.token.length > 2048) return false;
    let value: string;
    try {
      value = JSON.parse(Buffer.from(this.token).toString("utf8"));
    } catch {
      return false;
    }
    if (this.key) {
      this.key = false;
      this.waitingValue = value === "model";
      return !this.waitingValue || !this.found;
    }
    this.waitingValue = false;
    if (!value.trim() || value.length > 256) return false;
    this.found = {start: this.start, end: this.offset, model: value.trim()};
    return true;
  }
}
