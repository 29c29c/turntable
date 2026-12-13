import { test, expect } from '@playwright/test';
import { dayKey, dayStart } from '../../server/domain.js';
import { fixturePassword, makeTestDb, seedUser } from '../helpers.js';

test('statistics filter every section by day, reset to totals and drill down from the year', async ({
  page,
}, testInfo) => {
  const db = makeTestDb();
  const today = dayKey(new Date());
  const previousMonth = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 2, 1));
  const year = previousMonth.getUTCFullYear();
  const month = previousMonth.getUTCMonth() + 1;
  const prefix = `${year}-${String(month).padStart(2, '0')}`;
  const scope = `${year} 年 ${month} 月`;
  const username = `stats_${testInfo.project.name}_${Date.now()}`;
  const user = await seedUser(db, username);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    const reading = await db.task.create({
      data: { userId: user.id, title: '读书', color: '#b9ccf6' },
    });
    const walking = await db.task.create({
      data: { userId: user.id, title: '散步', color: '#c4dbbf' },
    });
    const pending = await db.task.create({ data: { userId: user.id, title: '只是加入转盘' } });
    for (const day of [5, 6]) {
      const date = `${prefix}-${String(day).padStart(2, '0')}`;
      const startedAt = new Date(dayStart(date).getTime() + 9 * 3600000);
      const seconds = day === 5 ? 600 : 900;
      const endedAt = new Date(startedAt.getTime() + seconds * 1000);
      const task = day === 5 ? reading : walking;
      const record = await db.day.create({
        data: { userId: user.id, date, goalTasks: 1, goalMinutes: 10 },
      });
      await db.dailyItem.create({
        data: {
          dayId: record.id,
          taskId: task.id,
          title: task.title,
          note: '',
          color: task.color,
          status: day === 5 ? 'COMPLETED' : 'EXPIRED',
          completedAt: day === 5 ? endedAt : null,
          segments: { create: { startedAt, endedAt, deadline: endedAt } },
        },
      });
      if (day === 6)
        await db.dailyItem.create({
          data: {
            dayId: record.id,
            taskId: reading.id,
            title: '开始后立即暂停',
            note: '',
            color: reading.color,
            status: 'EXPIRED',
            segments: { create: { startedAt, endedAt: startedAt, deadline: endedAt } },
          },
        });
      await db.dailyItem.create({
        data: {
          dayId: record.id,
          taskId: pending.id,
          title: pending.title,
          note: '',
          color: pending.color,
        },
      });
    }
    await page.goto('/');
    await expect(page).toHaveTitle('个人年表 · 转个开始');
    await page.getByLabel('用户名', { exact: true }).fill(username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await page.getByRole('button', { name: '进入个人年表' }).click();
    await page.getByRole('button', { name: '转个开始', exact: true }).click();
    await expect(page.getByRole('heading', { name: '今天，从哪件事开始？' })).toBeVisible();
    // Logged-out session probes return 401 by design; check console health in the authenticated flow.
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text());
    });
    await page.getByRole('button', { name: '小小进步', exact: true }).click();
    await expect(page.getByRole('heading', { name: '小小进步，也算数.' })).toBeVisible();
    await page.getByLabel('统计年份').selectOption(String(year));
    await page.getByLabel('统计月份').selectOption(String(month));
    const history = page.locator('.history-section');
    const totals = page.locator('.stats-band');
    const goals = page.locator('.goal-summary');
    const distribution = page.locator('.distribution-row');
    const chart = page.getByRole('group', { name: '每日完成任务趋势' });
    const fifth = chart.getByRole('button', { name: `${year}年${month}月5日`, exact: false });
    const sixth = chart.getByRole('button', { name: `${year}年${month}月6日`, exact: false });
    const seventh = chart.getByRole('button', { name: `${year}年${month}月7日`, exact: false });
    await expect(history.locator('tbody tr')).toHaveCount(2);
    await expect(history).not.toContainText('只是加入转盘');
    await expect(totals).toContainText('25 分钟');
    await expect(distribution).toHaveCount(2);
    await fifth.click();
    await expect(fifth).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.stats-scope')).toContainText(`${scope} 5 日`);
    await expect(history.locator('tbody tr')).toHaveCount(1);
    await expect(history).toContainText(`${prefix}-05`);
    await expect(totals).toContainText('10 分钟');
    await expect(distribution).toHaveCount(1);
    await expect(distribution).toContainText('读书');
    await expect(goals).toContainText('当天达标 1 / 1 天');
    // The monthly chart keeps its original values while the details are filtered.
    await expect(sixth).toHaveAccessibleName(`${year}年${month}月6日，完成 0 件，15 分钟`);
    await page.screenshot({
      path: `/tmp/turntable-${testInfo.project.name}-stats-day.png`,
      fullPage: true,
    });
    if (testInfo.project.name === 'mobile') {
      await page
        .locator('.stats-scope')
        .evaluate((element) => element.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: '/tmp/turntable-mobile-stats-details.png' });
    }
    await sixth.click();
    await expect(history.locator('tbody tr')).toHaveCount(1);
    await expect(history.locator('tbody')).not.toContainText(`${prefix}-05`);
    await expect(history).not.toContainText('开始后立即暂停');
    await expect(totals).toContainText('15 分钟');
    await expect(totals.locator('strong').first()).toHaveText('0 件');
    await expect(distribution).toHaveCount(1);
    await expect(distribution).toContainText('散步');
    await expect(goals).toContainText('当天达标 0 / 1 天');
    await seventh.focus();
    await seventh.press('Enter');
    await expect(history.locator('tbody tr')).toHaveCount(0);
    await expect(history).toContainText('这一天还没有投入超过 1 分钟的记录。');
    await expect(totals).toContainText('0 分钟');
    await expect(distribution).toHaveCount(0);
    await expect(goals).toContainText('当天没有设置目标。');
    await seventh.press('Space');
    await expect(history.locator('tbody tr')).toHaveCount(2);
    await expect(page.locator('.stats-scope')).toContainText('本期汇总');
    await fifth.click();
    await expect(history.locator('tbody tr')).toHaveCount(1);
    await page.getByRole('button', { name: '查看整月' }).click();
    await expect(history.locator('tbody tr')).toHaveCount(2);
    await expect(totals).toContainText('25 分钟');
    await fifth.click();
    await expect(history.locator('tbody tr')).toHaveCount(1);
    await page.getByLabel('统计月份').selectOption(String(month === 12 ? 11 : month + 1));
    await expect(page.getByRole('button', { name: '查看整月' })).toHaveCount(0);
    await expect(history.locator('tbody tr')).toHaveCount(0);
    await page.getByRole('button', { name: '年度', exact: true }).click();
    const annualChart = page.getByRole('group', { name: '每月完成任务趋势' });
    await expect(annualChart).toBeVisible();
    await expect(history.locator('tbody tr')).toHaveCount(2);
    await annualChart.getByRole('button', { name: `${year}年${month}月，`, exact: false }).click();
    await expect(page.getByLabel('统计月份')).toHaveValue(String(month));
    await expect(chart).toBeVisible();
    await expect(history.locator('tbody tr')).toHaveCount(2);
    await sixth.click();
    await expect(history.locator('tbody tr')).toHaveCount(1);
    await page.getByLabel('统计年份').selectOption(String(year - 1));
    await expect(history.locator('tbody tr')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '查看整月' })).toHaveCount(0);
    await expect(page.locator('.stats-scope')).toContainText('本期汇总');
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).toBeTruthy();
    expect(errors).toEqual([]);
    expect(page.url()).toBe('http://127.0.0.1:3000/');
    await expect(page.locator('vite-error-overlay')).toHaveCount(0);
  } finally {
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});
