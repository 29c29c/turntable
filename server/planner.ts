import { isDeepStrictEqual } from 'node:util';
import { syncProjectPaths } from './projectTitle.js';
import { validateBlocks, assignBlock, blocksByColumn, blockAt } from './blocks.js';
import type { Prisma } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Domain } from './domain.js';
import { AppError } from './errors.js';
import { dayKey } from './day.js';
import {
  applyPatch,
  blockedTaskIds,
  columnLabel,
  isArchived,
  isArchivedReviewTask,
  emptyLayout,
  entrySchema,
  inWheel,
  iso,
  isWork,
  patchSchema,
  projectOf,
  projectTitle,
  reviews,
  roundDayOf,
  reviewArchived,
  schedule,
  scheduleSchema,
  type Book,
  type Layout,
  type Entry,
  type Patch,
} from './planning.js';

type Tx = Prisma.TransactionClient;
export async function readLayout(tx: Tx, userId: string) {
  const row = await tx.planner.findUnique({ where: { userId } });
  return {
    revision: row?.revision ?? 0,
    layout: row ? { ...emptyLayout(), ...(row.layout as Layout) } : emptyLayout(),
  };
}
export async function entriesFor(tx: Tx, userId: string, date?: Prisma.StringFilter | string) {
  return (await tx.planEntry.findMany({ where: { userId, date }, select: { content: true } })).map(
    (e) => e.content as Entry,
  );
}
export function groupOf(
  item: { taskId: string | null; projectKey: string | null; title: string; color: string },
  layout: Layout,
) {
  const project = item.taskId
    ? layout.links.find((l) => l.taskId === item.taskId)?.project
    : item.projectKey;
  const p = layout.projects.find((p) => p.id === project);
  const c = layout.columns.find((c) => 'default-' + c.id === project);
  return {
    groupId: project ?? item.taskId!,
    groupTitle: p ? projectTitle(layout, p) : c ? columnLabel(c) : item.title,
    color: p?.color ?? item.color,
  };
}

// Only today's work is materialized. No future Day records or empty timing segments.
export async function syncDay(
  tx: Tx,
  userId: string,
  day: { id: string; date: string },
  layout: Layout,
  now: Date,
) {
  const blocked = blockedTaskIds(layout);
  const entries = await entriesFor(tx, userId, day.date);
  const pending = entries.filter((e) => e.status === 'todo' && inWheel(layout, e));
  const existing = await tx.dailyItem.findMany({
    where: { dayId: day.id, OR: [{ planId: { not: null } }, { taskId: { in: blocked } }] },
  });
  const byId = new Map(existing.map((i) => [i.planId, i]));
  const enabled = new Set(pending.map((e) => e.id));
  const gone = existing.filter(
    (i) => i.selected && i.status !== 'COMPLETED' && (!i.planId || !enabled.has(i.planId)),
  );
  // Losing wheel eligibility releases the timer without completing the work
  // or dropping any time already recorded.
  const running = gone.filter((i) => i.status === 'RUNNING');
  if (running.length)
    await tx.segment.updateMany({
      where: { itemId: { in: running.map((i) => i.id) }, endedAt: null },
      data: { endedAt: now },
    });
  if (gone.length)
    await tx.dailyItem.updateMany({
      where: { id: { in: gone.map((i) => i.id) } },
      data: { selected: false, status: 'PENDING' },
    });
  const additions: Prisma.DailyItemCreateManyInput[] = [];
  for (const e of pending) {
    const p = projectOf(layout, e),
      old = byId.get(e.id);
    const data = {
      projectKey: p.id,
      review: !!e.source,
      title: e.title,
      color: p.color,
      note: e.note ?? '',
      selected: true,
    };
    if (!old) {
      additions.push({ ...data, dayId: day.id, planId: e.id });
    } else if (
      old.status === 'PENDING' &&
      Object.entries(data).some(([key, value]) => old[key as keyof typeof old] !== value)
    ) {
      await tx.dailyItem.update({ where: { id: old.id }, data });
    }
  }
  if (additions.length) await tx.dailyItem.createMany({ data: additions });
  return {
    blocked,
    timerStopped: gone.some((i) => i.status === 'RUNNING' || i.status === 'PAUSED'),
  };
}
async function store(tx: Tx, userId: string, patch: Patch, layout: Layout) {
  const ids = [...patch.remove, ...patch.put.map((e) => e.id)];
  if (ids.length) await tx.planEntry.deleteMany({ where: { userId, id: { in: ids } } });
  if (patch.put.length)
    await tx.planEntry.createMany({
      data: patch.put.map((e) => ({
        userId,
        id: e.id,
        sourceId: e.source,
        date: e.date,
        content: e,
      })),
    });
  const result = await tx.planner.upsert({
    where: { userId },
    create: { userId, layout, revision: 1 },
    update: { layout: patch.layout, revision: { increment: 1 } },
  });
  return result.revision;
}
// Keep completed or manually rescheduled rounds when a parent is marked again.
function missingRounds(layout: Layout, parent: Entry, children: Entry[]) {
  const seen = new Set(children.filter((e) => !e.retired).map((e) => roundDayOf(parent, e)));
  return reviews(layout, parent)
    .filter((r) => !seen.has(r.roundDay))
    .map((r) => entrySchema.parse(r));
}
export async function finishPlan(tx: Tx, userId: string, id: string, date: string) {
  const row = await tx.planEntry.findUnique({ where: { userId_id: { userId, id } } });
  if (!row) throw new AppError(409, '计划已发生变化');
  const { layout } = await readLayout(tx, userId);
  const e: Entry = { ...(row.content as Entry), status: 'done', white: undefined, finished: date };
  const children = e.rounds
    ? (await tx.planEntry.findMany({ where: { userId, sourceId: id } })).map(
        (row) => row.content as Entry,
      )
    : [];
  await store(tx, userId, { put: [e, ...missingRounds(layout, e, children)], remove: [] }, layout);
}
function checkBook({ entries, layout: l }: Book) {
  if (new Set(l.stickies.map((s) => s.id)).size !== l.stickies.length)
    throw new AppError(400, '便签编号重复');
  const columns = new Map(l.columns.map((c) => [c.id, c]));
  const projects = new Set(l.projects.map((p) => p.id));
  const ids = new Set(entries.map((e) => e.id));
  const tables = new Map(l.tables.map((t) => [t.id, t]));
  const valid = (id: string) =>
    projects.has(id) || (id.startsWith('default-') && columns.has(id.slice(8)));
  if (
    columns.size !== l.columns.length ||
    projects.size !== l.projects.length ||
    ids.size !== entries.length ||
    l.projects.some((p) => p.id.startsWith('default-')) ||
    tables.size !== l.tables.length ||
    l.tables.some((t) => !valid(t.project) || columns.has(t.id)) ||
    l.columns.some((c) => c.archivedOn && c.type !== 'task') ||
    !l.columns.some((c) => !c.archivedOn && !c.hidden && c.type === 'task') ||
    l.links.some((link) => !projects.has(link.project)) ||
    l.deadlines.some((d) => d.projects.some((id) => !valid(id)))
  )
    throw new AppError(400, '请保留至少一个可见任务列，并检查复习表和关联项目');
  if (l.columns.filter((c) => !c.archivedOn).length > 250)
    throw new AppError(400, '在用列最多 250 列，请先归档已完成的事项');
  const ranges = validateBlocks(l);
  const blocks = new Map(l.blocks.map((b) => [b.id, b]));
  for (const e of entries) {
    const owner = e.block ? blocks.get(e.block) : undefined;
    if (
      (e.block &&
        (!owner ||
          owner.project !== e.project ||
          !owner.columns.includes(e.column) ||
          e.date < owner.start ||
          e.date > owner.end)) ||
      (!owner?.archivedOn && blockAt(ranges, e.column, e.date)?.id !== e.block)
    )
      throw new AppError(409, '任务与项目框范围不一致，请检查选区');
    const c = columns.get(e.column);
    const t = tables.get(e.table ?? '');
    if (
      (e.table && (!t || e.project !== t.project)) ||
      (!c && t?.id !== e.column && !(e.source && !e.table && e.column === 'col-5')) ||
      (t && (e.source || t.kind === 'standalone' ? e.column !== t.id : c?.type !== 'task')) ||
      (!e.date && (t?.kind !== 'standalone' || e.source || e.status !== 'todo')) ||
      (e.source && e.rounds) ||
      (e.retired && (!e.source || e.status === 'todo')) ||
      (e.project && !valid(e.project)) ||
      (e.source && (!ids.has(e.source) || e.source === e.id)) ||
      (e.end && e.end < e.date)
    )
      throw new AppError(409, '请检查日期、项目或关联复习，删除原任务前需一起处理关联复习');
  }
}
export function plannerRoutes(app: FastifyInstance, domain: Domain) {
  app.get('/api/planner/layout', async (req) => readLayout(domain.db, req.currentUser!.id));
  app.get('/api/planner', async (req) => {
    const { from, to } = z.object({ from: iso.optional(), to: iso.optional() }).parse(req.query);
    const uid = req.currentUser!.id;
    return domain.locked(uid, async (tx) => ({
      ...(await readLayout(tx, uid)),
      entries: await entriesFor(tx, uid, { gte: from, lte: to }),
    }));
  });
  app.post('/api/planner/preview', { bodyLimit: 2_000_000 }, async (req) => {
    const data = scheduleSchema.parse(req.body),
      userId = req.currentUser!.id;
    return domain.locked(userId, async (tx, now) => {
      const active = await tx.dailyItem.findFirst({
        where: { day: { userId, date: dayKey(now) }, status: { in: ['RUNNING', 'PAUSED'] } },
      });
      try {
        return schedule(await entriesFor(tx, userId), data, active?.planId ?? undefined);
      } catch (err) {
        throw new AppError(400, (err as Error).message);
      }
    });
  });
  app.patch('/api/planner', { bodyLimit: 12_000_000 }, async (req) => {
    const { revision, patch } = z
      .object({ revision: z.number().int(), patch: patchSchema })
      .parse(req.body);
    const userId = req.currentUser!.id;
    return domain.locked(userId, async (tx, now, user) => {
      const state = await readLayout(tx, userId);
      if (state.revision !== revision)
        throw new AppError(409, '其他设备已修改年表，请刷新后重新操作');
      // Ordinary cell edits only need the affected rows and any referenced sources.
      // The source index also locates retained rounds on undo or deletion.
      const fullCheck = !!patch.layout;
      const parents = patch.put.filter((e) => e.rounds).map((e) => e.id);
      const related = [
        ...new Set([
          ...patch.remove,
          ...patch.put.flatMap((e) => (e.source ? [e.id, e.source] : [e.id])),
        ]),
      ];
      const priorEntries = fullCheck
        ? await entriesFor(tx, userId)
        : (
            await tx.planEntry.findMany({
              where: {
                userId,
                OR: [{ id: { in: related } }, { sourceId: { in: [...parents, ...patch.remove] } }],
              },
              select: { content: true },
            })
          ).map((r) => r.content as Entry);
      const before: Book = { ...state, entries: priorEntries };
      const original = new Map(before.entries.map((e) => [e.id, e]));
      const l = patch.layout ?? state.layout;
      if (patch.layout) {
        syncProjectPaths(state.layout, l);
        const links = l.links.map((link) => link.taskId);
        if (
          links.length &&
          (await tx.task.count({ where: { userId, id: { in: links } } })) !== links.length
        )
          throw new AppError(400, '请检查关联的原任务');
      }
      const date = dayKey(now);
      const day = await domain.ensureDay(tx, user, now);
      const changed = [...patch.remove, ...patch.put.map((e) => e.id)];
      if (new Set(changed).size !== changed.length) throw new AppError(400, '操作包含重复任务');
      const active = await tx.dailyItem.findFirst({
        where: {
          day: { userId, date },
          status: { in: ['RUNNING', 'PAUSED'] },
        },
      });
      if (active?.planId && patch.layout) {
        const running = original.get(active.planId);
        // Ending a review releases its timer through syncDay, preserving elapsed time.
        if (running && isArchived(l, running) && !isArchivedReviewTask(l, running))
          throw new AppError(409, '这列还有计时中的任务，请先完成或返回转盘');
      }
      // Removing a review table (or undoing that removal) may only
      // change the review link on an archived original, never its content.
      for (const id of patch.remove) {
        const prior = original.get(id);
        if (prior && isArchived(l, prior)) throw new AppError(409, '请先恢复归档，再删除任务');
      }
      const withoutReview = ({ table, rounds, ...task }: Entry) => task;
      const ranges = blocksByColumn(l);
      for (const e of patch.put) {
        const prior = original.get(e.id);
        if (isArchived(l, e) || (prior && isArchived(l, prior))) {
          if (!prior || !isDeepStrictEqual(withoutReview(prior), withoutReview(e)))
            throw new AppError(409, '请先恢复归档，再修改任务');
          continue;
        }
        // Filling from a linked cell must not extend an ended review.
        if (!prior && reviewArchived(l, e)) {
          delete e.table;
          delete e.rounds;
        }
        const frame = blockAt(ranges, e.column, e.date);
        if (!frame) continue;
        if ((e.block && e.block !== frame.id) || (e.table && e.project !== frame.project))
          throw new AppError(409, '目标已有其他项目或复习安排，请调整范围');
        Object.assign(e, assignBlock(e, frame, l, !original.has(e.id)));
      }
      // A paint operation changes the plan only. Timed records remain independent.
      const bySource = new Map<string, Entry[]>();
      for (const e of applyPatch(before, patch).entries) {
        if (!e.source) continue;
        if (!bySource.has(e.source)) bySource.set(e.source, []);
        bySource.get(e.source)!.push(e);
      }
      const edited = new Set(changed);
      const extras: Entry[] = [];
      for (const e of patch.put) {
        if (e.status !== 'todo') delete e.white;
        if (e.status !== 'done') {
          delete e.finished;
          continue;
        }
        const prior = original.get(e.id);
        e.finished = prior?.finished ?? date;
        if (!e.rounds || !isWork(l, e) || (prior?.status === 'done' && prior.rounds)) continue;
        if (extras.length + patch.put.length + e.rounds.length > 25000)
          throw new AppError(400, '本次复习过多，请分批操作');
        extras.push(...missingRounds(l, e, bySource.get(e.id) ?? []));
      }
      for (const e of patch.put) {
        const prior = original.get(e.id);
        if (!prior || e.title === prior.title) continue;
        for (const child of bySource.get(e.id) ?? []) {
          if (
            !child.retired &&
            !edited.has(child.id) &&
            !isArchived(l, child) &&
            child.title.endsWith(prior.title)
          )
            extras.push(
              entrySchema.parse({
                ...child,
                title: child.title.slice(0, -prior.title.length) + e.title,
              }),
            );
        }
      }
      patch.put.push(...extras);
      if (
        active?.planId &&
        (edited.has(active.planId) || extras.some((e) => e.id === active.planId))
      )
        throw new AppError(409, '请先完成当前计时或返回转盘');
      checkBook(applyPatch(before, patch));
      const next = await store(tx, userId, patch, l);
      const timerStopped =
        active && patch.layout ? (await syncDay(tx, userId, day, l, now)).timerStopped : false;
      return { revision: next, patch, timerStopped };
    });
  });
}
