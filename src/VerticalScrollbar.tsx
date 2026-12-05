import { useRef, type RefObject, type PointerEvent } from 'react';
import './verticalScrollbar.css';

export default function VerticalScrollbar({
  target,
  top,
  height,
  contentHeight,
  label,
  controls,
  onStart,
}: {
  target: RefObject<HTMLDivElement | null>;
  top: number;
  height: number;
  contentHeight: number;
  label: string;
  controls: string;
  onStart: () => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const contact = useRef<{ id: number; y: number; scroll: number; ratio: number } | null>(null);
  const limit = Math.max(0, contentHeight - height);
  const thumb = Math.min(height, Math.max(32, (height * height) / Math.max(1, contentHeight)));
  const end = (event: PointerEvent<HTMLDivElement>) => {
    if (contact.current?.id !== event.pointerId) return;
    contact.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    event.currentTarget.removeAttribute('data-dragging');
  };
  return (
    <div
      ref={track}
      className="vertical-scrollbar"
      role="scrollbar"
      aria-label={label}
      aria-controls={controls}
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={Math.round(limit)}
      aria-valuenow={Math.round(top)}
      tabIndex={limit > 0 ? 0 : -1}
      hidden={limit <= 0}
      onWheel={(event) => {
        if (!target.current) return;
        event.stopPropagation();
        onStart();
        target.current.scrollTop +=
          event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || contact.current || !target.current) return;
        event.preventDefault();
        event.stopPropagation();
        onStart();
        const ratio = limit / Math.max(1, height - thumb);
        if (event.target === event.currentTarget)
          target.current.scrollTop =
            (event.clientY - event.currentTarget.getBoundingClientRect().top - thumb / 2) * ratio;
        contact.current = {
          id: event.pointerId,
          y: event.clientY,
          scroll: target.current.scrollTop,
          ratio,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.dataset.dragging = 'true';
      }}
      onPointerMove={(event) => {
        const c = contact.current;
        if (!c || c.id !== event.pointerId || !target.current) return;
        event.preventDefault();
        event.stopPropagation();
        // Only vertical movement matters; crossing the narrow track never cancels a drag.
        target.current.scrollTop = c.scroll + (event.clientY - c.y) * c.ratio;
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onKeyDown={(event) => {
        if (!target.current) return;
        const values: Record<string, number> = {
          ArrowUp: top - 40,
          ArrowDown: top + 40,
          PageUp: top - height,
          PageDown: top + height,
          Home: 0,
          End: limit,
        };
        if (!(event.key in values)) return;
        event.preventDefault();
        event.stopPropagation();
        onStart();
        target.current.scrollTop = values[event.key];
      }}
    >
      <div
        className="vertical-scrollbar-thumb"
        style={{
          height: thumb,
          transform: `translateY(${limit ? (Math.min(limit, Math.max(0, top)) / limit) * (height - thumb) : 0}px)`,
        }}
      />
    </div>
  );
}
