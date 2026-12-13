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

test('independent homework stays undated until scheduled, maps last, and shares marks and delays', async ({
  page,
}, info) => {
  const db = makeTestDb();
  const user = await seedUser(db, 'homework_' + Date.now());
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  try {
    await page.goto('/');
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await button('进入个人年表').click();
    const date = (await page.locator('.now .sheet-cell').first().getAttribute('data-date'))!;
    await button('周期复习').click();
    await page.getByLabel('项目名称').fill('408');
    await button('创建项目').click();
    await page.getByLabel('表名', { exact: true }).fill('课后作业');
    await button('创建表').click();
    await page.getByLabel('新条目').fill('第二章作业');
    await button('添加条目').click();
    const when = page.getByLabel('第二章作业 日期');
    await expect(when).toHaveValue('');
    await page.getByLabel('本表备注').fill('检查第六题');
    await button('个人年表').click();
    await expect(page.locator('.sheet-head')).not.toContainText('课后作业');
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
    await button('个人年表').click();
    await expect(page.locator('.col-title').last()).toContainText('课后作业');
    const cell = (n: number) =>
      page.locator('[data-date="' + addDays(date, n) + '"][data-col="5"]');
    await cell(0).click();
    for (const [label, style] of [
      ['绿色 · 已完成', 'done'],
      ['黄色 · 跳过', 'skip'],
      ['白色 · 待办', 'white'],
    ]) {
      await button(label).click();
      await expect(cell(0)).toHaveClass(new RegExp(style));
    }
    await button('取消颜色').click();
    await expect(cell(0)).not.toHaveClass(/white/);
    if (info.project.name === 'desktop') {
      const grip = await page.locator('.move-grip').boundingBox();
      const dest = await cell(1).boundingBox();
      await page.mouse.move(grip!.x + 7, grip!.y + 3);
      await page.mouse.down();
      await page.mouse.move(dest!.x + 11, dest!.y + 20, { steps: 8 });
      await page.mouse.up();
    } else {
      await button('调整排期').click();
      await button('应用调整').click();
    }
    await expect(cell(1)).toContainText('第二章作业');
    await button('周期复习').click();
    await expect(when).toHaveValue(addDays(date, 1));
    await when.fill('');
    await expect(page.getByText('已保存', { exact: true })).toBeVisible();
    await button('个人年表').click();
    await expect(page.locator('.sheet-head')).not.toContainText('课后作业');
    await button('周期复习').click();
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
    await page.getByLabel('事项名').fill('读新闻\t背单词');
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
    await page.getByPlaceholder('搜索科目、事项或任务').fill('第五篇');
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
    await page.getByLabel('事项名').fill('听力');
    await page.getByLabel('事项名').press('Enter');
    await expect(page.locator('.col-title').nth(6)).toContainText('听力');
    await button('新建列').click();
    await page.getByLabel('事项名').fill('散步');
    await page.getByLabel('事项名').press('Enter');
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
      await page.getByLabel('事项名').fill(name);
      await page.getByLabel('科目（可选）').fill('日语');
      await button('保存列设置').click();
      await saved();
    }
    await expect(grid.locator('.subject-band span').filter({ hasText: '日语' })).toHaveCount(1);
    await expect(grid.locator('.date-cell.week-start').first()).toContainText('一');
    await expect(grid.locator('.date-cell.week-end').first()).toContainText('日');
    await expect(grid.locator('.sheet-head')).not.toContainText('周');
    const input = page.getByLabel('编辑单元格');
    await cell(0).dblclick();
    await input.fill('新闻01');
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
      await expect(cell(3)).toContainText('新闻04');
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
      await expect(cell(3)).toContainText('新闻04');
      await page.getByTitle('撤销', { exact: true }).click();
      await expect(cell(3)).not.toContainText('新闻04');
      await cell(0).click();
      await drag('.handle', 3);
      await expect(cell(3)).toContainText('新闻04');
      await cell(0).locator('.frame-name').click();
      await drag('.move-grip', -1);
      await expect(cell(-1)).toContainText('新闻01');
      await expect(cell(2)).toHaveClass(/frame-end/);
      await page.getByTitle('撤销', { exact: true }).click();
      await expect(cell(0)).toContainText('新闻01');
      await cell(0).locator('.frame-name').click();
      page.once('dialog', (d) => d.accept());
      await button('归档项目框').click();
      await expect(cell(0)).not.toContainText('新闻01');
      await button('已归档').click();
      await button('恢复项目').click();
      await expect(cell(0)).toContainText('新闻01');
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
