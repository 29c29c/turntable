import { projectPath, projectTitle } from './projectTitle.js';
export { projectPath, projectTitle };
import { z } from 'zod';

const id = z.string().regex(/^[a-zA-Z0-9-]{1,64}$/);
export const iso = z
  .string()
  .date()
  .min(10)
  .refine((d) => d >= '2000-01-01' && d <= '2100-12-31', '请选择 2000 至 2100 年之间的日期');
const name = z.string().trim().min(1, '名称不能为空').max(100);
const rounds = z
  .array(z.object({ days: z.number().int().positive().max(3650), label: name }))
  .min(1)
  .max(30);
const project = z.object({
  subject: name.optional(),
  taskType: name.optional(),
  typeColumn: id.optional(),
  id,
  title: name,
  category: z.string().max(60),
  color: z.string().regex(/^#[\da-f]{6}$/i),
  wheel: z.boolean(),
});
const column = z.object({
  id,
  title: name,
  subject: name.optional(),
  archivedOn: iso.optional(),
  type: z.enum(['task', 'note', 'stage', 'review']),
  width: z.number().int().min(80).max(600),
  hidden: z.boolean(),
  collapsed: z.boolean().optional(),
});
const table = z.object({
  id,
  archivedOn: iso.optional(),
  title: name,
  firstLabel: name.optional(),
  project: id,
  kind: z.enum(['linked', 'standalone']),
  note: z.string().max(50000),
  rounds: rounds.optional(),
  width: z.number().int().min(80).max(600).optional(),
});
export type ReviewTable = z.infer<typeof table>;
const block = z.object({
  id,
  project: id,
  columns: z.array(id).min(1).max(250),
  start: iso,
  end: iso,
  archivedOn: iso.optional(),
  table: id.optional(),
});
const upcoming = z.object({
  id,
  after: iso,
  cells: z
    .array(z.object({ column: id, title: name, items: z.array(z.string().max(3900)).max(3660) }))
    .max(250),
});
export type ProjectBlock = z.infer<typeof block>;
export type Upcoming = z.infer<typeof upcoming>;
export const stickySchema = z.object({
  id,
  date: iso,
  column: id,
  x: z.number().int().min(0).max(100000),
  y: z.number().int().min(0).max(100000),
  width: z.number().int().min(100).max(2400),
  height: z.number().int().min(52).max(4000),
  text: z.string().max(10000),
  paper: z.enum(['yellow', 'blue', 'green', 'pink', 'clear']),
  ink: z.string().regex(/^#[\da-f]{6}$/i),
  size: z.number().int().min(12).max(32),
  bold: z.boolean(),
  align: z.enum(['left', 'center', 'right']),
  start: iso.optional(),
});
export type Sticky = z.infer<typeof stickySchema>;
export const layoutSchema = z.object({
  stickies: z.array(stickySchema).max(1000).default([]),
  subjectSettings: z
    .array(z.object({ subject: name, wheel: z.boolean() }))
    .max(2500)
    .default([]),
  blocks: z.array(block).max(5000).default([]),
  upcoming: z.array(upcoming).max(2500).default([]),
  tables: z.array(table).max(2000).default([]),
  projects: z.array(project).max(1000),
  columns: z.array(column).min(1).max(2500),
  deadlines: z.array(z.object({ id, date: iso, title: name, projects: z.array(id) })),
  templates: z.array(z.object({ title: name, rounds })),
  links: z.array(z.object({ taskId: z.string().uuid(), project: id })),
});
export const entrySchema = z.object({
  id: z.string().uuid(),
  column: id,
  block: id.optional(),
  priorProject: id.optional(),
  date: iso.or(z.literal('')),
  title: z.string().trim().min(1).max(4000),
  project: id.optional(),
  note: z.string().max(4000).optional(),
  end: iso.optional(),
  original: iso.or(z.literal('')),
  table: id.optional(),
  retired: z.literal(true).optional(),
  roundDay: z.number().int().positive().optional(),
  white: z.boolean().optional(),
  delays: z.number().int().nonnegative().optional(),
  status: z.enum(['todo', 'done', 'skip']),
  finished: iso.optional(),
  locked: z.boolean().optional(),
  wheel: z.boolean().optional(),
  source: z.string().uuid().optional(),
  rounds: rounds.optional(),
  order: z.number().finite().optional(),
  units: z.number().int().positive().optional(),
});
export const patchSchema = z.object({
  layout: layoutSchema.optional(),
  put: z.array(entrySchema).max(25000),
  remove: z.array(z.string().uuid()).max(25000),
});
export type Layout = z.infer<typeof layoutSchema>;
export type Column = Layout['columns'][number];
export type Project = Layout['projects'][number];
export type Entry = z.infer<typeof entrySchema>;
export type Patch = z.infer<typeof patchSchema>;
export type Book = { revision: number; layout: Layout; entries: Entry[] };
export const emptyLayout = (): Layout => ({
  stickies: [],
  subjectSettings: [],
  columns: ['任务 1', '任务 2', '任务 3', '任务 4', '任务 5'].map((title, i) => ({
    id: 'col-' + i,
    title,
    width: 134,
    type: 'task',
    hidden: false,
  })),
  blocks: [],
  upcoming: [],
  tables: [],
  projects: [],
  deadlines: [],
  links: [],
  templates: [],
});
export const byOrder = (a: Entry, b: Entry) =>
  a.date.localeCompare(b.date) || (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id);
export const addDays = (date: string, n: number) =>
  new Date(Date.parse(date) + 86400000 * n).toISOString().slice(0, 10);
export const distance = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86400000;
export const isTask = (c: Column) => c.type === 'task' || c.type === 'review';
export function columnLabel(c: Column) {
  return c.subject ? c.subject + ' · ' + c.title : c.title;
}
export function reviewTableId(layout: Layout, e: Entry) {
  if (e.table) return e.table;
  if (e.source && e.project) return 'legacy-' + e.project;
  if (e.rounds) return 'legacy-' + projectOf(layout, e).id;
}
export function reviewArchived(layout: Layout, e: Entry) {
  const id = reviewTableId(layout, e);
  return !!id && layout.tables.some((t) => t.id === id && t.archivedOn);
}
// A linked annual original remains active when its reviews end.
export function isArchivedReviewTask(layout: Layout, e: Entry) {
  return (!!e.source || e.column === e.table) && reviewArchived(layout, e);
}
export function isArchived(layout: Layout, e: Entry) {
  return (
    isArchivedReviewTask(layout, e) ||
    layout.columns.some((c) => c.id === e.column && !!c.archivedOn) ||
    (!!e.block && layout.blocks.some((b) => b.id === e.block && b.archivedOn))
  );
}
// Only the annual task columns need a frame. Review tables and generated
// rounds are scheduled independently, even if a former frame was archived.
export function isDraft(layout: Layout, e: Entry) {
  return (
    !e.block && !e.source && layout.columns.some((c) => c.id === e.column && c.type === 'task')
  );
}
export function isWork(layout: Layout, e: Entry) {
  return !isDraft(layout, e) && isEditableTask(layout, e);
}
export function isEditableTask(layout: Layout, e: Entry) {
  const col = layout.columns.find((c) => c.id === e.column);
  return !e.retired && !isArchived(layout, e) && (col ? isTask(col) : !!e.source || !!e.table);
}
// Only dated independent work gets a read-only annual projection. The actual
// entries stay in their tables. A type shares one column across projects/tables.
export function annualView(layout: Layout, entries: Entry[]) {
  const dated = new Set(entries.filter((e) => e.date && !e.retired).map((e) => e.column));
  const columns = layout.columns.filter(
    (c) => !c.archivedOn && c.type !== 'review' && (c.type !== 'note' || dated.has(c.id)),
  );
  const projects = new Map(layout.projects.map((p) => [p.id, p]));
  const byType = new Map<string, Column>();
  const tables = new Map<string, { column: Column; project: string; title: string }>();
  for (const t of layout.tables) {
    if (t.archivedOn || t.kind !== 'standalone' || !dated.has(t.id)) continue;
    const p = projects.get(t.project);
    const path = p && projectPath(layout, p);
    const subject = path?.subject,
      title = path?.taskType ?? '独立复习';
    const key = JSON.stringify([subject, title]);
    let column = byType.get(key);
    if (!column) {
      column = { id: t.id, subject, title, type: 'review', width: t.width ?? 154, hidden: false };
      byType.set(key, column);
      let after = -1,
        lastSubject = -1;
      columns.forEach((c, i) => {
        if (c.subject !== subject) return;
        if (subject) lastSubject = i;
        if (c.type === 'task' && c.title === title) after = i;
      });
      const index = after >= 0 ? after : lastSubject;
      columns.splice(index < 0 ? columns.length : index + 1, 0, column);
    }
    tables.set(t.id, { column, project: t.project, title: path?.title ?? t.title });
  }
  type Link = { project: string; title: string; table: string; hasTodo: boolean };
  const links = new Map<string, Link[]>();
  for (const e of entries) {
    const group = tables.get(e.column);
    if (!group || !e.date || e.retired) continue;
    const key = e.date + ':' + group.column.id;
    const list = links.get(key) ?? [];
    // A single project link can represent multiple tasks across several tables.
    const link = list.find((x) => x.project === group.project);
    if (link) link.hasTodo ||= e.status === 'todo';
    else
      list.push({
        project: group.project,
        title: group.title,
        table: e.column,
        hasTodo: e.status === 'todo',
      });
    group.column.width = Math.max(group.column.width, Math.min(320, list.length * 116));
    links.set(key, list);
  }
  return { columns, links };
}
export function annualColumns(layout: Layout, entries: Entry[]) {
  return annualView(layout, entries).columns;
}
export function projectOf(layout: Layout, e: Entry): Project {
  const c = layout.columns.find(
    (c) => c.id === (e.project?.startsWith('default-') ? e.project.slice(8) : e.column),
  );
  const p = layout.projects.find((p) => p.id === e.project);
  if (p) return { ...p, title: projectTitle(layout, p) };
  // Legacy review tables use default-<column>. Drafts keep their own identity.
  const legacy = e.project?.startsWith('default-') || e.rounds;
  return {
    id: legacy ? 'default-' + (c?.id ?? e.column) : e.id,
    title: legacy && c ? columnLabel(c) : e.title,
    category: '',
    color: '#b7d2ad',
    wheel: true,
  };
}
// A subject is shared by name across column groups and review-only projects.
export function subjectWheel(layout: Layout, subject?: string) {
  return layout.subjectSettings?.find((s) => s.subject === subject)?.wheel ?? subject !== '娱乐';
}
export function setSubjectWheel(layout: Layout, subject: string, wheel: boolean): Layout {
  return {
    ...layout,
    subjectSettings: [
      ...layout.subjectSettings.filter((s) => s.subject !== subject),
      { subject, wheel },
    ],
  };
}
export function projectWheelAllowed(layout: Layout, project?: string) {
  const p = layout.projects.find((p) => p.id === project);
  const subject = p
    ? projectPath(layout, p).subject
    : layout.columns.find((c) => 'default-' + c.id === project)?.subject;
  return subjectWheel(layout, subject);
}
export function blockedTaskIds(layout: Layout) {
  return layout.links.filter((l) => !projectWheelAllowed(layout, l.project)).map((l) => l.taskId);
}
export function inWheel(layout: Layout, e: Entry) {
  return (
    isWork(layout, e) &&
    projectWheelAllowed(layout, e.project) &&
    (e.wheel ?? projectOf(layout, e).wheel)
  );
}
export function changeDate(e: Entry, date: string): Entry {
  return {
    ...e,
    date,
    original: e.original || date,
    delays: (e.delays ?? 0) + Number(!!e.date && date > e.date),
    ...(e.end ? { end: addDays(e.end, distance(e.date, date)) } : {}),
  };
}
export function newEntry(title: string, date: string, column: string): Entry {
  return {
    id: crypto.randomUUID(),
    date,
    column,
    title,
    original: date,
    status: 'todo',
    order: Date.now(),
  };
}
// Older rows predate roundDay. Use the original date, never a manual reschedule.
export function roundDayOf(parent: Entry, child: Entry) {
  if (child.roundDay) return child.roundDay;
  const base = parent.finished ?? parent.date;
  const offset = base && child.original ? distance(base, child.original) : undefined;
  return (
    parent.rounds?.find((r) => r.days === offset)?.days ??
    parent.rounds?.find((r) => child.title.startsWith(r.label + ' · '))?.days
  );
}
export function reviews(layout: Layout, e: Entry) {
  const column = e.table ?? layout.columns.find((c) => c.type === 'review')?.id ?? 'col-5';
  if (!e.rounds || !e.finished || reviewArchived(layout, e)) return [];
  return e.rounds.map(({ days, label }, i) => ({
    ...newEntry(label + ' · ' + e.title, addDays(e.finished!, days), column),
    table: e.table,
    roundDay: days,
    project: projectOf(layout, e).id,
    source: e.id,
    note: e.note,
    order: Date.now() + i,
  }));
}
export function applyPatch(book: Book, patch: Patch): Book {
  const changed = new Set([...patch.remove, ...patch.put.map((e) => e.id)]);
  return {
    revision: book.revision + 1,
    layout: patch.layout ?? book.layout,
    entries: [...book.entries.filter((e) => !changed.has(e.id)), ...patch.put].sort(byOrder),
  };
}
export function inverse(book: Book, patch: Patch): Patch {
  const changed = new Set([...patch.remove, ...patch.put.map((e) => e.id)]);
  const put = book.entries.filter((e) => changed.has(e.id));
  for (const e of put) changed.delete(e.id);
  return { put, remove: [...changed], layout: patch.layout ? book.layout : undefined };
}

export const scheduleSchema = z.object({
  mode: z.enum(['shift', 'spread', 'capacity']),
  start: iso,
  end: iso,
  ids: z.array(z.string().uuid()).min(1),
  capacity: z.record(iso, z.number().int().min(0).max(100)),
  amount: z
    .object({
      from: z.number().int().min(0),
      to: z.number().int().max(10000000),
      prefix: z.string().max(100),
    })
    .optional(),
});
export type Schedule = z.infer<typeof scheduleSchema>;
export function schedule(entries: Entry[], input: Schedule, active?: string): Patch {
  const { ids, mode, capacity, start, end, amount } = input;
  const wanted = new Set(ids);
  const movable = entries
    .filter(
      (e) => wanted.has(e.id) && e.date && !e.locked && e.id !== active && e.status === 'todo',
    )
    .sort(byOrder);
  if (!movable.length) throw Error('请选择可移动的待办任务');
  const put: Entry[] = [],
    remove: string[] = [];
  const groups = new Map<string, Entry[]>();
  for (const e of movable) {
    const group = groups.get(e.column) ?? [];
    group.push(e);
    groups.set(e.column, group);
  }
  if (mode === 'shift') {
    const offset = distance(movable[0].date, start);
    return { put: movable.map((e) => changeDate(e, addDays(e.date, offset))), remove };
  }
  const count = distance(start, end) + 1;
  if (count < 1 || count > 3660) throw Error('请检查开始和截止日期，区间须在十年内');
  const days = Array.from({ length: count }, (_, i) => addDays(start, i)).filter(
    (d) => capacity[d] !== 0,
  );
  if (!days.length) throw Error('没有可用日期');
  if (
    amount &&
    (groups.size > 1 ||
      amount.to <= amount.from ||
      mode !== 'spread' ||
      movable.some(
        (e) =>
          e.table ||
          e.rounds ||
          e.source ||
          e.note ||
          e.block !== movable[0].block ||
          e.project !== movable[0].project,
      ))
  )
    throw Error('累计模式仅支持同一列、同一项目且没有备注和复习关联的普通任务，请检查进度范围');
  for (const group of groups.values()) {
    const total = amount ? amount.to - amount.from : group.length;
    let cursor = 0,
      used = 0;
    for (const [i, date] of days.entries()) {
      const n =
        mode === 'capacity'
          ? (capacity[date] ?? 1)
          : Math.ceil(((i + 1) * total) / days.length) - cursor;
      if (amount && n > 0) {
        const base = group[used] ?? {
          ...group[0],
          ...newEntry(group[0].title, date, group[0].column),
        };
        put.push({
          ...changeDate(base, date),
          units: n,
          title: amount.prefix + (amount.from + cursor + n),
        });
        used++;
        cursor += n;
      } else if (!amount) {
        for (let j = 0; j < n && cursor < total; j++)
          put.push({ ...changeDate(group[cursor], date), order: cursor++ });
      }
    }
    if (cursor < total) throw Error('还差 ' + (total - cursor) + ' 份容量，请增加双倍日或延长日期');
    if (amount) remove.push(...group.slice(used).map((e) => e.id));
  }
  return { put, remove };
}
