import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
const { PDFDocument, StandardFonts } = createRequire(import.meta.url)('pdf-lib');

test('right margin previews the final caret and tracks the visual row throughout a drag', async ({
  page,
}) => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const sheet = pdf.addPage([595, 842]);
  sheet.drawText('Author(s)', { x: 90, y: 770, size: 18, font });
  const lines = [
    'First paragraph line',
    'Second line that extends much farther',
    'Third',
    'Fourth line',
    'Fifth',
  ];
  for (let i = 0; i < lines.length; i++) {
    const y = 730 - i * 18;
    sheet.drawText(String(i + 1), { x: 35, y, size: 8, font });
    sheet.drawText(lines[i], { x: 90, y, size: 14, font });
  }
  await page.goto('/');
  await expect(page.getByRole('button', { name: '打开', exact: true })).toBeEnabled();
  await page.locator('input[type=file]').setInputFiles({
    name: 'ragged-lines.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await pdf.save()),
  });
  await expect(page.getByRole('textbox', { name: '文档名称' })).toHaveValue('ragged-lines');
  await page.getByRole('button', { name: '选文', exact: true }).click();
  const layer = page.locator('.textLayer').first();
  const title = layer.locator('.pdf-text-run').filter({ hasText: 'Author(s)' }).first();
  await title.scrollIntoViewIfNeeded();
  const closing = await title.evaluate((s) => {
    const t = s.firstChild as Text,
      range = document.createRange(),
      end = t.data.indexOf(')') + 1;
    range.setStart(t, end - 1);
    range.setEnd(t, end);
    const r = range.getBoundingClientRect();
    return { x: r.x, width: r.width, y: r.top + r.height / 2 };
  });
  for (const x of [
    closing.x + closing.width * 0.8,
    closing.x + closing.width + 3,
    closing.x + closing.width + 8,
  ]) {
    await page.mouse.move(x, closing.y);
    await expect
      .poll(async () => {
        const caret = await page.locator('.pdf-selection-caret').boundingBox({ timeout: 2000 });
        return Math.abs((caret?.x ?? 0) - (closing.x + closing.width));
      })
      .toBeLessThan(1);
  }

  const rows = await Promise.all(
    lines.map((text) =>
      layer
        .locator('.pdf-text-run')
        .filter({ hasText: text })
        .first()
        .evaluate((el) => {
          const r = el.getBoundingClientRect();
          return { x: r.x, end: r.right, y: r.y + r.height / 2, text: el.firstChild!.textContent! };
        }),
    ),
  );
  const right = Math.max(...rows.map((row) => row.end)) + 55;
  const focus = () =>
    page.evaluate(() => {
      const selection = getSelection()!;
      return [selection.focusNode?.textContent, selection.focusOffset];
    });
  const check = async (row: (typeof rows)[number]) => {
    expect(await focus()).toEqual([row.text, row.text.trimEnd().length]);
  };
  await page.mouse.move(rows[0].x + 1, rows[0].y);
  await page.mouse.down();
  await page.mouse.move(right, rows[0].y);
  for (const row of rows) {
    await page.mouse.move(right, row.y);
    await check(row);
  }
  await page.mouse.move(right, rows[2].y);
  const split = (rows[2].y + rows[3].y) / 2;
  for (const offset of [-0.5, 0.5, -0.5, 0.5]) {
    await page.mouse.move(right, split + offset);
    await check(rows[2]);
  }
  await page.mouse.move(right, rows[3].y);
  await page.mouse.move(right, split - 0.5);
  await page.mouse.up();
  await check(rows[3]);
  await page.getByRole('button', { name: '关闭划词工具' }).click();
  await page.mouse.move(rows[4].x + 1, rows[4].y);
  await page.mouse.down();
  await page.mouse.move(right, rows[1].y);
  await page.mouse.up();
  await check(rows[1]);
});
