import {
  addDays,
  distance,
  type ProjectBlock,
  type Layout,
  type Entry,
  type Patch,
  type Book,
} from './planning.js';
import { AppError } from './errors.js';

export function blocksByColumn(layout: Layout) {
  const ranges = new Map<string, ProjectBlock[]>();
  for (const block of layout.blocks) {
    if (block.archivedOn) continue;
    for (const col of block.columns) {
      if (!ranges.has(col)) ranges.set(col, []);
      ranges.get(col)!.push(block);
    }
  }
  for (const list of ranges.values()) list.sort((a, b) => a.start.localeCompare(b.start));
  return ranges;
}
export function blockAt(ranges: ReturnType<typeof blocksByColumn>, column: string, date: string) {
  const list = ranges.get(column);
  if (!list) return;
  let lo = 0,
    hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1,
      b = list[mid];
    if (date < b.start) hi = mid;
    else if (date > b.end) lo = mid + 1;
    else return b;
  }
}
export function validateBlocks(l: Layout) {
  const columns = new Set(l.columns.filter((c) => c.type === 'task').map((c) => c.id));
  const projects = new Set(l.projects.map((p) => p.id));
  const tables = new Map(l.tables.map((t) => [t.id, t]));
  if (
    new Set(l.blocks.map((b) => b.id)).size !== l.blocks.length ||
    l.blocks.some(
      (b) =>
        !projects.has(b.project) ||
        b.start > b.end ||
        new Set(b.columns).size !== b.columns.length ||
        b.columns.some((c) => !columns.has(c)) ||
        (b.table &&
          (tables.get(b.table)?.project !== b.project || tables.get(b.table)?.kind !== 'linked')),
    )
  )
    throw new AppError(409, '请检查项目框和关联列，删除前请先解除项目框');
  if (
    new Set(l.upcoming.map((r) => r.id)).size !== l.upcoming.length ||
    l.upcoming.some(
      (r) =>
        new Set(r.cells.map((c) => c.column)).size !== r.cells.length ||
        r.cells.some((c) => !columns.has(c.column)),
    )
  )
    throw new AppError(409, '请先处理这列的「接下来」内容');
  const ranges = blocksByColumn(l);
  for (const list of ranges.values())
    if (list.some((b, i) => i > 0 && b.start <= list[i - 1].end))
      throw new AppError(409, '项目框不能重叠，请先移动相邻项目');
  return ranges;
}
export function assignBlock(e: Entry, block: ProjectBlock, l: Layout, fresh = false): Entry {
  const table =
    fresh && block.table ? l.tables.find((t) => t.id === block.table && !t.archivedOn) : undefined;
  return {
    ...e,
    block: block.id,
    project: block.project,
    priorProject: e.block ? e.priorProject : fresh ? undefined : e.project,
    ...(table ? { table: table.id, rounds: table.rounds } : {}),
  };
}
export function contains(b: ProjectBlock, e: Entry) {
  return b.columns.includes(e.column) && b.start <= e.date && e.date <= b.end;
}
// Changing the rectangle only changes membership. Reviews retain their original project.
export function reshape(book: Book, block: ProjectBlock, remove = false): Patch {
  const { layout, entries } = book;
  const blocks = layout.blocks.filter((b) => b.id !== block.id);
  if (!remove) blocks.push(block);
  const next = { ...layout, blocks };
  validateBlocks(next);
  const archived = new Set(blocks.filter((b) => b.archivedOn).map((b) => b.id));
  const put: Entry[] = [];
  for (const e of entries) {
    if (e.block && archived.has(e.block)) continue;
    const inside = !remove && contains(block, e);
    if (e.block === block.id) {
      if (!inside)
        put.push({
          ...e,
          block: undefined,
          project: e.table ? e.project : e.priorProject,
          priorProject: undefined,
        });
    } else if (inside) {
      if (e.table && e.project !== block.project)
        throw Error('已有复习绑定，需选用原项目或避开该任务');
      put.push(assignBlock(e, block, next));
    }
  }
  return { layout: next, put, remove: [] };
}
// Move a complete range with its tasks, including blank dates. Partial moves keep
// the old range and extend it only into free cells.
export function followMoves(book: Book, patch: Patch, whole?: string): Patch {
  if (!book.layout.blocks.length) return patch;
  const touched = new Set(patch.put.flatMap((e) => (e.block ? [e.block] : [])));
  if (!touched.size) return patch;
  const layout = patch.layout ?? book.layout;
  const changed = new Map(patch.put.map((e) => [e.id, e]));
  const blocks = layout.blocks.map((b) => {
    if (!touched.has(b.id)) return b;
    const old = book.entries.filter((e) => e.block === b.id);
    const moved = patch.put.filter((e) => e.block === b.id);
    if (moved.some((e) => !b.columns.includes(e.column)))
      throw Error('跨列移动前，请先调整项目框范围');
    let start = b.start,
      end = b.end;
    const delta =
      old.length && changed.has(old[0].id)
        ? distance(old[0].date, changed.get(old[0].id)!.date)
        : 0;
    if (
      delta &&
      (b.id === whole || old.length > 1) &&
      old.every((e) => changed.has(e.id) && distance(e.date, changed.get(e.id)!.date) === delta)
    ) {
      start = addDays(start, delta);
      end = addDays(end, delta);
    }
    for (const e of moved) {
      if (e.date < start) start = e.date;
      if (e.date > end) end = e.date;
    }
    if (start === b.start && end === b.end) return b;
    const next = { ...b, start, end };
    if (
      book.entries.some(
        (e) =>
          e.block !== b.id &&
          !changed.has(e.id) &&
          contains(next, e) &&
          !layout.blocks.some((other) => other.id === e.block && other.archivedOn),
      )
    )
      throw Error('延伸区域已有其他内容，请先调整范围');
    return next;
  });
  if (blocks.every((b, i) => b === layout.blocks[i])) return patch;
  const next = { ...layout, blocks };
  validateBlocks(next);
  return { ...patch, layout: next };
}
