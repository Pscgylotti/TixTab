import { expect, test } from '@playwright/test';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';

const { PDFDocument } = createRequire(import.meta.url)('pdf-lib');

test('imports split content dictionaries and extracts inline images from their original streams', async ({
  page,
}) => {
  const doc = await PDFDocument.create(),
    sheet = doc.addPage([100, 100]);
  for (const content of [
    '/P <</MCID',
    '133 >>BDC q 40 0 0',
    '30 10 20 cm BI /W 1 /H 1 /BPC 8 /CS /RGB /F /AHx ID FF0000> EI Q EMC',
    'q 20 0 0 10 60 80 cm BI /W 1 /H 1 /BPC 8 /CS /RGB /F /AHx ID 00',
    'FF00> EI Q',
  ])
    sheet.node.addContentStream(doc.context.register(doc.context.flateStream(content)));
  await page.goto('/');
  const result = await page.evaluate(
    async (bytes) => {
      const { importPdf, destroyPdf } = await import('/src/pdf.ts');
      const { drawPdfOriginalImage } = await import('/src/pdfOriginalImage.ts');
      const { notebook, pdf } = await importPdf(new Uint8Array(bytes), 'split.pdf');
      try {
        const sheet = await pdf.getPage(1),
          viewport = sheet.getViewport({ scale: 1 });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext('2d')!;
        await sheet.render({ canvasContext: ctx, viewport }).promise;
        const rendered = [
          Array.from(ctx.getImageData(20, 60, 1, 1).data),
          Array.from(ctx.getImageData(70, 15, 1, 1).data),
        ];
        const extracted = [];
        for (let i = 0; i < 2; i++) {
          const image = document.createElement('canvas');
          if (!(await drawPdfOriginalImage(pdf, 0, i, image, new AbortController().signal)))
            throw Error('Image missing');
          extracted.push(Array.from(image.getContext('2d')!.getImageData(0, 0, 1, 1).data));
        }
        return { pages: notebook.pages.length, rendered, extracted };
      } finally {
        await destroyPdf(pdf);
      }
    },
    Array.from(await doc.save()),
  );
  expect(result.pages).toBe(1);
  expect(result.rendered).toEqual([
    [255, 0, 0, 255],
    [0, 255, 0, 255],
  ]);
  expect(result.extracted).toEqual(result.rendered);
});

test('imports and renders the supplied local PDF without changing it', async ({ page }) => {
  const path = process.env.TIXTAB_TEST_PDF;
  test.skip(
    !path,
    'Set TIXTAB_TEST_PDF for a local reproduction; no private document is checked in.',
  );
  const bytes = await readFile(path!);
  await page.route('**/__test/local.pdf', (route) =>
    route.fulfill({ contentType: 'application/pdf', body: bytes }),
  );
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { importPdf, destroyPdf } = await import('/src/pdf.ts');
    const bytes = new Uint8Array(await (await fetch('/__test/local.pdf')).arrayBuffer());
    const start = performance.now();
    const { notebook, pdf } = await importPdf(bytes, 'local.pdf');
    const importMs = Math.round(performance.now() - start);
    try {
      const rendered = [];
      for (const number of [
        ...new Set([1, Math.min(20, pdf.numPages), Math.min(21, pdf.numPages), pdf.numPages]),
      ]) {
        const sheet = await pdf.getPage(number);
        const viewport = sheet.getViewport({ scale: 600 / sheet.getViewport({ scale: 1 }).width });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const ctx = canvas.getContext('2d')!;
        await sheet.render({ canvasContext: ctx, viewport }).promise;
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let ink = 0;
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 220 && pixels[i + 3]) ink++;
        rendered.push({ page: number, ink });
        if (number === 20) {
          canvas.id = 'local-pdf-render';
          document.body.append(canvas);
        }
      }
      return { pages: notebook.pages.length, importMs, rendered };
    } finally {
      await destroyPdf(pdf);
    }
  });
  expect(result.pages).toBeGreaterThan(0);
  for (const rendered of result.rendered) expect(rendered.ink).toBeGreaterThan(0);
  console.log('Local PDF reproduction:', JSON.stringify(result));
  if (await page.locator('#local-pdf-render').count())
    await page.locator('#local-pdf-render').screenshot({ path: '.cache/local-pdf-page20.png' });
});
