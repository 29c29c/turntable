import { readLayout, entriesFor, groupOf, finishPlan, syncDay } from './planner.js';
import { byOrder, projectOf, isTask } from './planning.js';
import { randomInt } from 'node:crypto';
import type { PrismaClient, Prisma, User } from '@prisma/client';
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
      await syncDay(tx, userId, day, layout);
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
        yesterday: yesterday.map((i) => serializeItem(i, now)),
      };
    });
  }

  async select(userId: string, taskId: string, selected: boolean) {
    return this.locked(userId, async (tx, now, user) => {
      const task = await tx.task.findFirst({ where: { id: taskId, userId, archived: false } });
      if (!task) throw new AppError(404, '任务不存在或已归档');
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

  async startEntry(userId: string, id: string) {
    return this.locked(userId, async (tx, now, user) => {
      const day = await this.ensureDay(tx, user, now);
      const { layout } = await readLayout(tx, userId);
      const entry = (await entriesFor(tx, userId, day.date)).find((e) => e.id === id);
      if (
        !entry ||
        entry.status !== 'todo' ||
        !layout.columns.some((c) => c.id === entry.column && isTask(c))
      )
        throw new AppError(409, '只能开始今天的待办');
      const active = await tx.dailyItem.findFirst({
        where: { dayId: day.id, status: { in: ['RUNNING', 'PAUSED'] } },
      });
      if (active?.planId === id) return;
      if (active) throw new AppError(409, '请先结束当前计时或返回转盘');
      const project = projectOf(layout, entry);
      const data = {
        title: entry.title,
        note: entry.note ?? '',
        color: project.color,
        selected: true,
        status: 'RUNNING',
        review: !!entry.source,
        projectKey: project.id,
      };
      const item = await tx.dailyItem.upsert({
        where: { dayId_planId: { dayId: day.id, planId: id } },
        create: { ...data, dayId: day.id, planId: id },
        update: data,
      });
      await this.startSegment(tx, item.id, day.date, user.timerCapMinutes, now);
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
      await syncDay(tx, userId, day, layout);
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
      if (!['RUNNING', 'PAUSED'].includes(item.status)) throw new AppError(409, '请先抽取任务');
      if (action === 'resume' && item.status === 'PAUSED') {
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
        include: { items: { include: itemInclude } },
        orderBy: { date: 'asc' },
      });
      const rows = days.map((day) => {
        const completed = day.items.filter((i) => i.status === 'COMPLETED').length;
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
      const planned = (await entriesFor(tx, userId, { startsWith: prefix })).filter((e) =>
        layout.columns.some((c) => c.id === e.column && isTask(c)),
      );
      const progress = planned.sort(byOrder).map((e) => ({
        id: e.id,
        title: e.title,
        date: e.date,
        original: e.original,
        finished: e.finished,
        status: e.status,
        review: !!e.source,
        units: e.units,
        delays: e.delays ?? 0,
        project: projectOf(layout, e).title,
        projectKey: projectOf(layout, e).id,
      }));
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
        for (const item of day.items) {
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
