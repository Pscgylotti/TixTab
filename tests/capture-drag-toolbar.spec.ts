import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
test('isolated capture toolbar accepts left/right drops and sends only its capability and action', async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).drops = [];
    (window as any).captureDrag = {
      drop: (token: string, action: string) => (window as any).drops.push({ token, action }),
    };
  });
  await page.route('http://capture.test/**', async (route) => {
    const script = route.request().url().endsWith('capture-drag-toolbar.js');
    await route.fulfill({
      contentType: script ? 'application/javascript' : 'text/html',
      body: await readFile(
        script ? 'electron/capture-drag-toolbar.js' : 'electron/capture-drag.html',
      ),
    });
  });
  await page.setViewportSize({ width: 720, height: 64 });
  await page.goto('http://capture.test/capture-drag.html?token=test-capability&lang=zh-CN');
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  for (const [name, action] of [
    ['取消拖动', 'cancel'],
    ['拖到此处插入当前页', 'insert'],
  ]) {
    const button = page.getByRole('button', { name, exact: true });
    await button.dispatchEvent('dragover', { dataTransfer });
    await expect(button).toHaveAttribute('data-over', 'true');
    await button.dispatchEvent('drop', { dataTransfer });
    await expect
      .poll(() => page.evaluate(() => (window as any).drops.at(-1)))
      .toEqual({ token: 'test-capability', action });
    await expect(button).not.toHaveAttribute('data-over', 'true');
  }
  await page.screenshot({ path: '.cache/capture-drag-toolbar.png' });
});
