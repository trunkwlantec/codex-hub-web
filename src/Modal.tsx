import { tr } from "./i18n.ts";
import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { X } from "lucide-react";

function onBackdrop(event: MouseEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false;
  const box = event.currentTarget.getBoundingClientRect();
  return event.clientX < box.left || event.clientX >= box.right ||
    event.clientY < box.top || event.clientY >= box.bottom;
}

export function Modal({
  title,
  close,
  children,
  className,
  titleIcon,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  className?: string;
  titleIcon?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={className}
      onCancel={(event) => { event.preventDefault(); close(); }}
      onPointerDownCapture={(e) => { pressedBackdrop.current = e.isPrimary && e.button === 0 && onBackdrop(e); }}
      onPointerCancel={() => { pressedBackdrop.current = false; }}
      onClick={(e) => {
        const dismiss = pressedBackdrop.current && onBackdrop(e);
        pressedBackdrop.current = false;
        if (dismiss) close();
      }}
    >
      <section>
        <header>
          <h2>{titleIcon}{title}</h2>
          <button className="icon" onClick={close} aria-label={tr("关闭")}>
            <X />
          </button>
        </header>
        {children}
      </section>
    </dialog>
  );
}
