import { test, expect, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
const { PDFDocument, StandardFonts } = createRequire(import.meta.url)('pdf-lib');
async function prepare(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem(
      'surfacetab.providers.v1.translation',
      JSON.stringify({
        selected: 'local-service',
        profiles: { 'local-service': { fallback: false } },
      }),
    );
    localStorage.setItem('surfacetab.recentTranslationTargets', '["fr","ja","en"]');
    localStorage.setItem(
      'surfacetab.providers.v1.speech',
      JSON.stringify({ selected: 'system', profiles: {} }),
    );
    (window as any).spoken = [];
    (window as any).SpeechSynthesisUtterance = class {
      text: string;
      constructor(text: string) {
        this.text = text;
      }
    };
    speechSynthesis.getVoices = () => [
      { lang: 'en-US', localService: true } as SpeechSynthesisVoice,
    ];
    speechSynthesis.speak = (utterance) => (window as any).spoken.push(utterance.text);
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: '打开', exact: true })).toBeEnabled();
  const pdf = await PDFDocument.create(),
    font = await pdf.embedFont(StandardFonts.Helvetica);
  const p = pdf.addPage([595, 842]);
  p.drawText('First selection', { x: 100, y: 600, size: 24, font });
  p.drawText('Second selection', { x: 100, y: 500, size: 24, font });
  await page.locator('input[type=file][accept=".pdf,.tixtab"]').setInputFiles({
    name: 'translate.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await pdf.save()),
  });
  await expect(page.locator('.busy-overlay')).toHaveCount(0);
  await page.getByRole('button', { name: '选文', exact: true }).click();
}
async function select(page: Page, text: string) {
  const span = page.locator('.textLayer span').filter({ hasText: text }).first();
  await expect(span).toBeVisible();
  await span.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  });
  await expect(page.getByRole('button', { name: '翻译', exact: true })).toBeVisible();
}
test('one icon click translates with the saved direction and shows only results and a read-aloud button', async ({
  page,
}) => {
  const calls: any[] = [];
  await page.route('http://127.0.0.1:8765/translate', (route) => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: { translation: 'Bonjour, lecture fluide.' } });
  });
  await prepare(page);
  await select(page, 'First selection');
  const translate = page.getByRole('button', { name: '翻译', exact: true });
  await expect(translate).toHaveText('');
  await translate.click();
  const panel = page.getByRole('dialog', { name: '划词翻译', exact: true });
  await expect(panel.locator('.translation-result')).toHaveText('Bonjour, lecture fluide.');
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ text: 'First selection', target: 'fr' });
  await expect(panel.getByRole('button')).toHaveCount(1);
  await expect(
    panel.locator('select,.translation-source,.translation-heading,.translation-footer'),
  ).toHaveCount(0);
  await panel.getByRole('button', { name: '朗读译文' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).spoken))
    .toEqual(['Bonjour, lecture fluide.']);
  await panel.getByRole('button', { name: '停止朗读' }).click();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  // Same settings are reused after a new selection, without reopening configuration.
  await select(page, 'Second selection');
  await page.getByRole('button', { name: '翻译', exact: true }).click();
  await expect(panel.locator('.translation-result')).toHaveText('Bonjour, lecture fluide.');
  expect(calls[1].target).toBe('fr');
});
test('selection changes abort stale results; long translations stay small, scrollable and outside selected text', async ({
  page,
}) => {
  let finishFirst: (() => void) | undefined;
  await page.route('http://127.0.0.1:8765/translate', async (route) => {
    if (route.request().postDataJSON().text.startsWith('First'))
      await new Promise<void>((resolve) => {
        finishFirst = resolve;
      });
    await route
      .fulfill({
        json: {
          translation: route.request().postDataJSON().text.startsWith('First')
            ? 'stale'
            : 'Translated result.\n'.repeat(80),
        },
      })
      .catch(() => {});
  });
  await prepare(page);
  await select(page, 'First selection');
  await page.getByRole('button', { name: '翻译', exact: true }).click();
  await expect.poll(() => !!finishFirst).toBe(true);
  await select(page, 'Second selection');
  finishFirst!();
  await page.getByRole('button', { name: '翻译', exact: true }).click();
  const panel = page.getByRole('dialog', { name: '划词翻译', exact: true });
  await expect(panel.locator('.translation-result')).toContainText('Translated result.');
  await expect(panel).not.toContainText('stale');
  await expect
    .poll(() =>
      panel.evaluate((el) => {
        const r = el.getBoundingClientRect(),
          s = getSelection()!.getRangeAt(0).getBoundingClientRect();
        return (
          r.width <= 321 &&
          r.height <= 240 &&
          !(r.left < s.right && r.right > s.left && r.top < s.bottom && r.bottom > s.top)
        );
      }),
    )
    .toBe(true);
  expect(
    await panel.locator('.translation-result').evaluate((el) => el.scrollHeight > el.clientHeight),
  ).toBe(true);
  await page.getByRole('button', { name: '实验性夜间模式', exact: true }).click();
  await page.setViewportSize({ width: 560, height: 900 });
  await expect(panel).toBeInViewport();
  await page.screenshot({ path: '.cache/selection-translation-night.png' });
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
});
