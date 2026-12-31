import type {ConversationCategory, ConversationSide, ConversationStepDiff} from "./export-conversation";

export interface ItemIdentity {
  exchangeId: string;
  logicalId?: string;
  side: ConversationSide;
  category: ConversationCategory;
  toolName?: string;
  toolUseId?: string;
  stepDiff?: ConversationStepDiff;
}

/** 正文重组和本地引用提取共用分片边界。不同逻辑项中的 Markdown 围栏不能互相影响。 */
export function sameLogicalConversationItem(left: ItemIdentity, right: ItemIdentity): boolean {
  const sameIdentity = left.logicalId && right.logicalId
    ? left.logicalId === right.logicalId
    : left.category === right.category && left.toolName === right.toolName && left.toolUseId === right.toolUseId;
  const output = left.side === "output" && right.side === "output";
  const tool = left.side === "input" && right.side === "input"
    && left.category === "tool_result" && right.category === "tool_result" && !!left.toolUseId;
  return left.exchangeId === right.exchangeId && sameIdentity && (output || tool)
    && left.stepDiff === "unique" && right.stepDiff === "unique";
}
