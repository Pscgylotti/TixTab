import { t as tr, useLocale } from './i18n';
import { createPortal } from 'react-dom';
import type { PageAction } from './pageOperations';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useId,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { PDFDocumentProxy } from './pdfTypes';
import type { Page } from './model';
import PageThumbnail from './PageThumbnail';
import VerticalScrollbar from './VerticalScrollbar';
import { insertionAt, insertionDestination, makeLayout, visibleRange } from './virtualLayout';
import { useScrollViewport } from './useScrollViewport';
import { ScrollVelocity, inertiaStep } from './scrollInertia';
import { pageSelectionRange, pageActionIndices } from './pageSelection';
import { Check } from 'lucide-react';
export default function PageList({
  pages,
  pdf,
  index,
  onSelect,
  onMove,
  onDelete,
  onDuplicate,
  onCopyPage,
  onPastePage,
  hasCopiedPage,
  onClearClipboard,
  onEditPages,
  selectionMode = false,
  selectionVersion = 0,
  selectedIds = [],
  onSelectionChange,
  onExitSelection,
  onCopyPages,
  onDropOnScratch,
  disabled = false,
}: {
  pages: Page[];
  pdf: PDFDocumentProxy | null;
  index: number;
  onSelect: (i: number) => void;
  onMove: (from: number, to: number) => void;
  onDelete: (i: number, anchor: DOMRect) => void;
  onDuplicate: (i: number) => void;
  onCopyPage?: (i: number) => void;
  onPastePage?: (i: number) => void;
  hasCopiedPage?: boolean;
  onClearClipboard?: () => void;
  onEditPages?: (action: PageAction, index: number) => void;
  selectionMode?: boolean;
  selectionVersion?: number;
  selectedIds?: string[];
  onSelectionChange?: (ids: string[]) => void;
  onExitSelection?: () => void;
  onCopyPages?: (indices: number[]) => void;
  onDropOnScratch?: (index: number, x: number, y: number) => boolean;
  disabled?: boolean;
}) {
  useLocale();
  const listId = useId();
  const root = useRef<HTMLDivElement>(null),
    timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    suppressClick = useRef(0);
  const [ghost, setGhost] = useState<{ index: number; x: number; y: number } | null>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState(index);
  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const pageIds = useMemo(() => pages.map((page) => page.id), [pages]);
  const keyboardRange = useRef<{ base: string[]; anchor: number } | null>(null);
  const togglePage = (at: number) => {
    keyboardRange.current = null;
    setCursor(at);
    onSelectionChange?.(
      pageSelectionRange(pageIds, selectedIds, at, at, !selected.has(pageIds[at])),
    );
  };
  const velocity = useRef(new ScrollVelocity()),
    kineticFrame = useRef(0);
  const stopKinetic = () => {
    cancelAnimationFrame(kineticFrame.current);
    kineticFrame.current = 0;
    velocity.current.reset();
  };
  const startKinetic = () => {
    let speed = velocity.current.release(performance.now()),
      last = performance.now();
    velocity.current.reset();
    if (Math.abs(speed.y) < 0.035) return;
    const frame = (time: number) => {
      kineticFrame.current = 0;
      const el = root.current;
      if (!el || contact.current) return;
      const step = inertiaStep(speed, time - last),
        old = el.scrollTop;
      el.scrollTop += step.dy;
      speed = step.velocity;
      last = time;
      if (!step.done && Math.abs(el.scrollTop - old) > 0.01)
        kineticFrame.current = requestAnimationFrame(frame);
    };
    kineticFrame.current = requestAnimationFrame(frame);
  };
  const contact = useRef<{
      id: number;
      from: number;
      to: number;
      x: number;
      y: number;
      lastY: number;
      held: boolean;
      moved: boolean;
    } | null>(null),
    autoFrame = useRef(0);
  const [viewport, measure] = useScrollViewport(root);
  const thumbWidth = root.current
    ? parseFloat(getComputedStyle(root.current).getPropertyValue('--thumbnail-width')) || 120
    : 120;
  const layout = useMemo(
    () => makeLayout(pages.map((p) => (thumbWidth * p.height) / p.width + 32)),
    [pages, thumbWidth],
  );
  const geometry = useRef(layout);
  geometry.current = layout;
  const range = visibleRange(layout, viewport.top - 4, viewport.height, 300);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null),
    [menu, setMenu] = useState<number | null>(null);
  const menuRef = useRef(menu);
  menuRef.current = menu;
  const menuIndices =
    menu === null ? [] : pageActionIndices(pageIds, selectedIds, selectionMode, menu);
  const menuSelection = new Set(menuIndices);
  const canMoveUp = menuIndices.some((i) => i > 0 && !menuSelection.has(i - 1));
  const canMoveDown = menuIndices.some((i) => i < pages.length - 1 && !menuSelection.has(i + 1));
  const [menuPosition, setMenuPosition] = useState({ left: 8, top: 8 });
  useLayoutEffect(() => {
    if (menu === null) return;
    const r = root.current?.querySelector(`[data-page-index="${menu}"]`)?.getBoundingClientRect();
    if (r)
      setMenuPosition({
        left: Math.min(window.innerWidth - 188, Math.max(8, r.right - 170)),
        top: Math.max(8, Math.min(window.innerHeight - 500, r.top + 25)),
      });
    const close = (event: Event) => {
      if (!(event.target as HTMLElement).closest('.page-actions-menu,.page-card')) setMenu(null);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [menu]);
  const cleanup = () => {
    clearTimeout(timer.current);
    cancelAnimationFrame(autoFrame.current);
    autoFrame.current = 0;
    const pointer = contact.current?.id;
    contact.current = null;
    if (pointer !== undefined && root.current?.hasPointerCapture(pointer))
      root.current.releasePointerCapture(pointer);
    setDrag(null);
    setGhost(null);
  };
  useEffect(() => {
    const cancel = () => {
      stopKinetic();
      if (contact.current) suppressClick.current = performance.now() + 800;
      cleanup();
      setMenu(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || (!contact.current && menuRef.current === null)) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    const hidden = () => {
      if (document.hidden) cancel();
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, []);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      cancelAnimationFrame(autoFrame.current);
      stopKinetic();
    },
    [],
  );
  useEffect(() => {
    stopKinetic();
    setMenu(null);
    cleanup();
  }, [pages]);
  useEffect(() => {
    cleanup();
    stopKinetic();
    keyboardRange.current = null;
    if (selectionMode) {
      setCursor(index);
      root.current?.focus({ preventScroll: true });
    }
  }, [selectionMode]);
  useEffect(() => {
    keyboardRange.current = null;
    if (selectionMode) root.current?.focus({ preventScroll: true });
  }, [selectionVersion]);
  useLayoutEffect(() => {
    const el = root.current!;
    if (contact.current) return;
    stopKinetic();
    const top = layout.offsets[index] + 4,
      bottom = layout.offsets[index + 1] + 4;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
    measure();
  }, [index, pages[index]?.id]);
  const dragTarget = () => {
    const c = contact.current,
      el = root.current;
    if (!c || !el) return;
    c.to = insertionAt(
      geometry.current,
      el.scrollTop + c.lastY - el.getBoundingClientRect().top - 4,
    );
    setDrag((old) => (old?.from === c.from && old.to === c.to ? old : { from: c.from, to: c.to }));
  };
  const autoScroll = () => {
    autoFrame.current = 0;
    const c = contact.current,
      el = root.current;
    if (!c || !c.held || !c.moved || !el) return;
    const bounds = el.getBoundingClientRect(),
      speed =
        c.lastY < bounds.top + 35
          ? -Math.min(18, (bounds.top + 35 - c.lastY) / 2)
          : c.lastY > bounds.bottom - 35
            ? Math.min(18, (c.lastY - bounds.bottom + 35) / 2)
            : 0;
    if (!speed) return;
    const previous = el.scrollTop;
    el.scrollTop += speed;
    if (el.scrollTop !== previous) {
      dragTarget();
      autoFrame.current = requestAnimationFrame(autoScroll);
    }
  };
  const down = (e: ReactPointerEvent, from: number) => {
    if (e.button !== 0 || (e.pointerType === 'touch' && !e.isPrimary)) return;
    stopKinetic();
    if (e.pointerType === 'touch') velocity.current.add(e.clientX, e.clientY, performance.now());
    setMenu(null);
    cleanup();
    const c = {
      id: e.pointerId,
      from,
      to: from,
      x: e.clientX,
      y: e.clientY,
      lastY: e.clientY,
      held: false,
      moved: false,
    };
    contact.current = c;
    root.current!.setPointerCapture(e.pointerId);
    if (selectionMode) {
      e.preventDefault();
      e.stopPropagation();
      root.current?.focus({ preventScroll: true });
      return;
    }
    timer.current = setTimeout(() => {
      if (contact.current !== c) return;
      c.held = true;
      stopKinetic();
      suppressClick.current = performance.now() + 800;
      setMenu(from);
    }, 450);
  };
  const move = (e: ReactPointerEvent) => {
    const c = contact.current;
    if (!c || c.id !== e.pointerId) return;
    const distance = Math.hypot(e.clientX - c.x, e.clientY - c.y),
      el = root.current!;
    if (!c.held) {
      if (e.pointerType === 'touch') velocity.current.add(e.clientX, e.clientY, performance.now());
      if (c.moved || distance > 8) {
        clearTimeout(timer.current);
        c.moved = true;
        suppressClick.current = performance.now() + 800;
        if (selectionMode || e.pointerType !== 'mouse') el.scrollTop -= e.clientY - c.lastY;
      }
    } else if (distance > 6) {
      e.preventDefault();
      c.moved = true;
      setMenu(null);
      if (onDropOnScratch) {
        setGhost((old) => old ?? { index: c.from, x: e.clientX, y: e.clientY });
        if (ghostRef.current)
          ghostRef.current.style.transform = `translate(${e.clientX + 14}px,${e.clientY + 16}px) rotate(-2deg)`;
      }
      c.lastY = e.clientY;
      dragTarget();
      if (!autoFrame.current) autoFrame.current = requestAnimationFrame(autoScroll);
    }
    c.lastY = e.clientY;
  };
  const end = (e: ReactPointerEvent, cancel = false) => {
    const c = contact.current;
    if (!c || c.id !== e.pointerId) return;
    if (c.held || c.moved) suppressClick.current = performance.now() + 800;
    if (!cancel && !c.held && !c.moved) {
      suppressClick.current = performance.now() + 800;
      if (selectionMode) {
        const releaseCard = document.elementFromPoint(e.clientX, e.clientY)?.closest('.page-card');
        if (
          Math.hypot(e.clientX - c.x, e.clientY - c.y) <= 8 &&
          releaseCard === root.current?.querySelector(`[data-page-index="${c.from}"]`)
        ) {
          togglePage(c.from);
        }
      } else onSelect(c.from);
    }
    if (!cancel && c.held && c.moved) {
      const destination = insertionDestination(c.from, c.to);
      if (!onDropOnScratch?.(c.from, e.clientX, e.clientY) && c.from !== destination)
        onMove(c.from, destination);
    }
    const coast = !cancel && !c.held && c.moved && e.pointerType === 'touch';
    cleanup();
    if (coast) startKinetic();
    else velocity.current.reset();
  };
  return (
    <>
      {ghost &&
        pages[ghost.index] &&
        createPortal(
          <div
            ref={ghostRef}
            className="scratch-page-drag-preview"
            aria-hidden="true"
            style={{ transform: `translate(${ghost.x + 14}px,${ghost.y + 16}px) rotate(-2deg)` }}
          >
            <PageThumbnail page={pages[ghost.index]} pdf={pdf} />
            <span>{tr('复制到草稿纸')}</span>
          </div>,
          document.body,
        )}
      <div className="page-list-frame">
        <div
          className={`page-list${selectionMode ? ' page-list-selecting' : ''}`}
          id={listId}
          role={selectionMode ? 'listbox' : undefined}
          aria-label={selectionMode ? tr('选择页面') : undefined}
          aria-multiselectable={selectionMode ? true : undefined}
          tabIndex={selectionMode ? 0 : undefined}
          onKeyDown={(event) => {
            if (
              selectionMode &&
              [
                'ArrowUp',
                'ArrowDown',
                'ArrowLeft',
                'ArrowRight',
                'Enter',
                ' ',
                'Escape',
                'Home',
                'End',
              ].includes(event.key)
            ) {
              event.preventDefault();
              event.stopPropagation();
              if (event.key === 'Escape') {
                onExitSelection?.();
                return;
              }
              const at = Math.min(cursor, pages.length - 1);
              if (event.key === 'Enter' || event.key === ' ') {
                togglePage(at);
                return;
              }
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? pages.length - 1
                    : Math.max(
                        0,
                        Math.min(
                          pages.length - 1,
                          at + (['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : -1),
                        ),
                      );
              if (event.shiftKey) {
                keyboardRange.current ||= { base: [...selectedIds], anchor: at };
                onSelectionChange?.(
                  pageSelectionRange(
                    pageIds,
                    keyboardRange.current.base,
                    keyboardRange.current.anchor,
                    next,
                  ),
                );
              } else keyboardRange.current = null;
              setCursor(next);
              const el = root.current!,
                top = layout.offsets[next] + 4,
                bottom = layout.offsets[next + 1] + 4;
              if (top < el.scrollTop) el.scrollTop = top;
              else if (bottom > el.scrollTop + el.clientHeight)
                el.scrollTop = bottom - el.clientHeight;
              el.focus({ preventScroll: true });
              measure();
              return;
            }
            if (
              selectionMode &&
              (event.ctrlKey || event.metaKey) &&
              event.key.toLowerCase() === 'a'
            ) {
              event.preventDefault();
              event.stopPropagation();
              keyboardRange.current = null;
              onSelectionChange?.(pageIds);
              return;
            }
            if (
              !(event.ctrlKey || event.metaKey) ||
              event.altKey ||
              event.shiftKey ||
              !['c', 'v'].includes(event.key.toLowerCase())
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            const value = (event.target as HTMLElement)
              .closest('[data-page-index]')
              ?.getAttribute('data-page-index');
            const at = value === null || value === undefined ? index : Number(value);
            if (!Number.isInteger(at) || !pages[at]) return;
            if (event.key.toLowerCase() === 'c') {
              if (selectionMode)
                onCopyPages?.(pages.flatMap((p, i) => (selected.has(p.id) ? [i] : [])));
              else onCopyPage?.(at);
            } else if (hasCopiedPage && !disabled)
              onPastePage?.(
                selectionMode ? (pageActionIndices(pageIds, selectedIds, true).at(-1) ?? at) : at,
              );
          }}
          ref={root}
          onPointerDownCapture={(e) => {
            if (contact.current && contact.current.id !== e.pointerId) {
              stopKinetic();
              cleanup();
            } else if (!contact.current) stopKinetic();
          }}
          onWheel={stopKinetic}
          onPointerMove={move}
          onPointerUp={(e) => end(e)}
          onPointerCancel={(e) => end(e, true)}
          onLostPointerCapture={(e) => end(e, true)}
        >
          <div className="virtual-thumbnail-layout" style={{ height: layout.total }}>
            {drag && (
              <div
                className="page-insertion-line"
                data-insertion-index={drag.to}
                aria-hidden="true"
                style={{ top: Math.max(0, Math.min(layout.total - 2, layout.offsets[drag.to])) }}
              />
            )}
            {pages.slice(range.start, range.end).map((p, n) => {
              const i = range.start + n;
              return (
                <div
                  className="page-list-item"
                  key={p.id}
                  style={{
                    position: 'absolute',
                    top: layout.offsets[i],
                    left: 0,
                    right: 0,
                    height: layout.offsets[i + 1] - layout.offsets[i],
                  }}
                >
                  <button
                    className={`page-card ${(selectionMode ? selected.has(p.id) : i === index) ? 'selected' : ''} ${drag?.from === i ? 'dragging' : ''}`}
                    role={selectionMode ? 'option' : undefined}
                    aria-selected={selectionMode ? selected.has(p.id) : undefined}
                    data-selection-cursor={selectionMode && cursor === i ? true : undefined}
                    tabIndex={selectionMode ? -1 : undefined}
                    aria-label={tr('第 {0} 页', i + 1)}
                    data-page-index={i}
                    draggable={false}
                    onPointerDown={(e) => down(e, i)}
                    onClick={(event) => {
                      if (selectionMode) {
                        // Pointer activation is committed on release. Keep non-pointer
                        // activation (including assistive technology) available.
                        if (event.detail === 0) togglePage(i);
                      } else if (performance.now() > suppressClick.current) onSelect(i);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      if (selectionMode && contact.current) return;
                      cleanup();
                      if (selectionMode) {
                        keyboardRange.current = null;
                        setCursor(i);
                        if (!selected.has(p.id)) onSelectionChange?.([p.id]);
                      }
                      setMenu(i);
                    }}
                  >
                    <PageThumbnail page={p} pdf={pdf} />
                    {selectionMode && (
                      <span
                        className={`page-selection-check${selected.has(p.id) ? ' checked' : ''}`}
                        aria-hidden="true"
                      >
                        {selected.has(p.id) && <Check size={12} />}
                      </span>
                    )}
                    <div className="page-caption">
                      <span>{String(i + 1).padStart(2, '0')}</span>
                      <span>
                        {p.sourceIndex === null ? tr('空白页') : tr('原稿 {0}', p.sourceIndex + 1)}
                      </span>
                      {i === index && <span className="selected-dot" />}
                    </div>
                  </button>
                  {menu === i &&
                    createPortal(
                      <div
                        className="page-actions-menu"
                        style={menuPosition}
                        role="menu"
                        aria-label={
                          selectionMode
                            ? tr('管理所选 {0} 页', menuIndices.length)
                            : tr('管理第 {0} 页', i + 1)
                        }
                        onPointerDown={(e) => e.stopPropagation()}
                      >
                        <button
                          role="menuitem"
                          disabled={disabled || !canMoveUp}
                          onClick={() => onMove(i, i - 1)}
                        >
                          {tr('上移')}
                        </button>
                        <button
                          role="menuitem"
                          disabled={disabled || !canMoveDown}
                          onClick={() => onMove(i, i + 1)}
                        >
                          {tr('下移')}
                        </button>
                        <button
                          role="menuitem"
                          disabled={
                            disabled || !menuIndices.length || menuIndices.length === pages.length
                          }
                          onClick={(event) => {
                            setMenu(null);
                            onDelete(i, event.currentTarget.getBoundingClientRect());
                          }}
                        >
                          {tr(selectionMode ? '删除所选页面' : '删除')}
                        </button>
                        <button
                          role="menuitem"
                          disabled={disabled || !menuIndices.length}
                          onClick={() => {
                            setMenu(null);
                            onDuplicate(i);
                          }}
                        >
                          {tr(selectionMode ? '创建所选页副本' : '复制页面')}
                        </button>
                        {onCopyPage && (
                          <button
                            role="menuitem"
                            disabled={disabled || !menuIndices.length}
                            onClick={() => {
                              setMenu(null);
                              if (selectionMode) onCopyPages?.(menuIndices);
                              else onCopyPage(i);
                            }}
                          >
                            {tr(selectionMode ? '复制所选页面到剪贴板' : '复制页面到剪贴板')}
                          </button>
                        )}
                        {onPastePage && (
                          <button
                            role="menuitem"
                            disabled={disabled || !hasCopiedPage}
                            onClick={() => {
                              setMenu(null);
                              onPastePage(menuIndices.at(-1) ?? i);
                            }}
                          >
                            {tr(selectionMode ? '粘贴到最后一个所选页后' : '粘贴页面')}
                          </button>
                        )}
                        {onClearClipboard && (
                          <button
                            role="menuitem"
                            disabled={!hasCopiedPage}
                            onClick={() => {
                              setMenu(null);
                              onClearClipboard();
                            }}
                          >
                            {tr('清除页面剪贴板')}
                          </button>
                        )}
                        {onEditPages &&
                          (['rotate', 'crop', 'split'] as const).map((action) => (
                            <button
                              key={action}
                              role="menuitem"
                              disabled={disabled || !menuIndices.length}
                              onClick={() => {
                                setMenu(null);
                                onEditPages(action, i);
                              }}
                            >
                              {tr(
                                { rotate: '旋转页面', crop: '裁剪页面', split: '拆分 / 提取 PDF' }[
                                  action
                                ],
                              )}
                            </button>
                          ))}
                        <button role="menuitem" onClick={() => setMenu(null)}>
                          {tr('关闭')}
                        </button>
                      </div>,
                      document.body,
                    )}
                </div>
              );
            })}
          </div>
        </div>
        <VerticalScrollbar
          target={root}
          top={viewport.top}
          height={viewport.height}
          contentHeight={root.current?.scrollHeight ?? layout.total + 16}
          label={tr('页面预览滚动条')}
          controls={listId}
          onStart={() => {
            stopKinetic();
            cleanup();
          }}
        />
      </div>
    </>
  );
}
