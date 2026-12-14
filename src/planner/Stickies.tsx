import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  CalendarDays,
  Check,
  Copy,
  PencilLine,
  Trash2,
  X,
} from 'lucide-react';
import {
  distance,
  stickySchema,
  type Book,
  type Column,
  type Layout,
  type Sticky,
} from '../../server/planning';
import type { useBook } from './useBook';
import './stickies.css';

const clipboardType = 'application/x-turntable-sticky';
const papers = { yellow: '淡黄', blue: '淡蓝', green: '淡绿', pink: '淡红', clear: '透明' };
const directions = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
type Box = { left: number; top: number; width: number; height: number };
type Drag = {
  x: number;
  y: number;
  original: Box;
  direction: string;
  copy: boolean;
  note?: Sticky;
};

export function pastedSticky(data: DataTransfer) {
  const raw = data.getData(clipboardType);
  if (!raw) return;
  try {
    const parsed = stickySchema.safeParse(JSON.parse(raw));
    if (parsed.success) return { ...parsed.data, id: crypto.randomUUID() };
  } catch {
    return;
  }
}

// Read the latest queued layout so that a rapid edit and move compose.
export function stickyPatch(note: Sticky, remove = false) {
  return ({ layout }: Book) => {
    const stickies = layout.stickies.filter((s) => s.id !== note.id);
    if (!remove) stickies.push(note);
    return { layout: { ...layout, stickies }, put: [], remove: [] };
  };
}

function resize({ original: box, direction }: Drag, dx: number, dy: number): Box {
  const { left, top, width, height } = box;
  if (direction === 'move')
    return { ...box, left: Math.max(0, left + dx), top: Math.max(0, top + dy) };
  const west = direction.includes('w'),
    north = direction.includes('n');
  const w = Math.max(
    100,
    Math.min(
      west ? left + width : 2400,
      2400,
      width + (west ? -dx : direction.includes('e') ? dx : 0),
    ),
  );
  const h = Math.max(
    52,
    Math.min(
      north ? top + height : 4000,
      4000,
      height + (north ? -dy : direction.includes('s') ? dy : 0),
    ),
  );
  return {
    left: west ? left + width - w : left,
    top: north ? top + height - h : top,
    width: w,
    height: h,
  };
}

function startLabel(start: string, today: string) {
  const days = distance(today, start);
  const date = start.slice(0, 4) === today.slice(0, 4) ? start.slice(5).replace('-', '/') : start;
  return (
    date +
    ' 开始 · ' +
    (days === 0 ? '今天' : days > 0 ? '还有 ' + days + ' 天' : '已过 ' + -days + ' 天')
  );
}

type Props = {
  layout: Layout;
  cols: Column[];
  rows: { date: string }[];
  frozen: number;
  header: number;
  rowHeight: number;
  zoom: number;
  today: string;
  drawing: boolean;
  done: () => void;
  save: ReturnType<typeof useBook>['save'];
};

export function Stickies({
  layout,
  cols,
  rows,
  frozen,
  header,
  rowHeight,
  zoom,
  today,
  drawing,
  done,
  save,
}: Props) {
  const layer = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [preview, setPreview] = useState<Box>();
  const [active, setActive] = useState('');
  const [draft, setDraft] = useState<Sticky>();
  const [calendar, setCalendar] = useState(false);
  const saved = layout.stickies.find((s) => s.id === active);
  const current = draft ?? saved;
  const dates = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach(({ date }, i) => {
      if (!map.has(date)) map.set(date, i);
    });
    return map;
  }, [rows]);
  const offsets = useMemo(() => {
    let x = 0;
    return cols.map((c) => {
      const left = x;
      x += c.width;
      return { id: c.id, left };
    });
  }, [cols]);
  const columnLeft = useMemo(() => new Map(offsets.map((c) => [c.id, c.left])), [offsets]);

  function position(s: Sticky): Box | undefined {
    const row = dates.get(s.date);
    if (row === undefined) return;
    const left = columnLeft.get(s.column);
    // Temporarily hidden columns keep their notes. Deleted columns fall back to the sheet edge.
    if (left === undefined && layout.columns.some((c) => c.id === s.column)) return;
    return {
      left: (left ?? 0) + s.x,
      top: row * rowHeight + s.y,
      width: s.width,
      height: s.height,
    };
  }
  function anchor(box: Box) {
    const col = offsets.reduce((best, c) => (c.left <= box.left ? c : best));
    const row = rows[Math.min(rows.length - 1, Math.floor(box.top / rowHeight))];
    return {
      column: col.id,
      date: row.date,
      x: box.left - col.left,
      y: box.top - dates.get(row.date)! * rowHeight,
      width: box.width,
      height: box.height,
    };
  }
  function finish(cancel = false) {
    if (!cancel && draft && draft !== saved) {
      if (draft.text.trim() || draft.start) void save(stickyPatch(draft));
      else if (saved) void save(stickyPatch(saved, true));
    }
    setDraft(undefined);
    setActive('');
    setCalendar(false);
    drag.current = null;
    setPreview(undefined);
  }
  function update(note: Sticky) {
    if (draft) setDraft(note);
    else void save(stickyPatch(note));
  }
  function duplicate(note: Sticky, target = note) {
    const pos = position(target);
    if (!pos) return;
    const copy = {
      ...note,
      ...anchor({ width: note.width, height: note.height, left: pos.left + 18, top: pos.top + 18 }),
      id: crypto.randomUUID(),
    };
    finish();
    void save(stickyPatch(copy));
    setActive(copy.id);
  }
  useEffect(() => {
    if (!active && !drawing) return;
    let closed = false;
    function outside(e: Event) {
      const target = e.target as Node;
      if (closed || toolbar.current?.contains(target) || selected.current?.contains(target)) return;
      if (drawing && layer.current?.contains(target)) return;
      closed = true;
      if (drawing) done();
      else finish();
    }
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
    };
  });

  useLayoutEffect(() => {
    const el = selected.current,
      bar = toolbar.current;
    if (!el || !bar) return;
    const port = layer.current!.closest('.grid-port')!;
    function place() {
      const area = port.getBoundingClientRect(),
        r = el!.getBoundingClientRect();
      const minY = area.top + header * zoom;
      const w = bar!.offsetWidth,
        h = bar!.offsetHeight;
      const shown =
        r.bottom > minY &&
        r.top < area.bottom &&
        r.right > area.left + frozen * zoom &&
        r.left < area.right;
      const y =
        r.top - h - 10 >= area.top ? r.top - h - 10 : Math.min(area.bottom - h - 6, r.bottom + 10);
      Object.assign(bar!.style, {
        visibility: shown && !preview ? 'visible' : 'hidden',
        left: Math.max(6, Math.min(area.right - w - 6, r.left + r.width / 2 - w / 2)) + 'px',
        top: Math.max(area.top, y) + 'px',
      });
    }
    place();
    port.addEventListener('scroll', place);
    window.addEventListener('resize', place);
    return () => {
      port.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
    };
  }, [current, calendar, preview, header, frozen, zoom, cols, rows]);
  useLayoutEffect(() => {
    if (!draft && current) selected.current?.focus({ preventScroll: true });
  }, [active, !!current, !!draft]);

  function point(e: PointerEvent) {
    const r = layer.current!.getBoundingClientRect();
    return {
      x: Math.max(0, Math.round((e.clientX - r.left) / zoom)),
      y: Math.max(0, Math.round((e.clientY - r.top) / zoom)),
    };
  }
  function begin(e: PointerEvent<HTMLDivElement>, note?: Sticky) {
    if (!e.isPrimary || e.button !== 0 || (e.target as Element).closest('textarea')) return;
    e.preventDefault();
    const { x, y } = point(e);
    const direction = note ? ((e.target as HTMLElement).dataset.resize ?? 'move') : 'draw';
    const original = note ? position(note)! : { left: x, top: y, width: 220, height: 126 };
    drag.current = { x, y, original, direction, note, copy: direction === 'move' && e.altKey };
    e.currentTarget.setPointerCapture(e.pointerId);
    if (note) {
      setActive(note.id);
      if (!draft) e.currentTarget.focus({ preventScroll: true });
    }
  }
  function dragBox(e: PointerEvent, d: Drag) {
    const { x, y } = point(e);
    const dx = x - d.x,
      dy = y - d.y;
    if (Math.abs(dx) + Math.abs(dy) < 4) return;
    const box =
      d.direction === 'draw'
        ? {
            left: Math.min(x, d.x),
            top: Math.min(y, d.y),
            width: Math.max(100, Math.min(2400, Math.abs(dx))),
            height: Math.max(52, Math.min(4000, Math.abs(dy))),
          }
        : resize(d, dx, dy);
    if (d.direction === 'move' && !e.shiftKey) {
      const line = Math.round(box.top / rowHeight) * rowHeight;
      if (Math.abs(line - box.top) <= 3) box.top = line;
      const edge = offsets.find((c) => Math.abs(c.left - box.left) <= 3);
      if (edge) box.left = edge.left;
    }
    box.top = Math.min(box.top, rows.length * rowHeight - 1);
    return box;
  }
  function release(e: PointerEvent) {
    const d = drag.current;
    if (!d || !e.isPrimary) return;
    const box = dragBox(e, d);
    drag.current = null;
    setPreview(undefined);
    if (!d.note) {
      const note: Sticky = {
        id: crypto.randomUUID(),
        ...anchor(box ?? d.original),
        text: '',
        paper: 'yellow',
        ink: '#344231',
        size: 15,
        bold: false,
        align: 'left',
      };
      setActive(note.id);
      setDraft(note);
      done();
    } else if (box) {
      const moved = { ...d.note, ...anchor(box) };
      if (d.copy) {
        finish();
        moved.id = crypto.randomUUID();
        void save(stickyPatch(moved));
        setActive(moved.id);
      } else update(moved);
    }
  }

  const notes = draft
    ? [...layout.stickies.filter((s) => s.id !== draft.id), draft]
    : layout.stickies;
  return (
    <div
      className={'sticky-layer' + (drawing ? ' drawing' : '')}
      ref={layer}
      style={{ left: frozen, top: header, minWidth: 'calc(100cqw - ' + frozen + 'px)' }}
      onPointerDown={drawing ? (e) => begin(e) : undefined}
      onPointerMove={(e) => {
        if (drag.current && e.isPrimary) setPreview(dragBox(e, drag.current));
      }}
      onPointerUp={release}
      onPointerCancel={() => {
        drag.current = null;
        setPreview(undefined);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          if (calendar) setCalendar(false);
          else if (drag.current) {
            drag.current = null;
            setPreview(undefined);
          } else finish(true);
          return;
        }
        if (
          !current ||
          e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLSelectElement ||
          e.target instanceof HTMLButtonElement
        )
          return;
        if (draft) {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) finish();
          return;
        }
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          void save(stickyPatch(current, true));
          finish(true);
        } else if (e.key === 'Enter' || e.key === 'F2') {
          e.preventDefault();
          setDraft(current);
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
          e.preventDefault();
          finish(true);
          void save(undefined, e.shiftKey ? 'redo' : 'undo');
        }
      }}
      onCopy={(e) => {
        e.stopPropagation();
        if (!current || draft) return;
        e.preventDefault();
        e.clipboardData.setData('text/plain', current.text);
        e.clipboardData.setData(clipboardType, JSON.stringify(current));
      }}
      onCut={(e) => e.stopPropagation()}
      onPaste={(e) => {
        e.stopPropagation();
        if (draft) return;
        e.preventDefault();
        const copy = pastedSticky(e.clipboardData);
        if (copy && current) duplicate(copy, current);
      }}
    >
      {notes.map((s) => {
        const isActive = active === s.id;
        const box = isActive && preview && !drag.current?.copy ? preview : position(s);
        if (!box) return null;
        return (
          <div
            className={'sticky-note paper-' + s.paper + (isActive ? ' active' : '')}
            key={s.id}
            ref={isActive ? selected : undefined}
            role="group"
            aria-label={'便签 · ' + s.date}
            tabIndex={0}
            title={isActive ? undefined : s.text}
            style={{
              ...box,
              color: s.ink,
              fontSize: s.size,
              fontWeight: s.bold ? 700 : 400,
              textAlign: s.align,
            }}
            onFocus={(e) => {
              if (e.target === e.currentTarget) setActive(s.id);
            }}
            onPointerDown={(e) => begin(e, s)}
            onDoubleClick={() => setDraft(s)}
            onContextMenu={(e) => {
              e.preventDefault();
              setActive(s.id);
              setCalendar(true);
            }}
          >
            {s.start && (
              <div className="sticky-date">
                <CalendarDays />
                {startLabel(s.start, today)}
              </div>
            )}
            {draft?.id === s.id ? (
              <textarea
                autoFocus
                aria-label="便签内容"
                placeholder="写下备注或目标…"
                maxLength={10000}
                onContextMenu={(e) => e.stopPropagation()}
                value={draft.text}
                onChange={(e) => setDraft({ ...draft, text: e.target.value })}
              />
            ) : (
              <div className="sticky-text">{s.text}</div>
            )}
            {isActive &&
              directions.map((dir) => (
                <span
                  key={dir}
                  data-resize={dir}
                  style={{
                    left: dir.includes('w') ? '0' : dir.includes('e') ? '100%' : '50%',
                    top: dir.includes('n') ? '0' : dir.includes('s') ? '100%' : '50%',
                    cursor: dir + '-resize',
                  }}
                />
              ))}
          </div>
        );
      })}
      {preview && (drawing || drag.current?.copy) && (
        <div className="sticky-preview" style={preview} />
      )}
      {current &&
        position(current) &&
        createPortal(
          <div
            className="sticky-toolbar"
            ref={toolbar}
            role="toolbar"
            aria-label="便签工具"
            onMouseDown={(e) => {
              if ((e.target as Element).closest('button')) e.preventDefault();
            }}
          >
            <div>
              {Object.entries(papers).map(([key, title]) => (
                <button
                  key={key}
                  title={title + '便签'}
                  aria-pressed={current.paper === key}
                  onClick={() => update({ ...current, paper: key as Sticky['paper'] })}
                >
                  <span className={'paper-' + key} />
                </button>
              ))}
              <select
                aria-label="便签字号"
                value={current.size}
                onChange={(e) => update({ ...current, size: +e.target.value })}
              >
                {[12, 14, 15, 16, 18, 20, 24, 28, 32].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
              <button
                title="加粗"
                aria-pressed={current.bold}
                onClick={() => update({ ...current, bold: !current.bold })}
              >
                <Bold />
              </button>
              <input
                type="color"
                aria-label="便签文字颜色"
                title="文字颜色"
                value={current.ink}
                onChange={(e) => update({ ...current, ink: e.target.value })}
              />
              <button
                title="切换文字对齐"
                onClick={() =>
                  update({
                    ...current,
                    align:
                      current.align === 'left'
                        ? 'center'
                        : current.align === 'center'
                          ? 'right'
                          : 'left',
                  })
                }
              >
                {current.align === 'left' ? (
                  <AlignLeft />
                ) : current.align === 'center' ? (
                  <AlignCenter />
                ) : (
                  <AlignRight />
                )}
              </button>
            </div>
            <div>
              <button
                title="设置开始日期"
                aria-pressed={calendar || !!current.start}
                onClick={() => setCalendar(!calendar)}
              >
                <CalendarDays />
              </button>
              {!draft && (
                <button title="编辑便签" onClick={() => setDraft(current)}>
                  <PencilLine />
                </button>
              )}
              <button title="复制便签" onClick={() => duplicate(current)}>
                <Copy />
              </button>
              <button
                title="删除便签"
                onClick={() => {
                  if (saved) void save(stickyPatch(saved, true));
                  finish(true);
                }}
              >
                <Trash2 />
              </button>
              <button title="完成编辑" onClick={() => finish()}>
                <Check />
              </button>
            </div>
            {calendar && (
              <div className="sticky-calendar">
                开始日期
                <input
                  type="date"
                  min="2000-01-01"
                  max="2100-12-31"
                  aria-label="便签开始日期"
                  value={current.start ?? ''}
                  onChange={(e) => {
                    if (e.target.validity.valid)
                      update({ ...current, start: e.target.value || undefined });
                  }}
                />
                <button
                  title="清除开始日期"
                  onClick={() => update({ ...current, start: undefined })}
                >
                  <X />
                </button>
              </div>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
