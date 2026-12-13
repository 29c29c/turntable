import { test, expect } from '@playwright/test';
import staticFiles from '@fastify/static';
import { resolve } from 'node:path';
import { buildApp } from '../../server/app.js';
import { emptyLayout, newEntry } from '../../server/planning';
import { fixturePassword, makeTestDb, seedUser } from '../helpers.js';

test.use({ timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' });

test('the wheel, header, default statistics and goals all switch at Beijing 04:00', async ({
  page,
}, testInfo) => {
  const db = makeTestDb();
  let now = new Date('2027-01-01T03:59:58+08:00');
  const username = `rollover_${testInfo.project.name}_${Date.now()}`;
  const user = await seedUser(db, username);
  const origin = 'http://127.0.0.1:3001';
  const { app } = await buildApp({ db, now: () => now, origin, rateLimits: false });
  await app.register(staticFiles, { root: resolve('dist/client') });
  await app.listen({ host: '127.0.0.1', port: 3001 });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await db.user.update({
      where: { id: user.id },
      data: {
        goalEffectiveDay: '2027-01-01',
        pendingGoalTasks: 2,
        pendingGoalMinutes: 10,
      },
    });
    const task = await db.task.create({ data: { userId: user.id, title: '凌晨仍在继续的事' } });
    const day = await db.day.create({ data: { userId: user.id, date: '2026-12-31' } });
    const item = await db.dailyItem.create({
      data: {
        dayId: day.id,
        taskId: task.id,
        title: task.title,
        note: '',
        color: task.color,
        status: 'RUNNING',
        segments: {
          create: {
            startedAt: new Date('2027-01-01T03:50:00+08:00'),
            deadline: new Date('2027-01-01T04:00:00+08:00'),
          },
        },
      },
    });
    await page.clock.install({ time: new Date('2027-01-01T03:50:00+08:00') });
    await page.goto(origin);
    await expect(page).toHaveTitle('个人年表 · 转个开始');
    await page.getByLabel('用户名', { exact: true }).fill(username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await page.getByRole('button', { name: '进入个人年表' }).click();
    await page.getByRole('button', { name: '转个开始', exact: true }).click();
    await expect(page.getByRole('button', { name: '完成这件事' })).toBeVisible();
    // The browser uses a different timezone; all business dates still come from the server.
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text());
    });
    await expect(page.locator('.workspace-header')).toContainText('12月31日');
    await expect(page.getByRole('button', { name: '随机抽取今日任务' })).toBeDisabled();
    await page.getByRole('button', { name: '小小进步', exact: true }).click();
    await expect(page.getByLabel('统计年份')).toHaveValue('2026');
    await expect(page.getByLabel('统计月份')).toHaveValue('12');
    await expect(page.locator('.history-section tbody tr')).toHaveCount(1);
    await expect(page.locator('.history-section')).toContainText('2026-12-31');
    await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === 'GET' && response.url().endsWith('/api/today'),
      ),
      page.clock.pauseAt(now),
    ]);
    await page.screenshot({
      path: `/tmp/turntable-${testInfo.project.name}-before-0400.png`,
      fullPage: true,
    });
    now = new Date('2027-01-01T03:59:59+08:00');
    await page.clock.runFor(1000);
    await expect(page.getByLabel('统计年份')).toHaveValue('2026');
    await expect(page.locator('.workspace-header')).toContainText('12月31日');
    now = new Date('2027-01-01T04:00:00+08:00');
    // The dedicated boundary timer refreshes before the next five-second polling tick.
    await page.clock.runFor(1100);
    await expect(page.locator('.workspace-header')).toContainText('1月1日');
    await expect(page.getByLabel('统计年份')).toHaveValue('2027');
    await expect(page.getByLabel('统计月份')).toHaveValue('1');
    await expect(page.locator('.history-section tbody tr')).toHaveCount(0);
    await expect(page.locator('.stats-band')).toContainText('0 分钟');
    await page.screenshot({
      path: `/tmp/turntable-${testInfo.project.name}-after-0400.png`,
      fullPage: true,
    });
    const previous = await db.dailyItem.findUniqueOrThrow({
      where: { id: item.id },
      include: { segments: true },
    });
    expect(previous.status).toBe('EXPIRED');
    expect(previous.segments[0].endedAt?.toISOString()).toBe('2026-12-31T20:00:00.000Z');
    await page.getByRole('button', { name: '转个开始', exact: true }).click();
    await expect(page.getByRole('button', { name: '完成这件事' })).toHaveCount(0);
    await expect(page.locator('.daily-goal')).toContainText('0/2 件');
    await page.locator('.yesterday summary').click();
    await page.locator('.yesterday').getByRole('button', { name: task.title }).click();
    await page
      .locator('.selection-footer')
      .getByRole('button', { name: '取消', exact: true })
      .click();
    await expect(page.getByRole('button', { name: '随机抽取今日任务' })).toBeEnabled();
    await page.getByRole('button', { name: '随机抽取今日任务' }).click();
    await expect(page.getByRole('button', { name: '完成这件事' })).toBeVisible();
    await expect(page.locator('.focus-panel')).toContainText(task.title);
    expect(await db.dailyItem.count({ where: { taskId: task.id } })).toBe(2);
    await page.getByRole('button', { name: '个人设置', exact: true }).click();
    await expect(
      page.getByText('每天按北京时间 04:00 换日，结束昨日计时并解除锁定。'),
    ).toBeVisible();
    await expect(page.locator('vite-error-overlay')).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).toBeTruthy();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    // The test owns this HTTP server. Close any speculative browser connections too.
    app.server.closeAllConnections();
    await app.close();
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});

test('open planner marks elapsed dates and months at Beijing 04:00 across years', async ({
  page,
}, info) => {
  const db = makeTestDb();
  let now = new Date('2027-01-01T03:59:58+08:00');
  const user = await seedUser(db, 'calendar_' + info.project.name + '_' + Date.now());
  const layout = emptyLayout();
  layout.projects.push({ id: 'p', title: '阅读', category: '学习', color: '#537fc3', wheel: true });
  layout.blocks.push({
    id: 'box',
    project: 'p',
    columns: ['col-0', 'col-1'],
    start: '2026-12-31',
    end: '2027-01-01',
  });
  await db.planner.create({ data: { userId: user.id, layout } });
  await db.planEntry.createMany({
    data: ['2026-12-31', '2027-01-01'].map((date, i) => {
      const content = { ...newEntry('新闻', date, 'col-' + i), block: 'box', project: 'p' };
      return { userId: user.id, id: content.id, date, content };
    }),
  });
  const origin = 'http://127.0.0.1:3001';
  const { app } = await buildApp({ db, now: () => now, origin, rateLimits: false });
  await app.register(staticFiles, { root: resolve('dist/client') });
  await app.listen({ host: '127.0.0.1', port: 3001 });
  try {
    await page.clock.install({ time: now });
    await page.goto(origin);
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await page.getByRole('button', { name: '进入个人年表' }).click();
    const row = (date: string) =>
      page.locator('.sheet-row').filter({ has: page.locator('[data-date="' + date + '"]') });
    const dec = row('2026-12-31'),
      jan = row('2027-01-01');
    const green = 'rgb(221, 243, 216)';
    await expect(dec.locator('.date-cell')).toHaveAttribute('aria-current', 'date');
    await expect(row('2026-12-30').locator('.date-cell')).toHaveCSS('background-color', green);
    await expect(dec.locator('.month-cell')).not.toHaveClass(/elapsed/);
    await expect(jan.locator('.elapsed')).toHaveCount(0);
    await page.getByRole('switch', { name: '隐藏今日空列' }).click();
    await expect(page.locator('.col-title')).toHaveText(['任务 1']);
    now = new Date('2027-01-01T04:00:00+08:00');
    await Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/api/today')),
      page.clock.runFor(2100),
    ]);
    await expect(jan.locator('.date-cell')).toHaveAttribute('aria-current', 'date');
    await expect(page.locator('.col-title')).toHaveText(['任务 2']);
    await expect(dec.locator('.date-cell')).toHaveCSS('background-color', green);
    await expect(dec.locator('.date-cell svg')).toHaveCount(1);
    await expect(dec.locator('.month-cell')).toHaveCSS('background-color', green);
    await expect(jan.locator('.elapsed')).toHaveCount(0);
    await expect(dec.locator('.sheet-cell.done')).toHaveCount(0);
    await expect(row('2027-01-02').locator('.elapsed')).toHaveCount(0);
    await page.screenshot({
      path: '/tmp/turntable-calendar-' + info.project.name + '.png',
      scale: 'css',
    });
  } finally {
    await page.close();
    // The test owns this HTTP server. Close any speculative browser connections too.
    app.server.closeAllConnections();
    await app.close();
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});
