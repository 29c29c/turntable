import { readLayout, entriesFor, groupOf, finishPlan, syncDay } from './planner.js';
import {
  byOrder,
  blockedTaskIds,
  isDraft,
  projectTitle,
  projectOf,
  isWork,
  isArchived,
  isArchivedReviewTask,
  type Entry,
  type Layout,
} from './planning.js';
import { randomInt } from 'node:crypto';
import { type PrismaClient, Prisma, type User } from '@prisma/client';
import { dayKey, nextDayStart, previousDay } from './day.js';
export { DAY_MS, dayKey, dayStart, nextDayStart, previousDay } from './day.js';

import { AppError } from './errors.js';
export { AppError } from './errors.js';
export const publicUser = (u: User) => ({
  id: u.id,
  username: u.username,
  role: u.role,
  mustChangePassword: u.mustChangePassword,
  timerCapMinutes: u.timerCapMinutes,
  goalTasks: u.goalTasks,
  goalMinutes: u.goalMinutes,
  pendingGoalTasks: u.pendingGoalTasks,
  pendingGoalMinutes: u.pendingGoalMinutes,
  goalEffectiveDay: u.goalEffectiveDay,
});

type Tx = Prisma.TransactionClient;
const itemInclude = { segments: { orderBy: { startedAt: 'asc' as const } } };
export type FullItem = Prisma.DailyItemGetPayload<{ include: typeof itemInclude }>;
export function elapsedSeconds(item: FullItem, now: Date): number {
  return Math.floor(
    item.segments.reduce(
      (sum, s) =>
        sum +
        Math.max(
          0,
          Math.min((s.endedAt ?? now).getTime(), s.deadline.getTime()) - s.startedAt.getTime(),
        ),
      0,
    ) / 1000,
  );
}
export function serializeItem(item: FullItem, now: Date) {
  return {
    ...item,
    elapsedSeconds: elapsedSeconds(item, now),
    runningDeadline: item.segments.find((s) => !s.endedAt)?.deadline.toISOString() ?? null,
  };
}

function progressRow(layout: Layout, e: Entry) {
  const project = projectOf(layout, e);
  return {
    id: e.id,
    title: e.title,
    date: e.date,
    original: e.original,
    finished: e.finished,
    status: e.status,
    review: !!e.source,
    units: e.units,
    delays: e.delays ?? 0,
    project: project.title,
    projectKey: project.id,
  };
}
type Progress = ReturnType<typeof progressRow>;
const snapshot = (d: { plannerSnapshot: Prisma.JsonValue }) =>
  (d.plannerSnapshot as Progress[] | null) ?? [];
// Only run inside the per-user lock, on the first transition to a new task day.
// A server restart can span several days. Freeze them before accepting any edits.
async function settle(tx: Tx, userId: string, from: string, until: string) {
  const entries = await entriesFor(tx, userId, { gte: from, lt: until });
  if (!entries.length) return;
  const { layout } = await readLayout(tx, userId);
  const groups = new Map<string, Progress[]>();
  for (const e of entries.sort(byOrder)) {
    // Archiving a finished column before 04:00 must not discard today's marks.
    if (
      isDraft(layout, e) ||
      (!isWork(layout, e) && !(e.status !== 'todo' && (e.retired || isArchived(layout, e))))
    )
      continue;
    if (!groups.has(e.date)) groups.set(e.date, []);
    groups.get(e.date)!.push(progressRow(layout, e));
  }
  for (const [date, rows] of groups)
    await tx.day.updateMany({
      where: { userId, date, plannerSnapshot: { equals: Prisma.DbNull } },
      data: { plannerSnapshot: rows },
    });
}
export class Domain {
  constructor(
    public db: PrismaClient,
    public now: () => Date = () => new Date(),
  ) {}

  async locked<T>(userId: string, fn: (tx: Tx, now: Date, user: User) => Promise<T>): Promise<T> {
    return this.db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
        const user = await tx.user.findUnique({ where: { id: userId } });
        if (!user || user.disabled) throw new AppError(401, '账号已停用或登录已失效');
        const now = this.now();
        await this.normalize(tx, userId, now);
        return fn(tx, now, user);
      },
      { maxWait: 10_000, timeout: 15_000 },
    );
  }

  async normalize(tx: Tx, userId: string, now: Date) {
    const today = dayKey(now);
    const open = await tx.segment.findMany({
      where: { endedAt: null, item: { day: { userId } } },
      include: { item: { include: { day: true } } },
    });
    for (const segment of open) {
      const cutoff = Math.min(
        segment.deadline.getTime(),
        nextDayStart(segment.item.day.date).getTime(),
      );
      if (now.getTime() >= cutoff) {
        await tx.segment.update({ where: { id: segment.id }, data: { endedAt: new Date(cutoff) } });
        await tx.dailyItem.update({
          where: { id: segment.itemId },
          data: {
            status: segment.item.day.date < today ? 'EXPIRED' : 'PAUSED',
          },
        });
      }
    }
    await tx.dailyItem.updateMany({
      where: { day: { userId, date: { lt: today } }, status: { in: ['RUNNING', 'PAUSED'] } },
      data: { status: 'EXPIRED' },
    });
  }

  async ensureDay(tx: Tx, user: User, now: Date) {
    const date = dayKey(now);
    const latest = await tx.day.findFirst({
      where: { userId: user.id },
      orderBy: { date: 'desc' },
    });
    if (latest?.date === date) return latest;
    let missingDate = latest
      ? dayKey(nextDayStart(latest.date))
      : dayKey(user.createdAt) < date
        ? dayKey(user.createdAt)
        : date;
    const missing: {
      userId: string;
      date: string;
      goalTasks: number | null;
      goalMinutes: number | null;
    }[] = [];
    while (missingDate <= date) {
      const pendingApplies = user.goalEffectiveDay !== null && missingDate >= user.goalEffectiveDay;
      missing.push({
        userId: user.id,
        date: missingDate,
        goalTasks: pendingApplies ? user.pendingGoalTasks : user.goalTasks,
        goalMinutes: pendingApplies ? user.pendingGoalMinutes : user.goalMinutes,
      });
      missingDate = dayKey(nextDayStart(missingDate));
    }
    if (missing.length) await tx.day.createMany({ data: missing, skipDuplicates: true });
    if (latest && latest.date < date) await settle(tx, user.id, latest.date, date);
    if (user.goalEffectiveDay && user.goalEffectiveDay <= date) {
      user = await tx.user.update({
        where: { id: user.id },
        data: {
          goalTasks: user.pendingGoalTasks,
          goalMinutes: user.pendingGoalMinutes,
          goalEffectiveDay: null,
          pendingGoalTasks: null,
          pendingGoalMinutes: null,
        },
      });
    }
    return tx.day.upsert({
      where: { userId_date: { userId: user.id, date } },
      update: {},
      create: { userId: user.id, date, goalTasks: user.goalTasks, goalMinutes: user.goalMinutes },
    });
  }

  async today(userId: string) {
    return this.locked(userId, async (tx, now, user) => {
      const day = await this.ensureDay(tx, user, now);
      const { layout, revision } = await readLayout(tx, userId);
      const { blocked } = await syncDay(tx, userId, day, layout, now);
      const items = await tx.dailyItem.findMany({
        where: { dayId: day.id, selected: true },
        include: itemInclude,
        orderBy: { createdAt: 'asc' },
      });
      const yesterday = await tx.dailyItem.findMany({
        where: {
          day: { userId, date: previousDay(day.date) },
          selected: true,
          status: { not: 'COMPLETED' },
          task: { archived: false },
        },
        include: itemInclude,
        orderBy: { createdAt: 'asc' },
      });
      return {
        date: day.date,
        serverTime: now.toISOString(),
        goalTasks: day.goalTasks,
        goalMinutes: day.goalMinutes,
        plannerRevision: revision,
        items: items.map((i) => ({ ...serializeItem(i, now), ...groupOf(i, layout) })),
        blockedTaskIds: blocked,
        yesterday: yesterday
          .filter((i) => !blocked.includes(i.taskId!))
          .map((i) => serializeItem(i, now)),
      };
    });
  }

  async select(userId: string, taskId: string, selected: boolean) {
    return this.locked(userId, async (tx, now, user) => {
      const task = await tx.task.findFirst({ where: { id: taskId, userId, archived: false } });
      if (!task) throw new AppError(404, '任务不存在或已归档');
      if (selected && blockedTaskIds((await readLayout(tx, userId)).layout).includes(taskId))
        throw new AppError(409, '关联科目已关闭转盘');
      const day = await this.ensureDay(tx, user, now);
      const old = await tx.dailyItem.findUnique({
        where: { dayId_taskId: { dayId: day.id, taskId } },
      });
      if (old && ['RUNNING', 'PAUSED', 'COMPLETED'].includes(old.status))
        throw new AppError(409, '抽中的任务必须先完成，已完成的任务当天不能重复加入');
      return tx.dailyItem.upsert({
        where: { dayId_taskId: { dayId: day.id, taskId } },
        update: { selected },
        create: {
          dayId: day.id,
          taskId,
          title: task.title,
          note: task.note,
          color: task.color,
          selected,
        },
      });
    });
  }

  async selectMany(userId: string, date: string, changes: { taskId: string; selected: boolean }[]) {
    return this.locked(userId, async (tx, now, user) => {
      if (date !== dayKey(now)) throw new AppError(409, '已进入新的一天，请重新勾选今日任务');
      const day = await this.ensureDay(tx, user, now);
      const blocked = new Set(blockedTaskIds((await readLayout(tx, userId)).layout));
      if (changes.some((change) => change.selected && blocked.has(change.taskId)))
        throw new AppError(409, '关联科目已关闭转盘');
      const taskIds = changes.map((change) => change.taskId);
      const tasks = await tx.task.findMany({
        where: { id: { in: taskIds }, userId, archived: false },
      });
      if (tasks.length !== taskIds.length)
        throw new AppError(404, '任务不存在或已归档，请刷新后重新选择');
      const existing = await tx.dailyItem.findMany({
        where: { dayId: day.id, taskId: { in: taskIds } },
      });
      const byTask = new Map(existing.map((item) => [item.taskId, item]));
      for (const change of changes) {
        const item = byTask.get(change.taskId);
        if (item && item.status !== 'PENDING' && item.selected !== change.selected) {
          throw new AppError(409, '抽中的任务必须先完成，已完成的任务当天不能移出');
        }
      }
      const selected = new Set(
        changes.filter((change) => change.selected).map((change) => change.taskId),
      );
      const additions = tasks.filter((task) => selected.has(task.id) && !byTask.has(task.id));
      if (additions.length)
        await tx.dailyItem.createMany({
          data: additions.map((task) => ({
            dayId: day.id,
            taskId: task.id,
            title: task.title,
            note: task.note,
            color: task.color,
            selected: true,
          })),
        });
      const selects = existing
        .filter((item) => item.status === 'PENDING' && selected.has(item.taskId!))
        .map((item) => item.id);
      const deselects = existing
        .filter((item) => item.status === 'PENDING' && !selected.has(item.taskId!))
        .map((item) => item.id);
      if (selects.length)
        await tx.dailyItem.updateMany({ where: { id: { in: selects } }, data: { selected: true } });
      if (deselects.length)
        await tx.dailyItem.updateMany({
          where: { id: { in: deselects } },
          data: { selected: false },
        });
    });
  }

  async startSelected(
    userId: string,
    target:
      | { date: string; planId: string }
      | { date: string; taskId: string }
      | { continuePlanId: string },
  ) {
    return this.locked(userId, async (tx, now, user) => {
      const day = await this.ensureDay(tx, user, now);
      if ('date' in target && target.date !== day.date)
        throw new AppError(409, '已进入新的一天，请刷新今日清单');
      const { layout } = await readLayout(tx, userId);
      await syncDay(tx, userId, day, layout, now);
      const items = await tx.dailyItem.findMany({
        where: { dayId: day.id, selected: true },
        orderBy: { completedAt: { sort: 'desc', nulls: 'last' } },
      });
      const next = items.find((i) =>
        'taskId' in target
          ? i.taskId === target.taskId
          : i.planId === ('planId' in target ? target.planId : target.continuePlanId),
      );
      if (!next) throw new AppError(409, '此任务不在今日转盘中，无法计时');
      // A repeated click must not open a second segment.
      if ('date' in target && next.status === 'RUNNING') return;
      if (items.some((i) => i.status === 'RUNNING' || i.status === 'PAUSED'))
        throw new AppError(409, '请先完成当前任务或返回转盘');
      if (next.status !== 'PENDING') throw new AppError(409, '此任务已结束，不能重复计时');
      if ('continuePlanId' in target) {
        const last = items.find((i) => i.status === 'COMPLETED');
        if (!last || groupOf(last, layout).groupId !== groupOf(next, layout).groupId)
          throw new AppError(409, '只能继续刚完成项目的下一份任务');
      }
      await tx.dailyItem.update({ where: { id: next.id }, data: { status: 'RUNNING' } });
      await this.startSegment(tx, next.id, day.date, user.timerCapMinutes, now);
    });
  }
  async draw(userId: string, key: string) {
    return this.locked(userId, async (tx, now, user) => {
      const old = await tx.operation.findUnique({ where: { userId_key: { userId, key } } });
      if (old) {
        if (old.kind !== 'DRAW') throw new AppError(409, '请求标识已使用');
        const item = await tx.dailyItem.findUnique({
          where: { id: old.resultId },
          include: itemInclude,
        });
        if (!item) throw new AppError(409, '该抽取已失效');
        return serializeItem(item, now);
      }
      const day = await this.ensureDay(tx, user, now);
      if (
        await tx.dailyItem.findFirst({
          where: { dayId: day.id, status: { in: ['RUNNING', 'PAUSED'] } },
        })
      ) {
        throw new AppError(409, '先完成当前任务，再抽下一件事');
      }
      const { layout } = await readLayout(tx, userId);
      await syncDay(tx, userId, day, layout, now);
      const pool = await tx.dailyItem.findMany({
        where: { dayId: day.id, selected: true, status: 'PENDING' },
        orderBy: { id: 'asc' },
      });
      if (!pool.length) throw new AppError(409, '先勾选今天想做的任务');
      const order = new Map(
        (await entriesFor(tx, userId, day.date)).sort(byOrder).map((e, i) => [e.id, i]),
      );
      const groups = new Map<string, (typeof pool)[number]>();
      for (const candidate of pool.sort(
        (a, b) => (order.get(a.planId!) ?? Infinity) - (order.get(b.planId!) ?? Infinity),
      )) {
        const { groupId } = groupOf(candidate, layout);
        if (!groups.has(groupId)) groups.set(groupId, candidate);
      }
      const item = [...groups.values()][randomInt(groups.size)];
      await tx.dailyItem.update({ where: { id: item.id }, data: { status: 'RUNNING' } });
      await this.startSegment(tx, item.id, day.date, user.timerCapMinutes, now);
      await tx.operation.create({ data: { userId, key, kind: 'DRAW', resultId: item.id } });
      return serializeItem(
        await tx.dailyItem.findUniqueOrThrow({ where: { id: item.id }, include: itemInclude }),
        now,
      );
    });
  }

  async startSegment(tx: Tx, itemId: string, date: string, cap: number, now: Date) {
    await tx.segment.create({
      data: {
        itemId,
        startedAt: now,
        deadline: new Date(Math.min(now.getTime() + cap * 60_000, nextDayStart(date).getTime())),
      },
    });
  }

  async control(
    userId: string,
    itemId: string,
    action: 'pause' | 'resume' | 'complete' | 'return',
  ) {
    return this.locked(userId, async (tx, now, user) => {
      const item = await tx.dailyItem.findFirst({
        where: { id: itemId, day: { userId } },
        include: { day: true, ...itemInclude },
      });
      if (!item) throw new AppError(404, '任务不存在');
      if (item.status === 'COMPLETED' && action === 'complete') return serializeItem(item, now);
      if (item.day.date !== dayKey(now))
        throw new AppError(409, '已进入新的一天，请重新勾选今日任务');
      if (!['RUNNING', 'PAUSED'].includes(item.status)) throw new AppError(409, '请先开始计时');
      if (action === 'resume' && item.status === 'PAUSED') {
        const { layout } = await readLayout(tx, userId);
        const { timerStopped } = await syncDay(tx, userId, item.day, layout, now);
        if (!item.selected || timerStopped)
          throw new AppError(409, '此任务已退出转盘，无法继续计时');
        await this.startSegment(tx, item.id, item.day.date, user.timerCapMinutes, now);
      }
      if (action !== 'resume') {
        await tx.segment.updateMany({ where: { itemId, endedAt: null }, data: { endedAt: now } });
      }
      await tx.dailyItem.update({
        where: { id: itemId },
        data:
          action === 'complete'
            ? { status: 'COMPLETED', completedAt: now }
            : {
                status: action === 'return' ? 'PENDING' : action === 'pause' ? 'PAUSED' : 'RUNNING',
              },
      });
      if (action === 'complete' && item.planId)
        await finishPlan(tx, userId, item.planId, item.day.date);
      return serializeItem(
        await tx.dailyItem.findUniqueOrThrow({ where: { id: itemId }, include: itemInclude }),
        now,
      );
    });
  }

  async settings(
    userId: string,
    data: { timerCapMinutes: number; goalTasks: number | null; goalMinutes: number | null },
  ) {
    return this.locked(userId, async (tx, now, user) => {
      await this.ensureDay(tx, user, now);
      return publicUser(
        await tx.user.update({
          where: { id: userId },
          data: {
            timerCapMinutes: data.timerCapMinutes,
            pendingGoalTasks: data.goalTasks,
            pendingGoalMinutes: data.goalMinutes,
            goalEffectiveDay: dayKey(nextDayStart(dayKey(now))),
          },
        }),
      );
    });
  }

  async stats(userId: string, year: number, month?: number, day?: number) {
    return this.locked(userId, async (tx, now, user) => {
      await this.ensureDay(tx, user, now);
      // Calculate from records rather than mutable cached totals, so retries never inflate statistics.
      const days = await tx.day.findMany({
        where: { userId },
        include: {
          items: {
            where: {
              OR: [
                { segments: { some: {} } },
                { status: 'COMPLETED', day: { date: { lt: dayKey(now) } } },
              ],
            },
            include: itemInclude,
          },
        },
        orderBy: { date: 'asc' },
      });
      const rows = days.map((day) => {
        const timed = day.items.filter((i) => i.status === 'COMPLETED');
        const done = new Set(timed.map((i) => i.planId));
        const completed =
          timed.length + snapshot(day).filter((r) => r.status === 'done' && !done.has(r.id)).length;
        const seconds = day.items.reduce((s, i) => s + elapsedSeconds(i, now), 0);
        const hasGoal = day.goalTasks !== null || day.goalMinutes !== null;
        const achieved =
          hasGoal &&
          (day.goalTasks === null || completed >= day.goalTasks) &&
          (day.goalMinutes === null || seconds >= day.goalMinutes * 60);
        return {
          date: day.date,
          completed,
          seconds,
          goalTasks: day.goalTasks,
          goalMinutes: day.goalMinutes,
          hasGoal,
          achieved,
        };
      });
      const prefix =
        `${year}${month ? `-${String(month).padStart(2, '0')}` : ''}` +
        (day ? `-${String(day).padStart(2, '0')}` : '');
      const filtered = rows.filter((r) => r.date.startsWith(prefix));
      const map = new Map(rows.map((r) => [r.date, r]));
      const streak = (field: 'completed' | 'achieved') => {
        if (day && prefix > dayKey(now)) return 0;
        let date = day ? prefix : dayKey(now),
          count = 0;
        // Today is still in progress; completed historical days have no such grace period.
        if (!map.get(date)?.[field] && date === dayKey(now)) date = previousDay(date);
        while (map.get(date)?.[field]) {
          count++;
          date = previousDay(date);
        }
        return count;
      };
      const { layout } = await readLayout(tx, userId);
      const progress: (Progress & { archived?: boolean })[] = [];
      const projectNames = new Map(layout.projects.map((p) => [p.id, projectTitle(layout, p)]));
      let studySeconds = 0,
        reviewSeconds = 0;
      const distribution = new Map<
        string,
        {
          taskId: string;
          title: string;
          color: string;
          seconds: number;
          completed: number;
          reviewSeconds: number;
        }
      >();
      const history = [];
      for (const day of days.filter((d) => d.date.startsWith(prefix))) {
        const rowsById = new Map(snapshot(day).map((r) => [r.id, r]));
        for (const item of day.items) {
          if (item.planId) {
            const group = groupOf(item, layout);
            const row = rowsById.get(item.planId) ?? {
              id: item.planId,
              title: item.title,
              projectKey: group.groupId,
              project: group.groupTitle,
              review: item.review,
              date: day.date,
              original: day.date,
              status: 'todo' as const,
              delays: 0,
              finished: undefined,
              units: undefined,
            };
            if (item.status === 'COMPLETED') {
              row.status = 'done';
              row.finished = day.date;
            }
            rowsById.set(row.id, row);
          }

          const seconds = elapsedSeconds(item, now);
          if (seconds || item.status === 'COMPLETED') {
            const { groupId, groupTitle, color } = groupOf(item, layout);
            if (item.review) reviewSeconds += seconds;
            else studySeconds += seconds;
            const aggregate = distribution.get(groupId) ?? {
              taskId: groupId,
              title: groupTitle,
              color,
              seconds: 0,
              reviewSeconds: 0,
              completed: 0,
            };
            aggregate.seconds += seconds;
            if (item.review) aggregate.reviewSeconds += seconds;
            aggregate.completed += Number(item.status === 'COMPLETED');
            distribution.set(groupId, aggregate);
          }
          // Sum actual focus time across segments; pauses never count toward the threshold.
          if (seconds > 60)
            history.push({
              id: item.id,
              date: day.date,
              title: item.title,
              color: item.color,
              status: item.status,
              seconds,
              completedAt: item.completedAt,
            });
        }
        // Status and time stay frozen at settlement. Resolve the display name
        // from the same current directory used for the timer distribution.
        for (const row of rowsById.values()) {
          progress.push({ ...row, project: projectNames.get(row.projectKey) ?? row.project });
        }
      }
      // Keep settled status and time intact, but retire outstanding reminders
      // even for snapshots and timed rows created before archiving.
      const archivedProjects = new Set(
        layout.tables.filter((t) => t.archivedOn).map((t) => t.project),
      );
      const pending = progress.filter(
        (r) => r.status === 'todo' && archivedProjects.has(r.projectKey),
      );
      if (pending.length) {
        const records = await tx.planEntry.findMany({
          where: { userId, id: { in: pending.map((r) => r.id) } },
          select: { id: true, content: true },
        });
        const archived = new Set(
          records.filter((r) => isArchivedReviewTask(layout, r.content as Entry)).map((r) => r.id),
        );
        for (const row of pending) if (archived.has(row.id)) row.archived = true;
      }
      const goalDays = filtered.filter((r) => r.hasGoal && r.date <= dayKey(now));
      return {
        year,
        month: month ?? null,
        day: day ?? null,
        serverTime: now.toISOString(),
        days: filtered,
        totals: {
          completed: filtered.reduce((s, r) => s + r.completed, 0),
          seconds: filtered.reduce((s, r) => s + r.seconds, 0),
          activeDays: filtered.filter((r) => r.completed > 0).length,
          goalDays: goalDays.length,
          achievedDays: goalDays.filter((r) => r.achieved).length,
          activeStreak: streak('completed'),
          goalStreak: streak('achieved'),
        },
        planning: {
          progress,
          studySeconds,
          reviewSeconds,
          deadlines: layout.deadlines.filter((d) => d.date.startsWith(prefix)),
        },
        distribution: [...distribution.values()].sort((a, b) => b.seconds - a.seconds),
        history: history.sort((a, b) => b.date.localeCompare(a.date)),
      };
    });
  }
}
