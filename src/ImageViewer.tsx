import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ZoomIn, ZoomOut } from "lucide-react";
import { tr } from "./i18n.ts";
import { Modal } from "./Modal";

type Point = { x: number; y: number };
const fit = { scale: 1, x: 0, y: 0 };
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const limit = (offset: number, overflow: number) =>
  Math.sign(offset) * Math.min(Math.abs(offset), Math.max(0, overflow / 2));

export function ImageViewer({ name, source, close, missing }: {
  name: string;
  source?: string | null;
  close: () => void;
  missing?: ReactNode;
}) {
  const image = useRef<HTMLImageElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const dragged = useRef(false);
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState(fit);
  const zoom = view.scale > 1;
  const ready = source && !failed;
  useEffect(() => {
    const canvas = image.current?.parentElement;
    if (!canvas) return;
    const observer = new ResizeObserver(() => setView(fit));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [ready]);

  function toggleZoom() {
    const img = image.current;
    if (!img?.clientWidth) return;
    setView(zoom ? fit : { ...fit, scale: Math.min(8, Math.max(2, img.naturalWidth / img.clientWidth)) });
  }
  function start(e: PointerEvent<HTMLButtonElement>) {
    const points = pointers.current;
    if (e.button !== 0 || points.size >= 2) return;
    dragged.current = points.size > 0;
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e: PointerEvent<HTMLButtonElement>) {
    const points = pointers.current;
    const prev = points.get(e.pointerId);
    const img = image.current;
    if (!prev || !img?.clientWidth) return;
    const next = { x: e.clientX, y: e.clientY };
    if (!dragged.current && distance(prev, next) < 5) return;
    dragged.current = true;
    points.set(e.pointerId, next);
    const [a, b] = points.values();
    const rect = e.currentTarget.getBoundingClientRect();
    // Keep the image point under the pinch midpoint stationary as the fingers move.
    const other = a === next ? b : a;
    const ratio = other ? distance(next, other) / Math.max(1, distance(prev, other)) : 1;
    const factor = other ? 0.5 : 1;
    const anchorX = (prev.x + (other?.x ?? 0)) * factor - rect.left - rect.width / 2;
    const anchorY = (prev.y + (other?.y ?? 0)) * factor - rect.top - rect.height / 2;
    const width = img.clientWidth, height = img.clientHeight;
    setView(old => {
      const scale = Math.max(1, Math.min(8, old.scale * ratio));
      if (scale === 1) return fit;
      const change = scale / old.scale - 1;
      return {
        scale,
        x: limit(old.x + (next.x - prev.x) * factor + (old.x - anchorX) * change, width * scale - rect.width),
        y: limit(old.y + (next.y - prev.y) * factor + (old.y - anchorY) * change, height * scale - rect.height),
      };
    });
  }
  function end(e: PointerEvent<HTMLButtonElement>) {
    pointers.current.delete(e.pointerId);
  }
  return createPortal(<Modal className="originalViewer" title={name} close={close}>
    {ready ? <>
      <div className="originalCanvas" data-zoom={zoom}>
        <button type="button" aria-label={tr("切换图片缩放 ") + name}
          onPointerDown={start} onPointerMove={move} onPointerUp={end}
          onPointerCancel={end} onLostPointerCapture={end}
          onClick={e => { if (!e.detail || !dragged.current) toggleZoom(); }}>
          <img ref={image} alt={name} src={source} draggable={false} onError={() => setFailed(true)}
            style={{ transform: "translate(" + view.x + "px," + view.y + "px) scale(" + view.scale + ")" }} />
        </button>
      </div>
      <button className="originalZoom" type="button" onClick={toggleZoom}>
        {zoom ? <ZoomOut size={16} /> : <ZoomIn size={16} />}{zoom ? tr("适应窗口") : tr("放大查看")}
      </button>
    </> : source === undefined ? <p role="status">{tr("正在读取原图…")}</p>
      : missing ?? <p role="alert">{tr("原图加载失败，请关闭后重试。")}</p>}
  </Modal>, document.body);
}
