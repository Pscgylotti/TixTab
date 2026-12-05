import { test, expect, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
const { PDFDocument, StandardFonts } = createRequire(import.meta.url)('pdf-lib');

async function swipe(page: Page, dx: number, dy = 0, cancel = false) {
  await page.locator('.presentation-view').evaluate(
    (el, { dx, dy, cancel }) => {
      const view = el.querySelector<HTMLElement>('.surface,.reading-view')!;
      view.setPointerCapture = () => {};
      const base = {
        pointerId: 91,
        pointerType: 'touch',
        clientX: 600,
        clientY: 450,
        bubbles: true,
        cancelable: true,
      };
      view.dispatchEvent(new PointerEvent('pointerdown', base));
      view.dispatchEvent(
        new PointerEvent('pointermove', { ...base, clientX: 600 + dx, clientY: 450 + dy }),
      );
      view.dispatchEvent(
        new PointerEvent(cancel ? 'pointercancel' : 'pointerup', {
          ...base,
          clientX: 600 + dx,
          clientY: 450 + dy,
        }),
      );
    },
    { dx, dy, cancel },
  );
}
async function trackpad(page: Page, deltas: number[], deltaMode = 0) {
  await page.locator('.presentation-view .surface,.presentation-view .reading-view').evaluate(
    (el, { deltas, deltaMode }) => {
      for (const deltaX of deltas)
        el.dispatchEvent(
          new WheelEvent('wheel', {
            bubbles: true,
            cancelable: true,
            deltaX,
            deltaY: 0,
            deltaMode,
          }),
        );
    },
    { deltas, deltaMode },
  );
}

for (const mode of ['single', 'continuous', 'dual'] as const) {
  test(`${mode}: centered read-only fullscreen, gestures and original view restoration`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');
    await expect(page.getByRole('button', { name: '打开', exact: true })).toBeEnabled();
    const pdf = await PDFDocument.create(),
      font = await pdf.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < 5; i++)
      pdf.addPage([600, 800]).drawText(`Presentation ${i + 1}`, { x: 60, y: 700, size: 28, font });
    await page.locator('input[type=file]').setInputFiles({
      name: 'Presentation.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(await pdf.save()),
    });
    await expect(page.getByRole('textbox', { name: '文档名称', exact: true })).toHaveValue(
      'Presentation',
    );
    await expect(page.locator('.busy-overlay')).toHaveCount(0);
    await page
      .getByRole('button', {
        name: mode === 'single' ? '单页标注' : mode === 'dual' ? '双页预览' : '连续页面预览',
        exact: true,
      })
      .click();
    const editor = page.locator(mode === 'single' ? '#root .surface' : '#root .reading-view');
    await editor.evaluate((el) => {
      const r = el.getBoundingClientRect();
      el.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: -Math.log(1.5 / Number((el as HTMLElement).dataset.viewZoom)) / 0.008,
          clientX: r.left + r.width / 2,
          clientY: r.top + r.height / 2,
        }),
      );
    });
    await expect
      .poll(async () => Number(await editor.getAttribute('data-view-zoom')))
      .toBeCloseTo(1.5);
    if (mode === 'single') {
      await editor.evaluate((el) =>
        el.dispatchEvent(
          new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: 35, deltaY: 90 }),
        ),
      );
      await expect
        .poll(async () => Number(await editor.getAttribute('data-pan-y')))
        .toBeLessThan(-80);
    } else
      await editor.evaluate((el) => {
        el.scrollTop = 180;
      });
    const position = () =>
      editor.evaluate(
        (el, mode) =>
          mode === 'single'
            ? [Number((el as HTMLElement).dataset.panX), Number((el as HTMLElement).dataset.panY)]
            : [el.scrollLeft, el.scrollTop],
        mode,
      );
    const before = await position();
    const enter = page.getByRole('button', { name: '展示全屏', exact: true });
    const quick = (await page
      .getByRole('button', { name: '页面快捷操作', exact: true })
      .boundingBox())!;
    const button = (await enter.boundingBox())!;
    const keyboard = (await page
      .getByRole('button', { name: '屏幕键盘', exact: true })
      .boundingBox())!;
    expect(button.x).toBeGreaterThan(quick.x);
    expect(button.x + button.width).toBeLessThanOrEqual(keyboard.x);
    await enter.click();
    const display = page.locator('.presentation-view');
    await expect(display).toBeVisible();
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
    await expect(page.locator('#root')).toHaveAttribute('inert', '');
    // Use synthetic keys so this checks renderer cancellation without closing the browser.
    expect(
      await display.evaluate((el) => {
        const close = new KeyboardEvent('keydown', {
          key: 'F4',
          altKey: true,
          bubbles: true,
          cancelable: true,
        });
        el.dispatchEvent(close);
        return close.defaultPrevented;
      }),
    ).toBe(false);
    await expect(enter).toBeHidden();
    expect(await display.boundingBox()).toEqual({ x: 0, y: 0, width: 1440, height: 960 });
    await expect(display.locator('.pdf-layer,.reading-pdf').first()).toBeVisible();
    const surface = display.locator('.surface,.reading-view');
    const fit = Number(await surface.getAttribute('data-view-zoom'));
    await surface.evaluate((el, fit) => {
      const r = el.getBoundingClientRect();
      el.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: -Math.log(4) / 0.008,
          clientX: r.left + r.width / 2,
          clientY: r.top + r.height / 2,
        }),
      );
    }, fit);
    await expect
      .poll(async () => Number(await display.getAttribute('data-view-zoom')))
      .toBeCloseTo(fit * 4);
    await swipe(page, -120);
    if (mode !== 'continuous') await expect(display).toHaveAttribute('data-page-index', '0');
    await trackpad(page, [100, 80, 60]);
    if (mode !== 'continuous') await expect(display).toHaveAttribute('data-page-index', '0');
    await surface.evaluate((el) => {
      const r = el.getBoundingClientRect();
      el.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: Math.log(4) / 0.008,
          clientX: r.left + r.width / 2,
          clientY: r.top + r.height / 2,
        }),
      );
    });
    await expect
      .poll(async () => Number(await display.getAttribute('data-view-zoom')))
      .toBeCloseTo(fit);
    // A completed pinch must never become a page-turn swipe.
    await surface.evaluate((el) => {
      el.setPointerCapture = () => {};
      const event = (type: string, id: number, x: number) =>
        el.dispatchEvent(
          new PointerEvent(type, {
            pointerId: id,
            pointerType: 'touch',
            clientX: x,
            clientY: 400,
            bubbles: true,
            cancelable: true,
          }),
        );
      event('pointerdown', 40, 500);
      event('pointerdown', 41, 700);
      event('pointermove', 40, 450);
      event('pointermove', 41, 750);
      event('pointerup', 40, 450);
      event('pointerup', 41, 750);
    });
    await expect
      .poll(async () => Number(await display.getAttribute('data-view-zoom')))
      .toBeCloseTo(fit * 1.5);
    await surface.evaluate((el) => {
      const r = el.getBoundingClientRect();
      el.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: Math.log(1.5) / 0.008,
          clientX: r.left + r.width / 2,
          clientY: r.top + r.height / 2,
        }),
      );
    });
    await expect
      .poll(async () => Number(await display.getAttribute('data-view-zoom')))
      .toBeCloseTo(fit);
    if (mode !== 'continuous') {
      await trackpad(page, [20, 20]);
      await expect(display).toHaveAttribute('data-page-index', '0');
      await trackpad(page, [30, 90, 75, 55]);
      await expect(display).toHaveAttribute('data-page-index', mode === 'dual' ? '2' : '1');
      // A quiet interval separates two physical trackpad gestures.
      await page.waitForTimeout(230);
      await trackpad(page, [-80, -60, -40]);
      await expect(display).toHaveAttribute('data-page-index', '0');
      await page.waitForTimeout(230);
      await trackpad(page, [4], 1);
      await expect(display).toHaveAttribute('data-page-index', mode === 'dual' ? '2' : '1');
      await page.waitForTimeout(230);
      await trackpad(page, [-4], 1);
      await expect(display).toHaveAttribute('data-page-index', '0');
      await display.locator('.presentation-stage').evaluate(async (el) => {
        await Promise.all(
          el.getAnimations().map((animation) => animation.finished.catch(() => {})),
        );
      });
      const papers = display.locator('.paper,.reading-paper');
      const rects = await papers.evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, right: r.right, bottom: r.bottom };
        }),
      );
      expect(Math.abs((rects[0].x + rects.at(-1)!.right) / 2 - 720)).toBeLessThan(2);
      await swipe(page, -200, 0, true);
      await expect(display).toHaveAttribute('data-page-index', '0');
      await swipe(page, -200, 260);
      await expect(display).toHaveAttribute('data-page-index', '0');
      await swipe(page, -200);
      await expect(display).toHaveAttribute('data-page-index', mode === 'dual' ? '2' : '1');
      expect(
        await display.locator('.presentation-stage').evaluate((el) => el.getAnimations().length),
      ).toBe(1);
      await page.keyboard.press('ArrowRight');
      await expect(display).toHaveAttribute('data-page-index', mode === 'dual' ? '4' : '2');
      await page.keyboard.press('ArrowLeft');
      await expect(display).toHaveAttribute('data-page-index', mode === 'dual' ? '2' : '1');
      if (mode === 'dual') {
        await page.keyboard.press('ArrowRight');
        await expect(display.locator('.reading-paper')).toHaveCount(1);
        await page.keyboard.press('ArrowRight');
        await expect(display).toHaveAttribute('data-page-index', '4');
      }
    } else {
      const scroll = display.locator('.reading-view');
      await swipe(page, 0, -550);
      await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(500);
      await page.mouse.move(700, 400);
      await page.mouse.wheel(0, 1300);
      await expect
        .poll(async () => Number(await display.getAttribute('data-page-index')))
        .toBeGreaterThan(0);
      expect(await display.locator('.reading-card').count()).toBeLessThan(5);
    }
    await page.keyboard.press('Delete');
    await page.keyboard.press('Control+z');
    await display.dblclick({ position: { x: 200, y: 200 } });
    await expect(display).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
    await expect(enter).toBeVisible();
    await expect
      .poll(async () => Number(await editor.getAttribute('data-view-zoom')))
      .toBeCloseTo(1.5);
    await expect.poll(position).toEqual(before);
    const notebook = await page.evaluate(
      async () =>
        (await (await import('/src/workspaceStore.ts' as string)).bootstrapWorkspace()).notebook,
    );
    expect(notebook.pages).toHaveLength(5);
    expect(notebook.pages.flatMap((p: any) => p.strokes)).toHaveLength(0);
    expect(errors).toEqual([]);
  });
}

test('presentation preserves an existing window fullscreen and exits on touch double tap or host exit', async ({
  page,
}) => {
  await page.addInitScript(() => {
    let active = true;
    const subscribers = new Set<(value: boolean) => void>();
    (window as any).__fullscreenWrites = [];
    (window as any).__hostExit = () => {
      active = false;
      subscribers.forEach((fn) => fn(false));
    };
    (window as any).surfaceDesktop = {
      fullscreenState: async (value?: boolean) => {
        if (value !== undefined) {
          active = value;
          (window as any).__fullscreenWrites.push(value);
          subscribers.forEach((fn) => fn(active));
        }
        return active;
      },
      onFullscreen: (fn: (value: boolean) => void) => {
        subscribers.add(fn);
        return () => subscribers.delete(fn);
      },
    };
  });
  await page.goto('/');
  const enter = page.getByRole('button', { name: '展示全屏', exact: true });
  await enter.click();
  await swipe(page, 0);
  await swipe(page, 0);
  await expect(page.locator('.presentation-view')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__fullscreenWrites)).toEqual([]);
  await enter.click();
  await expect(page.locator('.presentation-view')).toBeVisible();
  await page.evaluate(() => (window as any).__hostExit());
  await expect(page.locator('.presentation-view')).toHaveCount(0);
  await enter.click();
  await expect.poll(() => page.evaluate(() => (window as any).__fullscreenWrites)).toEqual([true]);
  await page.keyboard.press('Escape');
  await expect(page.locator('.presentation-view')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__fullscreenWrites)).toEqual([true, false]);
});

test('fullscreen keep-awake defaults on, syncs to desktop, persists opt-out and is translated', async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as any).__awakeWrites = [];
    (window as any).surfaceDesktop = {
      onFullscreen: () => () => {},
      setFullscreenKeepAwake: async (enabled: boolean) => {
        (window as any).__awakeWrites.push(enabled);
        return enabled;
      },
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  const setting = page.getByRole('checkbox', { name: '全屏时保持屏幕唤醒', exact: true });
  await expect(setting).toBeChecked();
  await expect.poll(() => page.evaluate(() => (window as any).__awakeWrites.at(-1))).toBe(true);
  await setting.uncheck();
  await expect.poll(() => page.evaluate(() => (window as any).__awakeWrites.at(-1))).toBe(false);
  await page.reload();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await expect(setting).not.toBeChecked();
  await expect.poll(() => page.evaluate(() => (window as any).__awakeWrites.at(-1))).toBe(false);
  await page.getByLabel('界面语言 / Interface language').selectOption('en');
  const english = page.getByRole('checkbox', {
    name: 'Keep screen awake in fullscreen',
    exact: true,
  });
  await expect(english).not.toBeChecked();
  await english.check();
  await expect.poll(() => page.evaluate(() => (window as any).__awakeWrites.at(-1))).toBe(true);
  await page.reload();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(english).toBeChecked();
});

test('browser fullscreen wake locks are released on exit, including a late request', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const state = ((window as any).__wakeLocks = {
      requested: 0,
      released: 0,
      delayed: false,
      resolve: null as null | (() => void),
    });
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request: async () => {
          state.requested++;
          if (state.delayed)
            await new Promise<void>((resolve) => {
              state.resolve = resolve;
            });
          const lock = new EventTarget();
          return Object.assign(lock, {
            release: async () => {
              state.released++;
              lock.dispatchEvent(new Event('release'));
            },
          });
        },
      },
    });
  });
  await page.goto('/');
  const enter = page.getByRole('button', { name: '展示全屏', exact: true });
  await expect(enter).toBeEnabled();
  expect(await page.evaluate(() => (window as any).__wakeLocks.requested)).toBe(0);
  await enter.click();
  await expect.poll(() => page.evaluate(() => (window as any).__wakeLocks.requested)).toBe(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('.presentation-view')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).__wakeLocks.released)).toBe(1);
  await page.evaluate(() => ((window as any).__wakeLocks.delayed = true));
  await enter.click();
  await expect.poll(() => page.evaluate(() => (window as any).__wakeLocks.requested)).toBe(2);
  await page.keyboard.press('Escape');
  await expect(page.locator('.presentation-view')).toHaveCount(0);
  await page.evaluate(() => (window as any).__wakeLocks.resolve());
  await expect.poll(() => page.evaluate(() => (window as any).__wakeLocks.released)).toBe(2);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('checkbox', { name: '全屏时保持屏幕唤醒', exact: true }).uncheck();
  await page
    .getByRole('dialog', { name: '设置与笔诊断' })
    .getByRole('button', { name: '关闭', exact: true })
    .click();
  await enter.click();
  await expect(page.locator('.presentation-view')).toBeVisible();
  expect(await page.evaluate(() => (window as any).__wakeLocks.requested)).toBe(2);
});
