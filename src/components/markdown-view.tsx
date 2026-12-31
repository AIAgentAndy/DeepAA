"use client";

import ReactMarkdown, {defaultUrlTransform} from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { MermaidDiagram, isMermaidCodeElement, reactNodeText } from "./mermaid-diagram";
import {CopyPath, LocalImage} from "./local-resources";
import {localLink, MARKDOWN_CHAR_LIMIT, MAX_INLINE_IMAGES, resourceKind, type ResourceLinks} from "@/lib/local-resources/links";

/**
 * 共享 Markdown 渲染视图：GFM（表格/任务列表/删除线）+ 代码块语法高亮
 * （rehype-highlight，未知语言自动按纯文本处理）+ 代码块外壳（语言标签与
 * hover 复制按钮，VitePress 同款互斥淡出）+ ```mermaid 代码块渲染为图表
 * （mermaid 主包按需动态加载，见 mermaid-diagram.tsx）。
 * 默认不渲染原始 HTML（react-markdown 默认行为），模型输出无法注入脚本。
 */

/** 提取 pre 内 code 元素的语言名（language-xxx → xxx），无语言返回 null。 */
function codeElementLanguage(node: ReactNode): string | null {
  if (typeof node !== "object" || node === null || !("props" in node)) return null;
  const element = node as ReactElement<{ className?: unknown }>;
  if (typeof element.props.className !== "string") return null;
  const match = element.props.className.match(/(?:^|\s)language-([^\s]+)/);
  return match ? match[1] : null;
}

function CodeBlockShell({
  language,
  children,
}: {
  language: string | null;
  children: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);
  const preRef = useRef<HTMLPreElement>(null);

  async function copySource() {
    const text = preRef.current?.textContent ?? "";
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        // 非安全上下文兜底：临时 textarea + execCommand（127.0.0.1 正常走 clipboard API）。
        const area = document.createElement("textarea");
        area.value = text;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        area.remove();
      }
      setCopied(true);
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // 复制失败（如浏览器权限）静默：按钮回到默认态，不打断阅读。
    }
  }

  return (
    <div className="md-code-block">
      {language ? <span className="md-code-lang">{language}</span> : null}
      <button
        type="button"
        className={`md-code-copy${copied ? " copied" : ""}`}
        onClick={() => void copySource()}
        aria-label={copied ? "已复制" : "复制代码"}
      >
        {copied ? "已复制" : "复制"}
      </button>
      <pre ref={preRef}>{children}</pre>
    </div>
  );
}

/** ```mermaid 代码块在 pre 层整体替换为图表；普通代码块套复制外壳。 */
const markdownComponents: Components = {
  pre({ children }) {
    const only = Array.isArray(children) ? children[0] : children;
    if (isMermaidCodeElement(only)) {
      const chart = reactNodeText(
        (only as { props: { children?: ReactNode } }).props.children,
      ).replace(/\n$/, "");
      return <MermaidDiagram chart={chart} />;
    }
    return (
      <CodeBlockShell language={codeElementLanguage(only)}>
        {children}
      </CodeBlockShell>
    );
  },
};

/** 外链保留协议过滤。本地链接只通过已登记的引用跳转，文件地址永远不作原生 href/src。 */
export function MarkdownView({text, resources}: {text: string; resources?: ResourceLinks}) {
  const oversized = text.length > MARKDOWN_CHAR_LIMIT;
  const content = useMemo(() => {
    if (oversized) return null;
    const automatic = new Set<number>();
    const components: Components = {
      ...markdownComponents,
      a({href = "", children, title, node}) {
        // 缩略图自身包含授权及放大按钮。与跳转入口并列，不能将操作按钮嵌入 a。
        const linkedImage = node?.children.some(n => n.type === "element" && n.tagName === "img");
        const label = linkedImage ? title || "打开链接" : children;
        const renderLink = (link: ReactNode) => linkedImage ? <>{children}{link}</> : link;
        if (/^https?:\/\//i.test(href)) {
          return renderLink(<a href={href} title={title} target="_blank" rel="noopener noreferrer">{label}</a>);
        }
        if (/^(?:#|mailto:|\/(?:export|token-pricing|dashboard)?(?:[?#]|$))/i.test(href)) {
          return renderLink(<a href={href} title={title}>{label}</a>);
        }
        const key = localLink(href);
        if (!key) return <>{children}</>;
        const id = resources?.links[key];
        if (id && resourceKind(key) === "document") {
          return renderLink(<a href={`/local-doc/${id}`} title={key} target="_blank" rel="noopener noreferrer">{label}</a>);
        }
        if (id && resourceKind(key) === "image") {
          return renderLink(<LocalImage id={id} alt={reactNodeText(label) || key} automatic={false}/>);
        }
        return <span title={key}>{children} <CopyPath path={key} label="复制路径"/></span>;
      },
      img({src, alt, node}) {
        const value = typeof src === "string" ? src : "";
        const label = alt || "图片";
        if (/^https?:\/\//i.test(value)) {
          return <a href={value} target="_blank" rel="noopener noreferrer">{label}（外部图片）</a>;
        }
        const key = localLink(value);
        const id = key && resources?.links[key];
        if (!id || resourceKind(key) !== "image") {
          return <span>{label}（无法自动预览）{key && <CopyPath path={key}/>}</span>;
        }
        const offset = node?.position?.start.offset;
        const auto = offset !== undefined && automatic.has(offset);
        return <LocalImage id={id} alt={label} automatic={auto} limited={!auto}/>;
      },
    };
    return (
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeHighlight]}
        components={components}
        urlTransform={(value, attribute, node) => {
          const key = localLink(value);
          const offset = node.position?.start.offset;
          if (key && resources?.links[key] && resourceKind(key) === "image" && attribute === "src"
            && offset !== undefined && automatic.size < MAX_INLINE_IMAGES) automatic.add(offset);
          return key ? value : defaultUrlTransform(value);
        }}
      >
        {text}
      </ReactMarkdown>
    );
  }, [oversized, text, resources]);
  if (oversized) {
    return <><p role="status">正文超过 20 万字符，已切换为纯文本。</p><div className="txt">{text}</div></>;
  }
  return <div className="markdown-view">
    {resources?.limited && <p className="resource-notice" role="status">部分本地引用受限，未解析的链接可复制路径。</p>}
    {content}
  </div>;
}
