import { expect, test } from '@playwright/test';

test('panning continuous pages over a draft paints newly exposed ink on both sides of a page break', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: '打开', exact: true })).toBeEnabled();
  const source = await page.evaluate(async () => {
    const { newNotebook, blankPage } = await import('/src/model.ts' as string);
    const notebook = newNotebook();
    notebook.name = 'Dense draft pages';
    const image = document.createElement('canvas');
    image.width = image.height = 4;
    image.getContext('2d')!.fillRect(0, 0, 4, 4);
    const data = image.toDataURL();
    notebook.pages = Array.from({ length: 2 }, (_, p) => {
      const sheet = blankPage(540, 2200);
      sheet.strokes = Array.from({ length: 300 }, (_, i) => ({
        id: `stroke-${p}-${i}`,
        tool: 'pen',
        color: i === 275 ? '#db3749' : '#263764',
        size: 3,
        points: [
          [110, 20 + 7 * i, 0.5],
          [140, 20 + 7 * i, 0.5],
        ],
      }));
      sheet.images = [
        { id: 'marker-' + p, kind: 'image', x: 160, y: 1945, width: 24, height: 24, data },
      ];
      return sheet;
    });
    return JSON.stringify(notebook);
  });
  await page.locator('input[type=file]').setInputFiles({
    name: 'Dense draft pages.tixtab',
    mimeType: 'application/json',
    buffer: Buffer.from(source),
  });
  await expect(page.getByRole('textbox', { name: '文档名称' })).toHaveValue('Dense draft pages');
  await page.getByRole('button', { name: '连续页面预览', exact: true }).click();
  await page.getByRole('button', { name: '草稿', exact: true }).click();
  await page.getByRole('button', { name: '进入草稿模式', exact: true }).click();
  await page.keyboard.press('Escape');
  const view = page.locator('.reading-seamless');
  const paper = (i: number) => view.locator(`.reading-card[data-page-index="${i}"] .reading-paper`);
  const marker = (i: number) => paper(i).locator('.reading-ink path[fill="#db3749"]');
  await expect(paper(0).locator('.reading-ink path').first()).toBeAttached();
  const area = (await view.boundingBox())!;
  while ((await paper(0).boundingBox())!.height < area.height * 2.5)
    await page.getByRole('button', { name: '放大', exact: true }).click();
  async function bringToCenter(i: number, paperY: number) {
    const p = (await paper(i).boundingBox())!;
    const delta = p.y + (p.height * paperY) / 2200 - (area.y + area.height / 2);
    await view.dispatchEvent('wheel', { deltaY: delta, cancelable: true });
    await expect
      .poll(async () => {
        const moved = (await paper(i).boundingBox())!;
        return Math.abs(moved.y + (moved.height * paperY) / 2200 - (area.y + area.height / 2));
      })
      .toBeLessThan(2);
  }
  await bringToCenter(0, 400);
  await expect(marker(0)).toHaveCount(0);
  await bringToCenter(0, 1945);
  await expect(marker(0)).toBeVisible();
  await expect(paper(0).locator('[data-object-id="marker-0"]')).toBeVisible();
  await bringToCenter(1, 1945);
  await expect(marker(1)).toBeVisible();
  await bringToCenter(1, 150);
  await expect(marker(1)).toHaveCount(0);
  await bringToCenter(0, 1945);
  await expect(marker(0)).toBeVisible();
});
