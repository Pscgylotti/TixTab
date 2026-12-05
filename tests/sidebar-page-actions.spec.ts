import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const { PDFDocument } = createRequire(import.meta.url)('pdf-lib');

async function open(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: '打开', exact: true })).toBeEnabled();
  const data = await page.evaluate(async () => {
    const { newNotebook, blankPage } = await import('/src/model.ts' as string);
    const n = newNotebook();
    n.name = 'Sidebar batch';
    n.pages = Array.from({ length: 5 }, (_, i) => ({
      ...blankPage(400 + i * 10, 600),
      id: `p${i}`,
      reviews: [
        { id: `r${i}`, text: `Review ${i}`, region: { x: 20, y: 20, width: 40, height: 40 } },
      ],
    }));
    n.bookmarks = n.pages.map((p: any, i: number) => ({
      id: `b${i}`,
      pageId: p.id,
      title: `Bookmark ${i}`,
    }));
    return JSON.stringify(n);
  });
  await page.locator('input[type=file][accept=".pdf,.tixtab"]').setInputFiles({
    name: 'Sidebar batch.tixtab',
    mimeType: 'application/json',
    buffer: Buffer.from(data),
  });
  await expect(page.getByRole('textbox', { name: '文档名称', exact: true })).toHaveValue(
    'Sidebar batch',
  );
  await expect(page.locator('.busy-overlay')).toHaveCount(0);
  await page.getByRole('button', { name: '页面选择模式', exact: true }).click();
}
const toolbar = (page: Page) => page.getByRole('group', { name: '页面操作', exact: true });
async function select(page: Page, numbers = [2, 4]) {
  for (const n of numbers)
    await page.getByRole('option', { name: `第 ${n} 页`, exact: true }).click();
  await expect(page.locator('.sidebar-heading .count')).toContainText(`${numbers.length} /`);
}
async function menu(page: Page, number = 2) {
  await page
    .getByRole('option', { name: `第 ${number} 页`, exact: true })
    .click({ button: 'right' });
  return page.getByRole('menu');
}
async function saved(page: Page) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: '保存工程', exact: true }).click();
  return JSON.parse(await readFile((await (await pending).path())!, 'utf8'));
}
const ids = (n: any) => n.pages.map((p: any) => p.id);

test('sidebar deletion targets the selection, confirms its range and restores all pages/bookmarks with one undo', async ({
  page,
}) => {
  await open(page);
  const actions = toolbar(page);
  await expect(actions.getByRole('button', { name: '删除所选页面', exact: true })).toBeDisabled();
  await expect(actions.getByRole('button', { name: '创建所选页副本', exact: true })).toBeDisabled();
  await select(page);
  await actions.getByRole('button', { name: '删除所选页面', exact: true }).click();
  const confirm = page.getByRole('alertdialog', { name: '删除页面', exact: true });
  await expect(confirm).toContainText('删除所选 2 页');
  await expect(confirm).toContainText('已选页码：2, 4');
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  expect(ids(await saved(page))).toEqual(['p0', 'p1', 'p2', 'p3', 'p4']);
  await actions.getByRole('button', { name: '删除所选页面', exact: true }).click();
  await confirm.getByRole('button', { name: '确认删除', exact: true }).click();
  const removed = await saved(page);
  expect(ids(removed)).toEqual(['p0', 'p2', 'p4']);
  expect(removed.bookmarks.map((b: any) => b.pageId)).toEqual(['p0', 'p2', 'p4']);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  const restored = await saved(page);
  expect(ids(restored)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4']);
  expect(restored.pages[3].reviews[0].text).toBe('Review 3');
  expect(restored.bookmarks).toHaveLength(5);
  await page.getByRole('button', { name: '重做', exact: true }).click();
  expect(ids(await saved(page))).toEqual(['p0', 'p2', 'p4']);
  await page
    .getByRole('group', { name: '页面批量选择' })
    .getByRole('button', { name: '全选', exact: true })
    .click();
  await expect(actions.getByRole('button', { name: '删除所选页面', exact: true })).toBeDisabled();
  await expect(
    (await menu(page, 1)).getByRole('menuitem', { name: '删除所选页面' }),
  ).toBeDisabled();
});

test('duplicate and move handle non-contiguous selections; an unselected context target becomes the sole selection', async ({
  page,
}) => {
  await open(page);
  await select(page);
  await toolbar(page).getByRole('button', { name: '创建所选页副本', exact: true }).click();
  await expect(page.locator('.busy-overlay')).toHaveCount(0);
  const duplicated = await saved(page);
  expect(duplicated.pages.map((p: any) => p.width)).toEqual([400, 410, 420, 430, 410, 430, 440]);
  expect(new Set(ids(duplicated)).size).toBe(7);
  expect(duplicated.pages[4].reviews[0].id).not.toBe('r1');
  await expect(page.locator('.sidebar-heading .count')).toContainText('2 / 7');
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await select(page);
  await (await menu(page)).getByRole('menuitem', { name: '下移', exact: true }).click();
  expect(ids(await saved(page))).toEqual(['p0', 'p2', 'p1', 'p4', 'p3']);
  await (await menu(page, 3)).getByRole('menuitem', { name: '上移', exact: true }).click();
  expect(ids(await saved(page))).toEqual(['p0', 'p1', 'p2', 'p3', 'p4']);
  await (await menu(page, 3)).getByRole('menuitem', { name: '删除所选页面', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toContainText('删除第 3 页');
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: '确认删除', exact: true })
    .click();
  expect(ids(await saved(page))).toEqual(['p0', 'p1', 'p3', 'p4']);
  await page.getByRole('button', { name: '页面选择模式', exact: true }).click();
  await toolbar(page).getByRole('button', { name: '复制当前页', exact: true }).click();
  await expect(page.locator('.busy-overlay')).toHaveCount(0);
  expect((await saved(page)).pages).toHaveLength(5);
});

test('rotate, crop and extract default to the selected pages', async ({ page }) => {
  await open(page);
  await select(page);
  await (await menu(page)).getByRole('menuitem', { name: '旋转页面', exact: true }).click();
  const rotate = page.getByRole('dialog', { name: '旋转页面', exact: true });
  await expect(rotate.getByRole('combobox', { name: '作用范围' })).toHaveValue('selected');
  await expect(rotate).toContainText('已选页码：2, 4');
  await rotate.getByRole('button', { name: '顺时针 90°', exact: true }).click();
  await rotate.getByRole('button', { name: '应用修改', exact: true }).click();
  await expect(rotate).toHaveCount(0);
  expect((await saved(page)).pages.map((p: any) => p.width)).toEqual([400, 600, 420, 600, 440]);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await (await menu(page)).getByRole('menuitem', { name: '裁剪页面', exact: true }).click();
  const crop = page.getByRole('dialog', { name: '裁剪页面', exact: true });
  await expect(crop.getByRole('combobox', { name: '作用范围' })).toHaveValue('selected');
  await crop.getByRole('spinbutton').first().fill('10');
  await crop.getByRole('button', { name: '应用修改', exact: true }).click();
  await expect(crop).toHaveCount(0);
  expect((await saved(page)).pages.map((p: any) => p.width)).toEqual([400, 369, 420, 387, 440]);
  await (await menu(page)).getByRole('menuitem', { name: '拆分 / 提取 PDF', exact: true }).click();
  const split = page.getByRole('dialog', { name: '拆分 / 提取 PDF', exact: true });
  await expect(split.getByRole('combobox', { name: '作用范围' })).toHaveValue('selected');
  const download = page.waitForEvent('download');
  await split.getByRole('button', { name: '导出', exact: true }).click();
  const pdf = await PDFDocument.load(await readFile((await (await download).path())!));
  expect(pdf.getPageCount()).toBe(2);
  expect(pdf.getPages().map((p) => Math.round(p.getWidth()))).toEqual([369, 387]);
});

test('clipboard paste and blank insertion use the last selected page as their insertion point', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page);
  await select(page);
  await (
    await menu(page)
  )
    .getByRole('menuitem', { name: '复制所选页面到剪贴板', exact: true })
    .click();
  await expect(page.locator('.toast')).toContainText('已复制 2 页');
  await toolbar(page).getByRole('button', { name: '粘贴页面', exact: true }).click();
  await expect(page.locator('.busy-overlay')).toHaveCount(0);
  expect((await saved(page)).pages.map((p: any) => p.width)).toEqual([
    400, 410, 420, 430, 410, 430, 440,
  ]);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await toolbar(page).getByRole('button', { name: '插入空白页', exact: true }).click();
  await page
    .getByRole('dialog', { name: '插入空白页', exact: true })
    .getByRole('button', { name: '插入页面', exact: true })
    .click();
  const inserted = await saved(page);
  expect(inserted.pages.map((p: any) => p.width)).toEqual([400, 410, 420, 430, 430, 440]);
  expect(inserted.pages[4].reviews ?? []).toHaveLength(0);
});
