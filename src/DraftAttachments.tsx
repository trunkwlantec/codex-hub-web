import { tr } from "./i18n.ts";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LoaderCircle, X, ZoomIn, ZoomOut } from "lucide-react";
import type { FileRef } from "./api";
import { Modal } from "./Modal";
import { discardOriginals, keepOriginal, readOriginal, type DraftFile } from "./draftOriginal";

export type { DraftFile } from "./draftOriginal";

export function storeDraftFiles(key: string, files: DraftFile[]) {
  discardOriginals(key, files);
  try {
    sessionStorage.setItem(key, JSON.stringify(files));
  } catch {
    // Keep the upload references even when the browser has no space for previews.
    sessionStorage.setItem(key, JSON.stringify(files.map(({ id, name, original }) => ({ id, name, original }))));
  }
}

async function thumbnail(file: File) {
  if (!/\.(png|jpe?g|gif|webp)$/i.test(file.name) || file.size > 20 * 1024 * 1024) return;
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const side = Math.min(image.width, image.height);
    canvas.width = canvas.height = Math.min(304, side);
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2,
      side, side, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL("image/webp", 0.85);
    return url.length <= 96 * 1024 ? url : undefined;
  } finally {
    image.close();
  }
}

export function useDraftUpload(scope: string) {
  const [preview, setPreview] = useState<{scope: string; url: string}>();
  async function withPreview(file: File, upload: Promise<FileRef>): Promise<DraftFile> {
    let active = true;
    const pending = thumbnail(file).then(url => {
      if (active && url) setPreview({ scope, url });
      return url;
    }).catch(() => undefined);
    try {
      const [{ id, name }, url] = await Promise.all([upload, pending]);
      const draft: DraftFile = { id, name, thumbnail: url };
      if (url) await keepOriginal(draft, file);
      return draft;
    } finally {
      active = false;
      setPreview(current => current?.scope === scope ? undefined : current);
    }
  }
  return { withPreview, uploadingImage: preview?.scope === scope ? preview.url : undefined };
}

function OriginalViewer({ file, close }: { file: DraftFile; close: () => void }) {
  const [source, setSource] = useState<string | null>();
  const image = useRef<HTMLImageElement>(null);
  const [zoomWidth, setZoomWidth] = useState<number>();
  const zoom = !!zoomWidth;
  function toggleZoom() {
    if (image.current) setZoomWidth(zoom ? undefined :
      Math.max(image.current.naturalWidth, image.current.clientWidth * 2));
  }
  useEffect(() => {
    let live = true;
    void readOriginal(file).catch(() => undefined).then(url => {
      if (live) setSource(url ?? null);
    });
    return () => { live = false; };
  }, [file]);
  const label = zoom ? tr("适应窗口") : tr("放大查看");
  return createPortal(<Modal className="originalViewer" title={file.name} close={close}>
    {source ? <div className="originalCanvas" data-zoom={zoom}>
      <button type="button" aria-label={tr("切换图片缩放 ") + file.name} onClick={toggleZoom}>
        <img ref={image} alt={file.name} src={source} style={{width: zoomWidth}} onError={() => setSource(null)} />
      </button>
    </div> : source === null ? <div className="originalMissing">
      {file.thumbnail && <img src={file.thumbnail} alt={tr("缩略图")} />}
      <p>{tr("当前草稿没有可用的原图，请重新添加图片。")}</p>
    </div> : <p role="status">{tr("正在读取原图…")}</p>}
    {source && <button className="originalZoom" type="button" onClick={toggleZoom}>
      {zoom ? <ZoomOut size={16} /> : <ZoomIn size={16} />}{label}
    </button>}
  </Modal>, document.body);
}

function FileFace({ name }: { name: string }) {
  const dot = name.lastIndexOf(".");
  const suffix = dot > 0 && dot < name.length - 1 && name.length - dot <= 10 ? name.slice(dot) : "";
  const ext = suffix.slice(1).toUpperCase();
  const label = ext === "MARKDOWN" ? "MD" : ext.slice(0, 4) || "FILE";
  return <span className="fileFace" title={name}>
    <svg className="fileGlyph" data-format={label} viewBox="0 0 64 72" aria-hidden="true">
      <path fill="currentColor" d="M14 2h25l17 17v43a8 8 0 0 1-8 8H14a8 8 0 0 1-8-8V10a8 8 0 0 1 8-8Z"/>
      <path fill="#fff" opacity=".5" d="M39 2v11a6 6 0 0 0 6 6h11Z"/>
      <path stroke="#fff" strokeOpacity=".7" strokeWidth="3" strokeLinecap="round" d="M17 23h11M17 31h25"/>
      <text x="31" y="56" textAnchor="middle" fill="#fff" fontWeight="700"
        fontSize={label.length > 3 ? 13 : 17}>{label}</text>
    </svg>
    <span className="draftFileName"><span>{name.slice(0, name.length - suffix.length)}</span>{suffix}</span>
  </span>;
}

export function DraftAttachments({ files, uploadingImage, disabled, remove }: {
  files: DraftFile[]; uploadingImage?: string; disabled?: boolean; remove: (id: string) => void;
}) {
  const [viewing, setViewing] = useState<string>();
  const selected = files.find(file => file.id === viewing);
  if (!files.length && !uploadingImage) return null;
  return <div className="chips" role="group" aria-label={tr("消息附件")}>
    {files.map(file => (
      <div className={file.thumbnail ? "draftTile draftImage" : "draftTile draftFile"} key={file.id}>
        {file.thumbnail || file.original ? (
          <button type="button" className="openImage" aria-label={tr("查看原图 ") + file.name}
            onClick={() => setViewing(file.id)}>
            {file.thumbnail ? <img src={file.thumbnail} alt={file.name} title={tr("查看原图")} /> : <FileFace name={file.name} />}
          </button>
        ) : <FileFace name={file.name} />}
        <button type="button" className="removeAttachment" aria-label={tr("移除 ") + file.name} disabled={disabled}
          onClick={() => remove(file.id)}><X size={15} strokeWidth={2.4} /></button>
      </div>
    ))}
    {uploadingImage && <div className="draftTile draftImage" role="status" aria-label={tr("正在上传图片")}>
      <img src={uploadingImage} alt="" /><LoaderCircle className="spin" size={20} />
    </div>}
    {selected && <OriginalViewer key={selected.id} file={selected} close={() => setViewing(undefined)} />}
  </div>;
}
