import {test, expect} from "vitest";
import {renderToStaticMarkup} from "react-dom/server";
import {MarkdownView} from "@/components/markdown-view";

test("本地文档新页预览与本地图片使用服务端引用，不触发站内绝对路径请求", () => {
  const resources = {
    links: {"/Users/demo/说明.md": "a".repeat(32), "/Users/demo/图.png": "b".repeat(32)},
    candidateCount: 2, processedCount: 2, limited: false,
  };
  const html = renderToStaticMarkup(<MarkdownView resources={resources}
    text="[说明](/Users/demo/说明.md)\n\n![流程](/Users/demo/图.png)" />);
  expect(html).toContain('href="/local-doc/' + "a".repeat(32) + '"');
  expect(html).toContain('target="_blank"');
  expect(html).not.toContain('src="/Users/');
  expect(html).not.toContain('href="/Users/');
  expect(html).toContain("流程");
});

test("外链使用隔离的新标签，外部图片、未识别路径和危险协议不会自动发请求", () => {
  const html = renderToStaticMarkup(<MarkdownView text={'[站点](https://example.org) [本地](/Users/demo/note.md) [脚本](javascript:alert) ![外图](https://example.org/img.png)'} />);
  expect(html).toContain('rel="noopener noreferrer"');
  expect(html).not.toMatch(/<img|href="(?:javascript:|\/Users)/);
  expect(html).toContain("本地");
});

test("文档和正文共用 Mermaid 容器，不把图表源码当本地资源", () => {
  const html = renderToStaticMarkup(<MarkdownView text={"```mermaid\nflowchart LR\n A-->B\n```"}/>);
  expect(html).toContain("md-mermaid-loading");
  expect(html).not.toContain("resource-copy");
});
