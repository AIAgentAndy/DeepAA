"use client";

import {useEffect, useState} from "react";
import Image from "next/image";
import {Braces, FileText, ExternalLink} from "lucide-react";
import {MarkdownView} from "./markdown-view";
import {ThemeToggle} from "./theme-toggle";
import {CopyPath, DirectoryAccess, PreviewFailure, useLocalPreview} from "./local-resources";

/** 与正文共用渲染、授权和主题。仅本次打开时原文在内存切换，不发放第二次读取权限。 */
export function LocalDocumentView({id}: {id: string}) {
  const {doc, error, retry} = useLocalPreview(id);
  const [source, setSource] = useState(false);
  const filename = (doc?.path ?? error?.path)?.split(/[\\/]/).pop() || "本地文档";
  useEffect(() => {document.title = filename + " · DeepAA";}, [filename]);
  return <main className="document-shell">
    <header className="document-toolbar">
      <div className="document-identity">
        <Image src="/deepaa-mark.png" unoptimized alt="DeepAA" width={28} height={28}/>
        <FileText size={17} aria-hidden="true"/><strong title={doc?.path}>{filename}</strong>
      </div>
      <div className="document-tools">
        {doc && <>
          <CopyPath path={doc.path}/>
          {doc.rawHref
            ? <a href={doc.rawHref} className="btn btn-secondary" target="_blank" rel="noopener noreferrer">查看原文<ExternalLink size={13}/></a>
            : <button className="btn btn-secondary" onClick={() => setSource(!source)}><Braces size={14}/>{source ? "返回预览" : "查看原文"}</button>}
        </>}
        <DirectoryAccess/>
        <ThemeToggle/>
      </div>
    </header>
    <article className="document-content">
      {doc ? source ? <pre className="document-source">{doc.text}</pre>
        : doc.text.trim() ? <MarkdownView text={doc.text} resources={doc.resources}/> : <p>这是一个空文档。</p>
        : error ? <PreviewFailure error={error} id={id} retry={retry} prompt/>
        : <p role="status">正在打开文档…</p>}
    </article>
  </main>;
}
