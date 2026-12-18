import { test, expect } from '@playwright/test';
import { makeTestDb, seedUser, fixturePassword } from '../helpers';
import { addDays, emptyLayout, newEntry, reviews } from '../../server/planning';
import { dayKey } from '../../server/day';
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
    await button('转个开始').click();
    await button('随机抽取今日任务').click();
    await expect(page.locator('.focus-panel')).toContainText('阅读04');
    await button('完成这件事').click();
    await expect(page.locator('.completed-list')).toContainText('阅读04');
    await button('个人年表').click();

    await expect(cell(0)).toHaveClass(/done/);
    await expect(cell(3, 5)).toHaveCount(0);
    await button('周期复习').click();
    await expect(page.getByLabel('复习 1 · 阅读04 日期')).toHaveValue(addDays(date, 3));
    await page.screenshot({ path: '/tmp/turntable-' + info.project.name + '-review.png' });
    await button('个人年表').click();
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
    await page.getByLabel('任务 1-模拟训练', { exact: true }).check();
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

test('independent homework maps by subject and type, read-only by day', async ({ page }, info) => {
  const db = makeTestDb();
  const user = await seedUser(db, 'homework_' + Date.now());
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await page.goto('/');
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await button('进入个人年表').click();
    const date = (await page.locator('.now .sheet-cell').first().getAttribute('data-date'))!;
    await button('任务 1 列设置').click();
    await page.getByRole('textbox', { name: '任务类型', exact: true }).fill('作业');
    await page.getByLabel('科目（可选）').fill('408');
    await button('保存列设置').click();
    await expect(button('408 · 作业 列设置')).toBeVisible();
    await button('周期复习').click();
    await button('新建复习项目').click();
    await page.getByLabel('科目', { exact: true }).fill('408');
    await page.getByLabel('任务类型', { exact: true }).fill('作业');
    await page.getByLabel('项目名称').fill('数据结构课本');
    await page.getByLabel('复习间隔（选填）').fill('1/3/7');
    await button('创建项目').click();
    await expect(page.locator('.reviews h1')).toHaveText('408-作业-数据结构课本');
    await expect(page.locator('.rv-subject summary')).toHaveText('408');
    await expect(page.locator('.rv-type > span')).toHaveText('作业');
    await page.getByLabel('新条目').fill('第二章作业');
    await button('添加条目').click();
    const when = page.getByLabel('第二章作业 日期');
    await expect(when).toHaveValue('');
    await page.getByLabel('本表备注').fill('检查第六题');
    await button('个人年表').click();
    await expect(page.locator('.projection-title')).toHaveCount(0);
    await button('今日清单').click();
    await expect(page.locator('.checklist')).not.toContainText('第二章作业');
    await button('周期复习').click();
    await expect(page.getByLabel('本表备注')).toHaveValue('检查第六题');
    await when.fill(date);
    await expect(page.getByText('已保存', { exact: true })).toBeVisible();
    await button('新建表').click();
    await page.getByLabel('表名', { exact: true }).fill('课外阅读');
    await button('创建表').click();
    await expect(page.getByLabel('本表备注')).toHaveValue('');
    await button('课后作业').click();
    await expect(page.getByLabel('本表备注')).toHaveValue('检查第六题');
    await button('今日清单').click();
    await expect(page.locator('.checklist')).toContainText('第二章作业');
    await button('开始计时').click();
    await expect(page.locator('.focus-panel h2')).toHaveText('第二章作业');
    await button('返回转盘').click();
    await expect(page.locator('.focus-panel')).toHaveCount(0);
    await button('个人年表').click();
    const head = page.locator('.col-title');
    await expect(head.nth(1)).toHaveClass(/projection-title/);
    await expect(head.nth(2)).toHaveText('任务 2');
    const cell = (n: number) =>
      page.locator('[data-date="' + addDays(date, n) + '"][data-col="1"]');
    await expect(cell(0)).toHaveText('数据结构课本');
    await expect(cell(0)).toHaveAttribute('aria-readonly', 'true');
    await expect(cell(0).locator('button')).toHaveCSS('border-top-style', 'dashed');
    await expect(cell(0).locator('.move-grip,.handle,.cell-details')).toHaveCount(0);
    const filter = page.getByRole('switch', { name: '只看今日待办' });
    await filter.click();
    await expect(head).toHaveCount(1);
    await expect(head).toHaveClass(/projection-title/);
    await expect(page.locator('.now .review-projection')).toHaveText('数据结构课本');
    await filter.click();
    await cell(0).getByText('数据结构课本').click();
    await expect(page.locator('.rv-day')).toContainText('第二章作业');
    await when.fill('');
    await expect(page.getByText('已保存', { exact: true })).toBeVisible();
    await button('个人年表').click();
    await expect(page.locator('.projection-title')).toHaveCount(0);
    await button('周期复习').click();
    await when.fill(date);
    await button('第二章作业 待办').click();
    await expect(page.getByLabel('复习 1 · 第二章作业 日期')).toHaveValue(addDays(date, 1));
    await page.getByLabel('新条目').fill('P33');
    await page.getByLabel('安排日期（可空）').fill(addDays(date, 1));
    await button('添加条目').click();
    await expect(page.getByLabel('条目名称')).toHaveCount(2);
    await button('个人年表').click();
    await expect(cell(1)).toHaveText('数据结构课本');
    await expect(cell(1).locator('button')).toHaveCount(1);
    await filter.click();
    await expect(head).toHaveCount(0);
    await filter.click();
    await expect(cell(0)).toHaveText('数据结构课本');
    if (info.project.name === 'desktop') {
      await button('更多操作').click();
      const file = page.waitForEvent('download');
      await button('导出 ' + date.slice(0, 4) + ' 年 Excel').click();
      const path = await (await file).path();
      const sheets = xlsx.read(readFileSync(path)).Sheets;
      const annual = xlsx.utils.sheet_to_csv(sheets['个人年表']);
      expect(annual).toContain('数据结构课本');
      expect(annual).not.toContain('第二章作业');
      expect(xlsx.utils.sheet_to_csv(sheets['明细'])).toContain('第二章作业');
      await page.keyboard.press('Escape');
    }
    await cell(1).locator('button').click();
    await expect(page.getByLabel('查看日期')).toHaveValue(addDays(date, 1));
    await expect(page.locator('.rv-day')).toContainText('任务P33');
    await expect(page.locator('.rv-day')).toContainText('复习第二章作业');
    await page.screenshot({ path: '/tmp/tt-review-' + info.project.name + '.png', scale: 'css' });
    await button('复习模板').click();
    await page.getByLabel('模板名称').fill('长线');
    await page.getByLabel('间隔天数').fill('/1/3/7/14');
    await button('保存模板').click();
    await expect(page.getByText('长线', { exact: true })).toBeVisible();
    await button('新建表').click();
    await button('长线').click();
    await expect(page.getByLabel('复习间隔（选填）')).toHaveValue('1 / 3 / 7 / 14');
  } finally {
    await page.close();
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});

test('create standalone columns, archive and restore after reload', async ({ page }, info) => {
  const db = makeTestDb();
  const user = await seedUser(db, 'columns_' + Date.now());
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto('/');
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await button('进入个人年表').click();
    await button('新建列').click();
    await page.getByRole('textbox', { name: '任务类型', exact: true }).fill('读新闻\t背单词');
    await page.getByLabel('科目（可选）').fill('日语');
    await button('创建 2 列').click();
    const settings = button('日语 · 读新闻 列设置');
    await expect(settings).toBeVisible();
    const cell = page.locator('.now .sheet-cell').nth(5);
    await cell.dblclick();
    await page.getByLabel('编辑单元格').fill('第五篇');
    await page.getByLabel('编辑单元格').press('Enter');
    await expect(cell).toHaveText('第五篇');
    await cell.click();
    await button('绿色 · 已完成').click();
    await expect(cell).toHaveClass(/done/);
    await settings.click();
    await button('归档此列').click();
    await expect(settings).toHaveCount(0);
    await expect(button('日语 · 背单词 列设置')).toBeVisible();
    await page.reload();
    await button('已归档').click();
    await page.getByPlaceholder('搜索科目、任务类型或内容').fill('第五篇');
    await page.locator('.archive-title').click();
    await expect(page.locator('.archive-items .done')).toContainText('第五篇');
    await page.screenshot({
      path: '/tmp/turntable-' + info.project.name + '-archive.png',
      scale: 'css',
    });
    await button('恢复').click();
    await expect(cell).toHaveText('第五篇');
    await expect(cell).toHaveClass(/done/);
    await settings.click();
    await button('在右侧新建列').click();
    await expect(page.getByLabel('科目（可选）')).toHaveValue('日语');
    await page.getByRole('textbox', { name: '任务类型', exact: true }).fill('听力');
    await page.getByRole('textbox', { name: '任务类型', exact: true }).press('Enter');
    await expect(page.locator('.col-title').nth(6)).toContainText('听力');
    await button('新建列').click();
    await page.getByRole('textbox', { name: '任务类型', exact: true }).fill('散步');
    await page.getByRole('textbox', { name: '任务类型', exact: true }).press('Enter');
    await expect(button('散步 列设置')).toBeVisible();
    await button('插入').click();
    await page.getByRole('combobox', { name: '操作', exact: true }).selectOption('ddl');
    await page.getByLabel('名称', { exact: true }).fill('新闻阶段截止');
    await page.getByRole('checkbox', { name: '日语 · 读新闻' }).check();
    await page.locator('.plan-panel').getByRole('button', { name: '插入' }).click();
    await expect(page.locator('.ddl-row')).toContainText('新闻阶段截止');
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});

test('project borders, inline editing, merged headings, next rows and zoom', async ({
  page,
}, info) => {
  const db = makeTestDb(),
    user = await seedUser(db, 'blocks_' + Date.now());
  const mobile = info.project.name === 'mobile';
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const grid = page.getByRole('grid');
  const saved = async () => expect(page.getByText('已保存', { exact: true })).toBeVisible();
  try {
    await page.goto('/');
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await button('进入个人年表').click();
    const date = (await grid.locator('.now .sheet-cell').first().getAttribute('data-date'))!;
    const cell = (i: number, c = 0) =>
      grid.locator('[data-col="' + c + '"][data-date="' + addDays(date, i) + '"]');
    for (const [index, name] of ['阅读', '听力'].entries()) {
      await button('任务 ' + (index + 1) + ' 列设置').click();
      await page.getByRole('textbox', { name: '任务类型', exact: true }).fill(name);
      await page.getByLabel('科目（可选）').fill('日语');
      await button('保存列设置').click();
      await saved();
    }
    await expect(grid.locator('.subject-band span').filter({ hasText: '日语' })).toHaveCount(1);
    await expect(grid.locator('.date-cell.week-start').first()).toContainText('一');
    await expect(grid.locator('.date-cell.week-end').first()).toContainText('日');
    await expect(grid.locator('.sheet-head')).not.toContainText('周');
    const dateCell = (offset: number) =>
      grid
        .locator('.sheet-row')
        .filter({ has: page.locator('[data-date="' + addDays(date, offset) + '"]') })
        .locator('.date-cell');
    const blue = 'rgb(50, 124, 246)';
    await cell(2, 1).click();
    await expect(dateCell(2)).toHaveCSS('border-right-color', blue);
    await expect(dateCell(0)).not.toHaveCSS('border-right-color', blue);
    await grid.press('ArrowUp');
    await expect(dateCell(1)).toHaveCSS('border-right-color', blue);
    await expect(dateCell(2)).not.toHaveCSS('border-right-color', blue);
    await cell(-1).click({ modifiers: ['Shift'] });
    for (const offset of [-1, 0, 1])
      await expect(dateCell(offset)).toHaveCSS('border-right-color', blue);
    await expect(dateCell(-1)).toHaveCSS('background-color', 'rgb(221, 243, 216)');
    await expect(dateCell(0)).toHaveCSS('background-color', 'rgb(69, 107, 57)');
    const input = page.getByLabel('编辑单元格');
    await cell(0).dblclick();
    await input.fill('2027/2/1');
    await input.press('Enter');
    await saved();
    await button('插入').click();
    await page.getByRole('combobox', { name: '操作', exact: true }).selectOption('upcoming');
    await button('插入接下来行').click();
    await expect(grid.locator('.next-row')).toHaveCount(1);
    const draft = page.getByLabel('听力 接下来');
    await draft.fill('真题');
    await draft.press('Enter');
    await saved();
    await page.reload();
    await expect(draft).toHaveValue('真题');
    const nextReading = page.getByLabel('阅读 接下来');
    await nextReading.evaluate((el) => {
      const data = new DataTransfer();
      data.setData('text/plain', '第二阶段\n计划 1\n计划 2');
      el.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    });
    await expect(nextReading).toHaveValue('第二阶段');
    await expect(button('阅读 排入年表')).toHaveText('2');
    await expect(page.locator('.plan-panel')).toHaveCount(0);
    await button('听力 排入年表').click();
    await page.getByLabel(/每日内容/).fill('练习 A\n练习 B');
    await button('暂存计划').click();
    await saved();
    await button('听力 排入年表').click();
    await page.getByLabel('开始日期', { exact: true }).fill(addDays(date, 4));
    await button('排入年表').click();
    await expect(cell(4, 1)).toContainText('练习 A');
    await expect(cell(5, 1)).toContainText('练习 B');
    await expect(draft).toHaveValue('');
    await cell(0).click();
    await cell(2).click({ modifiers: ['Shift'] });
    await button('框成项目').click();
    await page.getByLabel('项目名称').fill('读新闻');
    await button('创建项目框').click();
    await expect(cell(0)).toHaveClass(/frame-start/);
    await expect(cell(2)).toHaveClass(/frame-end/);
    await page.getByTitle('缩小年表').click();
    await page.getByTitle('缩小年表').click();
    await expect(button('80%')).toBeVisible();
    await expect(cell(0)).toBeInViewport();
    await page.screenshot({ path: '/tmp/tt-block-' + info.project.name + '.png', scale: 'css' });
    if (mobile) {
      const touch = await page.context().newCDPSession(page);
      async function swipe(selector: string, to: number) {
        const from = (await page.locator(selector).boundingBox())!;
        const dest = (await cell(to).boundingBox())!;
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [{ x: from.x + from.width / 2, y: from.y + from.height / 2 }],
        });
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: dest.x + dest.width / 2, y: dest.y + dest.height / 2 }],
        });
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      }
      await swipe('.frame-knob.bl', 3);
      await expect(cell(3)).toHaveClass(/frame-end/);
      await cell(0).locator('.cell-copy').tap();
      await expect(cell(0).locator('.handle')).toBeVisible({ timeout: 2000 });
      await swipe('.handle', 3);
      await expect(cell(1)).toContainText('2027/2/2');
      await expect(cell(3)).toContainText('2027/2/4');
      await touch.detach();
    } else {
      const drag = async (selector: string, to: number, col = 0) => {
        const b = (await page.locator(selector).boundingBox())!;
        const t = (await cell(to, col).boundingBox())!;
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
        await page.mouse.down();
        await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 9 });
        await page.mouse.up();
        await saved();
      };
      await drag('.frame-knob.bl', 3);
      await expect(cell(3)).toHaveClass(/frame-end/);
      await drag('.frame-knob.tr', -1, 1);
      await expect(cell(-1, 1)).toHaveClass(/frame-start/);
      await drag('.frame-knob.tl', 0, 0);
      await expect(cell(0)).toHaveClass(/frame-start/);
      await cell(0).click();
      await page.locator('.handle').dblclick();
      await expect(cell(1)).toContainText('2027/2/2');
      await expect(cell(3)).toContainText('2027/2/4');
      await page.getByTitle('撤销', { exact: true }).click();
      await expect(cell(3)).not.toContainText('2027/2/4');
      await cell(0).click();
      await drag('.handle', 3);
      await expect(cell(1)).toContainText('2027/2/2');
      await expect(cell(3)).toContainText('2027/2/4');
      await cell(0).locator('.frame-name').click();
      await drag('.move-grip', 2);
      await expect(cell(-1)).toContainText('2027/2/1');
      await expect(cell(2)).toHaveClass(/frame-end/);
      await page.getByTitle('撤销', { exact: true }).click();
      await expect(cell(0)).toContainText('2027/2/1');
      await cell(0).locator('.frame-name').click();
      page.once('dialog', (d) => d.accept());
      await button('归档项目框').click();
      await expect(cell(0)).not.toContainText('2027/2/1');
      await button('已归档').click();
      await button('恢复项目').click();
      await expect(cell(0)).toContainText('2027/2/1');
      await cell(0).locator('.frame-name').click();
      await button('安排复习').click();
      await button('安排 3 轮复习').click();
      await saved();
      await cell(1).dblclick();
      await input.fill('修订版');
      await input.press('Enter');
      await saved();
      await expect(cell(1)).toContainText('修订版');
      await button('周期复习').click();
      await expect(page.locator('.rv-scroll tbody tr')).toHaveCount(4);
      await expect(page.getByLabel('条目名称').nth(1)).toHaveValue('修订版');
    }
    await button('今日清单').click();
    await expect(page.locator('.checklist')).toContainText('读新闻');
    await expect(page.locator('.checklist')).not.toContainText('真题');
    await button('转个开始').click();
    await expect(page.locator('.today-list')).toContainText('读新闻');
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});

test('subject sorting, frame management, opt-in reviews and batch details', async ({
  page,
}, info) => {
  const db = makeTestDb(),
    user = await seedUser(db, 'subjects_' + Date.now());
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const head = page.locator('.col-title');
  const saved = () => expect(page.getByText('已保存', { exact: true })).toBeVisible();
  const first = () => page.locator('.now .sheet-cell').first();
  try {
    await page.goto('/');
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await button('进入个人年表').click();
    await button('任务 1 列设置').click();
    await page.getByRole('textbox', { name: '任务类型', exact: true }).fill('王道课程');
    await page.getByLabel('科目（可选）').fill('408');
    await button('保存列设置').click();
    await saved();
    await button('新建列').click();
    await button('408').click();
    await page.getByRole('textbox', { name: '任务类型', exact: true }).fill('真题');
    await button('创建列').click();
    await expect(head.nth(1)).toContainText('真题');
    const date = (await first().getAttribute('data-date'))!;
    const cell = (n: number) =>
      page.locator('[data-col="0"][data-date="' + addDays(date, n) + '"]');
    for (const [i, title] of ['第一章', '第二章'].entries()) {
      await cell(i).dblclick();
      const input = page.getByLabel('编辑单元格');
      await input.fill(title);
      await input.press('Enter');
      await saved();
    }
    await cell(0).click();
    await cell(1).click({ modifiers: ['Shift'] });
    await cell(0).locator('.cell-details').click();
    await expect(page.locator('.plan-panel')).toContainText('已选 2 项');
    await expect(page.locator('.entry-info')).toHaveCount(0);
    await button('将选区框成项目').click();
    await page.getByLabel('项目名称').fill('网络');
    await button('创建项目框').click();
    await expect(cell(0)).toContainText('网络');
    await button('项目框设置').click();
    await expect(page.locator('.plan-panel')).toContainText('408-王道课程-网络');
    await page.screenshot({ path: '/tmp/tt-frame-' + info.project.name + '.png', scale: 'css' });
    await page.getByLabel('项目名称').fill('计算机网络');
    await button('保存项目框').click();
    await expect(cell(0)).toContainText('计算机网络');
    await button('周期复习').click();
    await expect(page.locator('.reviews aside')).not.toContainText('计算机网络');
    await expect(page.locator('.rv-tabs')).toHaveCount(0);
    await button('个人年表').click();
    await cell(0).locator('.frame-name').click();
    await button('项目框设置').click();
    await button('添加周期复习').click();
    await button('安排 3 轮复习').click();
    await saved();
    await button('周期复习').click();
    await expect(page.locator('.reviews h1')).toHaveText('408-王道课程-计算机网络');
    await expect(page.locator('.rv-subject summary')).toHaveText('408');
    await expect(page.locator('.rv-type > span')).toHaveText('王道课程');
    await expect(page.locator('.rv-type button')).toContainText('计算机网络');
    await expect(page.locator('.rv-scroll tbody tr')).toHaveCount(2);
    await button('新建表').click();
    await page.getByLabel('表名', { exact: true }).fill('临时作业表');
    await button('创建表').click();
    await expect(page.locator('.rv-tabs button')).toHaveCount(2);
    page.once('dialog', (d) => d.accept());
    await button('删除此表').click();
    await expect(page.locator('.rv-tabs button')).toHaveCount(1);
    await expect(page.locator('.rv-scroll tbody tr')).toHaveCount(2);
    page.once('dialog', (d) => d.accept());
    await button('移出周期复习').click();
    await expect(page.locator('.rv-tabs')).toHaveCount(0);
    await button('个人年表').click();
    await expect(cell(0)).toContainText('第一章');
    await expect(cell(0)).toContainText('计算机网络');
    await button('今日清单').click();
    await expect(page.locator('.checklist')).toContainText('408-王道课程-计算机网络');
    await button('个人年表').click();
    await button('408 · 王道课程 列设置').click();
    await expect(page.locator('.plan-panel')).not.toContainText('关联项目');
    page.once('dialog', (d) => d.accept());
    await button('删除此列').click();
    await expect(head.first()).toContainText('真题');
    await page.getByTitle('撤销', { exact: true }).click();
    await expect(cell(0)).toContainText('第一章');
    if (info.project.name === 'mobile') {
      const touch = await page.context().newCDPSession(page);
      const from = (await head.first().locator('.drag-header').boundingBox())!;
      const to = (await head.nth(1).boundingBox())!;
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: from.x + from.width / 2, y: from.y + from.height / 2 }],
      });
      await expect(head.first()).toHaveAttribute('data-moving', 'true');
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: to.x + to.width - 18, y: to.y + 12 }],
      });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(head.first()).toContainText('真题');
      await touch.detach();
    } else {
      async function dragHeader(selector: string, dest: number) {
        const box = (await page.locator(selector).first().boundingBox())!;
        const to = (await head.nth(dest).boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await expect(head.first()).toHaveAttribute('data-moving', 'true');
        await page.mouse.move(to.x + to.width - 12, to.y + 10, { steps: 7 });
        await page.mouse.up();
        await saved();
      }
      await dragHeader('.col-title .drag-header', 1);
      await expect(head.first()).toContainText('真题');
      await dragHeader('.subject-band .drag-header', 2);
      await expect(head.first()).toContainText('任务 2');
      await expect(head.nth(1)).toContainText('真题');
      await expect(head.nth(2)).toContainText('王道课程');
      await page.reload();
      await expect(page.locator('.now .sheet-cell').nth(2)).toContainText('第一章');
    }
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});

test('a manually selected frame follows its blank days and its linked news project across columns', async ({
  page,
}, info) => {
  const db = makeTestDb(),
    user = await seedUser(db, 'news_' + Date.now());
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const saved = () => expect(page.getByText('已保存', { exact: true })).toBeVisible();
  try {
    await page.goto('/');
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await button('进入个人年表').click();
    const date = (await page.locator('.now .sheet-cell').first().getAttribute('data-date'))!;
    const cell = (n: number, col = 0) =>
      page.locator('[data-col="' + col + '"][data-date="' + addDays(date, n) + '"]');
    await button('任务 1 列设置').click();
    await page.getByLabel('任务类型', { exact: true }).fill('听力');
    await page.getByLabel('科目（可选）').fill('日语');
    await button('保存列设置').click();
    await saved();
    await cell(0).dblclick();
    await page.getByLabel('编辑单元格').fill('11/30');
    await page.getByLabel('编辑单元格').press('Enter');
    await expect(cell(0)).toContainText('11/30');
    await cell(0).click();
    await cell(2).click({ modifiers: ['Shift'] });
    await button('框成项目').click();
    await page.getByLabel('项目名称').fill('读新闻');
    await button('创建项目框').click();
    await expect(cell(2)).toHaveClass(/frame-end/);
    await button('周期复习').click();
    await button('从年表添加').click();
    await expect(page.getByLabel('年表项目')).toContainText('日语-听力-读新闻');
    await button('1/3/7').click();
    await button('安排 3 轮复习').click();
    await expect(page.locator('.reviews h1')).toHaveText('日语-听力-读新闻');
    await expect(page.getByLabel('条目名称')).toHaveValue('11/30');
    await button('个人年表').click();
    await cell(0).locator('.cell-copy').click();
    await cell(2).click({ modifiers: ['Shift'] });
    await expect(page.locator('.frame-picked')).toHaveCount(0);
    const start = (await page.locator('.move-grip').boundingBox())!,
      end = (await cell(3, 1).boundingBox())!;
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(cell(1, 1)).toHaveClass(/frame-start/);
    await expect(cell(3, 1)).toHaveClass(/frame-end/);
    await expect(cell(1, 1)).toContainText('11/30');
    await expect(cell(0)).not.toHaveClass(/framed/);
    await button('周期复习').click();
    await expect(page.locator('.reviews h1')).toHaveText('任务 2-读新闻');
    await button('撤销').click();
    await expect(page.locator('.reviews h1')).toHaveText('日语-听力-读新闻');
    await button('11/30 待办').click();
    await expect(page.getByLabel('复习 1 · 11/30 日期')).toHaveValue(addDays(date, 1));
    await button('个人年表').click();
    await cell(1).dblclick();
    await page.getByLabel('编辑单元格').fill('12/1');
    await page.getByLabel('编辑单元格').press('Enter');
    await expect(cell(1)).toHaveText('12/1');
    await expect(page.locator('.projection-title')).toHaveCount(0);
    await cell(0).locator('.frame-name').click();
    await button('项目框设置').click();
    await button('查看周期复习').click();
    await page.getByLabel('查看日期').fill(addDays(date, 1));
    await expect(page.locator('.rv-day')).toContainText('新学12/1');
    await expect(page.locator('.rv-day')).toContainText('复习11/30');
  } finally {
    await page.close();
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});

test('bottom-centre grip moves a whole selection without filling or losing its marks', async ({
  page,
}, info) => {
  const db = makeTestDb(),
    user = await seedUser(db, 'grip_' + Date.now());
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const grid = page.getByRole('grid');
  try {
    await page.goto('/');
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await button('进入个人年表').click();
    const date = (await grid.locator('.now .sheet-cell').first().getAttribute('data-date'))!;
    const cell = (n: number, col = 0) =>
      grid.locator('[data-date="' + addDays(date, n) + '"][data-col="' + col + '"]');
    const grip = grid.locator('.move-grip');
    async function gripCentre(top: number, bottom: number, last: number) {
      const a = (await cell(top).boundingBox())!,
        b = (await cell(bottom, last).boundingBox())!,
        g = (await grip.boundingBox())!;
      const x = g.x + g.width / 2,
        y = g.y + g.height / 2;
      expect(Math.abs(x - (a.x + b.x + b.width) / 2)).toBeLessThan(2);
      expect(Math.abs(y - (b.y + b.height))).toBeLessThan(2);
      return { x, y };
    }
    for (const [i, title] of ['阅读', '听力'].entries()) {
      await cell(i, i).dblclick();
      await page.getByLabel('编辑单元格').fill(title);
      await page.getByLabel('编辑单元格').press('Enter');
      await expect(cell(i, i)).toHaveText(title);
    }
    await cell(0).click();
    await button('绿色 · 已完成').click();
    await expect(cell(0)).toHaveClass(/done/);
    const single = await gripCentre(0, 0, 0);
    const next = (await cell(1).boundingBox())!;
    await page.mouse.move(single.x, single.y);
    await page.mouse.down();
    await page.mouse.move(single.x, next.y + next.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(cell(1)).toHaveText('阅读');
    await expect(cell(1)).toHaveClass(/done/);
    await expect(cell(0)).toHaveText('');
    await button('撤销').click();
    await expect(cell(0)).toHaveText('阅读');
    await cell(0).click();
    await cell(1, 1).click({ modifiers: ['Shift'] });
    await expect(grid.locator('.chosen')).toHaveCount(4);
    await expect(cell(1, 1).locator('.handle')).toBeVisible();
    const from = await gripCentre(0, 1, 1);
    const dest = (await cell(3).boundingBox())!;
    const to = { x: from.x - 2, y: dest.y + dest.height };
    if (info.project.name === 'mobile') {
      const touch = await page.context().newCDPSession(page);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [to] });
      await expect(grid.locator('.sheet-cell.drop')).toHaveCount(4);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await touch.detach();
    } else {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 8 });
      await expect(grid.locator('.sheet-cell.drop')).toHaveCount(4);
      await page.mouse.up();
    }
    await expect(cell(2)).toHaveText('阅读');
    await expect(cell(2)).toHaveClass(/done/);
    await expect(cell(3, 1)).toHaveText('听力');
    await expect(cell(0)).toHaveText('');
    await expect(cell(1, 1)).toHaveText('');
    await gripCentre(2, 3, 1);
    await grid.screenshot({ path: '/tmp/tt-grip-' + info.project.name + '.png', scale: 'css' });
    await button('撤销').click();
    await expect(cell(0)).toHaveText('阅读');
    await expect(cell(1, 1)).toHaveText('听力');
    await expect(cell(2)).toHaveText('');
  } finally {
    await page.close();
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});

test('paste replaces stacked tasks and linked rounds in one undoable edit', async ({ page }) => {
  const db = makeTestDb();
  const user = await seedUser(db, 'paste_' + Date.now());
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const date = dayKey(new Date()),
    layout = emptyLayout();
  const rounds = [{ days: 1, label: '复习' }];
  layout.projects.push({
    id: 'project',
    title: '新闻',
    color: '#537fc3',
    category: '学习',
    wheel: true,
  });
  layout.blocks.push({
    id: 'frame',
    project: 'project',
    columns: ['col-0'],
    start: date,
    end: date,
    table: 'news',
  });
  layout.tables.push({
    id: 'news',
    project: 'project',
    kind: 'linked',
    note: '',
    title: '回顾',
    rounds,
  });
  const tasks = ['旧任务', '叠加任务'].map((title, order) => ({
    ...newEntry(title, date, 'col-0'),
    order,
    block: 'frame',
    project: 'project',
    table: 'news',
    rounds,
    status: 'done' as const,
    finished: date,
  }));
  const entries = [
    ...tasks,
    ...tasks.flatMap((e) => reviews(layout, e)),
    newEntry('保留', date, 'col-1'),
    newEntry('旧进度', addDays(date, 1), 'col-0'),
  ];
  try {
    await db.planner.create({ data: { userId: user.id, layout } });
    await db.planEntry.createMany({
      data: entries.map((e) => ({
        userId: user.id,
        id: e.id,
        date: e.date,
        sourceId: e.source,
        content: e,
      })),
    });
    await page.goto('/');
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await button('进入个人年表').click();
    const grid = page.getByRole('grid');
    const cell = (day: number, col = 0) =>
      grid.locator('[data-date="' + addDays(date, day) + '"][data-col="' + col + '"]');
    const paste = (...texts: string[]) =>
      grid.evaluate((el, values) => {
        for (const value of values) {
          const data = new DataTransfer();
          data.setData('text/plain', value);
          el.dispatchEvent(
            new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
          );
        }
      }, texts);
    await expect(cell(0)).toContainText('+1');
    await cell(0).locator('.cell-copy').click();
    await paste('新任务\t\n新进度\t补充');
    await expect(cell(0)).toContainText('新任务');
    await expect(grid.locator('.cell-count')).toHaveCount(0);
    await expect(cell(0)).toHaveClass(/done/);
    await expect(cell(0, 1)).toHaveText('保留');
    await expect(cell(1)).toHaveText('新进度');
    await expect(cell(1, 1)).toHaveText('补充');
    await button('周期复习').click();
    await expect(page.getByLabel('条目名称')).toHaveCount(1);
    await expect(page.getByLabel('复习 · 新任务 日期')).toHaveValue(addDays(date, 1));
    await button('撤销').click();
    await expect(page.getByLabel('条目名称')).toHaveCount(2);
    await expect(page.getByLabel('复习 · 叠加任务 日期')).toHaveValue(addDays(date, 1));
    await button('个人年表').click();
    await expect(cell(0)).toContainText('+1');
    await expect(cell(1)).toHaveText('旧进度');
    await expect(cell(1, 1)).toHaveText('');
    await cell(1).locator('.cell-copy').click();
    await paste('第一次\t\t\t\t\t扩展一', '第二次\t\t\t\t\t扩展二');
    await expect(cell(1)).toHaveText('第二次');
    await expect(cell(1, 5)).toHaveText('扩展二');
    await expect(grid.locator('.col-title')).toHaveCount(6);
    await button('撤销').click();
    await expect(cell(1)).toHaveText('第一次');
    await expect(cell(1, 5)).toHaveText('扩展一');
  } finally {
    await page.close();
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});

test('today filter keeps mixed cells until the last todo is marked and reveals hidden search results', async ({
  page,
}, info) => {
  const db = makeTestDb();
  const user = await seedUser(db, 'filter_' + Date.now());
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const filter = page.getByRole('switch', { name: '只看今日待办' });
  const head = page.locator('.col-title');
  const date = dayKey(new Date());
  const layout = emptyLayout();
  layout.columns[0].subject = '日语';
  layout.columns[1].subject = '娱乐';
  layout.columns[2].subject = '数学';
  layout.projects.push({
    id: 'p',
    title: '电影',
    color: '#537fc3',
    category: '娱乐',
    wheel: false,
  });
  layout.blocks.push({
    id: 'box',
    project: 'p',
    columns: ['col-1', 'col-2', 'col-3'],
    start: date,
    end: addDays(date, 1),
  });
  const entries = [
    newEntry('日语草稿', date, 'col-0'),
    { ...newEntry('今日观影', date, 'col-1'), block: 'box', project: 'p', status: 'done' as const },
    { ...newEntry('写影评', date, 'col-1'), block: 'box', project: 'p', white: true },
    { ...newEntry('完成项', date, 'col-2'), block: 'box', project: 'p', status: 'done' as const },
    { ...newEntry('搁置项', date, 'col-3'), block: 'box', project: 'p', status: 'skip' as const },
    { ...newEntry('明日计划', addDays(date, 1), 'col-2'), block: 'box', project: 'p' },
  ];
  try {
    await db.planner.create({ data: { userId: user.id, layout } });
    await db.planEntry.createMany({
      data: entries.map((e) => ({ userId: user.id, id: e.id, date: e.date, content: e })),
    });
    await page.goto('/');
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await button('进入个人年表').click();
    await expect(filter).not.toBeChecked();
    await expect(head).toHaveCount(5);
    await page.locator('.now .sheet-cell').nth(1).locator('.cell-copy').click();
    await filter.click();
    await expect(head).toHaveText(['任务 2']);
    await expect(page.locator('.subject-settings')).toHaveText(['娱乐']);
    await expect(page.locator('.now .sheet-cell')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.now .sheet-cell')).toContainText('+1');
    await page.reload();
    await expect(filter).toBeChecked();
    await expect(head).toHaveCount(1);
    await filter.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: '/tmp/tt-empty-columns-' + info.project.name + '.png',
      scale: 'css',
    });
    await page.getByTitle('搜索', { exact: true }).click();
    await page.getByPlaceholder('搜索任务或备注').fill('日语草稿');
    await page.locator('.search-result').click();
    await expect(filter).not.toBeChecked();
    await expect(head).toHaveCount(5);
    await expect(page.locator('.now .sheet-cell[aria-selected="true"]')).toContainText('日语草稿');
    await button('关闭侧栏').click();
    await filter.click();
    await page.locator('.now .cell-copy').click();
    await button('黄色 · 搁置').click();
    await expect(head).toHaveCount(0);
    await expect(page.getByText('今天没有可显示的待办')).toBeVisible();
    await button('撤销').click();
    await expect(head).toHaveText(['任务 2']);
    await page.locator('.now .cell-copy').click();
    await button('绿色 · 已完成').click();
    await expect(head).toHaveCount(0);
    await button('显示全部列').click();
    await expect(head).toHaveCount(5);
    await expect(page.locator('.now .sheet-cell.done')).toHaveCount(2);
    await expect(page.locator('.now .sheet-cell.skip')).toContainText('搁置项');
    await expect(page.locator('.now .annual-draft')).toContainText('日语草稿');
    await expect(page.getByRole('grid')).toContainText('明日计划');
  } finally {
    await page.close();
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});

test('checklist starts an exact task, resumes on the wheel and only offers timers to eligible rows', async ({
  page,
}, info) => {
  const db = makeTestDb();
  const user = await seedUser(db, 'timer_' + Date.now());
  const date = dayKey(new Date());
  const layout = emptyLayout();
  layout.columns[0].subject = '日语';
  layout.columns[0].title = '听力';
  layout.projects.push({
    id: 'news',
    title: '读新闻',
    color: '#537fc3',
    category: '学习',
    wheel: true,
  });
  layout.blocks.push({ id: 'box', project: 'news', columns: ['col-0'], start: date, end: date });
  const entries = ['第一篇', '第二篇', '仅标色'].map((title, order) => ({
    ...newEntry(title, date, 'col-0'),
    block: 'box',
    project: 'news',
    order,
    wheel: order !== 2,
  }));
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const row = (text: string) => page.locator('.check-row').filter({ hasText: text });
  const start = (title: string) => row(title).getByRole('button', { name: '开始计时' });
  try {
    await db.planner.create({ data: { userId: user.id, layout } });
    await db.planEntry.createMany({
      data: entries.map((content) => ({ userId: user.id, id: content.id, date, content })),
    });
    await page.goto('/');
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await button('进入个人年表').click();
    await button('今日清单').click();
    await expect(row('仅标色')).toContainText('不计时');
    await expect(start('仅标色')).toHaveCount(0);
    await row('仅标色').getByRole('button', { name: '绿色 · 已完成' }).click();
    await expect(row('仅标色')).toHaveClass(/done/);
    await page.screenshot({
      path: '/tmp/tt-checklist-' + info.project.name + '.png',
      scale: 'css',
    });
    await start('第二篇').click();
    await expect(page).toHaveURL(/#today$/);
    await expect(page.locator('.focus-panel h2')).toHaveText('第二篇');
    await button('今日清单').click();
    await expect(start('第一篇')).toBeDisabled();
    await button('查看计时').click();
    await button('暂停').click();
    await expect(button('继续计时')).toBeEnabled();
    await button('今日清单').click();
    await expect(start('第一篇')).toBeDisabled();
    await button('继续计时').click();
    await expect(page.locator('.focus-panel h2')).toHaveText('第二篇');
    await expect(button('暂停')).toBeVisible();
    await button('完成这件事').click();
    await expect(page.locator('.completed-list')).toContainText('第二篇');
    await button('今日清单').click();
    await expect(row('第二篇')).toHaveClass(/done/);
    await expect(start('第二篇')).toHaveCount(0);
    await expect(start('第一篇')).toBeEnabled();
    await start('第一篇').click();
    await expect(page.locator('.focus-panel h2')).toHaveText('第一篇');
    await button('个人年表').click();
    await button('日语 科目设置').click();
    await page.getByLabel('允许本科目加入转盘').uncheck();
    await button('保存科目设置').click();
    await expect(page.getByText('任务已退出转盘，计时已停止，已计时长保留')).toBeVisible();
    await expect(page.locator('.live-clock')).toHaveCount(0);
    await button('今日清单').click();
    await expect(row('第一篇')).toContainText('不计时');
    await expect(start('第一篇')).toHaveCount(0);
    await expect(row('第一篇')).toHaveClass(/todo/);
  } finally {
    await page.close();
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});

test('drafts require a frame and subject wheel settings persist without hiding scheduled work', async ({
  page,
}, info) => {
  const db = makeTestDb(),
    user = await seedUser(db, 'subject_wheel_' + Date.now());
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const saved = () => expect(page.getByText('已保存', { exact: true })).toBeVisible();
  const cell = page.locator('.now .sheet-cell').first();
  const enabled = page.getByRole('checkbox', { name: '允许本科目加入转盘' });
  try {
    await page.goto('/');
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await button('进入个人年表').click();
    await button('任务 1 列设置').click();
    await page.getByLabel('任务类型', { exact: true }).fill('电影');
    await page.getByLabel('科目（可选）').fill('娱乐');
    await expect(enabled).not.toBeChecked();
    await button('保存列设置').click();
    await saved();
    await cell.dblclick();
    const edit = page.getByLabel('编辑单元格');
    await edit.fill('放映计划');
    await edit.press('Enter');
    await expect(cell).toHaveClass(/annual-draft/);
    await page.getByTitle('搜索', { exact: true }).click();
    await page.getByLabel('只看待安排草稿').check();
    await expect(page.locator('.search-result')).toContainText('放映计划');
    await button('关闭侧栏').click();
    await button('今日清单').click();
    await expect(page.locator('.checklist')).not.toContainText('放映计划');
    await button('个人年表').click();
    await cell.locator('.cell-copy').click();
    await button('框成项目').click();
    await expect(page.getByLabel('科目已关闭转盘')).toBeDisabled();
    await page.getByLabel('项目名称').fill('周末观影');
    await button('创建项目框').click();
    await expect(cell).toHaveClass(/framed/);
    await button('今日清单').click();
    await expect(page.locator('.checklist')).toContainText('娱乐-电影-周末观影');
    await expect(page.locator('.checklist')).toContainText('不参与转盘');
    await expect(button('开始计时')).toHaveCount(0);
    await button('转个开始').click();
    await expect(page.locator('.today-list')).not.toContainText('放映计划');
    await button('个人年表').click();
    await button('娱乐 科目设置').click();
    await expect(enabled).not.toBeChecked();
    await page.screenshot({
      path: '/tmp/tt-subject-wheel-' + info.project.name + '.png',
      scale: 'css',
    });
    await enabled.check();
    await button('保存科目设置').click();
    await saved();
    await page.reload();
    await button('娱乐 科目设置').click();
    await expect(enabled).toBeChecked();
    await button('关闭侧栏').click();
    await button('转个开始').click();
    await expect(page.locator('.today-list')).toContainText('放映计划');
    await button('个人年表').click();
    await cell.locator('.frame-name').click();
    await button('解除项目框').click();
    await expect(cell).toHaveClass(/annual-draft/);
    await button('转个开始').click();
    await expect(page.locator('.today-list')).not.toContainText('放映计划');
  } finally {
    await page.close();
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});

test('archive a review table or its whole project, then read notes and restore from the archive', async ({
  page,
}, info) => {
  const db = makeTestDb();
  const user = await seedUser(db, 'archive_rv_' + Date.now());
  const layout = emptyLayout();
  const date = dayKey(new Date());
  layout.projects.push({
    id: 'p',
    subject: '408',
    taskType: '作业',
    title: '数据结构',
    category: '学习',
    wheel: true,
    color: '#537fc3',
  });
  const entries = ['第一章', '第二章'].map((title, i) => {
    const id = 'table-' + i;
    layout.tables.push({ id, title, project: 'p', kind: 'standalone', note: '' });
    return { ...newEntry('作业' + i, date, id), table: id, project: 'p' };
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const confirm = async (label: string) => {
    page.once('dialog', (dialog) => dialog.accept());
    await button(label).click();
  };
  try {
    await db.planner.create({ data: { userId: user.id, layout } });
    await db.planEntry.createMany({
      data: entries.map((e) => ({ userId: user.id, id: e.id, date, content: e })),
    });
    await page.goto('/');
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await button('进入个人年表').click();
    await button('周期复习').click();
    await page.getByLabel('本表备注').fill('复盘第 5 题');
    await confirm('归档此表');
    await expect(page.locator('.rv-tabs button')).toHaveText(['第二章']);
    await expect(page.locator('.rv-day')).not.toContainText('作业0');
    await button('今日清单').click();
    await expect(page.locator('.checklist')).not.toContainText('作业0');
    await expect(page.locator('.checklist')).toContainText('作业1');
    await button('周期复习').click();
    await page.locator('.rv-archive').click();
    await expect(page.getByLabel('本表备注')).toHaveValue('复盘第 5 题');
    await expect(page.getByLabel('本表备注')).not.toBeEditable();
    await expect(button('作业0 待办')).toBeDisabled();
    await expect(page.locator('.rv-day')).toHaveCount(0);
    await confirm('恢复此表');
    await expect(page.locator('.rv-tabs button')).toHaveCount(2);
    await confirm('归档项目');
    await expect(page.locator('.rv-tabs button')).toHaveCount(0);
    await button('个人年表').click();
    await expect(page.locator('.projection-title')).toHaveCount(0);
    await button('今日清单').click();
    await expect(page.locator('.checklist')).toContainText('今天还没有安排');
    await page.reload();
    await button('周期复习').click();
    await page.locator('.rv-archive').click();
    await expect(page.locator('.rv-tabs button')).toHaveCount(2);
    await expect(page.getByLabel('本表备注')).toHaveValue('复盘第 5 题');
    await page.screenshot({
      path: '/private/tmp/tt-archive-' + info.project.name + '.png',
      scale: 'css',
    });
    await confirm('恢复项目');
    await expect(page.locator('.rv-day .rv-due')).toHaveCount(2);
    await button('个人年表').click();
    await expect(page.locator('.now .review-projection')).toHaveText('数据结构');
  } finally {
    await page.close();
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});

test('edit review table columns, drop one pending round and keep the other dates and notes', async ({
  page,
}, info) => {
  const db = makeTestDb();
  const user = await seedUser(db, 'columns_' + Date.now());
  const layout = emptyLayout();
  const today = dayKey(new Date());
  const date = addDays(today, -1);
  const rounds = [
    { days: 1, label: '首次复习' },
    { days: 3, label: '再读' },
    { days: 7, label: '回顾' },
  ];
  layout.projects.push({
    id: 'p',
    title: '听力',
    subject: '日语',
    taskType: '练习',
    category: '学习',
    wheel: true,
    color: '#537fc3',
  });
  layout.tables.push({
    id: 't',
    project: 'p',
    kind: 'standalone',
    title: '新闻',
    rounds,
    note: '保留这条备注',
  });
  const root = {
    ...newEntry('早报', date, 't'),
    table: 't',
    project: 'p',
    rounds,
    finished: date,
    status: 'done' as const,
  };
  const entries = [root, ...reviews(layout, root)];
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await db.planner.create({ data: { userId: user.id, layout } });
    await db.planEntry.createMany({
      data: entries.map((e) => ({
        userId: user.id,
        id: e.id,
        date: e.date,
        sourceId: e.source,
        content: e,
      })),
    });
    await page.goto('/');
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await button('进入个人年表').click();
    await button('周期复习').click();
    await button('编辑此表').click();
    await page.getByLabel('表名', { exact: true }).fill('听写安排');
    await page.getByLabel('首次任务列名').fill('听新闻');
    await page.getByLabel('第 1 次复习列名').fill('精听');
    await button('删除第 2 次复习').click();
    await page.getByLabel('第 2 次复习天数').fill('1');
    await button('保存修改').click();
    await expect(page.getByRole('alert')).toContainText('不能重复');
    await page.getByLabel('第 2 次复习天数').fill('7');
    await button('添加复习列').click();
    await page.getByLabel('第 3 次复习列名').fill('跟读');
    await page.getByLabel('第 3 次复习天数').fill('14');
    await page.screenshot({
      path: '/private/tmp/tt-edit-columns-' + info.project.name + '.png',
      scale: 'css',
    });
    page.once('dialog', (d) => d.dismiss());
    await button('保存修改').click();
    await expect(page.getByLabel('第 3 次复习列名')).toHaveValue('跟读');
    page.once('dialog', (d) => d.accept());
    await button('保存修改').click();
    const heads = page.locator('.rv-scroll th');
    await expect(heads).toHaveText([
      '条目',
      '听新闻',
      '精听 · +1 天',
      '回顾 · +7 天',
      '跟读 · +14 天',
      '进度',
    ]);
    await expect(page.getByLabel('回顾 · 早报 日期')).toHaveValue(addDays(date, 7));
    await expect(page.getByLabel('跟读 · 早报 日期')).toHaveValue(addDays(date, 14));
    await expect(page.getByLabel('本表备注')).toHaveValue('保留这条备注');
    await button('今日清单').click();
    await expect(page.locator('.checklist')).toContainText('精听 · 早报');
    await button('个人年表').click();
    const projection = (d: number) =>
      page.locator('[data-date="' + addDays(date, d) + '"].review-projection');
    await expect(projection(3)).toBeEmpty();
    await expect(projection(7)).toHaveText('听力');
    await button('周期复习').click();
    await page.reload();
    await expect(button('听写安排')).toBeVisible();
    await expect(heads).toContainText(['精听', '回顾', '跟读']);
    await page.getByLabel('新条目').fill('晚报');
    await button('添加条目').click();
    await expect(page.locator('.rv-scroll tbody tr')).toHaveCount(2);
    await button('编辑此表').click();
    await button('添加复习列').click();
    await page.getByLabel('第 4 次复习列名').fill('复述');
    await page.getByLabel('第 4 次复习天数').fill('2');
    page.once('dialog', (d) => d.accept());
    await button('保存修改').click();
    await expect(heads).toContainText(['精听', '复述', '回顾', '跟读']);
  } finally {
    await page.close();
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});
