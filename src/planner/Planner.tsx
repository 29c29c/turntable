import {
  useEffect,
  useState,
  useRef,
  useMemo,
  useLayoutEffect,
  memo,
  type KeyboardEvent,
} from 'react';
import {
  Archive,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Undo2,
  Redo2,
  Plus,
  MoreHorizontal,
  RefreshCw,
  Flag,
  Check,
  Minus,
  CheckCircle2,
  Lock,
  X,
  Search,
  Clock3,
  CircleOff,
  PencilLine,
  StickyNote,
  Eye,
  EyeOff,
} from 'lucide-react';
import {
  addDays,
  distance,
  isWork,
  isEditableTask,
  isDraft,
  reviewArchived,
  subjectWheel,
  setSubjectWheel,
  projectWheelAllowed,
  annualView,
  columnLabel,
  newEntry,
  changeDate,
  projectOf,
  projectTitle,
  inWheel,
  type Book,
  type Column,
  type Entry,
  type Patch,
  type Upcoming,
  type ProjectBlock,
} from '../../server/planning';
import {
  blockAt,
  blocksByColumn,
  followMoves,
  reshape,
  validateBlocks,
  contains,
} from '../../server/blocks';
import { NextRow, DraftPanel, BlockForm, ArchivedBlocks, updateDraft, type Draft } from './Blocks';
import { type TimerTarget, type Today } from '../api';
import { entryIndex, parseTable, quote, exportSheet, fillValue, inferStep } from './sheet';
import { deleteColumn, pasteValues, removeReviews } from './changes';
import { useHeaderDrag } from './useHeaderDrag';
import { useBook } from './useBook';
import { FillPanel, SchedulePanel, Structure } from './Tools';
import { Reviews, TodayList, ReviewPanel } from './Reviews';
import { ArchivePanel, SubjectWheelField, ColumnForm, revealColumn, taskColumn } from './Columns';
import { mark, Palette } from './Marks';
import { Stickies, pastedSticky, stickyPatch } from './Stickies';
type Props = {
  userId: string;
  today: Today;
  startTimer: (target: TimerTarget) => void;
  refreshToday: () => void;
  timerDisabled: boolean;

  notify: (s: string) => void;
  view: 'planner' | 'review' | 'list';
  navigate: (p: 'planner' | 'today' | 'review') => void;
};
type Point = { date: string; col: number };
function visibleColumns(columns: Column[]) {
  let folded = false;
  return columns.filter((c) => {
    if (c.type === 'review') return true;
    if (c.type === 'stage') {
      folded = !!c.collapsed && !c.hidden;
      return !c.hidden;
    }
    return !folded && !c.hidden;
  });
}
const height = 42;
const panelTitles = {
  frame: '框成项目',
  upcoming: '接下来',
  draft: '接下来',
  fill: '批量填充',
  move: '调整排期',
  review: '安排复习',
  insert: '插入',
  newColumn: '新建列',
  editColumn: '列设置',
  subject: '科目设置',
  archive: '已归档',
  columns: '管理列',
  project: '项目管理',
  ddl: '截止日期',
  detail: '任务详情',
  find: '搜索',
  backlog: '待补排',
  more: '更多操作',
};
type Panel = keyof typeof panelTitles;
const short = (s: string) => s.slice(5).replace('-', '/');
const days = '日一二三四五六';
export default memo(function Planner(props: Props) {
  const [targetTable, setTargetTable] = useState('');
  const [targetDate, setTargetDate] = useState<string>();
  function chooseTable(id: string) {
    setTargetTable(id);
    setTargetDate(undefined);
  }
  function openReview(id: string, date?: string) {
    setTargetDate(date);
    setTargetTable(id);
    props.navigate('review');
  }
  const state = useBook(
    props.today.date,
    props.today.plannerRevision,
    props.notify,
    props.refreshToday,
  );
  if (!state.book)
    return (
      <div className="loading-inline">
        {state.error ? (
          <button onClick={state.load}>重新加载 · {state.error}</button>
        ) : (
          '正在打开年表…'
        )}
      </div>
    );
  if (props.view !== 'planner') {
    const Page = props.view === 'review' ? Reviews : TodayList;
    return (
      <div className="planner">
        <Page
          {...props}
          timerDisabled={props.timerDisabled || state.saving || !!state.error}
          targetTable={targetTable}
          selectTable={chooseTable}
          targetDate={targetDate}
          openReview={openReview}
          save={state.save}
          book={state.book}
        />
        <footer className="plan-foot">
          <button
            disabled={!state.canUndo || state.saving}
            onClick={() => state.save(undefined, 'undo')}
          >
            <Undo2 />
            撤销
          </button>
          {state.error ? (
            <button onClick={state.load}>{state.error} · 重新加载</button>
          ) : (
            <span>{state.saving ? '保存中…' : '已保存'}</span>
          )}
          <small>每日 04:00 结算</small>
        </footer>
      </div>
    );
  }
  return (
    <Grid setTable={chooseTable} openReview={openReview} {...props} {...state} book={state.book} />
  );
});
function Grid({
  userId,
  today,
  book,
  save,
  saving,
  error,
  load,
  canUndo,
  canRedo,
  notify,
  openReview,
  setTable,
}: Props & {
  setTable: (id: string) => void;
  openReview: (id: string, date?: string) => void;
} & ReturnType<typeof useBook> & { book: Book }) {
  const { layout } = book,
    now = today.date;
  const currentMonth = now.slice(0, 7);
  const ranges = useMemo(() => blocksByColumn(layout), [layout]);
  const allEntries = useMemo(() => {
    const hidden = new Set(layout.blocks.filter((k) => k.archivedOn).map((k) => k.id));
    return book.entries.filter((e) => !e.block || !hidden.has(e.block));
  }, [book]);
  const annual = useMemo(() => annualView(layout, allEntries), [layout, allEntries]);
  const entries = useMemo(() => {
    const physical = new Set(layout.columns.filter((c) => c.type !== 'review').map((c) => c.id));
    return allEntries.filter((e) => !e.source && physical.has(e.column));
  }, [layout, allEntries]);
  const [frameId, setFrameId] = useState<string>();
  const [notes, setNotes] = useState<'show' | 'hide' | 'draw'>('show');
  const [draft, setDraft] = useState<{ rowId: string; item?: Draft }>();
  const draftRow = layout.upcoming.find((r) => r.id === draft?.rowId);
  const [zoom, setZoom] = useState(() =>
    Math.min(160, Math.max(55, Number(localStorage.getItem('annual-zoom')) || 100)),
  );
  const [compact, setCompact] = useState(() => matchMedia('(max-width:700px)').matches);
  useEffect(() => {
    const m = matchMedia('(max-width:700px)');
    const change = () => setCompact(m.matches);
    m.addEventListener('change', change);
    return () => m.removeEventListener('change', change);
  }, []);
  const frozen = compact ? 85 : 146;
  const corner = useRef<'tl' | 'tr' | 'bl'>('tl');
  const [resizing, setResizing] = useState(false);

  const active = today.items.find((i) => i.status === 'RUNNING' || i.status === 'PAUSED')?.planId;
  const [focus, setFocus] = useState(now),
    [year, setYear] = useState(+now.slice(0, 4));
  const [a, setA] = useState<Point>({ date: now, col: 0 }),
    [b, setB] = useState(a);
  const [panel, setPanel] = useState<Panel>(),
    [query, setQuery] = useState(''),
    [picked, setPicked] = useState<string[]>([]);

  const [subjectName, setSubjectName] = useState('');
  const [draftOnly, setDraftOnly] = useState(false);
  const [columnId, setColumnId] = useState<string>();
  const targetColumn = layout.columns.find((c) => c.id === columnId);
  const nextColumn = useRef<string | undefined>(undefined);
  const archives = useMemo(
    () => new Set(layout.columns.filter((c) => c.archivedOn).map((c) => c.id)),
    [layout.columns],
  );
  const [edit, setEdit] = useState<{ point: Point; text: string; entry?: Entry }>();
  const editorClosed = useRef(true);
  const grid = useRef<HTMLDivElement>(null),
    drag = useRef<'' | 'select' | 'fill' | 'move' | 'resize'>(''),
    dragOrigin = useRef<Point>(a),
    dragEnd = useRef<Point>(a);
  const gripStart = useRef<{ x: number; y: number; scrollLeft: number } | undefined>(undefined);
  const [target, setTarget] = useState<Point>();
  const [scroll, setScroll] = useState(0),
    [size, setSize] = useState(900);
  const cut = useRef<
    | { text: string; entries: Entry[]; point: Point; cols: Column[]; whole?: ProjectBlock }
    | undefined
  >(undefined);
  const filterKey = 'annual-hide-empty-' + userId;
  const [todayOnly, setTodayOnly] = useState(() => sessionStorage.getItem(filterKey) === '1');
  function filterToday(enabled: boolean) {
    sessionStorage.setItem(filterKey, enabled ? '1' : '0');
    setTodayOnly(enabled);
  }
  const unfiltered = useMemo(() => visibleColumns(annual.columns), [annual]);
  function todayColumns() {
    const todoColumns = new Set<string>();
    for (const e of entries) {
      if (e.status === 'todo' && e.date === now && isWork(layout, e)) todoColumns.add(e.column);
    }
    return unfiltered.filter((c) =>
      c.type === 'review'
        ? annual.links.get(now + ':' + c.id)?.some((link) => link.hasTodo)
        : todoColumns.has(c.id),
    );
  }
  const cols = useMemo(
    () => (todayOnly ? todayColumns() : unfiltered),
    [todayOnly, unfiltered, annual, entries, layout, now],
  );
  const groups = useMemo(() => {
    const result: { label: string; width: number; first: Column }[] = [];
    for (const c of cols) {
      const label = c.subject || '';
      const last = result.at(-1);
      if (last && label === last.label) last.width += c.width;
      else result.push({ label, width: c.width, first: c });
    }
    return result;
  }, [cols]);
  const band = groups.some((g) => g.label) ? 25 : 0;
  const left = Math.min(a.col, b.col, cols.length - 1),
    right = Math.min(Math.max(a.col, b.col), cols.length - 1);
  const start = a.date < b.date ? a.date : b.date,
    end = a.date > b.date ? a.date : b.date;
  const frame = layout.blocks.find(
    (b) => b.id === frameId && !b.archivedOn && cols.some((c) => b.columns.includes(c.id)),
  );
  const frameProject = layout.projects.find((p) => p.id === frame?.project);
  const column = cols[left] ?? layout.columns[0];
  const range = {
    start,
    end,
    columns: cols
      .slice(left, right + 1)
      .filter((c) => c.type !== 'review')
      .map((c) => c.id),
  };
  const selectionWidth = cols.slice(left, right + 1).reduce((sum, c) => sum + c.width, 0);
  const atStart = range.columns.length ? blockAt(ranges, column.id, start) : undefined;
  const selectedBox =
    frame ??
    (atStart && atStart.end >= end && range.columns.every((id) => atStart.columns.includes(id))
      ? atStart
      : undefined);
  const wholeFrame =
    frame ??
    (selectedBox &&
    selectedBox.start === start &&
    selectedBox.end === end &&
    selectedBox.columns.length === range.columns.length
      ? selectedBox
      : undefined);
  const index = useMemo(() => entryIndex(entries), [entries]);
  const selected = useMemo(() => {
    const chosen = new Set(
      cols
        .slice(left, right + 1)
        .filter((c) => c.type !== 'review')
        .map((c) => c.id),
    );
    return entries.filter((e) =>
      frame
        ? e.block === frame.id
        : chosen.has(e.column) && e.date <= end && (e.end ?? e.date) >= start,
    );
  }, [entries, cols, left, right, start, end, frame]);
  const draftCount = selected.filter((e) => isDraft(layout, e)).length;
  const pending = entries.filter(
    (e) => e.date && e.date < now && e.status === 'todo' && isWork(layout, e),
  );
  const [backlog, setBacklog] = useState(false);
  const [single, setSingle] = useState<string>();
  const tasks = single
    ? entries.filter((e) => e.id === single)
    : backlog
      ? pending.filter((e) => picked.includes(e.id))
      : selected;
  const rows = useMemo(() => {
    const first = addDays(year + '-01-01', year === 2000 ? 0 : -366),
      last = addDays(year + '-12-31', year === 2100 ? 0 : 366);
    const result: { date: string; ddl?: string; upcoming?: Upcoming }[] = [];
    const extras = new Map<string, typeof result>();
    for (const row of [
      ...layout.deadlines.map((d) => ({ date: d.date, ddl: d.title })),
      ...layout.upcoming.map((upcoming) => ({ date: upcoming.after, upcoming })),
    ]) {
      if (!extras.has(row.date)) extras.set(row.date, []);
      extras.get(row.date)!.push(row);
    }
    for (let i = 0; i <= distance(first, last); i++) {
      const date = addDays(first, i);
      result.push({ date }, ...(extras.get(date) ?? []));
    }
    return result;
  }, [year, layout.deadlines, layout.upcoming]);
  const jump = useRef(now);
  function go(
    date: string,
    col = Math.max(
      0,
      cols.findIndex((c) => c.type !== 'review'),
    ),
  ) {
    if (!date || date < '2000-01-01' || date > '2100-12-31') return;
    jump.current = date;
    setYear(+date.slice(0, 4));
    setFocus(date);
    select({ date, col });
  }
  function select(p: Point, extend = false) {
    setFrameId(undefined);
    if (!extend) setA(p);
    setB(p);
    setBacklog(false);
    setSingle(undefined);
  }
  function toggleToday() {
    // Keep the current cell by column ID when neighbouring columns disappear.
    const next = todayOnly ? unfiltered : todayColumns();
    const col = next.findIndex((c) => c.id === cols[b.col]?.id);
    filterToday(!todayOnly);
    setPanel(undefined);
    select({
      date: b.date,
      col:
        col < 0
          ? Math.max(
              0,
              next.findIndex((c) => c.type !== 'review'),
            )
          : col,
    });
  }
  function show(p: Panel) {
    setPanel(panel === p ? undefined : p);
    setBacklog(false);
    setSingle(undefined);
    if (p === 'backlog') setPicked([]);
  }
  function drawNote() {
    if (!cols.length) filterToday(false);
    setPanel(undefined);
    setNotes('draw');
    grid.current?.focus({ preventScroll: true });
  }
  function visible(p: Point) {
    const el = grid.current;
    if (!el || !cols[p.col]) return;
    const i = rows.findIndex((r) => r.date === p.date);
    if (i < 0) {
      go(p.date, p.col);
      return;
    }
    if (el.scrollTop > i * height) el.scrollTop = i * height;
    if (el.scrollTop + el.clientHeight < (i + 2) * height + band)
      el.scrollTop = (i + 2) * height + band - el.clientHeight;
    const x = cols.slice(0, p.col).reduce((n, c) => n + c.width, 0);
    if (el.scrollLeft > x) el.scrollLeft = x;
    else if (x + cols[p.col].width > el.scrollLeft + el.clientWidth - frozen)
      el.scrollLeft = x + cols[p.col].width - el.clientWidth + frozen;
  }
  useLayoutEffect(() => {
    if (!grid.current || !jump.current) return;
    const i = rows.findIndex((r) => r.date === jump.current);
    if (i < 0) return;
    grid.current.scrollTop = Math.max(0, i - 3) * height;
    setScroll(grid.current.scrollTop);
    visible(b);
    jump.current = '';
  }, [year, rows, b]);
  useLayoutEffect(() => {
    if (!grid.current) return;
    const el = grid.current;
    const watcher = new ResizeObserver(() => setSize(el.clientHeight));
    watcher.observe(el);
    return () => watcher.disconnect();
  }, []);
  useEffect(() => {
    if (
      !cols[a.col] ||
      !cols[b.col] ||
      cols[a.col].type === 'review' ||
      cols[b.col].type === 'review'
    ) {
      const col = cols.findIndex((c) => c.type !== 'review');
      if (col >= 0) select({ date: start, col });
    }
  }, [cols]);
  useEffect(() => {
    go(now);
  }, [now]);
  function chooseFrame(f: ProjectBlock, keepPanel = false) {
    const visible = cols.flatMap((c, i) => (f.columns.includes(c.id) ? [i] : []));
    if (!visible.length) return;
    setFrameId(f.id);
    setA({ date: f.start, col: visible[0] });
    setB({ date: f.end, col: visible.at(-1)! });
    if (!keepPanel) setPanel(undefined);
    setBacklog(false);
    setSingle(undefined);
    if (!keepPanel) grid.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (frame) chooseFrame(frame, true);
    else if (frameId && !saving) setFrameId(undefined);
  }, [frame?.start, frame?.end, frame?.id, frame?.columns.join(','), cols.length, saving]);
  function resizeRange(p: Point) {
    const from = corner.current === 'bl' ? start : p.date;
    const to = corner.current === 'bl' ? p.date : end;
    const first = corner.current === 'tr' ? left : p.col;
    const last = corner.current === 'tr' ? p.col : right;
    return { start: from, end: to, first, last };
  }
  function resizeFrame(p: Point) {
    if (!frame) return;
    const r = resizeRange(p),
      columns = cols.slice(r.first, r.last + 1).filter((c) => c.type !== 'review');
    if (
      r.first > r.last ||
      r.start > r.end ||
      columns.some((c) => c.type !== 'task') ||
      frame.columns.some((id) => !cols.some((c) => c.id === id))
    )
      return notify('请在可见任务列中调整，不能越过另一侧边角');
    const next = { ...frame, columns: columns.map((c) => c.id), start: r.start, end: r.end };
    try {
      commit(reshape(book, next));
      chooseFrame(next);
    } catch (e) {
      notify((e as Error).message);
    }
  }
  function editFrame(f?: ProjectBlock) {
    if (f) chooseFrame(f);
    setPanel('frame');
  }
  function unlink(f: ProjectBlock) {
    if (f.table || selected.some((e) => e.table)) {
      if (
        !confirm(
          '解除后，框内任务回到待安排草稿，已有复习和计时记录保留。若要撤回复习，请先在项目框设置中取消。继续解除？',
        )
      )
        return;
    }
    commit(reshape(book, f, true));
    setFrameId(undefined);
  }
  function archiveFrame(f: ProjectBlock) {
    if (
      selected.some((e) => e.status === 'todo') &&
      !confirm('归档此项目框后，未完成的原任务将从清单和转盘移出。已安排的复习继续。')
    )
      return;
    commit({
      layout: {
        ...layout,
        blocks: layout.blocks.map((b) => (b === f ? { ...b, archivedOn: now } : b)),
      },
      put: [],
      remove: [],
    });
    setFrameId(undefined);
  }
  function commit(patch: Patch) {
    try {
      if (!patch.layout) patch = followMoves(book, patch, single ? undefined : wholeFrame?.id);
    } catch (err) {
      return notify((err as Error).message);
    }

    setPanel(undefined);
    setBacklog(false);
    setSingle(undefined);
    void save(patch);
    return true;
  }
  function editColumn(c?: Column, insert = false) {
    setColumnId(c?.id);
    setPanel(c && !insert ? 'editColumn' : 'newColumn');
  }
  function columnForm(editing?: Column, after?: Column) {
    return (
      <ColumnForm
        key={editing?.id ?? after?.id ?? 'new'}
        layout={layout}
        editing={editing}
        after={after}
        entries={entries}
        busy={saving}
        save={saveColumns}
        archive={archiveColumn}
        remove={removeColumn}
        insert={(c) => editColumn(c, true)}
      />
    );
  }
  const headerDrag = useHeaderDrag(grid, layout.columns, saveColumns);
  function removeColumn(c: Column) {
    const related = book.entries.filter((e) => e.column === c.id);
    if (related.some((e) => e.block && layout.blocks.some((b) => b.id === e.block && b.archivedOn)))
      return notify('这列有已归档的项目框，请先恢复项目框再删除');
    const patch = deleteColumn(book, c);
    if (active && patch.remove.includes(active)) return notify('请先结束当前计时或返回转盘');
    const drafts = layout.upcoming.filter((r) => r.cells.some((k) => k.column === c.id)).length;
    const frames = layout.blocks.filter((b) => b.columns.includes(c.id)).length;
    if (
      !confirm(
        '删除「' +
          columnLabel(c) +
          '」？将移除 ' +
          related.length +
          ' 项内容、' +
          (patch.remove.length - related.length) +
          ' 条复习记录、' +
          drafts +
          ' 个待排计划及仅关联此列的 DDL。涉及 ' +
          frames +
          ' 个项目框，跨列框保留其他列。可撤销。',
      )
    )
      return;
    setFrameId(undefined);
    commit(patch);
  }
  function saveColumns(
    columns: Column[],
    focusId?: string,
    setting?: Book['layout']['subjectSettings'][number],
  ) {
    if (todayOnly && focusId && !cols.some((c) => c.id === focusId)) filterToday(false);
    nextColumn.current = focusId;
    const next = setting ? setSubjectWheel(layout, setting.subject, setting.wheel) : layout;
    commit({ put: [], remove: [], layout: { ...next, columns } });
  }
  useLayoutEffect(() => {
    if (!nextColumn.current) return;
    const col = cols.findIndex((c) => c.id === nextColumn.current);
    if (col < 0) return;
    nextColumn.current = undefined;
    const point = { date: a.date === b.date ? a.date : focus, col };
    select(point);
    visible(point);
    grid.current?.focus({ preventScroll: true });
  }, [cols]);
  function archiveColumn(c: Column) {
    const tasks = entries.filter((e) => e.column === c.id);
    if (tasks.some((e) => e.id === active)) return notify('请先完成当前计时或返回转盘');
    const remaining = tasks.filter((e) => e.status === 'todo' && isWork(layout, e)).length;
    if (
      remaining &&
      !confirm(
        '「' +
          columnLabel(c) +
          '」还有 ' +
          remaining +
          ' 项待办。归档将从清单和转盘移出这些待办，已安排的复习继续。确认归档？',
      )
    )
      return;
    const columns = layout.columns.map((k) => (k.id === c.id ? { ...k, archivedOn: now } : k));
    if (!columns.some((k) => !k.hidden && !k.archivedOn && k.type === 'task')) {
      const blank = taskColumn('新任务类型');
      columns.push(blank);
      revealColumn(columns, blank.id);
    }
    const pos = cols.findIndex((k) => k.id === c.id);
    const neighbor =
      cols.slice(pos + 1).find((c) => c.type !== 'review') ??
      cols
        .slice(0, pos)
        .reverse()
        .find((c) => c.type !== 'review');
    saveColumns(columns, neighbor?.id);
  }
  function restoreColumn(c: Column) {
    const columns = layout.columns.map((k) =>
      k.id === c.id ? { ...k, hidden: false, archivedOn: undefined } : k,
    );
    revealColumn(columns, c.id);
    saveColumns(columns, c.id);
  }
  const context = { layout, save: commit, date: start, column, selected: tasks, notify, entries };
  function put(data: Entry[]) {
    commit({ put: data, remove: [] });
  }
  function updateColumn(c: Column, values: Partial<Column>) {
    void save({
      layout: {
        ...layout,
        columns: layout.columns.map((k) => (k.id === c.id ? { ...k, ...values } : k)),
      },
      put: [],
      remove: [],
    });
  }
  function remove(items: Entry[]) {
    if (!items.length) return;
    const ids = new Set(items.map((e) => e.id));
    const rounds = allEntries.filter((e) => e.source && ids.has(e.source) && !ids.has(e.id));
    if (active && (ids.has(active) || rounds.some((e) => e.id === active)))
      return notify('请先结束当前计时或返回转盘');
    if (
      (items.length > 1 ||
        rounds.length ||
        items.some((e) => e.locked || e.status === 'done' || e.source)) &&
      !confirm(
        '确认清空所选 ' +
          items.length +
          ' 项' +
          (rounds.length ? '及关联的 ' + rounds.length + ' 条复习记录' : '') +
          '？',
      )
    )
      return;
    commit({ put: [], remove: [...ids, ...rounds.map((e) => e.id)] });
  }
  function begin(p: Point, text?: string, entry?: Entry) {
    if (!cols[p.col]) return;
    if (cols[p.col]?.type === 'review') return notify('请在周期复习中添加独立条目');
    const cell = index.get(p.date + ':' + cols[p.col]?.id) ?? [];
    const item = entry ?? cell[0];
    editorClosed.current = false;
    setEdit({ point: p, text: text ?? item?.title ?? '', entry: item });
  }
  function finish() {
    if (!edit || editorClosed.current) return;
    editorClosed.current = true;
    const { point, entry } = edit;
    const text = edit.text.trim();
    setEdit(undefined);
    if (entry && text === entry.title) return;
    if (text)
      put([entry ? { ...entry, title: text } : newEntry(text, point.date, cols[point.col].id)]);
    else if (entry?.rounds || entry?.table) remove([entry]);
    else if (entry) commit({ put: [], remove: [entry.id] });
  }
  function status(items: Entry[], status: Entry['status']) {
    mark(book, items, status === 'todo' ? 'clear' : status, commit);
  }
  function copy() {
    return Array.from({ length: distance(start, end) + 1 }, (_, i) =>
      cols
        .slice(left, right + 1)
        .filter((c) => c.type !== 'review')
        .map((c) =>
          quote((index.get(addDays(start, i) + ':' + c.id) ?? []).map((e) => e.title).join('\n')),
        )
        .join('\t'),
    ).join('\n');
  }
  // Use the same writable columns for the drop preview and the actual move.
  const writableCols = cols.filter((c) => c.type !== 'review');
  function shiftedSelection(origin: Point, to: Point) {
    const shift = writableCols.indexOf(cols[to.col]) - writableCols.indexOf(cols[origin.col]);
    const first = writableCols.indexOf(cols[left]) + shift;
    const last = writableCols.indexOf(cols[right]) + shift;
    if (cols[to.col]?.type === 'review' || first < 0 || last >= writableCols.length) return;
    const delta = distance(origin.date, to.date);
    return {
      start: addDays(start, delta),
      end: addDays(end, delta),
      left: cols.indexOf(writableCols[first]),
      right: cols.indexOf(writableCols[last]),
    };
  }
  const dropRange =
    drag.current === 'move' && target ? shiftedSelection(dragOrigin.current, target) : undefined;
  function move(
    items: Entry[],
    origin: Point,
    to: Point,
    source = cols,
    whole?: ProjectBlock,
    dragging = false,
  ) {
    if (items.some((e) => e.locked || e.id === active))
      return notify('选区包含已锁定或正在计时的任务');
    const delta = distance(origin.date, to.date);
    if (cols[to.col]?.type === 'review') return notify('请移到可编辑的任务列');
    const writable = writableCols;
    const from = source.filter((c) => c.type !== 'review');
    const offset = writable.indexOf(cols[to.col]) - from.indexOf(source[origin.col]);
    if (!delta && !offset) return;
    const dest = dragging ? shiftedSelection(origin, to) : undefined;
    if (dragging && !dest) return notify('目标超出可见列');
    if (whole) {
      if (!layout.blocks.includes(whole)) return notify('项目框已变化，请重新选择');
      const destinations = new Map<string, string>();
      for (const id of whole.columns) {
        const at = from.findIndex((c) => c.id === id);
        const target = writable[at + offset];
        if (offset && (at < 0 || target?.type !== 'task'))
          return notify('请将整个项目框移到可见任务列内');
        destinations.set(id, offset ? target.id : id);
      }
      const next = {
        ...whole,
        columns: [...destinations.values()],
        start: addDays(whole.start, delta),
        end: addDays(whole.end, delta),
      };
      const updated = { ...layout, blocks: layout.blocks.map((b) => (b === whole ? next : b)) };
      try {
        validateBlocks(updated);
      } catch (err) {
        return notify((err as Error).message);
      }
      if (entries.some((e) => e.block !== whole.id && contains(next, e)))
        return notify('目标已有任务，请先移开或选择其他日期');
      commit({
        layout: updated,
        put: items.map((e) => ({
          ...changeDate(e, addDays(e.date, delta)),
          column: destinations.get(e.column)!,
        })),
        remove: [],
      });
      chooseFrame(next);
      return;
    }
    const result: Entry[] = [];
    for (const e of items) {
      const col = writable[from.findIndex((c) => c.id === e.column) + offset];
      if (!col) return notify('目标超出可见列');
      if (e.table && col.id !== e.column) return notify('已关联复习表的条目只能在原列内移动');
      if (col.type !== source.find((c) => c.id === e.column)?.type)
        return notify('请在同类列之间移动');
      result.push({
        ...changeDate(e, addDays(e.date, delta)),
        column: col.id,
      });
    }
    if (
      result.some((e) => index.get(e.date + ':' + e.column)?.some((k) => !items.includes(k))) &&
      !confirm('目标位置已有内容，是否追加？')
    )
      return;
    if (commit({ put: result, remove: [] }) && dest) {
      select({ date: dest.start, col: dest.left });
      setB({ date: dest.end, col: dest.right });
    }
  }
  function paste(text: string) {
    if (!cols[left]) return;
    if (cut.current?.text === text) {
      const c = cut.current;
      cut.current = undefined;
      if (c.entries.some((e) => !entries.includes(e))) return notify('剪切内容已变化，请重新选择');
      return move(c.entries, c.point, { date: start, col: left }, c.cols, c.whole);
    }
    const table = parseTable(text);
    if (column.type === 'review') return notify('请从普通任务列开始粘贴');
    if (table.length > 25000 || table.some((r) => r.length > 250)) return notify('请分段粘贴');
    setPanel(undefined);
    setBacklog(false);
    setSingle(undefined);
    // Resolve existing tasks after any earlier edit/paste has finished saving.
    void save((current) => {
      const available =
        current.layout === layout
          ? writableCols
          : visibleColumns(annualView(current.layout, current.entries).columns).filter(
              (c) => c.type !== 'review' && (!todayOnly || writableCols.some((w) => w.id === c.id)),
            );
      const at = available.findIndex((c) => c.id === column.id);
      if (at < 0) throw Error('目标列已变化，请重新选择');
      if (todayOnly && table.some((row) => row.length > available.length - at))
        throw Error('粘贴范围超出可见列，请先关闭「只看今日待办」');
      return pasteValues(current, start, available, at, table);
    });
  }
  function autoFill() {
    const box = blockAt(ranges, cols[right].id, end);
    if (box) return box.end > end ? fill(box.end) : notify('已到项目框底部，可拖动右下角继续填充');
    let last = end;
    const neighbours = [
      cols
        .slice(0, left)
        .reverse()
        .find((c) => c.type !== 'review'),
      cols.slice(right + 1).find((c) => c.type !== 'review'),
    ].filter((c): c is Column => !!c);
    while (last < '2100-12-31') {
      const date = addDays(last, 1);
      if (
        !neighbours.some((c) => index.has(date + ':' + c.id)) ||
        cols
          .slice(left, right + 1)
          .some((c) => index.has(date + ':' + c.id) || blockAt(ranges, c.id, date))
      )
        break;
      last = date;
    }
    if (last === end) return notify('没有可参照的相邻数据，可拖动右下角指定范围');
    fill(last);
  }
  function fill(date: string) {
    if (date <= end) return;
    const items: Entry[] = [];
    for (const c of cols.slice(left, right + 1)) {
      if (c.type === 'review') continue;
      const originals = selected.filter((e) => e.column === c.id);
      if (!originals.length) continue;
      const step = inferStep(originals[0].title, originals[1]?.title, originals[0].date);
      const last = originals.at(-1)!;
      for (let i = 1; i <= distance(end, date); i++) {
        const d = addDays(end, i),
          base = originals[(i - 1) % originals.length];
        if (index.has(d + ':' + c.id)) continue;
        const title = step ? fillValue(last.title, i, step, last.date) : base.title;
        items.push({
          ...newEntry(title, d, c.id),
          block: base.block,
          project: base.project,
          table: base.table,
          rounds: base.rounds,
        });
      }
    }
    if (items.length) {
      put(items);
      setA({ date: start, col: left });
      setB({ date, col: right });
    }
  }
  useEffect(() => {
    function release() {
      const kind = drag.current;
      gripStart.current = undefined;
      drag.current = '';
      setTarget(undefined);
      if (kind === 'resize') {
        setResizing(false);
        resizeFrame(dragEnd.current);
      }
      if (kind === 'fill') fill(dragEnd.current.date);
      if (kind === 'move')
        move(selected, dragOrigin.current, dragEnd.current, cols, wholeFrame, true);
    }
    function pointerMove(ev: PointerEvent) {
      const grip = gripStart.current;
      if ((!grip && ev.pointerType === 'mouse') || !drag.current || !ev.isPrimary) return;
      // A grip starts on a row boundary. Hit-test just inside its bottom edge.
      const cell = document
        .elementFromPoint(ev.clientX, ev.clientY - (grip ? (4 * zoom) / 100 : 0))
        ?.closest<HTMLElement>('.sheet-cell');
      if (!cell?.dataset.date) return;
      const point = { date: cell.dataset.date, col: Number(cell.dataset.col) };
      if (grip) {
        // The midpoint can lie exactly between two columns. Translate the
        // left cell's centre instead so vertical drags never jump sideways.
        let x =
          cols[left].width / 2 +
          ((ev.clientX - grip.x) * 100) / zoom +
          (grid.current?.scrollLeft ?? 0) -
          grip.scrollLeft;
        point.col = left;
        while (x < 0 && point.col > 0) {
          point.col--;
          x += cols[point.col].width;
        }
        while (point.col < cols.length - 1 && x >= cols[point.col].width) {
          x -= cols[point.col].width;
          point.col++;
        }
        if (Math.abs(ev.clientY - grip.y) < 5) point.date = end;
        if (point.date === dragEnd.current.date && point.col === dragEnd.current.col) return;
      }
      dragEnd.current = point;
      setTarget(point);
      visible(grip ? { ...point, col: Number(cell.dataset.col) } : point);
    }
    function cancel() {
      gripStart.current = undefined;
      drag.current = '';
      setTarget(undefined);
      setResizing(false);
    }
    window.addEventListener('pointermove', pointerMove);
    window.addEventListener('pointerup', release);
    window.addEventListener('mouseup', release);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('pointermove', pointerMove);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('mouseup', release);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('blur', cancel);
    };
  });
  function keyboard(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing) return;
    const key = e.key;
    const command = e.metaKey || e.ctrlKey;
    if (notes === 'draw') {
      if (key === 'Escape') setNotes('show');
      e.preventDefault();
      return;
    }
    if (key === 'Escape') {
      e.preventDefault();
      editorClosed.current = true;
      setEdit(undefined);
      setPanel(undefined);
      grid.current?.focus({ preventScroll: true });
      return;
    }
    if (command && key.toLowerCase() === 'z' && !edit) {
      e.preventDefault();
      void save(undefined, e.shiftKey ? 'redo' : 'undo');
      return;
    }
    if (command) return;
    if (!writableCols.length) return;
    if (key === 'Enter' && e.shiftKey && edit) return;
    if (edit && !['Enter', 'Tab'].includes(key)) return;
    if (key === 'Delete' || key === 'Backspace') {
      e.preventDefault();
      remove(selected);
      return;
    }
    if ((key === 'Enter' && !edit) || key === 'F2') {
      e.preventDefault();
      begin(b);
      return;
    }
    if (['Enter', 'Tab', 'ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(key)) {
      e.preventDefault();
      if (edit) finish();
      const delta =
        key === 'Tab'
          ? e.shiftKey
            ? -1
            : 1
          : key === 'ArrowRight'
            ? 1
            : key === 'ArrowLeft'
              ? -1
              : 0;
      const p = {
        date: addDays(b.date, delta ? 0 : key === 'ArrowUp' ? -1 : 1),
        col: Math.min(cols.length - 1, Math.max(0, b.col + delta)),
      };
      if (delta) {
        while (cols[p.col]?.type === 'review') p.col += delta;
        if (!cols[p.col]) return;
      }
      select(p, e.shiftKey && key !== 'Tab');
      visible(p);
      grid.current?.focus({ preventScroll: true });
      return;
    }
    if (key.length === 1 && !e.altKey) {
      e.preventDefault();
      begin(b, key);
    }
  }
  useEffect(() => {
    const undo = (e: globalThis.KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.key.toLowerCase() !== 'z' ||
        !(e.metaKey || e.ctrlKey) ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      )
        return;
      e.preventDefault();
      void save(undefined, e.shiftKey ? 'redo' : 'undo');
    };
    document.addEventListener('keydown', undo);
    return () => document.removeEventListener('keydown', undo);
  }, [save]);
  const first = Math.max(0, Math.floor(scroll / height) - 4);
  const tableWidth = frozen + cols.reduce((s, c) => s + c.width, 0);
  const y = +focus.slice(0, 4),
    month = +focus.slice(5, 7);
  const scrollAnchor = useRef<{ top: number; left: number } | undefined>(undefined);
  function changeZoom(value: number) {
    const next = Math.min(160, Math.max(55, value));
    if (next === zoom) return;
    const el = grid.current;
    if (el) scrollAnchor.current = { top: el.scrollTop, left: el.scrollLeft };
    localStorage.setItem('annual-zoom', String(next));
    setZoom(next);
  }
  useLayoutEffect(() => {
    if (grid.current && scrollAnchor.current) {
      grid.current.scrollTop = scrollAnchor.current.top;
      grid.current.scrollLeft = scrollAnchor.current.left;
      setScroll(grid.current.scrollTop);
      setSize(grid.current.clientHeight);
      scrollAnchor.current = undefined;
    }
  }, [zoom]);
  function jumpMonth(d: number) {
    go(new Date(Date.UTC(y, month - 1 + d, 1)).toISOString().slice(0, 10));
  }
  function openEntry(e: Entry) {
    let col = cols.findIndex((c) => c.id === e.column);
    if (archives.has(e.column)) {
      setColumnId(e.column);
      setPanel('archive');
      return;
    }
    if (e.source || e.column === e.table) return openReview(e.table ?? '', e.date);
    if (col < 0 && todayOnly) {
      col = unfiltered.findIndex((c) => c.id === e.column);
      if (col >= 0) filterToday(false);
    }
    if (col < 0) return notify('请先在管理列中显示该列或展开分类');
    go(e.date, col);
    setPanel('detail');
  }
  function taskDetail(e: Entry) {
    const task = isEditableTask(layout, e);
    const draft = isDraft(layout, e);
    const allowed = projectWheelAllowed(layout, e.project);
    const parent = entries.find((k) => k.id === e.source);
    return (
      <div key={e.id} className="entry-info">
        <strong>{e.title}</strong>
        <small>
          {e.date}　{!draft && e.project && projectOf(layout, e).title + '　'}
          {draft
            ? '待安排 · 框成项目后进入清单和统计'
            : e.status === 'done'
              ? '已完成'
              : e.status === 'skip'
                ? '搁置'
                : '待办'}
        </small>
        {!!e.delays && (
          <small>
            原定 {e.original} · 延期 {e.delays} 次
          </small>
        )}
        {parent && (
          <button className="link" onClick={() => openEntry(parent)}>
            原任务 · {parent.title}
          </button>
        )}
        {e.table && (
          <button className="link" onClick={() => openReview(e.table!, e.date)}>
            {reviewArchived(layout, e) ? '复习已归档 · 查看记录' : '查看复习表'} →
          </button>
        )}
        {e.rounds && !reviewArchived(layout, e) && (
          <details>
            <summary>复习安排 · {e.rounds.map((r) => r.days).join(' / ')} 天</summary>
            {allEntries
              .filter((k) => k.source === e.id && !k.retired)
              .map((k) => (
                <button className="link" key={k.id} onClick={() => openEntry(k)}>
                  {k.date}　{k.status === 'done' ? '✓ ' : ''}
                  {k.title}
                </button>
              ))}
          </details>
        )}
        <div className="tool-wrap">
          {task && (
            <button onClick={() => status([e], e.status === 'done' ? 'todo' : 'done')}>
              {e.status === 'done' ? '恢复待办' : '完成'}
            </button>
          )}
          {task && (
            <button onClick={() => status([e], e.status === 'skip' ? 'todo' : 'skip')}>
              {e.status === 'skip' ? '恢复待办' : '搁置'}
            </button>
          )}
          {task && e.status === 'todo' && (
            <button
              onClick={() => {
                setSingle(e.id);
                setPanel('move');
              }}
            >
              单独调整
            </button>
          )}
          {task && !e.source && !e.table && e.status !== 'skip' && (
            <button
              onClick={() => {
                setSingle(e.id);
                setPanel('review');
              }}
            >
              单独复习
            </button>
          )}
          <button
            onClick={() => {
              setPanel(undefined);
              begin({ date: e.date, col: cols.findIndex((c) => c.id === e.column) }, undefined, e);
            }}
          >
            编辑
          </button>
          <button onClick={() => put([{ ...e, locked: !e.locked }])}>
            {e.locked ? '解除锁定' : '锁定'}
          </button>
          <button onClick={() => remove([e])}>清空</button>
        </div>
        {task && (
          <>
            {!draft && (
              <label className="inline">
                <input
                  type="checkbox"
                  disabled={!allowed}
                  checked={inWheel(layout, e)}
                  onChange={(ev) => put([{ ...e, wheel: ev.target.checked }])}
                />
                {allowed ? '参与转盘' : '科目已关闭转盘'}
              </label>
            )}
            <details>
              <summary>{e.note ? '查看或编辑备注' : '添加备注或错题'}</summary>
              <form
                onSubmit={(ev) => {
                  ev.preventDefault();
                  put([{ ...e, note: String(new FormData(ev.currentTarget).get('note')) }]);
                }}
              >
                <textarea
                  name="note"
                  aria-label="备注"
                  placeholder="备注或错题"
                  defaultValue={e.note}
                />
                <button className="button secondary">保存备注</button>
              </form>
            </details>
          </>
        )}
      </div>
    );
  }
  return (
    <div className="planner">
      <div className="planner-bar">
        <div className="date-tools">
          <button title="上个月" onClick={() => jumpMonth(-1)}>
            <ChevronLeft />
          </button>
          <label className="date-jump">
            {y} 年 {month} 月<ChevronDown />
            <input
              aria-label="跳转日期"
              type="date"
              value={focus}
              onClick={(e) => e.currentTarget.showPicker?.()}
              onChange={(e) => go(e.target.value)}
            />
          </label>
          <button title="下个月" onClick={() => jumpMonth(1)}>
            <ChevronRight />
          </button>
          <button className="today-jump" onClick={() => go(now)}>
            今天
          </button>
        </div>
        <button
          className="create-column"
          aria-pressed={panel === 'newColumn'}
          onClick={() => editColumn()}
        >
          <Plus />
          新建列
        </button>
        <div className="action-tools">
          <span className="bar-div" />
          <button
            title="撤销"
            disabled={!canUndo || saving}
            onClick={() => save(undefined, 'undo')}
          >
            <Undo2 />
          </button>
          <button
            title="重做"
            disabled={!canRedo || saving}
            onClick={() => save(undefined, 'redo')}
          >
            <Redo2 />
          </button>
          <button
            disabled={!writableCols.length}
            aria-pressed={panel === 'frame'}
            onClick={() => (panel === 'frame' ? setPanel(undefined) : editFrame(selectedBox))}
          >
            {selectedBox ? '项目框设置' : '框成项目'}
          </button>
          {(['fill', 'move', 'review', 'insert'] as const).map((p) => (
            <button
              key={p}
              disabled={!writableCols.length && p !== 'insert'}
              aria-pressed={panel === p}
              onClick={() => show(p)}
            >
              {panelTitles[p]}
              {p === 'insert' && <ChevronDown />}
            </button>
          ))}
          <button title="新建便签" aria-pressed={notes === 'draw'} onClick={drawNote}>
            <StickyNote /> 便签
          </button>
          {!!layout.stickies.length && (
            <button
              title={notes === 'hide' ? '显示全部便签' : '隐藏全部便签'}
              aria-label={notes === 'hide' ? '显示全部便签' : '隐藏全部便签'}
              className="sticky-toggle"
              onClick={() => setNotes(notes === 'show' ? 'hide' : 'show')}
            >
              {notes === 'hide' ? <EyeOff /> : <Eye />}
            </button>
          )}
          <button
            aria-label="已归档"
            aria-pressed={panel === 'archive'}
            onClick={() => {
              setColumnId(undefined);
              show('archive');
            }}
          >
            <Archive />
            已归档 {archives.size + layout.blocks.filter((b) => b.archivedOn).length || null}
          </button>
          <button title="更多操作" aria-label="更多操作" onClick={() => show('more')}>
            <MoreHorizontal />
          </button>
          <div className="bar-end" />
          {!!pending.length && (
            <button onClick={() => show('backlog')}>待补排 {pending.length}</button>
          )}
          <button
            role="switch"
            aria-checked={todayOnly}
            className="today-filter"
            title="只显示今天仍有待办的列，草稿、已完成和已搁置的任务不计入"
            onClick={toggleToday}
          >
            <span aria-hidden="true" />
            只看今日待办
          </button>
          <button title="搜索" onClick={() => show('find')}>
            <Search />
          </button>
        </div>
      </div>
      {error && (
        <button
          className="form-error"
          onMouseDown={(ev) => ev.preventDefault()}
          onClick={() => {
            editorClosed.current = true;
            setEdit(undefined);
            setPanel(undefined);
            void load();
          }}
        >
          {error} · 重新加载
        </button>
      )}
      <div className="plan-body">
        {notes === 'draw' && (
          <button className="sticky-hint" onClick={() => setNotes('show')}>
            单击或拖动画出便签　取消 <X />
          </button>
        )}
        {todayOnly && !cols.length && !panel && (
          <div className="no-today-columns" style={{ left: (frozen * zoom) / 100 }}>
            <span>今天没有可显示的待办</span>
            <button onClick={toggleToday}>显示全部列</button>
          </div>
        )}
        <div
          className="grid-port"
          style={{ zoom: zoom / 100 }}
          ref={grid}
          tabIndex={0}
          role="grid"
          aria-label="个人年表"
          onKeyDown={keyboard}
          onScroll={(e) => {
            const top = e.currentTarget.scrollTop;
            setScroll(top);
            const row = rows[Math.floor(top / height) + 3];
            if (row) setFocus(row.date);
          }}
          onCopy={(e) => {
            if (edit) return;
            e.preventDefault();
            cut.current = undefined;
            e.clipboardData.setData('text/plain', copy());
          }}
          onCut={(e) => {
            if (edit) return;
            e.preventDefault();
            const text = copy();
            cut.current = {
              text,
              entries: selected,
              point: { date: start, col: left },
              cols,
              whole: wholeFrame,
            };
            e.clipboardData.setData('text/plain', text);
          }}
          onPaste={(e) => {
            if (edit) return;
            e.preventDefault();
            const note = pastedSticky(e.clipboardData);
            if (note) {
              if (cols[b.col]) {
                setNotes('show');
                void save(
                  stickyPatch({ ...note, date: b.date, column: cols[b.col].id, x: 8, y: 8 }),
                );
              }
              return;
            }
            paste(e.clipboardData.getData('text/plain'));
          }}
        >
          <div
            className="grid-sheet"
            style={{ width: tableWidth, height: height * (rows.length + 1) + band }}
          >
            <div
              role="row"
              className="sheet-head"
              style={{ height: height + band, paddingTop: band }}
            >
              {!!band && (
                <div className="subject-band">
                  <span style={{ width: frozen }}>科目</span>
                  {groups.map((g, i) => (
                    <span
                      key={i}
                      style={{ width: g.width }}
                      className={g.label && g.first.type !== 'review' ? 'drag-header' : ''}
                      title={
                        g.label
                          ? '点击设置科目' + (g.first.type !== 'review' ? '，长按拖动整个科目' : '')
                          : undefined
                      }
                      onContextMenu={(e) => e.preventDefault()}
                      onPointerDown={(ev) => {
                        if (g.label && !saving) headerDrag.start(ev, g.first, true);
                      }}
                    >
                      {g.label && (
                        <button
                          type="button"
                          className="subject-settings"
                          aria-label={g.label + ' 科目设置'}
                          data-muted={!subjectWheel(layout, g.label) || undefined}
                          onKeyDown={(ev) => ev.stopPropagation()}
                          onClick={() => {
                            if (headerDrag.suppress.current) return;
                            setSubjectName(g.label);
                            setPanel('subject');
                            setSingle(undefined);
                            setBacklog(false);
                          }}
                        >
                          <b>{g.label}</b>
                          {subjectWheel(layout, g.label) ? (
                            <ChevronDown size={13} />
                          ) : (
                            <CircleOff size={13} aria-label="不加入转盘" />
                          )}
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}
              <div className="frozen">
                <span>月</span>
                <span>日期</span>
              </div>
              {cols.map((c, col) => (
                <div
                  key={c.id}
                  className={c.type === 'review' ? 'col-title projection-title' : 'col-title'}
                  data-header-id={c.type === 'review' ? undefined : c.id}
                  data-subject={c.subject}
                  data-moving={headerDrag.moving.includes(c.id) || undefined}
                  data-drop={headerDrag.drop?.id === c.id ? headerDrag.drop.side : undefined}
                  style={{ width: c.width, flexGrow: 1 }}
                >
                  <button
                    className={c.type === 'review' ? '' : 'drag-header'}
                    onPointerDown={(ev) => {
                      if (!saving) headerDrag.start(ev, c);
                    }}
                    onContextMenu={(ev) => {
                      if (c.type === 'task') {
                        ev.preventDefault();
                        if (!headerDrag.suppress.current) editColumn(c);
                      }
                    }}
                    title={
                      c.type === 'review'
                        ? c.title + ' · 打开周期复习'
                        : columnLabel(c) + ' · 长按拖动，双击设置列'
                    }
                    onClick={() => {
                      if (c.type === 'review') return openReview(c.id);
                      if (headerDrag.suppress.current) return;
                      setFrameId(undefined);
                      setSingle(undefined);
                      setA({ date: y + '-01-01', col });
                      setB({ date: y + '-12-31', col });
                      setBacklog(false);
                      grid.current?.focus({ preventScroll: true });
                    }}
                    onDoubleClick={() =>
                      c.type === 'review'
                        ? openReview(c.id)
                        : c.type === 'task'
                          ? editColumn(c)
                          : setPanel('columns')
                    }
                  >
                    {c.title}
                  </button>
                  {c.type === 'task' && (
                    <button
                      className="column-settings"
                      title="列设置、归档与删除"
                      aria-label={columnLabel(c) + ' 列设置'}
                      onClick={() => editColumn(c)}
                    >
                      <ChevronDown />
                    </button>
                  )}
                  {c.type === 'stage' && (
                    <button
                      title="折叠或展开"
                      onClick={() => updateColumn(c, { collapsed: !c.collapsed })}
                    >
                      {c.collapsed ? <ChevronRight /> : <ChevronDown />}
                    </button>
                  )}
                  {c.type !== 'review' && (
                    <span
                      className="resizer"
                      onMouseDown={(e) => {
                        const x = e.clientX,
                          el = e.currentTarget.parentElement!;
                        const move = (ev: MouseEvent) => {
                          el.style.width =
                            Math.min(600, Math.max(80, c.width + ((ev.clientX - x) * 100) / zoom)) +
                            'px';
                        };
                        window.addEventListener('mousemove', move);
                        window.addEventListener(
                          'mouseup',
                          () => {
                            window.removeEventListener('mousemove', move);
                            updateColumn(c, { width: el.offsetWidth });
                          },
                          { once: true },
                        );
                      }}
                    />
                  )}
                </div>
              ))}
            </div>
            {rows
              .slice(first, first + Math.ceil(size / height) + 10)
              .map(({ date, ddl, upcoming }, i) => {
                const top = (first + i + 1) * height + band,
                  weekday = new Date(date).getUTCDay(),
                  today = date === now,
                  dayOver = date < now,
                  monthOver = date.slice(0, 7) < currentMonth;
                const mon = date.endsWith('-01') || (date === focus && +date.slice(8) > 4),
                  monNumber = +date.slice(5, 7);
                if (upcoming)
                  return (
                    <NextRow
                      key={upcoming.id}
                      row={upcoming}
                      cols={cols}
                      top={top}
                      edit={(item) =>
                        void save((current) => updateDraft(current, upcoming.id, item))
                      }
                      open={(item) => {
                        setDraft({ rowId: upcoming.id, item });
                        setPanel('draft');
                      }}
                      manage={() => {
                        setDraft({ rowId: upcoming.id });
                        setPanel('draft');
                      }}
                    />
                  );
                if (ddl)
                  return (
                    <div className="sheet-row ddl-row" key={top} style={{ top }}>
                      <div className="frozen" />
                      <button
                        onClick={() => {
                          select({ date, col: 0 });
                          setPanel('ddl');
                        }}
                      >
                        <Flag /> DDL　{ddl}
                      </button>
                    </div>
                  );
                return (
                  <div
                    className={
                      'sheet-row' +
                      (today ? ' now' : '') +
                      (date.endsWith('-01') ? ' month-start' : '')
                    }
                    key={date}
                    style={{ top }}
                    role="row"
                  >
                    <div className="frozen">
                      <span
                        className={monthOver ? 'month-cell elapsed' : 'month-cell'}
                        title={monthOver ? monNumber + '月已结束' : undefined}
                      >
                        {mon && monthOver && <Check size={12} aria-hidden="true" />}
                        {mon ? monNumber + '月' : ''}
                      </span>
                      <button
                        title={dayOver ? date + ' 已结束' : undefined}
                        aria-current={today ? 'date' : undefined}
                        className={
                          'date-cell ' +
                          (dayOver ? 'elapsed ' : '') +
                          (weekday === 1 ? 'week-start' : weekday === 0 ? 'week-end' : '')
                        }
                        onClick={() => {
                          setFrameId(undefined);
                          const editable = cols.flatMap((c, i) => (c.type === 'review' ? [] : [i]));
                          if (!editable.length) return;
                          setA({ date, col: editable[0] });
                          setB({ date, col: editable.at(-1)! });
                          setPanel('detail');
                        }}
                      >
                        {dayOver && <Check size={13} aria-hidden="true" />}
                        {short(date)}
                        <small>{days[weekday]}</small>
                      </button>
                    </div>
                    {cols.map((c, col) => {
                      if (c.type === 'review')
                        return (
                          <div
                            key={c.id}
                            role="gridcell"
                            aria-readonly="true"
                            data-date={date}
                            data-col={col}
                            className="sheet-cell review-projection"
                            style={{ width: c.width, flexGrow: 1 }}
                            onKeyDown={(ev) => ev.stopPropagation()}
                            onPaste={(ev) => ev.stopPropagation()}
                            onCopy={(ev) => ev.stopPropagation()}
                            onCut={(ev) => ev.stopPropagation()}
                            onMouseEnter={() => {
                              if (drag.current === 'move' && !gripStart.current)
                                dragEnd.current = { date, col };
                            }}
                          >
                            {annual.links.get(date + ':' + c.id)?.map((link) => (
                              <button
                                key={link.project}
                                title={link.title + ' · 查看 ' + date + ' 的复习安排'}
                                onClick={() => openReview(link.table, date)}
                              >
                                {link.title}
                              </button>
                            ))}
                          </div>
                        );
                      const point = { date, col };
                      const cell =
                        c.type === 'stage'
                          ? entries.filter(
                              (e) =>
                                e.column === c.id && e.date <= date && (e.end ?? e.date) >= date,
                            )
                          : (index.get(date + ':' + c.id) ?? []);
                      const e = cell[0];
                      const draftCell = e && c.type === 'task' && !e.block;
                      const box = blockAt(ranges, c.id, date);
                      const project = box && layout.projects.find((p) => p.id === box.project);
                      const boxLeft = box && !box.columns.includes(cols[col - 1]?.id);
                      const boxRight = box && !box.columns.includes(cols[col + 1]?.id);
                      const boxChosen = box && box.id === frame?.id;
                      const resize = resizing && target ? resizeRange(target) : undefined;
                      const chosen = frame
                        ? !!boxChosen
                        : date >= start && date <= end && col >= left && col <= right;
                      const editing = edit?.point.col === col && edit.point.date === date;
                      const preview = resize
                        ? date >= resize.start &&
                          date <= resize.end &&
                          col >= resize.first &&
                          col <= resize.last
                        : target &&
                          (drag.current === 'fill'
                            ? date > end && date <= target.date && col >= left && col <= right
                            : dropRange &&
                              date >= dropRange.start &&
                              date <= dropRange.end &&
                              col >= dropRange.left &&
                              col <= dropRange.right);
                      return (
                        <div
                          role="gridcell"
                          data-date={date}
                          data-col={col}
                          aria-selected={chosen}
                          key={c.id}
                          className={[
                            'sheet-cell',
                            draftCell ? 'annual-draft' : '',
                            box ? 'framed' : '',
                            boxLeft && box?.start === date ? 'has-frame-name' : '',
                            boxLeft ? 'frame-left' : '',
                            boxRight ? 'frame-right' : '',
                            box?.start === date ? 'frame-start' : '',
                            box?.end === date ? 'frame-end' : '',
                            boxChosen ? 'frame-picked' : '',
                            c.type,
                            e && cell.every((t) => t.status === 'done')
                              ? 'done'
                              : e && cell.every((t) => t.status === 'skip')
                                ? 'skip'
                                : e && cell.every((t) => t.white)
                                  ? 'white'
                                  : '',
                            chosen ? 'chosen' : '',
                            preview ? 'drop' : '',
                            chosen && col === left ? 'edge-l' : '',
                            chosen && col === right ? 'edge-r' : '',
                            chosen && date === start ? 'edge-t' : '',
                            chosen && date === end ? 'edge-b' : '',
                          ].join(' ')}
                          style={
                            {
                              width: c.width,
                              flexGrow: 1,
                              '--frame': project?.color,
                            } as React.CSSProperties
                          }
                          title={[
                            draftCell && '待安排 · 草稿，框成项目后进入清单',
                            project && projectTitle(layout, project),
                            ...cell.map((t) => t.title),
                          ]
                            .filter(Boolean)
                            .join('\n')}
                          onClick={(ev) => {
                            if (
                              !editing &&
                              ev.target === ev.currentTarget &&
                              ev.detail === 1 &&
                              !ev.shiftKey &&
                              start === end &&
                              left === right &&
                              window.matchMedia('(pointer:coarse)').matches &&
                              !e &&
                              c.type !== 'stage'
                            )
                              begin(point);
                          }}
                          onMouseDown={(ev) => {
                            if (editing || ev.button !== 0) return;
                            if (box && !ev.shiftKey && !ev.altKey) {
                              const rect = ev.currentTarget.getBoundingClientRect();
                              if (
                                (boxRight && rect.right - ev.clientX < 5) ||
                                (date === box.start && ev.clientY - rect.top < 4) ||
                                (date === box.end && rect.bottom - ev.clientY < 4)
                              ) {
                                ev.preventDefault();
                                chooseFrame(box);
                                return;
                              }
                            }
                            ev.preventDefault();
                            if (edit) finish();
                            grid.current?.focus({ preventScroll: true });
                            dragOrigin.current = point;
                            dragEnd.current = point;
                            if (chosen && ev.altKey) {
                              drag.current = 'move';
                              return;
                            }
                            drag.current = 'select';
                            select(point, ev.shiftKey);
                            if (panel && !['detail', 'find'].includes(panel)) setPanel(undefined);
                          }}
                          onMouseEnter={() => {
                            if (!drag.current || gripStart.current) return;
                            dragEnd.current = point;
                            if (drag.current === 'select') setB(point);
                            else setTarget(point);
                            visible(point);
                          }}
                          onDoubleClick={(ev) => {
                            if (
                              (ev.target as Element).closest(
                                'button:not(.cell-copy),.frame-knob,.move-grip',
                              )
                            )
                              return;
                            if (!editing) {
                              if (c.type === 'stage' && !e) setPanel('insert');
                              else begin(point, undefined, e);
                            }
                          }}
                          onContextMenu={(ev) => {
                            ev.preventDefault();
                            if (!chosen) select(point);
                            setPanel('detail');
                          }}
                        >
                          {editing ? (
                            <textarea
                              autoFocus
                              aria-label="编辑单元格"
                              value={edit.text}
                              onChange={(ev) => setEdit({ ...edit, text: ev.target.value })}
                              onFocus={(ev) => {
                                if (edit.entry?.title === edit.text) ev.target.select();
                                else
                                  ev.target.setSelectionRange(edit.text.length, edit.text.length);
                              }}
                              onBlur={finish}
                            />
                          ) : (
                            <>
                              {box && project && (
                                <>
                                  {boxLeft && (
                                    <button
                                      className="frame-rail"
                                      aria-label={'选中项目框 ' + project.title}
                                      onMouseDown={(ev) => {
                                        ev.stopPropagation();
                                        ev.preventDefault();
                                        chooseFrame(box);
                                      }}
                                      onClick={() => chooseFrame(box)}
                                    />
                                  )}
                                  {boxLeft && box.start === date && (
                                    <button
                                      className="frame-name"
                                      title="点击选中项目框，双击打开项目框设置"
                                      onDoubleClick={(ev) => {
                                        ev.stopPropagation();
                                        editFrame(box);
                                      }}
                                      onMouseDown={(ev) => ev.stopPropagation()}
                                      onClick={() => chooseFrame(box)}
                                    >
                                      {project.title}
                                    </button>
                                  )}
                                  {boxChosen &&
                                    (['tl', 'tr', 'bl'] as const).map((k) => {
                                      if (
                                        date !== (k === 'bl' ? end : start) ||
                                        col !== (k === 'tr' ? right : left)
                                      )
                                        return null;
                                      return (
                                        <button
                                          type="button"
                                          tabIndex={-1}
                                          key={k}
                                          className={'frame-knob ' + k}
                                          title="拖动调整项目范围"
                                          onPointerDown={(ev) => {
                                            if (!ev.isPrimary || ev.button !== 0) return;
                                            ev.stopPropagation();
                                            ev.preventDefault();
                                            corner.current = k;
                                            drag.current = 'resize';
                                            dragEnd.current = point;
                                            setResizing(true);
                                          }}
                                        />
                                      );
                                    })}
                                </>
                              )}
                              {e && (
                                <>
                                  {draftCell && (
                                    <PencilLine className="draft-mark" aria-label="待安排" />
                                  )}
                                  {e.id === active ? (
                                    <Clock3 />
                                  ) : e.locked ? (
                                    <Lock />
                                  ) : e.status === 'done' ? (
                                    <Check />
                                  ) : e.status === 'skip' ? (
                                    <Minus />
                                  ) : e.source ? (
                                    <RefreshCw />
                                  ) : null}
                                  <button
                                    className="cell-copy"
                                    tabIndex={-1}
                                    onClick={(ev) => {
                                      if (!ev.detail) begin(point, undefined, e);
                                    }}
                                  >
                                    {c.type === 'stage' &&
                                    e.date !== date &&
                                    i !== 0 &&
                                    date !== focus
                                      ? ''
                                      : e.title}
                                  </button>
                                  {cell.length > 1 && (
                                    <button
                                      className="cell-count"
                                      onMouseDown={(ev) => ev.stopPropagation()}
                                      onClick={() => {
                                        if (!chosen) select(point);
                                        setPanel('detail');
                                      }}
                                    >
                                      +{cell.length - 1}
                                    </button>
                                  )}
                                  {chosen && cell.length === 1 && (
                                    <button
                                      title={selected.length > 1 ? '批量操作' : '任务详情'}
                                      onMouseDown={(ev) => ev.stopPropagation()}
                                      className="cell-details"
                                      onClick={() => setPanel('detail')}
                                    >
                                      <MoreHorizontal />
                                    </button>
                                  )}
                                </>
                              )}
                              {chosen && date === end && col === right && (
                                <button
                                  type="button"
                                  tabIndex={-1}
                                  title="下拖填充，双击填至框底或邻列末尾"
                                  onDoubleClick={(ev) => {
                                    ev.stopPropagation();
                                    autoFill();
                                  }}
                                  className="handle"
                                  onPointerDown={(ev) => {
                                    if (!ev.isPrimary || ev.button !== 0) return;
                                    ev.stopPropagation();
                                    ev.preventDefault();
                                    drag.current = 'fill';
                                    dragEnd.current = point;
                                  }}
                                />
                              )}
                              {chosen &&
                                date === end &&
                                col === left &&
                                !edit &&
                                (wholeFrame || selected.length > 0) && (
                                  <button
                                    type="button"
                                    tabIndex={-1}
                                    className="move-grip"
                                    title="拖动选区"
                                    style={{ left: selectionWidth / 2 }}
                                    onPointerDown={(ev) => {
                                      if (!ev.isPrimary || ev.button !== 0) return;
                                      ev.stopPropagation();
                                      ev.preventDefault();
                                      gripStart.current = {
                                        x: ev.clientX,
                                        y: ev.clientY,
                                        scrollLeft: grid.current?.scrollLeft ?? 0,
                                      };
                                      drag.current = 'move';
                                      dragOrigin.current = point;
                                      dragEnd.current = point;
                                    }}
                                  />
                                )}
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            {notes !== 'hide' && !!cols.length && (
              <Stickies
                layout={layout}
                cols={cols}
                rows={rows}
                frozen={frozen}
                rowHeight={height}
                header={height + band}
                zoom={zoom / 100}
                today={now}
                drawing={notes === 'draw'}
                done={() => setNotes('show')}
                save={save}
              />
            )}
          </div>
        </div>
        {panel && (
          <aside className="plan-panel" key={panel}>
            <header>
              <h2>
                {panel === 'frame' && frame
                  ? '项目框设置'
                  : panel === 'detail' && selected.length > 1
                    ? '批量操作'
                    : panelTitles[panel]}
              </h2>
              <button aria-label="关闭侧栏" onClick={() => setPanel(undefined)}>
                <X />
              </button>
            </header>
            {panel === 'subject' && (
              <form
                className="column-form"
                key={subjectName}
                onSubmit={(ev) => {
                  ev.preventDefault();
                  const enabled = new FormData(ev.currentTarget).has('subjectWheel');
                  if (enabled === subjectWheel(layout, subjectName)) return setPanel(undefined);
                  commit({
                    layout: setSubjectWheel(layout, subjectName, enabled),
                    put: [],
                    remove: [],
                  });
                }}
              >
                <div className="summary-line">{subjectName}</div>
                <SubjectWheelField layout={layout} subject={subjectName} />
                <small>
                  关闭后，同名科目下的项目、复习和关联长期任务都不能抽取或计时。年表任务仍可在今日清单标色。
                </small>
                <small>正在进行的计时会停止，已计时长保留。重新开启后沿用各项目原有设置。</small>
                <button className="button primary" disabled={saving}>
                  保存科目设置
                </button>
              </form>
            )}
            {(panel === 'newColumn' || (panel === 'editColumn' && targetColumn)) &&
              columnForm(
                panel === 'editColumn' ? targetColumn : undefined,
                panel === 'newColumn' ? targetColumn : undefined,
              )}
            {panel === 'frame' && (
              <BlockForm
                book={book}
                key={frame?.id ?? start + end + range.columns.join(',')}
                range={frame ?? range}
                editing={frame}
                archive={archiveFrame}
                unlink={unlink}
                move={() => setPanel('move')}
                review={() => (frame?.table ? openReview(frame.table) : setPanel('review'))}
                save={commit}
                notify={notify}
                choose={chooseFrame}
              />
            )}
            {panel === 'draft' && draftRow && (
              <DraftPanel
                key={draftRow.id + draft?.item?.column}
                row={draftRow}
                draft={draft?.item}
                book={book}
                save={commit}
                notify={notify}
                go={(d, id) =>
                  go(
                    d,
                    cols.findIndex((c) => c.id === id),
                  )
                }
              />
            )}
            {panel === 'archive' && <ArchivedBlocks book={book} save={commit} notify={notify} />}
            {panel === 'archive' && (
              <ArchivePanel
                layout={layout}
                entries={entries}
                busy={saving}
                restore={restoreColumn}
                initial={columnId}
              />
            )}
            {panel === 'fill' &&
              (column.type === 'review' ? (
                <p>请在周期复习中添加条目。</p>
              ) : (
                <FillPanel {...context} />
              ))}
            {panel === 'move' && (
              <SchedulePanel {...context} today={now} active={active ?? undefined} />
            )}
            {panel === 'review' && (
              <ReviewPanel
                book={book}
                frameId={single ? undefined : wholeFrame?.id}
                selectTable={setTable}
                key={tasks[0]?.id}
                {...context}
              />
            )}
            {panel === 'insert' && (
              <button className="button secondary" onClick={drawNote}>
                <StickyNote /> 便签
              </button>
            )}
            {['insert', 'columns', 'project', 'ddl', 'upcoming'].includes(panel) && (
              <Structure
                {...context}
                book={book}
                range={range}
                removeColumn={removeColumn}
                frame={frame}
                taskForm={columnForm(undefined, column.type === 'review' ? undefined : column)}
                archive={archiveColumn}
                initial={panel === 'insert' ? (column.type === 'stage' ? 'stage' : 'task') : panel}
                save={panel === 'columns' ? (p) => void save(p) : commit}
              />
            )}
            {panel === 'more' && (
              <div className="plan-menu">
                <button onClick={() => show('columns')}>管理列、排序和隐藏</button>
                <button onClick={() => show('project')}>项目管理</button>
                <button onClick={() => show('upcoming')}>插入接下来行</button>
                <button onClick={() => show('ddl')}>插入 DDL 行</button>
                <button onClick={() => show('backlog')}>待补排（{pending.length}）</button>
                <button
                  onClick={() => {
                    void exportSheet(book, y).catch(() => notify('导出失败，请重试'));
                    setPanel(undefined);
                  }}
                >
                  导出 {y} 年 Excel
                </button>
                <hr />
                <small>
                  框外内容是待安排草稿。点击科目名可设置转盘，长按任务类型或科目名可拖动排序。双击编辑，右键查看详情。点击项目名或边框选中整框，拖动选区下边框中间的短横条整体移动。右下角下拉填充，双击填到框底，其他三个角调整范围。支持从
                  Excel 粘贴和撤销，Shift + Enter 在格内换行。
                </small>
              </div>
            )}
            {panel === 'detail' && (
              <>
                <div className="summary-line">
                  {frameProject
                    ? projectTitle(layout, frameProject)
                    : left === right
                      ? columnLabel(column)
                      : right - left + 1 + ' 列'}{' '}
                  · 已选 {selected.length} 项{draftCount > 0 && ' · 待安排 ' + draftCount + ' 项'}
                </div>
                <div className="tool-wrap">
                  {column.type === 'task' && (
                    <button onClick={() => editFrame(selectedBox)}>
                      {selectedBox ? '项目框设置' : '将选区框成项目'}
                    </button>
                  )}
                  {selected.length > 1 && (
                    <>
                      <button onClick={() => status(selected, 'done')}>全部完成</button>
                      <button onClick={() => status(selected, 'skip')}>全部搁置</button>
                      <button onClick={() => status(selected, 'todo')}>恢复待办</button>
                      <button onClick={() => show('move')}>调整排期</button>
                      <button onClick={() => show('review')}>安排复习</button>
                      <button
                        onClick={() => {
                          const locked = !selected.every((e) => e.locked);
                          put(selected.map((e) => ({ ...e, locked })));
                        }}
                      >
                        {selected.every((e) => e.locked) ? '全部解锁' : '全部锁定'}
                      </button>
                      <button onClick={() => remove(selected)}>清空选区</button>
                    </>
                  )}
                  {selected.some((e) => e.rounds && e.column !== e.table) && (
                    <button
                      onClick={() => {
                        if (confirm('取消所选任务的复习并移除各轮记录？年表原任务保留。'))
                          commit(
                            removeReviews(
                              book,
                              [],
                              frame,
                              selected.filter((e) => e.column !== e.table && e.rounds),
                            ),
                          );
                      }}
                    >
                      取消复习
                    </button>
                  )}
                </div>
                {selected.length === 1 && taskDetail(selected[0])}
                {column.type !== 'review' && start === end && left === right && (
                  <>
                    {selected.length > 1 && (
                      <details>
                        <summary>单独处理同格任务</summary>
                        <select
                          aria-label="选择同格任务"
                          value={single ?? ''}
                          onChange={(ev) => setSingle(ev.target.value || undefined)}
                        >
                          <option value="">选择任务</option>
                          {selected.map((e) => (
                            <option key={e.id} value={e.id}>
                              {e.title}
                            </option>
                          ))}
                        </select>
                        {single && tasks[0] && taskDetail(tasks[0])}
                      </details>
                    )}
                    <form
                      onSubmit={(ev) => {
                        ev.preventDefault();
                        const text = String(new FormData(ev.currentTarget).get('title'));
                        put([newEntry(text, start, column.id)]);
                      }}
                    >
                      <div className="pair">
                        <input placeholder="同格新增一份" name="title" required />
                        <button className="button secondary">添加</button>
                      </div>
                    </form>
                  </>
                )}
              </>
            )}
            {panel === 'find' && (
              <>
                <input
                  placeholder="搜索任务或备注"
                  value={query}
                  autoFocus
                  onChange={(e) => setQuery(e.target.value)}
                />
                <label className="inline">
                  <input
                    type="checkbox"
                    checked={draftOnly}
                    onChange={(ev) => setDraftOnly(ev.target.checked)}
                  />
                  只看待安排草稿
                </label>
                {(query || draftOnly) &&
                  entries
                    .filter((e) => !draftOnly || (isDraft(layout, e) && !archives.has(e.column)))
                    .filter((e) =>
                      (e.title + ' ' + (e.note ?? '')).toLowerCase().includes(query.toLowerCase()),
                    )
                    .slice(0, 150)
                    .map((e) => (
                      <button className="search-result" key={e.id} onClick={() => openEntry(e)}>
                        {archives.has(e.column)
                          ? '已归档 · '
                          : isDraft(layout, e)
                            ? '待安排 · '
                            : ''}
                        {e.date}　{e.title}
                      </button>
                    ))}
              </>
            )}
            {panel === 'backlog' && (
              <>
                <label className="inline">
                  <input
                    type="checkbox"
                    checked={!!pending.length && picked.length === pending.length}
                    onChange={(e) => setPicked(e.target.checked ? pending.map((t) => t.id) : [])}
                  />
                  全选 {pending.length} 项
                </label>
                <button
                  className="button primary"
                  disabled={!picked.length}
                  onClick={() => {
                    setBacklog(true);
                    setPanel('move');
                  }}
                >
                  补排所选 {picked.length} 项
                </button>
                {pending.map((e) => (
                  <label className="inline" key={e.id}>
                    <input
                      type="checkbox"
                      checked={picked.includes(e.id)}
                      onChange={(ev) =>
                        setPicked(
                          ev.target.checked ? [...picked, e.id] : picked.filter((k) => k !== e.id),
                        )
                      }
                    />
                    {e.date}　{e.title}
                  </label>
                ))}
              </>
            )}
          </aside>
        )}
      </div>
      <footer className="plan-foot">
        <div className="zoom-tools">
          <button title="缩小年表" disabled={zoom <= 55} onClick={() => changeZoom(zoom - 10)}>
            −
          </button>
          <button title="恢复 100%" onClick={() => changeZoom(100)}>
            {zoom}%
          </button>
          <button title="放大年表" disabled={zoom >= 160} onClick={() => changeZoom(zoom + 10)}>
            ＋
          </button>
        </div>
        {frame && frameProject && (
          <>
            <strong
              style={{
                borderLeft: '4px solid ' + frameProject.color,
                paddingLeft: 6,
                whiteSpace: 'nowrap',
              }}
            >
              {projectTitle(layout, frameProject)}
            </strong>
            <button onClick={() => archiveFrame(frame)}>归档项目框</button>
            <button onClick={() => unlink(frame)}>解除项目框</button>
          </>
        )}
        {selected.some((e) => isEditableTask(layout, e)) && (
          <>
            {draftCount > 0 && (
              <button className="draft-label" onClick={() => setPanel('detail')}>
                待安排 {draftCount} 项
              </button>
            )}
            <Palette items={selected} apply={(color) => mark(book, selected, color, commit)} />
            <button onClick={() => setPanel('detail')}>已选 {selected.length} 项</button>
          </>
        )}
        <small>绿色完成 · 黄色搁置 · 白色待办</small>
        <span>
          <CheckCircle2 />
          {saving ? '保存中…' : error ? '未保存' : '已保存'}
        </span>
      </footer>
    </div>
  );
}
