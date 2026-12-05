import { expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { createCodexAgent } = require('../electron/codex-agent.cjs');
it('routes private tools and human answers only to the active view and cancels outstanding edits', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tixtab-agent-bridge-'));
  let notify!: (msg: Record<string, unknown>) => void;
  const failedEdit = {
    id: 'err',
    type: 'dynamicToolCall',
    tool: 'apply_edits',
    status: 'failed',
    contentItems: [{ type: 'inputText', text: 'Invalid placement rectangle' }],
  };
  const request = vi.fn(async (method: string) => {
    if (method === 'account/read') return { account: { email: 'agent@example.test' } };
    if (method === 'thread/start') return { thread: { id: 'thread' } };
    if (method === 'thread/resume')
      return { thread: { id: 'thread', turns: [{ items: [failedEdit] }] } };
    if (method === 'turn/start') return { turn: { id: 'turn' } };
    return {};
  });
  const send = vi.fn(),
    events: any[] = [];
  const owner = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    send: (_: string, e: unknown) => events.push(e),
  });
  const agent = createCodexAgent({
    profile: root,
    prepare: async () => ({ base: root, repo: root, python: true }),
    connect: (_: unknown, n: typeof notify) => {
      notify = n;
      return { request, send, close: vi.fn() };
    },
  });
  const run = (action: string, r: Record<string, unknown> = {}) =>
    agent.run(owner, { action, viewId: 'view', ...r });
  const rpc = (method: string, id: number, p: object) =>
    notify({ method, id, params: { threadId: 'thread', turnId: 'turn', ...p } });
  try {
    await run('open', { documentId: 'doc' });
    const image = 'data:image/jpeg;base64,/9j/2Q==';
    await expect(run('send', { text: '', images: [] })).rejects.toThrow();
    await expect(run('send', { text: 'edit', images: ['file:///image.jpg'] })).rejects.toThrow();
    await expect(run('send', { text: '', images: Array(7).fill(image) })).rejects.toThrow();
    await run('send', { text: '', images: [image] });
    expect(request).toHaveBeenCalledWith('turn/start', {
      threadId: 'thread',
      input: [{ type: 'image', url: image }],
    });
    notify({
      method: 'turn/completed',
      params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } },
    });
    await run('send', { text: 'edit', images: [image] });
    notify({ method: 'item/completed', params: { threadId: 'thread', item: failedEdit } });
    expect(events.at(-1).item).toMatchObject({
      status: 'failed',
      detail: 'Invalid placement rectangle',
    });
    notify({
      method: 'item/completed',
      params: {
        threadId: 'thread',
        item: {
          ...failedEdit,
          contentItems: [{ type: 'inputText', text: 'Cancelled' }],
        },
      },
    });
    expect(events.at(-1).item).toMatchObject({ status: 'cancelled', detail: 'Cancelled' });
    expect(request).toHaveBeenCalledWith('turn/start', {
      threadId: 'thread',
      input: [
        { type: 'text', text: 'edit', text_elements: [] },
        { type: 'image', url: image },
      ],
    });
    rpc('item/tool/call', 1, { tool: 'apply_edits', arguments: {} });
    const key = events.at(-1).key;
    owner.emit('did-start-loading');
    owner.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    owner.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    expect(await run('claim', { key })).toBe(true);
    await expect(run('claim', { key, viewId: 'different' })).rejects.toThrow('Inactive');
    rpc('item/tool/requestUserInput', 2, { questions: [{ id: 'q', question: 'Title?' }] });
    await run('answer', { key: events.at(-1).key, answers: { q: 'Choice' } });
    expect(send).toHaveBeenCalledWith({
      id: 2,
      result: { answers: { q: { answers: ['Choice'] } } },
    });
    rpc('item/tool/call', 3, { tool: 'render_sheet', arguments: {} });
    const bytes = new Uint8Array([4, 6]);
    await run('tool', { key: events.at(-1).key, bytes, kind: 'page_image', ok: true });
    const receipt = JSON.parse(send.mock.calls.at(-1)![0].result.contentItems[0].text);
    expect([...(await readFile(path.join(root, receipt.path)))]).toEqual([4, 6]);
    rpc('item/permissions/requestApproval', 4, {});
    expect(send).toHaveBeenCalledWith({ id: 4, result: { permissions: {}, scope: 'turn' } });
    await run('stop');
    expect(await run('claim', { key })).toBe(false);
    expect(await run('tool', { key, ok: true, text: 'late' })).toBe(false);
    expect(send).toHaveBeenCalledWith({
      id: 1,
      result: {
        success: false,
        contentItems: [{ type: 'inputText', text: 'Cancelled: the Agent was stopped.' }],
      },
    });
    notify({
      method: 'turn/completed',
      params: { threadId: 'thread', turn: { id: 'turn', status: 'interrupted' } },
    });
    await run('send', { text: 'retry' });
    rpc('item/tool/call', 5, { tool: 'apply_edits', arguments: {} });
    owner.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(send).toHaveBeenCalledWith({
      id: 5,
      result: {
        success: false,
        contentItems: [
          { type: 'inputText', text: 'Cancelled: the document window navigated or reloaded.' },
        ],
      },
    });
    await expect(run('refresh')).rejects.toThrow('Inactive');
    expect((await run('open', { documentId: 'doc' })).items[0]).toMatchObject({
      status: 'failed',
      detail: 'Invalid placement rectangle',
    });
    expect(owner.listenerCount('did-start-navigation')).toBe(1);
    await run('detach');
    await expect(run('refresh')).rejects.toThrow('Inactive');
  } finally {
    agent.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it('upgrades an existing thread to the expanded tool schema while preserving the original on failure', async () => {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { createHash } = await import('node:crypto');
  const root = await mkdtemp(path.join(tmpdir(), 'tixtab-agent-upgrade-'));
  const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() });
  const email = 'reader@example.test',
    doc = 'revision-doc';
  const key = createHash('sha256')
    .update(JSON.stringify([email, email, doc]))
    .digest('hex');
  const links = path.join(root, 'threads'),
    link = path.join(links, key + '.json');
  await mkdir(links);
  await writeFile(link, JSON.stringify({ threadId: 'old' }));
  const turns = [
    {
      items: [
        { type: 'userMessage', id: 'u', content: [{ type: 'text', text: 'my prior question' }] },
        { type: 'agentMessage', id: 'a', text: 'my prior answer' },
      ],
    },
  ];
  let fail = true;
  const request = vi.fn(async (method: string, p: any) => {
    if (method === 'account/read') return { account: { email } };
    if (method === 'thread/resume')
      return { thread: { id: p.threadId, turns: p.threadId === 'old' ? turns : [] } };
    if (method === 'thread/start') return { thread: { id: 'new' } };
    if (method === 'thread/inject_items' && fail) throw Error('unavailable');
    if (method === 'thread/turns/list') return { data: turns };
    if (method === 'turn/start') return { turn: { id: 'one' } };
    return {};
  });
  const agent = createCodexAgent({
    profile: root,
    prepare: async () => ({ base: root, repo: root }),
    connect: () => ({ request, send: vi.fn(), close: vi.fn() }),
  });
  const run = (action: string, props = {}) =>
    agent.run(owner, { action, documentId: doc, viewId: 'visible', ...props });
  try {
    expect((await run('open')).items.map((i: any) => i.text)).toEqual([
      'my prior question',
      'my prior answer',
    ]);
    await expect(run('send', { text: 'retry' })).rejects.toThrow('unavailable');
    expect(JSON.parse(await readFile(link, 'utf8'))).toEqual({ threadId: 'old' });
    fail = false;
    await run('send', { text: 'retry' });
    expect(request).toHaveBeenCalledWith(
      'thread/start',
      expect.objectContaining({
        dynamicTools: expect.arrayContaining([expect.objectContaining({ name: 'pdf_images' })]),
      }),
    );
    expect(request).toHaveBeenCalledWith('thread/inject_items', {
      threadId: 'new',
      items: [
        {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: 'my prior question' }],
        },
        {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: 'my prior answer' }],
        },
      ],
    });
    expect(JSON.parse(await readFile(link, 'utf8'))).toMatchObject({
      threadId: 'new',
      previous: 'old',
    });
    expect((await run('open')).items.map((i: any) => i.text)).toEqual([
      'my prior question',
      'my prior answer',
    ]);
  } finally {
    agent.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
