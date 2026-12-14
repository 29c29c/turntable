import { test, expect } from '@playwright/test';
import { makeTestDb, seedUser, fixturePassword } from '../helpers';

test('floating notes stay with dates, preserve covered cells, and support undo', async ({
  page,
}, info) => {
  const db = makeTestDb();
  const user = await seedUser(db, 'notes_' + Date.now());
  const mobile = info.project.name === 'mobile';
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto('/');
    await expect(page).toHaveTitle('个人年表 · 转个开始');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(fixturePassword);
    await button('进入个人年表').click();
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type())) errors.push(m.text());
    });
    const cell = page.locator('.now .sheet-cell').first();
    await cell.dblclick();
    await page.getByLabel('编辑单元格').fill('整理第一章笔记');
    await page.getByLabel('编辑单元格').press('Enter');
    await expect(cell).toHaveText('整理第一章笔记');
    await button('插入').click();
    await page.locator('.plan-panel').getByRole('button', { name: '便签' }).click();
    const point = (await cell.boundingBox())!;
    const drag = async (x: number, y: number, dx: number, dy: number) => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 6 });
      await page.mouse.up();
    };
    await drag(point.x + 12, point.y + 6, 226, 132);
    const editor = page.getByLabel('便签内容');
    const note = page.locator('.sticky-note');
    await expect(editor).toBeFocused();
    await editor.fill('本周目标\n完成第一轮复习\n每天预留半小时整理错题');
    await button('淡蓝便签').click();
    await button('设置开始日期').click();
    await page.getByLabel('便签开始日期').fill((await cell.getAttribute('data-date'))!);
    await button('完成编辑').click();
    await expect(note).toContainText('今天');
    await button('隐藏全部便签').click();
    await expect(note).toHaveCount(0);
    await expect(cell).toHaveText('整理第一章笔记');
    await button('显示全部便签').click();
    await page.reload();
    await expect(note).toContainText('完成第一轮复习');
    await expect(note).toHaveClass(/paper-blue/);
    const before = (await note.boundingBox())!;
    expect(before.x).toBeCloseTo(point.x + 12, 0);
    expect(before.y).toBeCloseTo(point.y + 6, 0);
    const dx = mobile ? 21 : 290;
    await drag(before.x + 22, before.y + 28, dx, 64);
    await expect.poll(async () => (await note.boundingBox())!.y).toBeCloseTo(before.y + 64, 0);
    const handle = (await note.locator('[data-resize=se]').boundingBox())!;
    await drag(handle.x + 9, handle.y + 9, 18, 23);
    await expect(note).toHaveCSS('height', '155px');
    await page.screenshot({ path: '/tmp/turntable-notes-' + info.project.name + '.png' });
    await note.dblclick();
    await editor.fill('修改后的目标');
    await cell.click();
    await expect(note).toContainText('修改后的目标');
    await button('插入').click();
    await page.getByRole('combobox', { name: '操作', exact: true }).selectOption('ddl');
    await page.getByLabel('名称', { exact: true }).fill('一轮截止');
    await page.locator('.plan-panel').getByRole('button', { name: '插入' }).click();
    await expect(page.locator('.ddl-row')).toContainText('一轮截止');
    await expect
      .poll(async () => (await note.boundingBox())!.y - (await cell.boundingBox())!.y)
      .toBeCloseTo(6 + 64 + 42, 0);
    await page.getByTitle('放大年表').click();
    await expect.poll(async () => (await note.boundingBox())!.width).toBeCloseTo(244 * 1.1, 0);
    await note.click();
    await page.keyboard.press('Delete');
    await expect(note).toHaveCount(0);
    await expect(cell).toHaveText('整理第一章笔记');
    await button('撤销').click();
    await expect(note).toContainText('修改后的目标');
    if (!mobile) {
      await page.getByTitle('新建便签').click();
      await page.mouse.click(1040, 540);
      await expect(editor).toBeFocused();
      await editor.fill('右侧临时备注');
      await editor.press('Escape');
      await expect(note).toHaveCount(1);
      await note.click();
      await page.keyboard.press('ControlOrMeta+c');
      await cell.click();
      await page.keyboard.press('ControlOrMeta+v');
      await expect(note).toHaveCount(2);
      await expect(cell).toHaveText('整理第一章笔记');
      await page.keyboard.down('Alt');
      const source = (await note.first().boundingBox())!;
      await drag(source.x + 40, source.y + 40, 500, 60);
      await page.keyboard.up('Alt');
      await expect(note).toHaveCount(3);
    }
    await expect(page.locator('vite-error-overlay')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    await db.user.delete({ where: { id: user.id } });
    await db.$disconnect();
  }
});
