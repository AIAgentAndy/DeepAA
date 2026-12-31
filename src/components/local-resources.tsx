"use client";

import {useEffect, useRef, useState, type ReactNode} from "react";
import {createPortal} from "react-dom";
import Image from "next/image";
import {Copy, FolderOpen, ImageIcon, Maximize2, ShieldCheck, X} from "lucide-react";
import {loadGrants, loadLocalResource, manageGrants, PreviewError, watchGrants} from "@/lib/local-resources/client";
import type {DirectoryGrant, LocalDocument} from "@/lib/local-resources/links";
import {SimpleDialog} from "./simple-dialog";

type Preview = {doc?: LocalDocument; image?: {url: string; width: number; height: number}; error?: PreviewError};
const describe = (error: unknown) => error instanceof PreviewError ? error : new PreviewError("读取失败，请稍后重试。");

/** 收起、切换或撤权时取消请求并释放 Blob URL，单次打开不会提升后续链接的权限。 */
export function useLocalPreview(id: string, enabled = true) {
  const [state, setState] = useState<Preview>({});
  const [request, setRequest] = useState({once: false});
  // 仅本次已确认的内容仅存在于这个视图。为其它目录授权时，不能重读或清空它。
  useEffect(() => watchGrants(() => setRequest(current => current.once ? current : {once: false})), []);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let url: string | undefined;
    setState({});
    void loadLocalResource(id, request.once, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      if ("blob" in value) {
        url = URL.createObjectURL(value.blob);
        setState({image: {url, width: value.width, height: value.height}});
      } else setState({doc: value});
    }).catch(error => {
      if (!controller.signal.aborted) setState({error: describe(error)});
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, enabled, request]);
  return {...state, retry: (once = false) => setRequest({once})};
}

/** 顶层原生模态层负责焦点与 Esc，避免关闭图片时同时退出正文全屏。 */
function Overlay({label, onClose, children, image = false}: {
  label: string; onClose: () => void; children: ReactNode; image?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(
    <dialog ref={ref} className={image ? "resource-overlay image" : "resource-overlay"} aria-label={label}
      onKeyDown={e => {if (e.key === "Escape") e.stopPropagation();}}
      onCancel={e => {e.preventDefault(); onClose();}}
      onClick={e => {if (e.target === e.currentTarget) onClose();}}>
      {children}
    </dialog>, document.body);
}

/** 只在用户操作时获取授权列表。选择文件夹使用现有系统对话框，不能手输目录。 */
function AccessDialog({path, id, onClose, onOnce}: {
  path?: string; id?: string; onClose: () => void; onOnce?: () => void;
}) {
  const [roots, setRoots] = useState<DirectoryGrant[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (path) return;
    const controller = new AbortController();
    void loadGrants(controller.signal).then(value => setRoots(value.roots))
      .catch(error => {if (!controller.signal.aborted) setMessage(describe(error).message);});
    return () => controller.abort();
  }, [path]);
  async function update(revoke?: string) {
    setBusy(true);
    setMessage("");
    try {
      const next = await manageGrants(revoke ? "revoke" : "choose", revoke || id);
      setRoots(next.roots);
      if (path && !next.cancelled) onClose();
    } catch (error) {
      setMessage(describe(error).message);
    } finally {
      setBusy(false);
    }
  }
  const title = path ? "允许访问本地文件" : "本地目录授权";
  const close = () => { if (!busy) onClose(); };
  return <Overlay label={title} onClose={close}>
    <SimpleDialog title={title} icon={<ShieldCheck size={20}/>} onClose={close}
      description="选择常用的项目父目录后，DeepAA 可以预览其中及其子目录里的 Markdown 文档和图片。可随时撤销。"
      footer={<>
        <button className="btn btn-secondary" disabled={busy} onClick={close}>{path ? "取消" : "完成"}</button>
        {onOnce && <button className="btn btn-secondary" disabled={busy} onClick={onOnce}>仅本次打开</button>}
        <button className="btn btn-primary" disabled={busy} onClick={() => void update()}>
          <FolderOpen size={15}/>{busy ? "处理中…" : path ? "选择目录并始终允许" : "添加目录"}
        </button>
      </>}>
      {path ? <><strong>当前文件</strong><p className="resource-path">{path}</p></>
        : roots.length ? roots.map(root => <div key={root.id} className="resource-grant">
          <span className="resource-path">{root.path}</span>
          <button className="btn btn-secondary" disabled={busy} onClick={() => void update(root.id)}>撤销</button>
        </div>) : <p>尚未授权目录。也可以在打开文件时选择仅本次访问。</p>}
      {message && <p className="danger-text" role="alert">{message}</p>}
    </SimpleDialog>
  </Overlay>;
}

export function DirectoryAccess() {
  const [open, setOpen] = useState(false);
  return <>
    <button className="btn btn-secondary" title="本地目录授权" onClick={() => setOpen(true)}>
      <FolderOpen size={15}/>授权目录
    </button>
    {open && <AccessDialog onClose={() => setOpen(false)}/>}
  </>;
}

/** 未授权的图片只显示操作入口，不能在挂载时弹出多个系统选择器。 */
export function PreviewFailure({id, error, retry, prompt = false}: {
  id: string; error: PreviewError; retry: (once?: boolean) => void; prompt?: boolean;
}) {
  const [open, setOpen] = useState(prompt);
  return <span className="resource-failure">
    <span role="status">{error.message}</span>
    <button className="btn btn-secondary" onClick={() => error.path ? setOpen(true) : retry()}>
      {error.path ? "允许访问" : "重试"}
    </button>
    {open && error.path && <AccessDialog id={id} path={error.path}
      onClose={() => setOpen(false)} onOnce={() => {setOpen(false); retry(true);}}/>}
  </span>;
}

/** 浏览器不支持剪贴板时保留可选中的路径，避免默默复制失败。 */
export function CopyPath({path, label = "复制路径"}: {path: string; label?: string}) {
  const [result, setResult] = useState("");
  return <button className="resource-copy" type="button" title={path} onClick={async () => {
    try {
      await navigator.clipboard.writeText(path);
      setResult("已复制");
    } catch {
      setResult("复制失败");
    }
  }}><Copy size={13}/>{result || label}</button>;
}

/** 前四张也必须先进入可视区域。只渲染本机 Blob，不把模型给出的 src 直接送入 DOM。 */
export function LocalImage({id, alt, automatic, limited = false}: {
  id: string; alt: string; automatic: boolean; limited?: boolean;
}) {
  const target = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [large, setLarge] = useState(false);
  const [broken, setBroken] = useState(false);
  const {image, error, retry} = useLocalPreview(id, visible);
  const url = image?.url;
  useEffect(() => {setBroken(false); setLarge(false);}, [url]);
  useEffect(() => {
    if (!automatic || visible || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) setVisible(true);
    });
    observer.observe(target.current!);
    return () => observer.disconnect();
  }, [automatic, visible]);
  return <span className="local-image" ref={target}>
    {image && !broken ? <button className="resource-zoom" title="放大查看" aria-label={"放大查看 " + alt}
      onClick={() => setLarge(true)}>
      <Image unoptimized src={image.url} width={image.width} height={image.height} alt={alt} onError={() => setBroken(true)}/><Maximize2 size={17}/>
    </button> : <span className="resource-placeholder">
      <ImageIcon size={17}/><span>{alt}</span>
      {broken ? <span>图片解码失败</span> : error ? <PreviewFailure id={id} error={error} retry={retry}/>
        : visible ? <span>正在加载…</span> : <button className="resource-copy" onClick={() => setVisible(true)}>
          {limited ? "已达自动预览上限，点击加载" : "查看图片"}
        </button>}
    </span>}
    {large && image && <Overlay label={alt} image onClose={() => setLarge(false)}>
      <button aria-label="关闭大图" onClick={() => setLarge(false)}><X/></button>
      <Image unoptimized src={image.url} width={image.width} height={image.height} alt={alt}/>
    </Overlay>}
  </span>;
}
