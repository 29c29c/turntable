import {
  addDays,
  reviews,
  reviewTableId,
  roundDayOf,
  type Book,
  type Entry,
  type Patch,
  type ReviewTable,
} from '../../server/planning';

type Round = NonNullable<Entry['rounds']>[number];
export type ReviewColumn = Round & { from?: number };

export function reviewColumns(table: ReviewTable, rows: Entry[]) {
  // Legacy tables can have different intervals on individual rows.
  const columns = new Map<number, Round>();
  for (const r of table.rounds ?? []) columns.set(r.days, r);
  for (const e of rows)
    for (const r of e.rounds ?? []) if (!columns.has(r.days)) columns.set(r.days, r);
  return [...columns.values()].sort((a, b) => a.days - b.days);
}

export function firstLabel(table: ReviewTable) {
  return table.firstLabel ?? (table.kind === 'standalone' ? '安排日期' : '首次学习');
}

// Match by the original interval, not the current position in the form.
export function editReviewTable(
  book: Book,
  table: ReviewTable,
  title: string,
  first: string,
  columns: ReviewColumn[],
): Patch {
  const { layout, entries } = book;
  if (table.archivedOn) throw Error('请先恢复归档的复习表');
  if (!title || !first || columns.some((c) => !c.label)) throw Error('表名和列名不能为空');
  if (
    layout.tables.some(
      (t) => !t.archivedOn && t.project === table.project && t.id !== table.id && t.title === title,
    )
  )
    throw Error('该项目下已有同名表，请换一个表名');
  if (
    columns.length > 30 ||
    columns.some(
      (c, i) =>
        !Number.isInteger(c.days) ||
        c.days < 1 ||
        c.days > 3650 ||
        (i && c.days <= columns[i - 1].days),
    )
  )
    throw Error('最多 30 列，天数须为 1 到 3650 之间的整数，不能重复');

  const rows = entries.filter((e) => !e.source && reviewTableId(layout, e) === table.id);
  const old = reviewColumns(table, rows);
  const rounds = columns.map(({ days, label }) => ({ days, label }));
  const next = { ...table, title, firstLabel: first, rounds: rounds.length ? rounds : undefined };
  const tables = layout.tables.some((t) => t.id === table.id)
    ? layout.tables.map((t) => (t.id === table.id ? next : t))
    : [...layout.tables, next];
  const patch: Patch = { layout: { ...layout, tables }, put: [], remove: [] };
  if (
    old.length === columns.length &&
    old.every(
      (r, i) =>
        r.days === columns[i].from && r.days === columns[i].days && r.label === columns[i].label,
    )
  )
    return patch;

  const byDay = new Map(columns.map((c) => [c.from, c]));
  const additions = rounds.filter((_, i) => columns[i].from === undefined);
  const parents = new Map(rows.map((r) => [r.id, r]));
  for (const row of rows) {
    const active = columns
      .filter((c) => !c.from || row.rounds?.some((r) => r.days === c.from))
      .map(({ days, label }) => ({ days, label }));
    const parent = { ...row, rounds: active.length ? active : undefined };
    // Materialize the virtual table link before removing a legacy row's last round.
    if (!parent.table && !parent.rounds) {
      parent.table = table.id;
      parent.project = table.project;
    }
    if (
      active.length !== (row.rounds?.length ?? 0) ||
      active.some((r, i) => r.days !== row.rounds?.[i].days || r.label !== row.rounds?.[i].label)
    )
      patch.put.push(parent);
    if (additions.length && row.finished) {
      patch.put.push(...reviews(layout, { ...parent, rounds: additions }));
    }
  }
  for (const e of entries) {
    if (!e.source || e.retired) continue;
    const parent = parents.get(e.source);
    if (!parent) continue;
    const day = roundDayOf(parent, e);
    if (!day) throw Error('无法识别「' + e.title + '」的原复习列，请检查该条目');
    const column = byDay.get(day);
    if (!column) {
      if (e.status === 'todo') patch.remove.push(e.id);
      else patch.put.push({ ...e, retired: true });
      continue;
    }
    const label = parent.rounds?.find((r) => r.days === day)?.label;
    if (column.label === label && column.days === day) continue;
    const child = { ...e, roundDay: column.days };
    if (label !== column.label) child.title = column.label + ' · ' + parent.title;
    if (
      day !== column.days &&
      parent.finished &&
      e.status === 'todo' &&
      !e.locked &&
      e.date === e.original
    ) {
      child.date = child.original = addDays(parent.finished, column.days);
    }
    patch.put.push(child);
  }
  if (patch.put.length > 25000 || patch.remove.length > 25000)
    throw Error('本次变更超过 25000 项，请分次调整');
  return patch;
}
