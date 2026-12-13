import {
  columnLabel,
  isArchived,
  projectOf,
  type Book,
  type Column,
  type Patch,
  type ProjectBlock,
  type ReviewTable,
  type Entry,
} from '../../server/planning';
import { taskColumn } from './Columns';

export function reviewId(book: Book, e: Entry) {
  return e.table ?? (e.rounds ? 'legacy-' + projectOf(book.layout, e).id : undefined);
}

// Unlinking a yearly task only removes its generated rounds. Standalone
// homework belongs to the review table itself and has no annual original.
export function removeReviews(
  book: Book,
  tables: ReviewTable[],
  frame?: ProjectBlock,
  selection?: Entry[],
): Patch {
  const { layout, entries } = book;
  const ids = new Set(tables.map((t) => t.id));
  const chosen = selection && new Set(selection.map((e) => e.id));
  const roots = entries.filter(
    (e) =>
      !e.source &&
      (frame ? e.block === frame.id : chosen ? chosen.has(e.id) : ids.has(reviewId(book, e) ?? '')),
  );
  const sources = new Set(roots.map((e) => e.id));
  const remove = entries.filter((e) => e.source && sources.has(e.source)).map((e) => e.id);
  const put: Entry[] = [];
  for (const e of roots) {
    if (e.column === e.table) remove.push(e.id);
    else if (e.table || e.rounds)
      put.push({
        ...e,
        table: undefined,
        rounds: undefined,
        project:
          !isArchived(layout, e) && e.project?.startsWith('default-') ? undefined : e.project,
      });
  }
  const blocks = layout.blocks.map((b) =>
    (frame ? b.id === frame.id : !chosen && ids.has(b.table ?? ''))
      ? { ...b, table: undefined }
      : b,
  );
  if (frame || chosen) {
    for (const root of roots) if (root.table) ids.add(root.table);
    if (frame?.table) ids.add(frame.table);
    // Keep shared tables and notes when opting out from just one frame.
    for (const e of entries) if (!e.source && !sources.has(e.id) && e.table) ids.delete(e.table);
    for (const b of blocks) if (b.table) ids.delete(b.table);
    for (const t of layout.tables) if (t.note || t.kind === 'standalone') ids.delete(t.id);
  }
  return {
    layout: { ...layout, blocks, tables: layout.tables.filter((t) => !ids.has(t.id)) },
    put,
    remove,
  };
}

export function deleteColumn(book: Book, c: Column): Patch {
  const { layout, entries } = book;
  const columns = layout.columns.filter((k) => k.id !== c.id);
  if (!columns.some((k) => k.type === 'task' && !k.hidden && !k.archivedOn))
    columns.push(taskColumn('新列'));
  const blocks = layout.blocks
    .map((b) => ({ ...b, columns: b.columns.filter((id) => id !== c.id) }))
    .filter((b) => b.columns.length);
  const upcoming = layout.upcoming.map((r) => ({
    ...r,
    cells: r.cells.filter((k) => k.column !== c.id),
  }));
  const removed = new Set(entries.filter((e) => e.column === c.id).map((e) => e.id));
  for (const e of entries) if (e.source && removed.has(e.source)) removed.add(e.id);
  const key = 'default-' + c.id;
  const deadlines = layout.deadlines.flatMap((d) => {
    const projects = d.projects.filter((id) => id !== key);
    return d.projects.length && !projects.length ? [] : [{ ...d, projects }];
  });
  // Preserve unrelated standalone tables and notes tied to an old column ID.
  const projects = [...layout.projects];
  const id = crypto.randomUUID();
  const put = entries
    .filter((e) => !removed.has(e.id) && (e.project === key || e.priorProject === key))
    .map((e) => ({
      ...e,
      project: e.project === key ? id : e.project,
      priorProject: e.priorProject === key ? id : e.priorProject,
    }));
  const used = new Set(blocks.map((b) => b.table));
  const affected = new Set(
    layout.blocks.filter((b) => b.columns.includes(c.id)).map((b) => b.table),
  );
  for (const e of entries) if (e.table) (removed.has(e.id) ? affected : used).add(e.table);
  const tables = layout.tables
    .filter((t) => t.kind === 'standalone' || t.note || !affected.has(t.id) || used.has(t.id))
    .map((t) => (t.project === key ? { ...t, project: id } : t));
  if (put.length || tables.some((t) => t.project === id))
    projects.push({
      id,
      title: columnLabel(c).slice(0, 100),
      wheel: true,
      color: '#537fc3',
      category: '学习',
    });
  return {
    layout: { ...layout, columns, upcoming, blocks, deadlines, tables, projects },
    put,
    remove: [...removed],
  };
}
