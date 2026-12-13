import { test, expect } from '@playwright/test';
import { makeTestDb, seedUser, fixturePassword } from '../helpers';
import { addDays } from '../../server/planning';
import * as xlsx from 'xlsx';
import { readFileSync } from 'node:fs';

test('empty planner → edit once → fill → reschedule → undo → review → timer → export', async ({
  page,
}, info) => {
  const db = makeTestDb();
  const mobile = info.project.name === 'mobile';
  const user = await seedUser(db, 'plan_' + Date.now());
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  try {
    if (!mobile) await page.setViewportSize({ width: 1586, height: 992 });
    await page.goto('/');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await button('进入个人年表').click();
    if (mobile) {
      await expect(page.getByText('今天还没有安排。')).toBeVisible();
      await button('打开年表').click();
    }
    const grid = page.getByRole('grid');
    await expect(grid).toBeVisible();
    await expect(grid.locator('.cell-copy')).toHaveCount(0);
    const date = (await grid.locator('.now .sheet-cell').first().getAttribute('data-date'))!;
    const cell = (n: number, col = 0) =>
      grid.locator('[data-date="' + addDays(date, n) + '"][data-col="' + col + '"]');
    await cell(0).dblclick();
    const editor = page.getByLabel('编辑单元格');
    await editor.fill('阅读04');
    await editor.press('Enter');
    await expect(cell(0)).toHaveText('阅读04');
    await expect(page.getByText('已保存', { exact: true })).toBeVisible();
    await expect(cell(0).locator('.cell-count')).toHaveCount(0);
    await cell(1).dblclick();
    await editor.fill('取消练习');
    await editor.press('Escape');
    await expect(cell(1)).toHaveText('');
    await cell(0).click();
    await button('批量填充').click();
    await page.getByLabel('截止日期').fill(addDays(date, 5));
    await button('填充到年表').click();
    await expect(cell(5)).toHaveText('阅读09');
    await cell(0).click();
    await cell(5).click({ modifiers: ['Shift'] });
    await button('调整排期').click();
    await page.getByLabel('固定 DDL 均摊').check();
    await expect(page.getByText(/6 项任务，5 天完成/)).toBeVisible();
    await page.screenshot({ path: '/tmp/turntable-' + info.project.name + '-planner.png' });
    await button('应用调整').click();
    await expect(cell(1)).toContainText('+1');
    await button('撤销').click();
    await expect(cell(0)).toContainText('阅读04');
    await cell(0).click();
    await button('安排复习').click();
    await button('安排 3 轮复习').click();
    await expect(page.getByText('已保存', { exact: true })).toBeVisible();
    await button('开始计时').click();
    await expect(page.locator('.focus-panel')).toContainText('阅读04');
    await button('完成这件事').click();
    await expect(page.locator('.completed-list')).toContainText('阅读04');
    await button('个人年表').click();
    if (mobile) await button('年表').click();
    await expect(cell(0)).toHaveClass(/done/);
    await expect(cell(3, 5)).toContainText('复习 1');
    await button('更多操作').click();
    const file = page.waitForEvent('download');
    await button('导出 ' + date.slice(0, 4) + ' 年 Excel').click();
    const path = await (await file).path();
    const result = xlsx.read(readFileSync(path));
    expect(result.SheetNames).toEqual(['个人年表', '明细']);
    expect(xlsx.utils.sheet_to_csv(result.Sheets['明细'])).toContain('阅读04');
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});

test('drag handle, DDL row, stage column, project assignment and restoration', async ({
  page,
}, info) => {
  const mobile = info.project.name === 'mobile';
  const db = makeTestDb();
  const user = await seedUser(db, 'grid_' + Date.now());
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto('/');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await button('进入个人年表').click();
    if (mobile) await button('打开年表').click();
    const date = (await page.locator('.now .sheet-cell').first().getAttribute('data-date'))!;
    const cell = (n: number, col = 0) =>
      page.locator('[data-date="' + addDays(date, n) + '"][data-col="' + col + '"]');
    await cell(0).dblclick();
    const editor = page.getByLabel('编辑单元格');
    await editor.fill('训练01');
    await editor.press('Tab');
    await expect(cell(0)).toHaveText('训练01');
    await cell(0).click();
    if (mobile) {
      await button('批量填充').click();
      await page.getByLabel('截止日期').fill(addDays(date, 3));
      await button('填充到年表').click();
    } else {
      const box = await page.locator('.handle').boundingBox();
      const to = await cell(3).boundingBox();
      await page.mouse.move(box!.x + 3, box!.y + 3);
      await page.mouse.down();
      await page.mouse.move(to!.x + 15, to!.y + 24, { steps: 8 });
      await page.mouse.up();
    }
    await expect(cell(3)).toHaveText('训练04');
    await page.keyboard.press('Control+z');
    await expect(cell(3)).toHaveText('');
    await page.keyboard.press('Control+Shift+z');
    await expect(cell(3)).toHaveText('训练04');
    await button('更多操作').click();
    await button('项目管理').click();
    await page.getByLabel('名称', { exact: true }).fill('模拟训练');
    await button('保存项目').click();
    await expect(page.locator('.plan-panel')).toHaveCount(0);
    await cell(3).click();
    await button('插入').click();
    await page.getByRole('combobox', { name: '操作', exact: true }).selectOption('ddl');
    await page.getByLabel('名称', { exact: true }).fill('模拟训练截止');
    await page.getByLabel('模拟训练', { exact: true }).check();
    await page.locator('.plan-panel').getByRole('button', { name: '插入' }).click();
    await expect(page.locator('.ddl-row')).toContainText('模拟训练截止');
    await cell(0).click();
    await button('插入').click();
    await page.getByRole('combobox', { name: '操作', exact: true }).selectOption('stage');
    await page.getByLabel('名称', { exact: true }).fill('阶段');
    await page.locator('.plan-panel').getByRole('button', { name: '插入' }).click();
    await expect(cell(0)).toHaveClass(/stage/);
    await cell(0).dblclick();
    await page.getByLabel('名称', { exact: true }).fill('冲刺');
    await page.getByLabel('截止日期').fill(addDays(date, 3));
    await button('添加阶段').click();
    await expect(cell(0)).toHaveText('冲刺');
    await button('折叠或展开').click();
    await expect(cell(0, 1)).toHaveCount(0);
    await button('折叠或展开').click();
    await expect(cell(3, 1)).toHaveText('训练04');
    await button('转个开始').click();
    await expect(page.locator('.today-list')).toContainText('模拟训练');
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});
