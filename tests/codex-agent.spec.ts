import { test, expect, type Page } from '@playwright/test';
import { createRequire } from 'node:module';

test('assistant restores independent drafts and Agent sends pasted images', async ({ page }) => {
  await page.addInitScript(() => {
    const requests: any[] = [];
    Object.assign(window, {
      agentSends: requests,
      surfaceDesktop: {
        onFullscreen: () => () => {},
        codexAgent: {
          onEvent: () => () => {},
          run: async (r: any) => {
            if (r.action === 'open')
              return {
                ok: true,
                data: { account: 'reader', items: [], python: true, repo: 'repo' },
              };
            if (r.action === 'send') {
              requests.push(r);
              if (requests.length === 1) return { ok: false, error: 'test rejection' };
            }
            return { ok: true, data: true };
          },
        },
      },
    });
  });
  await page.goto('/');
  const open = page.getByRole('button', { name: '打开 ChatGPT 聊天', exact: true });
  const chat = page.getByRole('textbox', { name: '向 ChatGPT 提问' });
  const agent = page.getByRole('textbox', { name: '给 Agent 发消息' });
  const close = page.getByRole('button', { name: '收起聊天' });
  const switchToAgent = page.getByRole('button', { name: 'Agent', exact: true });
  await open.click();
  await chat.fill('Chat 草稿\n第二行');
  await switchToAgent.click();
  await agent.fill('Agent 草稿');
  await agent.evaluate(async (el) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!)));
    const data = new DataTransfer();
    for (const n of ['sketch.png', 'other.png'])
      data.items.add(new File([blob], n, { type: 'image/png' }));
    el.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
    );
  });
  await page.getByRole('button', { name: '移除图片 other.png' }).click();
  const thumbnail = page.getByRole('img', { name: 'sketch.png' });
  await expect(thumbnail).toBeVisible();
  await close.click();
  await open.click();
  await expect(agent).toHaveValue('Agent 草稿');
  await expect(thumbnail).toBeVisible();
  await page.getByRole('button', { name: '新建文档标签', exact: true }).click();
  await expect(page.getByRole('tab')).toHaveCount(2);
  await expect(agent).toHaveValue('');
  await expect(thumbnail).toHaveCount(0);
  await agent.fill('第二个工程');
  await page.getByRole('tab').first().click();
  await expect(agent).toHaveValue('Agent 草稿');
  await page.reload();
  await open.click();
  await expect(page.getByRole('tab')).toHaveCount(2);
  await page.getByRole('tab').first().click();
  await expect(agent).toHaveValue('Agent 草稿');
  await expect(thumbnail).toBeVisible();
  await page.getByRole('button', { name: '普通聊天', exact: true }).click();
  await expect(chat).toHaveValue('Chat 草稿\n第二行');
  await close.click();
  await open.click();
  await expect(chat).toHaveValue('Chat 草稿\n第二行');
  await switchToAgent.click();
  const send = page.getByRole('button', { name: '发送', exact: true });
  await send.click();
  await expect(page.getByRole('alert')).toContainText('test rejection');
  await expect(agent).toHaveValue('Agent 草稿');
  await expect(thumbnail).toBeVisible();
  await agent.fill('');
  await send.click();
  await expect(thumbnail).toHaveCount(0);
  const sent = await page.evaluate(() => (window as any).agentSends);
  expect(sent.map((r: any) => r.text)).toEqual(['Agent 草稿', '']);
  expect(sent[1].images).toEqual([expect.stringMatching(/^data:image\/jpeg;base64,/)]);
  await close.click();
  await open.click();
  await expect(thumbnail).toHaveCount(0);
  await expect(agent).toHaveValue('');
  await page.getByRole('button', { name: '普通聊天', exact: true }).click();
  await expect(chat).toHaveValue('Chat 草稿\n第二行');
});

test('long Agent commands keep a one-line summary and reveal selectable command and output on expand', async ({
  page,
}) => {
  const command = 'pwsh -Command "python -c ' + 'print(123); '.repeat(40) + '\nprint(456)"';
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript((text) => {
    Object.assign(window, {
      surfaceDesktop: {
        onFullscreen: () => () => {},
        codexAgent: {
          onEvent: () => () => {},
          run: async (r: any) => ({
            ok: true,
            data:
              r.action === 'open'
                ? {
                    account: 'reader',
                    repo: 'repo',
                    python: true,
                    items: [
                      {
                        id: 'command-1',
                        kind: 'command',
                        text,
                        detail: 'example output',
                        status: 'failed',
                      },
                    ],
                  }
                : true,
          }),
        },
      },
    });
  }, command);
  await page.goto('/');
  await page.getByRole('button', { name: '打开 ChatGPT 聊天', exact: true }).click();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const details = page.locator('details.codex-command'),
    summary = details.locator('summary');
  const label = summary.locator('.codex-command-label');
  await expect(summary).toBeVisible();
  const height = await label.evaluate((el) => ({
    height: el.clientHeight,
    line: parseFloat(getComputedStyle(el).lineHeight),
    overflows: el.scrollWidth > el.clientWidth,
  }));
  expect(height.overflows).toBe(true);
  expect(height.height).toBeLessThanOrEqual(Math.ceil(height.line));
  await expect(summary.getByText('failed')).toBeInViewport();
  await expect(details.locator('pre').first()).toBeHidden();
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(details.locator('pre code')).toBeVisible();
  expect(await details.locator('pre code').textContent()).toBe(command);
  await expect(details.locator('pre').last()).toHaveText('example output');
  await summary.click();
  await expect(details.locator('pre code')).toBeHidden();
});

test('Agent copies the current device code and keeps send and stop beside dictation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    let count = 0;
    const mock = {
      copied: '',
      viewId: '',
      listener: (_event: any) => {},
    };
    Object.assign(window, {
      agentLoginTest: mock,
      surfaceDesktop: {
        onFullscreen: () => () => {},
        codexAgent: {
          onEvent: (fn: any) => {
            mock.listener = fn;
            return () => {};
          },
          run: async (r: any) => {
            if (r.action === 'login')
              return { ok: true, data: { code: ++count === 1 ? 'TEST-ONE' : 'TEST-TWO' } };
            if (r.action === 'open' || r.action === 'refresh') {
              mock.viewId = r.viewId;
              return {
                ok: true,
                data: {
                  account: r.action === 'open' ? null : 'reader',
                  items: [],
                  python: true,
                  repo: 'repo',
                },
              };
            }
            return { ok: true, data: true };
          },
        },
      },
    });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          mock.copied = value;
        },
      },
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '打开 ChatGPT 聊天', exact: true }).click();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  for (const code of ['TEST-ONE', 'TEST-TWO']) {
    await page.getByRole('button', { name: '登录 Codex', exact: true }).click();
    const line = page.locator('.codex-device-code');
    await expect(line.getByRole('status')).toBeEmpty();
    await line.getByRole('button', { name: '复制验证码' }).click();
    await expect(line.getByRole('status')).toHaveText('已复制');
    expect(await page.evaluate(() => (window as any).agentLoginTest.copied)).toBe(code);
    if (code === 'TEST-ONE')
      await page.getByRole('button', { name: '取消登录', exact: true }).click();
  }
  await page.evaluate(() => {
    const m = (window as any).agentLoginTest;
    m.listener({ type: 'login', viewId: m.viewId });
  });
  const panel = page.locator('.codex-panel');
  await panel.getByRole('textbox', { name: '给 Agent 发消息' }).fill('hello');
  for (const name of ['发送', '停止']) {
    const button = panel.getByRole('button', { name, exact: true });
    await expect(button).toBeEnabled();
    const mic = (await panel.getByRole('button', { name: '语音输入', exact: true }).boundingBox())!;
    const rect = (await button.boundingBox())!;
    expect(Math.abs(rect.y + rect.height / 2 - mic.y - mic.height / 2)).toBeLessThan(2);
    expect(rect.x).toBeGreaterThan(mic.x + mic.width);
    expect(rect.x + rect.width).toBeLessThanOrEqual(390);
    await button.click();
  }
});

async function request(
  page: Page,
  tool: string,
  args: Record<string, unknown>,
  key = crypto.randomUUID(),
) {
  await page.evaluate(
    ({ key, tool, args }) => (window as any).agentEmit({ type: 'request', key, tool, args }),
    { key, tool, args },
  );
  return key;
}
async function reply(page: Page, key: string) {
  await page.waitForFunction((k) => (window as any).agentReplies[k], key);
  return page.evaluate((k) => {
    const r = (window as any).agentReplies[k];
    if (!r.ok) throw Error(r.text);
    return r.image || JSON.parse(r.text);
  }, key);
}
async function installAgentBridge(page: Page) {
  await page.addInitScript(() => {
    let listener: (e: any) => void,
      viewId = '';
    const replies: Record<string, any> = {};
    Object.assign(window, {
      agentReplies: replies,
      agentEmit: (e: any) => listener({ ...e, viewId }),
      surfaceDesktop: {
        onFullscreen: () => () => {},
        codexAgent: {
          onEvent: (fn: any) => {
            listener = fn;
            return () => {};
          },
          run: async (r: any) => {
            if (r.action === 'open') {
              viewId = r.viewId;
              return {
                ok: true,
                data: { account: 'test@example.test', repo: 'agent-repo', python: true, items: [] },
              };
            }
            if (r.action === 'tool') {
              replies[r.key] = r;
              if (r.key === (window as any).readOnReceipt)
                listener({
                  viewId,
                  type: 'request',
                  key: 'after-' + r.key,
                  tool: 'document',
                  args: {},
                });
            }
            return { ok: true, data: true };
          },
        },
      },
    });
  });
}
test('live project tools review concurrent changes, refresh once and undo the batch', async ({
  page,
}) => {
  await installAgentBridge(page);
  await page.goto('/');
  await expect(page.locator('.busy-overlay')).toHaveCount(0);
  await page.getByRole('button', { name: '便签', exact: true }).click();
  const rect = (await page.locator('.paper').boundingBox())!;
  await page.mouse.move(rect.x + rect.width * 0.15, rect.y + rect.height * 0.22);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * 0.35, rect.y + rect.height * 0.3, { steps: 4 });
  await page.mouse.up();
  const field = page.getByRole('textbox', { name: '便签内容', exact: true });
  await field.fill('Base sentence');
  await page.getByRole('button', { name: '打开 ChatGPT 聊天', exact: true }).click();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await expect(page.getByText('test@example.test')).toBeVisible();
  const doc = await reply(page, await request(page, 'document', {})),
    pageId = doc.pages[0].id;
  const pageResult = await reply(page, await request(page, 'page', { pageId }));
  const note = pageResult.resources.find((r: any) => r.kind === 'note');
  const edits = {
    documentId: doc.documentId,
    revision: doc.revision,
    batchId: 'test-batch',
    edits: [
      { op: 'update_note', pageId, noteId: note.id, text: 'Agent version' },
      { op: 'add_bookmark', pageId, text: 'Bookmark from batch' },
    ],
  };
  const job = await request(page, 'apply_edits', edits);
  const preview = page.getByRole('region', { name: '工程修改预览' });
  await expect(preview).toContainText('Agent version');
  if (!(await field.isVisible())) await page.locator('.review-anchor').first().click();
  await field.fill('Manual version');
  await field.press('Tab');
  await expect(preview.getByRole('button', { name: '应用修改' })).toBeDisabled();
  const auto = page.getByRole('button', { name: '自动批准合并' });
  await auto.click();
  await expect(preview).toBeVisible();
  await preview.getByRole('radio', { name: /采用 Agent 修改/ }).check();
  await expect(preview).toBeVisible();
  await preview.getByRole('button', { name: '应用修改' }).click();
  expect(await reply(page, job)).toMatchObject({ applied: 2, approval: 'manual' });
  await auto.click();
  expect((await reply(page, await request(page, 'page', { pageId }))).resources[0].text).toBe(
    'Agent version',
  );
  expect((await reply(page, await request(page, 'document', {}))).bookmarks[0].title).toBe(
    'Bookmark from batch',
  );
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  expect((await reply(page, await request(page, 'page', { pageId }))).resources[0].text).toBe(
    'Manual version',
  );
  expect((await reply(page, await request(page, 'document', {}))).bookmarkCount).toBe(0);
  await reply(page, await request(page, 'apply_edits', edits));
  await expect(preview).toHaveCount(0);
  const search = await reply(page, await request(page, 'search', { query: 'Manual' }));
  expect(search.hits[0].pageId).toBe(pageId);
  const renderKey = await request(page, 'render_sheet', {
    columns: 2,
    tiles: [{ pageId, objectIds: [note.id] }, { pageId }],
  });
  await reply(page, renderKey);
  const assetId = await page.evaluate((k) => (window as any).agentReplies[k].assetId, renderKey);
  const insertKey = await request(page, 'apply_edits', {
    documentId: doc.documentId,
    revision: search.revision,
    batchId: 'sheet',
    edits: [
      { op: 'insert_sheet', pageId, assetId, region: { x: 20, y: 30, width: 200, height: 100 } },
    ],
  });
  await expect(preview.getByRole('img')).toBeVisible();
  await preview.getByRole('button', { name: '应用修改' }).click();
  expect((await reply(page, insertKey)).applied).toBe(1);
  expect(
    (await reply(page, await request(page, 'page', { pageId }))).resources.some(
      (r: any) => r.kind === 'image' && r.width === 200,
    ),
  ).toBe(true);
});
test('Agent draft and document undo follow focus in the sidebar and detached window', async ({
  page,
}) => {
  await installAgentBridge(page);
  await page.goto('/');
  await page.getByRole('button', { name: '钢笔', exact: true }).click();
  await page.getByRole('button', { name: '打开 ChatGPT 聊天', exact: true }).click();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const doc = await reply(page, await request(page, 'document', {}));
  const strokes = async () =>
    (await reply(page, await request(page, 'page', { pageId: doc.pages[0].id }))).resources.filter(
      (r: any) => r.kind === 'ink',
    ).length;
  const field = page.getByRole('textbox', { name: '给 Agent 发消息' });
  await field.click();
  await page.keyboard.insertText('draft');
  const rect = (await page.locator('.paper').first().boundingBox())!;
  await page.mouse.move(rect.x + rect.width / 3, rect.y + 90);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width / 3 + 48, rect.y + 120, { steps: 5 });
  await page.mouse.up();
  await expect(field).not.toBeFocused();
  expect(await strokes()).toBe(1);
  await page.keyboard.press('Control+z');
  expect(await strokes()).toBe(0);
  await expect(field).toHaveValue('draft');
  await page.keyboard.press('Control+y');
  expect(await strokes()).toBe(1);
  await field.focus();
  await field.press('Control+z');
  await expect(field).toHaveValue('');
  expect(await strokes()).toBe(1);
  await field.press('Control+Shift+z');
  await expect(field).toHaveValue('draft');

  const popup = page.waitForEvent('popup');
  await page.getByRole('button', { name: '在独立悬浮窗中打开' }).click();
  const child = await popup;
  const detached = child.getByRole('textbox', { name: '给 Agent 发消息' });
  await detached.press('End');
  await child.keyboard.insertText(' extra');
  await detached.press('Control+z');
  await expect(detached).toHaveValue('draft');
  expect(await strokes()).toBe(1);
  await page.bringToFront();
  await page.locator('.canvas-container').focus();
  await page.keyboard.press('Control+z');
  expect(await strokes()).toBe(0);
  await expect(detached).toHaveValue('draft');
});

test('auto-approved typography flows at reading size and bounded formulas retain their aspect ratio', async ({
  page,
}) => {
  await installAgentBridge(page);
  await page.goto('/');
  await page.getByRole('button', { name: '打开 ChatGPT 聊天', exact: true }).click();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const auto = page.getByRole('button', { name: '自动批准合并' });
  await expect(auto).toHaveAttribute('aria-pressed', 'false');
  const doc = await reply(page, await request(page, 'document', {}));
  const pageId = doc.pages[0].id;
  const region = { x: 36, y: 36, width: 500, height: 65 };
  const content = '## Proof\n\nAn inline $x^2$ and a displayed equation.\n\n$$\n\\frac{x}{y}=1\n$$';
  const key = await request(page, 'apply_edits', {
    documentId: doc.documentId,
    revision: doc.revision,
    batchId: 'flow',
    edits: [
      { op: 'insert_formula', pageId, latex: 'x^2', region },
      { op: 'insert_formula', pageId, latex: 'x^2' },
      { op: 'insert_text', pageId, format: 'markdown', text: content },
    ],
  });
  const preview = page.getByRole('region', { name: '工程修改预览' });
  await expect(preview.locator('article')).toHaveCount(3);
  const natural = await preview
    .locator('img')
    .first()
    .evaluate((img: HTMLImageElement) => img.naturalWidth / img.naturalHeight);
  await auto.click();
  expect(await reply(page, key)).toMatchObject({ applied: 3, approval: 'automatic' });
  const current = await reply(page, await request(page, 'page', { pageId }));
  const [first, second, markdown] = current.resources;
  expect(first.width / first.height).toBeCloseTo(natural, 3);
  expect(first.width).toBeLessThan(50);
  expect(second.width).toBeCloseTo(first.width, 3);
  expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
  expect(markdown.y).toBeGreaterThanOrEqual(second.y + second.height);
  expect(markdown.x).toBeCloseTo(first.x);
  expect(markdown.textBox.content).toBe(content);
  await page.getByRole('button', { name: '收起聊天' }).click();
  await page.getByRole('button', { name: '打开 ChatGPT 聊天', exact: true }).click();
  await expect(auto).toHaveAttribute('aria-pressed', 'true');
  const revised = await request(page, 'apply_edits', {
    documentId: doc.documentId,
    revision: current.revision,
    batchId: 'reflow',
    edits: [{ op: 'update_text', pageId, objectId: markdown.id, fontSize: 16, text: '$y^3$' }],
  });
  expect(await reply(page, revised)).toMatchObject({ applied: 1, approval: 'automatic' });
  await page.getByRole('button', { name: '撤销', exact: true }).first().click();
  const restored = await reply(page, await request(page, 'page', { pageId }));
  expect(restored.resources[2].textBox.content).toBe(content);
});

test('batch renderer respects object isolation, custom frames, page regions and grid order', async ({
  page,
}) => {
  await page.goto('/');
  const pixels = await page.evaluate(async () => {
    const { readAgentResource } = await import('/src/codexAgent.ts');
    const { newNotebook } = await import('/src/model.ts');
    const n = newNotebook(),
      p = n.pages[0];
    p.width = 100;
    p.height = 100;
    p.paper = 'plain';
    p.paperColor = '#0033ff';
    const img = document.createElement('canvas');
    img.width = img.height = 32;
    const ctx = img.getContext('2d')!;
    ctx.fillStyle = '#ff1100';
    ctx.fillRect(0, 0, 32, 32);
    p.images = [
      { id: 'red', kind: 'image', x: 0, y: 0, width: 20, height: 20, data: img.toDataURL() },
    ];
    const active = { notebook: n, pdf: null, documentId: 'doc', pageId: p.id };
    const render = async (args: any) => {
      const result = await readAgentResource(
        'render_sheet',
        args,
        active,
        new AbortController().signal,
      );
      const image = new Image();
      image.src = result.image;
      await image.decode();
      const out = document.createElement('canvas');
      out.width = image.width;
      out.height = image.height;
      const c = out.getContext('2d')!;
      c.drawImage(image, 0, 0);
      const rgb = (x: number, y: number) => Array.from(c.getImageData(x, y, 1, 1).data).slice(0, 3);
      return [out.width, out.height, rgb(25, 25), rgb(95, 25)];
    };
    const red = { pageId: p.id, objectIds: ['red'] },
      blue = { pageId: p.id, region: { x: 48, y: 48, width: 24, height: 24 } };
    const a = await render({
      columns: 2,
      tileWidth: 60,
      tileHeight: 60,
      gap: 8,
      tiles: [red, blue],
    });
    const b = await render({
      tiles: [
        { ...red, frame: { x: 66, y: 0, width: 60, height: 60 } },
        { ...blue, frame: { x: 0, y: 0, width: 60, height: 60 } },
      ],
    });
    return { a, b };
  });
  expect(pixels.a.slice(0, 2)).toEqual([128, 60]);
  expect(pixels.b.slice(0, 2)).toEqual([126, 60]);
  for (const rgb of [pixels.a[2], pixels.b[3]] as number[][]) {
    expect(rgb[0]).toBeGreaterThan(235);
    expect(rgb[2]).toBeLessThan(30);
  }
  for (const rgb of [pixels.a[3], pixels.b[2]] as number[][]) {
    expect(rgb[0]).toBeLessThan(30);
    expect(rgb[2]).toBeGreaterThan(235);
  }
});

test('reviews and rolls back pages, editable formulas, pictures and strokes as one transaction', async ({
  page,
}) => {
  await installAgentBridge(page);
  await page.goto('/');
  await page.getByRole('button', { name: '打开 ChatGPT 聊天', exact: true }).click();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await expect(page.getByText('test@example.test')).toBeVisible();
  const read = (tool: string, args: Record<string, unknown> = {}) =>
    request(page, tool, args).then((k) => reply(page, k));
  const doc = await read('document'),
    first = doc.pages[0].id;
  const apply = async (batchId: string, edit: Record<string, unknown>[]) => {
    const current = await read('document');
    const key = await request(page, 'apply_edits', {
      documentId: doc.documentId,
      revision: current.revision,
      batchId,
      edits: edit,
    });
    await page.evaluate((k) => {
      (window as any).readOnReceipt = k;
    }, key);
    await page
      .getByRole('region', { name: '工程修改预览' })
      .getByRole('button', { name: '应用修改' })
      .click();
    const result = await reply(page, key);
    expect((await reply(page, 'after-' + key)).revision).toBe(result.revision);
    return result;
  };
  const points = [
    [15, 20, 0.5],
    [50, 55, 0.8],
  ];
  const receipt = await apply('new-page', [
    { op: 'insert_page', pageId: first, newPageRef: 'draft' },
    { op: 'insert_text', pageId: 'draft', text: 'Solution' },
    { op: 'insert_formula', pageId: 'draft', latex: 'x^2+1' },
    { op: 'add_ink', pageId: 'draft', points, color: '#204080', size: 3 },
    { op: 'duplicate_page', pageId: 'draft', newPageRef: 'copy' },
    { op: 'move_page', pageId: 'copy', anchorId: first, position: 'before' },
  ]);
  expect(receipt.applied).toBe(6);
  const added = receipt.changes[0].id,
    copy = receipt.changes[4].id;
  expect((await read('document')).pages.map((p: any) => p.id)).toEqual([copy, first, added]);
  const placed = await read('page', { pageId: added });
  const formula = placed.resources.find((r: any) => r.kind === 'formula'),
    ink = placed.resources.find((r: any) => r.kind === 'ink');
  expect(formula).toMatchObject({ origin: 'project', latex: 'x^2+1' });
  const exported = await request(page, 'export_resource', {
    kind: 'image',
    pageId: added,
    objectId: formula.id,
  });
  await page.waitForFunction((k) => (window as any).agentReplies[k], exported);
  const inkPixels = await page.evaluate(async (k) => {
    const data = (window as any).agentReplies[k].bytes;
    const im = await createImageBitmap(new Blob([data], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = im.width;
    canvas.height = im.height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(im, 0, 0);
    im.close();
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let ink = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] > 128 && pixels[i] < 150) ink++;
    return ink;
  }, exported);
  expect(inkPixels).toBeGreaterThan(20);
  expect(placed.resources.find((r: any) => r.kind === 'text').textBox.content).toBe('Solution');
  expect((await read('read_ink', { pageId: added, strokeId: ink.id })).points).toEqual(points);
  await apply('edit-page', [
    { op: 'update_formula', pageId: added, objectId: formula.id, latex: 'y=2x' },
    {
      op: 'insert_image',
      pageId: added,
      sourceObjectId: formula.id,
      region: { x: 15, y: 20, width: 80, height: 30 },
    },
    { op: 'update_ink', pageId: added, strokeId: ink.id, color: '#40aa20' },
    { op: 'delete_page', pageId: copy },
  ]);
  const revised = (await read('page', { pageId: added })).resources;
  const picture = revised.find((r: any) => r.kind === 'image');
  expect(picture).toMatchObject({ width: 80, height: 30 });
  expect(revised.find((r: any) => r.kind === 'formula').latex).toBe('y=2x');
  await apply('change-picture', [
    {
      op: 'update_image',
      pageId: added,
      objectId: picture.id,
      rotation: 90,
      crop: { x: 0.1, y: 0, width: 0.8, height: 1 },
      region: { x: 30, y: 40, width: 150, height: 70 },
    },
    { op: 'delete_ink', pageId: added, strokeId: ink.id },
  ]);
  expect(
    (await read('page', { pageId: added })).resources.find((r: any) => r.id === picture.id),
  ).toMatchObject({ rotation: 90, width: 150, height: 70 });
  const undo = page.getByRole('button', { name: '撤销', exact: true });
  await undo.click();
  await undo.click();
  await undo.click();
  expect((await read('document')).pages.map((p: any) => p.id)).toEqual([first]);
  await page.getByRole('button', { name: '重做', exact: true }).click();
  expect(
    (await read('page', { pageId: added })).resources.find((r: any) => r.kind === 'formula').latex,
  ).toBe('x^2+1');
});

test('masked PDF image uses remain independent across a reviewed edit, undo and redo', async ({
  page,
}) => {
  const { PDFDocument, PDFName } = createRequire(import.meta.url)('pdf-lib');
  const pdf = await PDFDocument.create(),
    c = pdf.context;
  const imageDict = { Type: 'XObject', Subtype: 'Image', Width: 4, Height: 4, BitsPerComponent: 8 };
  const mask = c.register(
    c.flateStream(new Uint8Array(16).fill(128), { ...imageDict, ColorSpace: 'DeviceGray' }),
  );
  const red = c.register(
    c.flateStream(
      Uint8Array.from({ length: 48 }, (_, i) => (i % 3 === 0 ? 255 : 0)),
      { ...imageDict, ColorSpace: 'DeviceRGB', SMask: mask },
    ),
  );
  const form = c.register(
    c.flateStream('/I Do', {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, 1, 1],
      Resources: { XObject: { I: red } },
    }),
  );
  for (const text of [
    'q 30 0 0 30 20 20 cm /F Do Q q 30 0 0 30 90 20 cm /F Do Q',
    'q 30 0 0 30 45 33 cm /F Do Q',
  ]) {
    const p = pdf.addPage([220, 220]);
    p.node.set(PDFName.of('Resources'), c.obj({ XObject: { F: form } }));
    p.node.addContentStream(c.register(c.flateStream(text)));
  }
  await installAgentBridge(page);
  await page.goto('/');
  await expect(page.getByRole('tab', { selected: true })).toBeEnabled();
  await page
    .locator('input[type=file]')
    .first()
    .setInputFiles({
      name: 'Mask audit.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from(await pdf.save()),
    });
  await expect(page.getByRole('tab', { name: 'Mask audit', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '打开 ChatGPT 聊天', exact: true }).click();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await expect(page.getByText('test@example.test')).toBeVisible();
  const read = (tool: string, args: Record<string, unknown> = {}) =>
    request(page, tool, args).then((k) => reply(page, k));
  const doc = await read('document'),
    pageId = doc.pages[0].id,
    second = doc.pages[1].id;
  const audit = await read('pdf_images', { pageId });
  expect(audit.total).toBe(2);
  expect(audit.images[0]).toMatchObject({
    origin: 'pdf',
    pixelWidth: 4,
    referenceCount: 3,
    softMask: mask.toString(),
    region: { x: 20, y: 170, width: 30, height: 30 },
  });
  const preview = (night: boolean) =>
    read('pdf_images', { pageId, drawingId: audit.images[0].id, preview: true, night });
  const [day, night] = [await preview(false), await preview(true)];
  expect(day).toMatch(/^data:image\/jpeg/);
  expect(night).toMatch(/^data:image\/jpeg/);
  const rgb = await page.evaluate(async (src) => {
    const im = new Image();
    im.src = src;
    await im.decode();
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(im, 0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data];
  }, day);
  expect(rgb[0]).toBeGreaterThan(235);
  expect(rgb[1]).toBeGreaterThan(95);
  expect(rgb[1]).toBeLessThan(160);
  const key = await request(page, 'apply_edits', {
    documentId: doc.documentId,
    revision: doc.revision,
    batchId: 'masked-edit',
    edits: [{ op: 'remove_pdf_image', pageId, drawingId: audit.images[0].id }],
  });
  const review = page.getByRole('region', { name: '工程修改预览' });
  await expect(review.locator('img')).toHaveCount(2);
  await review.getByRole('button', { name: '应用修改' }).click();
  expect((await reply(page, key)).affectedPageIds).toEqual([pageId]);
  const remaining = (await read('pdf_images', { pageId })).images;
  expect(remaining).toHaveLength(1);
  expect(remaining[0]).toMatchObject({
    ref: red.toString(),
    referenceCount: 2,
    softMask: mask.toString(),
    region: audit.images[1].region,
  });
  expect((await read('pdf_images', { pageId: second })).images[0].ref).toBe(red.toString());
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  expect((await read('pdf_images', { pageId })).total).toBe(2);
  await page.getByRole('button', { name: '重做', exact: true }).click();
  expect((await read('pdf_images', { pageId })).total).toBe(1);
  const renderKey = await request(page, 'render_sheet', {
    tiles: [{ pageId: second }],
    tileWidth: 100,
    tileHeight: 100,
  });
  await reply(page, renderKey);
  const assetId = await page.evaluate((k) => (window as any).agentReplies[k].assetId, renderKey);
  const replace = await request(page, 'apply_edits', {
    documentId: doc.documentId,
    revision: (await read('document')).revision,
    batchId: 'replace-drawing',
    edits: [{ op: 'replace_pdf_image', pageId, drawingId: remaining[0].id, assetId }],
  });
  await review.getByRole('button', { name: '应用修改' }).click();
  expect((await reply(page, replace)).changes[0]).toMatchObject({
    op: 'replace_pdf_image',
    result: 'applied',
  });
  const replacement = (await read('pdf_images', { pageId })).images[0];
  expect(replacement.ref).not.toBe(red.toString());
  expect(replacement.region).toEqual(remaining[0].region);
  expect((await read('pdf_images', { pageId: second })).images[0]).toMatchObject({
    ref: red.toString(),
    softMask: mask.toString(),
    referenceCount: 1,
  });
  const last = await request(page, 'apply_edits', {
    documentId: doc.documentId,
    revision: (await read('document')).revision,
    batchId: 'last-use',
    edits: [{ op: 'remove_pdf_image', pageId: second, drawingId: 'pdf:1:0' }],
  });
  await review.getByRole('button', { name: '应用修改' }).click();
  await reply(page, last);
  const output = await request(page, 'export_resource', { kind: 'pdf' });
  await page.waitForFunction((k) => (window as any).agentReplies[k], output);
  const bytes = await page.evaluate(
    (k) => Array.from((window as any).agentReplies[k].bytes) as number[],
    output,
  );
  const edited = await PDFDocument.load(Uint8Array.from(bytes));
  expect(edited.context.lookup(red)).toBeUndefined();
  expect(edited.context.lookup(mask)).toBeUndefined();
});
