import type { Prisma } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Domain } from './domain.js';
import { AppError } from './errors.js';
import { dayKey } from './day.js';
import {
  applyPatch,
  emptyLayout,
  entrySchema,
  inWheel,
  iso,
  isTask,
  patchSchema,
  projectOf,
  reviews,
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
    layout: (row?.layout as Layout | undefined) ?? emptyLayout(),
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
    groupTitle: p?.title ?? c?.title ?? item.title,
    color: p?.color ?? item.color,
  };
}

// Only today's work is materialized. No future Day records or empty timing segments.
export async function syncDay(
  tx: Tx,
  userId: string,
  day: { id: string; date: string },
  layout: Layout,
) {
  const entries = await entriesFor(tx, userId, day.date);
  const pending = entries.filter(
    (e) => e.status === 'todo' && layout.columns.some((c) => c.id === e.column && isTask(c)),
  );
  const existing = await tx.dailyItem.findMany({ where: { dayId: day.id, planId: { not: null } } });
  const byId = new Map(existing.map((i) => [i.planId, i]));
  const enabled = new Set(pending.map((e) => e.id));
  const gone = existing.filter(
    (i) => i.selected && i.status === 'PENDING' && !enabled.has(i.planId!),
  );
  if (gone.length)
    await tx.dailyItem.updateMany({
      where: { id: { in: gone.map((i) => i.id) } },
      data: { selected: false },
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
      selected: inWheel(layout, e),
    };
    if (!old) {
      if (data.selected) additions.push({ ...data, dayId: day.id, planId: e.id });
    } else if (
      old.status === 'PENDING' &&
      Object.entries(data).some(([key, value]) => old[key as keyof typeof old] !== value)
    ) {
      await tx.dailyItem.update({ where: { id: old.id }, data });
    }
  }
  if (additions.length) await tx.dailyItem.createMany({ data: additions });
}
async function store(tx: Tx, userId: string, patch: Patch, layout: Layout) {
  const ids = [...patch.remove, ...patch.put.map((e) => e.id)];
  if (ids.length) await tx.planEntry.deleteMany({ where: { userId, id: { in: ids } } });
  if (patch.put.length)
    await tx.planEntry.createMany({
      data: patch.put.map((e) => ({ userId, id: e.id, date: e.date, content: e })),
    });
  const result = await tx.planner.upsert({
    where: { userId },
    create: { userId, layout, revision: 1 },
    update: { layout, revision: { increment: 1 } },
  });
  return result.revision;
}
export async function finishPlan(tx: Tx, userId: string, id: string, date: string) {
  const row = await tx.planEntry.findUnique({ where: { userId_id: { userId, id } } });
  if (!row) throw new AppError(409, '计划已发生变化');
  const { layout } = await readLayout(tx, userId);
  const e: Entry = { ...(row.content as Entry), status: 'done', finished: date };
  await store(
    tx,
    userId,
    { put: [e, ...reviews(layout, e).map((r) => entrySchema.parse(r))], remove: [] },
    layout,
  );
}
function checkBook({ entries, layout: l }: Book) {
  const columns = new Map(l.columns.map((c) => [c.id, c]));
  const projects = new Set(l.projects.map((p) => p.id));
  const ids = new Set(entries.map((e) => e.id));
  const valid = (id: string) =>
    projects.has(id) || (id.startsWith('default-') && columns.has(id.slice(8)));
  if (
    columns.size !== l.columns.length ||
    projects.size !== l.projects.length ||
    ids.size !== entries.length ||
    l.projects.some((p) => p.id.startsWith('default-')) ||
    l.columns.filter((c) => c.type === 'review').length !== 1 ||
    !l.columns.some((c) => !c.hidden && c.type === 'task') ||
    l.columns.some((c) => c.project && !projects.has(c.project)) ||
    l.links.some((link) => !projects.has(link.project)) ||
    l.deadlines.some((d) => d.projects.some((id) => !valid(id)))
  )
    throw new AppError(400, '请保留复习列、至少一个可见任务列，并检查关联的项目');
  for (const e of entries) {
    const c = columns.get(e.column);
    if (
      !c ||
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
      // Structural changes and deletions must validate the surviving references as well.
      const fullCheck = !!patch.layout || patch.remove.length > 0;
      const related = [
        ...new Set(patch.put.flatMap((e) => (e.source ? [e.id, e.source] : [e.id]))),
      ];
      const priorEntries = fullCheck
        ? await entriesFor(tx, userId)
        : (
            await tx.planEntry.findMany({
              where: { userId, id: { in: related } },
              select: { content: true },
            })
          ).map((r) => r.content as Entry);
      const before: Book = { ...state, entries: priorEntries };
      const original = new Map(before.entries.map((e) => [e.id, e]));
      const l = patch.layout ?? state.layout;
      if (patch.layout) {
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
      const executions = await tx.dailyItem.findMany({
        where: { day: { userId }, planId: { in: changed } },
        include: { day: true },
      });
      if (executions.some((i) => i.status === 'RUNNING' || i.status === 'PAUSED'))
        throw new AppError(409, '请先完成当前计时或返回转盘');
      const restored = new Set(patch.put.filter((e) => e.source).map((e) => e.source));
      const extras: Entry[] = [],
        completed: Prisma.DailyItemCreateManyInput[] = [];
      const updated = new Map(patch.put.map((e) => [e.id, e]));
      const undone = executions.filter(
        (i) => i.status === 'COMPLETED' && updated.get(i.planId!)?.status !== 'done',
      );
      if (undone.some((i) => i.day.date !== date))
        throw new AppError(409, '以往完成的执行记录已保留，不能撤销或删除');
      if (undone.length)
        await tx.dailyItem.updateMany({
          where: { id: { in: undone.map((i) => i.id) } },
          data: { status: 'PENDING', completedAt: null, selected: false },
        });
      for (const e of patch.put) {
        const prior = original.get(e.id);
        if (e.status !== 'done') {
          delete e.finished;
          continue;
        }
        e.finished = prior?.finished ?? date;
        if (prior?.status === 'done' || !l.columns.some((c) => c.id === e.column && isTask(c)))
          continue;
        if (!restored.has(e.id)) {
          if (extras.length + patch.put.length + (e.rounds?.length ?? 0) > 25000)
            throw new AppError(400, '本次复习过多，请分批操作');
          extras.push(...reviews(l, e).map((r) => entrySchema.parse(r)));
        }
        const p = projectOf(l, e);
        const data = {
          title: e.title,
          note: e.note ?? '',
          color: p.color,
          projectKey: p.id,
          review: !!e.source,
          status: 'COMPLETED',
          selected: true,
          completedAt: now,
        };
        const existing = executions.find((i) => i.dayId === day.id && i.planId === e.id);
        if (existing) await tx.dailyItem.update({ where: { id: existing.id }, data });
        else completed.push({ ...data, dayId: day.id, planId: e.id });
      }

      patch.put.push(...extras);
      checkBook(applyPatch(before, patch));
      if (completed.length) await tx.dailyItem.createMany({ data: completed });
      const next = await store(tx, userId, patch, l);
      await syncDay(tx, userId, day, l);
      return { revision: next, patch };
    });
  });
}
