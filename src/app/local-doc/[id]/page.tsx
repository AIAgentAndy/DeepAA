import type {Metadata} from "next";
import {LocalDocumentView} from "@/components/local-document-view";

export const metadata: Metadata = {title: "本地文档 · DeepAA", referrer: "no-referrer", robots: {index: false}};

/** 首屏只传随机引用，文件正文在同源请求通过授权校验后进入共享视图。 */
export default async function LocalDocumentPage({params}: {params: Promise<{id: string}>}) {
  const {id} = await params;
  return <LocalDocumentView key={id} id={id}/>;
}
