import { test, expect, type Page } from '@playwright/test';
async function ready(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: '打开', exact: true })).toBeEnabled();
  await expect(page.locator('.busy-overlay')).toHaveCount(0);
}
async function notebook(page: Page, count: number) {
  const data = await page.evaluate(async (count) => {
    const { newNotebook, blankPage } = await import('/src/model.ts' as string);
    return JSON.stringify({
      ...newNotebook(),
      name: 'Interactions',
      pages: Array.from({ length: count }, () => blankPage(400, 600)),
    });
  }, count);
  await page.locator('input[type=file][accept=".pdf,.tixtab"]').setInputFiles({
    name: 'Interactions.tixtab',
    mimeType: 'application/json',
    buffer: Buffer.from(data),
  });
  await expect(page.getByRole('textbox', { name: '文档名称', exact: true })).toHaveValue(
    'Interactions',
  );
}
test('toolbar triggers toggle their panels with mouse and keyboard; other triggers and outside clicks dismiss them', async ({
  page,
}) => {
  await ready(page);
  for (const [trigger, dialog] of [
    ['额外工具', '额外工具'],
    ['草稿', '草稿纸'],
    ['剪贴板历史', '剪贴板历史'],
    ['页面快捷操作', '页面快捷操作'],
  ]) {
    const button = page.getByRole('button', { name: trigger, exact: true });
    const panel = page.getByRole('dialog', { name: dialog, exact: true });
    await button.click();
    await expect(panel).toBeVisible();
    await button.click();
    await expect(panel).toHaveCount(0);
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(panel).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(panel).toHaveCount(0);
  }
  await page.getByRole('button', { name: '额外工具', exact: true }).click();
  await page.getByRole('button', { name: '草稿', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '额外工具', exact: true })).toHaveCount(0);
  await page
    .locator('.paper')
    .first()
    .click({ position: { x: 100, y: 150 } });
  await expect(page.getByRole('dialog', { name: '草稿纸', exact: true })).toHaveCount(0);
});
test('floating insertion tools have six icon buttons in a compact 2 by 3 grid', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('surfacetab.bottomCollapsed', 'false'));
  await ready(page);
  const dock = page.locator('.canvas-container > .insert-dock');
  const buttons = dock.locator(':scope > button');
  await expect(buttons).toHaveCount(6);
  const boxes = await buttons.evaluateAll((elements) =>
    elements.map((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.x, y: b.y, w: b.width, h: b.height, text: (el as HTMLElement).innerText };
    }),
  );
  expect(new Set(boxes.map((b) => Math.round(b.x))).size).toBe(3);
  expect(new Set(boxes.map((b) => Math.round(b.y))).size).toBe(2);
  expect(boxes.every((b) => b.w <= 42.1 && b.h <= 39 && b.text === '')).toBe(true);
});
test('touch scrollbar retains capture far outside the track; release stops and keyboard scrolling still works', async ({
  page,
}) => {
  await ready(page);
  await notebook(page, 60);
  const scroll = page.locator('.page-list');
  const bar = page.getByRole('scrollbar', { name: '页面预览滚动条' });
  await expect(bar).toBeVisible();
  const thumb = (await bar.locator('.vertical-scrollbar-thumb').boundingBox())!;
  const sidebar = (await page.locator('.sidebar').boundingBox())!;
  const card = (await page.locator('.page-card').first().boundingBox())!;
  const leftGap = thumb.x - (card.x + card.width);
  const rightGap = sidebar.x + sidebar.width - 1 - (thumb.x + thumb.width);
  expect(Math.abs(leftGap - rightGap)).toBeLessThan(1);
  const client = await page.context().newCDPSession(page);
  const touch = (type: string, x: number, y: number) =>
    client.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ id: 1, x, y }],
    });
  const x = thumb.x + thumb.width / 2,
    y = thumb.y + thumb.height / 2;
  await touch('touchStart', x, y);
  await expect(bar).toHaveAttribute('data-dragging', 'true');
  await touch('touchMove', x + 180, y + 80);
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(300);
  const first = await scroll.evaluate((el) => el.scrollTop);
  await touch('touchMove', x + 240, y + 140);
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(first + 150);
  await touch('touchEnd', x + 240, y + 140);
  await expect(bar).not.toHaveAttribute('data-dragging', 'true');
  await expect(page.locator('.page-card')).toHaveCount(await page.locator('.page-card').count());
  expect(await page.locator('.page-card').count()).toBeLessThan(15);
  await bar.focus();
  await page.keyboard.press('Home');
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBe(0);
  await page.keyboard.press('End');
  await expect
    .poll(() =>
      scroll.evaluate((el) => Math.abs(el.scrollTop - (el.scrollHeight - el.clientHeight))),
    )
    .toBeLessThan(2);
});
test('blank pages can be repeatedly inserted by clicking the same point', async ({ page }) => {
  await ready(page);
  await notebook(page, 2);
  const add = page
    .getByRole('group', { name: '页面操作', exact: true })
    .getByRole('button', { name: '插入空白页', exact: true });
  const box = (await add.boundingBox())!,
    point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  for (let i = 0; i < 3; i++) {
    await page.mouse.click(point.x, point.y);
    const dialog = page.getByRole('dialog', { name: '插入空白页', exact: true });
    await expect(dialog).toBeVisible();
    const confirm = dialog.getByRole('button', { name: '插入页面', exact: true });
    await expect
      .poll(async () => {
        const r = (await confirm.boundingBox())!;
        return (
          point.x >= r.x && point.x <= r.x + r.width && point.y >= r.y && point.y <= r.y + r.height
        );
      })
      .toBe(true);
    await page.mouse.click(point.x, point.y);
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.sidebar-heading .count')).toContainText(String(3 + i));
  }
});
test('capture drag preserves preview on cancel and inserts the captured pixels on return to the page', async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).dragCalls = [];
    (window as any).dragAction = 'cancel';
    window.surfaceDesktop = {
      ...window.surfaceDesktop!,
      onFullscreen: () => () => {},
      captureDrag: {
        prepare: async (image, locale) => {
          (window as any).dragCalls.push({ image, locale });
          return { ok: true, token: 'capture' };
        },
        start: async (token) => {
          (window as any).dragCalls.push({ token });
          return { ok: true, action: (window as any).dragAction };
        },
        release: async (token) => {
          (window as any).dragCalls.push({ release: token });
        },
      },
    };
  });
  await ready(page);
  await notebook(page, 1);
  await page.getByRole('button', { name: '框选 OCR', exact: true }).click();
  const r = (await page.locator('.paper').first().boundingBox())!;
  await page.mouse.move(r.x + 40, r.y + 60);
  await page.mouse.down();
  await page.mouse.move(r.x + 220, r.y + 190, { steps: 6 });
  await page.mouse.up();
  const preview = page.getByRole('dialog', { name: '截图预览', exact: true });
  await expect(preview).toBeVisible();
  const image = preview.getByAltText('选中区域');
  await expect(image).toHaveAttribute('title', /拖到其它应用/);
  await image.dispatchEvent('dragstart');
  await expect(preview).toBeVisible();
  await expect(page.locator('[data-object-id]')).toHaveCount(0);
  await page.evaluate(() => ((window as any).dragAction = 'insert'));
  await image.dispatchEvent('dragstart');
  await expect(preview).toHaveCount(0);
  await expect(page.locator('[data-object-id]')).toHaveCount(1);
  const calls = await page.evaluate(() => (window as any).dragCalls);
  expect(calls[0].image).toMatch(/^data:image\/png;base64,/);
  expect(calls.filter((c: any) => c.token)).toHaveLength(2);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(page.locator('[data-object-id]')).toHaveCount(0);
});
