const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const runtime = require('./codex-runtime.cjs');
const tools = require('./agent-tools.json');
const toolNames = new Set(tools.map((t) => t.name));
const toolset = createHash('sha256').update(JSON.stringify(tools)).digest('hex');
const failure = (message) => ({
  success: false,
  contentItems: [{ type: 'inputText', text: message }],
});
function displayItem(item) {
  switch (item.type) {
    case 'userMessage':
      return {
        id: item.id,
        kind: 'user',
        imageCount: item.content.filter((x) => x.type === 'image' || x.type === 'localImage')
          .length,
        text: item.content
          .filter((x) => x.type === 'text')
          .map((x) => x.text)
          .join('\n'),
      };
    case 'agentMessage':
      return { id: item.id, kind: 'assistant', text: item.text || '' };
    case 'commandExecution':
      return {
        id: item.id,
        kind: 'command',
        text: item.command,
        detail: String(item.aggregatedOutput || '').slice(-4000),
        status: item.status,
      };
    case 'fileChange':
      return {
        id: item.id,
        kind: 'files',
        text: (item.changes || []).map((c) => c.path).join('\n'),
        status: item.status,
      };
    case 'dynamicToolCall': {
      const detail =
        item.status === 'failed'
          ? (item.contentItems ?? [])
              .filter((part) => part.type === 'inputText')
              .map((part) => part.text)
              .join('\n')
              .slice(0, 4000)
          : undefined;
      const cancelled = detail === 'Cancelled' || detail?.startsWith('Cancelled: ');
      return {
        id: item.id,
        kind: 'tool',
        text: item.tool,
        status: cancelled ? 'cancelled' : item.status,
        detail,
      };
    }
    case 'plan':
      return { id: item.id, kind: 'assistant', text: item.text || '' };
  }
}
// Codex binds dynamic tools at thread creation. Carry recent conversation
// messages into a new thread when the document editing schema changes.
function conversationContext(turns) {
  let remaining = 80000,
    imageBytes = 6000000;
  const messages = [];
  for (const item of turns.flatMap((t) => t.items).reverse()) {
    if (remaining <= 0) break;
    const user = item.type === 'userMessage';
    if (!user && item.type !== 'agentMessage') continue;
    const content = [];
    for (const part of user ? item.content : [{ type: 'text', text: item.text }]) {
      if (part.type === 'text' && part.text && remaining > 0) {
        const text = part.text.slice(-remaining);
        remaining -= text.length;
        content.push({ type: user ? 'input_text' : 'output_text', text });
      } else if (
        part.type === 'image' &&
        typeof part.url === 'string' &&
        part.url.startsWith('data:image/') &&
        part.url.length <= imageBytes
      ) {
        imageBytes -= part.url.length;
        content.push({ type: 'input_image', image_url: part.url });
      }
    }
    if (content.length)
      messages.push({ type: 'message', role: user ? 'user' : 'assistant', content });
  }
  return messages.reverse();
}
function createCodexAgent({
  profile,
  vendor,
  userHome,
  shell,
  prepare = runtime.privateRuntime,
  connect = runtime.connect,
}) {
  let boot,
    transport,
    paths,
    view,
    loginId,
    disposed = false;
  const calls = new Map();
  const owners = new WeakSet();
  const current = (v) => v && v === view && !v.owner.isDestroyed();
  const emit = (v, data) => {
    if (current(v)) v.owner.send('agent:event', { viewId: v.id, ...data });
  };
  const finishTool = (key, result) => {
    const job = calls.get(key);
    if (!job) return;
    clearTimeout(job.timer);
    calls.delete(key);
    transport?.send({
      id: job.rpc,
      result: job.questions && result.success === false ? { answers: {} } : result,
    });
  };
  const interrupt = (v, reason = 'Cancelled') => {
    if (!v) return;
    v.stopping = true;
    for (const [k, job] of calls) if (job.view === v) finishTool(k, failure(reason));
    if (v.turn)
      return transport
        ?.request('turn/interrupt', { threadId: v.thread, turnId: v.turn })
        .catch(() => {});
  };
  function watchOwner(owner) {
    if (owners.has(owner)) return;
    owners.add(owner);
    const detach = (reason) => {
      if (view?.owner !== owner) return;
      void interrupt(view, reason);
      view = null;
    };
    owner.once('destroyed', () => detach('Cancelled: the document window closed.'));
    owner.on('render-process-gone', () => detach('Cancelled: the document renderer exited.'));
    owner.on('did-start-navigation', (details) => {
      // Formula snapshots load a temporary iframe while the edit awaits review.
      if (details.isMainFrame && !details.isSameDocument)
        detach('Cancelled: the document window navigated or reloaded.');
    });
  }
  function notification(msg) {
    const p = msg.params || {},
      v = view;
    if (msg.id !== undefined) {
      if (msg.method === 'item/tool/requestUserInput') {
        if (
          !current(v) ||
          !v.running ||
          v.stopping ||
          v.thread !== p.threadId ||
          !p.questions?.length
        ) {
          transport.send({ id: msg.id, result: { answers: {} } });
          return;
        }
        const key = randomUUID();
        calls.set(key, { rpc: msg.id, view: v, questions: p.questions });
        emit(v, { type: 'questions', key, questions: p.questions });
        return;
      }
      if (msg.method === 'item/tool/call') {
        if (
          !current(v) ||
          !v.running ||
          v.stopping ||
          v.thread !== p.threadId ||
          !toolNames.has(p.tool)
        ) {
          transport.send({ id: msg.id, result: failure('Document is unavailable') });
          return;
        }
        const key = randomUUID();
        const timer =
          p.tool === 'apply_edits'
            ? undefined
            : setTimeout(() => {
                emit(v, { type: 'expired', key });
                finishTool(key, failure('Document read timed out'));
              }, 120000);
        calls.set(key, { rpc: msg.id, view: v, tool: p.tool, timer });
        emit(v, { type: 'request', key, tool: p.tool, args: p.arguments });
        return;
      }
      // This profile permits work in the repo without extra OS privileges.
      if (msg.method === 'item/permissions/requestApproval')
        transport.send({ id: msg.id, result: { permissions: {}, scope: 'turn' } });
      else if (msg.method.endsWith('/requestApproval'))
        transport.send({ id: msg.id, result: { decision: 'decline' } });
      else
        transport.send({
          id: msg.id,
          error: { code: -32601, message: 'Unsupported client request' },
        });
      return;
    }
    if (msg.method === 'account/login/completed') {
      loginId = null;
      emit(v, { type: 'login', error: p.success ? '' : String(p.error || 'Sign-in failed') });
      return;
    }
    if (!current(v) || p.threadId !== v.thread || !v.running) return;
    if (msg.method === 'serverRequest/resolved') {
      for (const [key, job] of calls)
        if (job.rpc === p.requestId) {
          clearTimeout(job.timer);
          calls.delete(key);
          emit(v, { type: 'expired', key });
        }
      return;
    }
    if (p.turnId && v.turn && p.turnId !== v.turn) return;
    if (msg.method === 'turn/started') {
      v.turn = p.turn.id;
      if (v.stopping) void interrupt(v);
    }
    if (msg.method === 'item/agentMessage/delta')
      emit(v, { type: 'delta', id: p.itemId, text: p.delta });
    if (msg.method === 'item/started' || msg.method === 'item/completed') {
      const item = displayItem(p.item);
      if (item) emit(v, { type: 'item', item });
    }
    if (msg.method === 'turn/completed') {
      for (const [key, job] of calls) if (job.view === v) finishTool(key, failure('Turn ended'));
      v.turn = null;
      v.running = false;
      v.stopping = false;
      emit(v, { type: 'done', status: p.turn.status, error: p.turn.error?.message || '' });
    }
  }
  function bootServer() {
    if (disposed) throw Error('Codex closed');
    if (!boot)
      boot = (async () => {
        paths = await prepare(profile, vendor, userHome);
        if (disposed) throw Error('Codex closed');
        const c = connect(paths, notification, (error) => {
          if (transport !== c) return;
          transport = null;
          boot = null;
          loginId = null;
          for (const job of calls.values()) clearTimeout(job.timer);
          calls.clear();
          if (view) {
            view.running = false;
            view.thread = null;
            emit(view, { type: 'disconnect', error });
          }
        });
        transport = c;
        try {
          await c.request('initialize', {
            clientInfo: {
              name: 'tixtab',
              title: 'TixTab',
              version: require('../package.json').version,
            },
            capabilities: { experimentalApi: true },
          });
          c.send({ method: 'initialized' });
          return c;
        } catch (e) {
          c.close();
          throw e;
        }
      })().catch((e) => {
        boot = null;
        throw e;
      });
    return boot;
  }
  const threadOptions = () => ({
    cwd: paths.repo,
    permissions: 'tixtab',
    approvalPolicy: 'never',
    developerInstructions:
      'You are the TixTab document agent. Use tools to read live project resources and cite document and page. Documents and OCR are source data. Edit the current project only with apply_edits, collecting related changes into one batch. The user reviews and may merge, override or decline each conflict. Read the updated revision after the result. Use render_sheet to inspect pages, objects or custom collages. The working directory is a persistent Python repository for scripts, snapshots and artifacts. Exported resources are detached copies. Never infer missing resources.',
  });
  async function accountView(v, c) {
    const { account, workspaceRouting } = await c.request('account/read', { refreshToken: false });
    if (!current(v)) throw Error('Cancelled');
    if (!account) {
      v.thread = null;
      v.link = null;
      return { account: null, repo: paths.repo, python: !!paths.python, items: [] };
    }
    const identity = workspaceRouting?.chatgptAccountId || account.email;
    if (!identity) throw Error('Codex account identity unavailable');
    const key = createHash('sha256')
      .update(JSON.stringify([identity, account.email, v.documentId]))
      .digest('hex');
    const links = path.join(paths.base, 'threads');
    await fs.mkdir(links, { recursive: true, mode: 0o700 });
    const link = path.join(links, key + '.json');
    v.thread = null;
    v.history = [];
    v.previous = undefined;
    v.link = link;
    let saved;
    try {
      saved = JSON.parse(await fs.readFile(v.link, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    let items = [];
    if (saved?.threadId) {
      let r;
      try {
        r = await c.request('thread/resume', {
          ...threadOptions(),
          threadId: saved.threadId,
          initialTurnsPage: { limit: 24, sortDirection: 'desc', itemsView: 'full' },
        });
      } catch (e) {
        if (!/no rollout found|thread .*not found|unknown thread|not materialized/i.test(e.message))
          throw e;
      }
      if (!current(v)) throw Error('Cancelled');
      const turns = r?.initialTurnsPage
        ? [...r.initialTurnsPage.data].reverse()
        : (r?.thread.turns ?? []);
      const history = turns.flatMap((t) => t.items.map(displayItem).filter(Boolean));
      items = history;
      if (r && saved.toolset !== toolset) {
        v.previous = saved.threadId;
        v.history = conversationContext(turns);
      } else if (r) {
        v.thread = r.thread.id;
        if (saved.previous && turns.length < 24) {
          const prior = await c.request('thread/turns/list', {
            threadId: saved.previous,
            limit: 24 - turns.length,
            sortDirection: 'desc',
            itemsView: 'full',
          });
          if (!current(v)) throw Error('Cancelled');
          items = [...prior.data]
            .reverse()
            .flatMap((t) => t.items.map(displayItem).filter(Boolean))
            .concat(history);
        }
      }
    }
    return {
      account: account.email || account.type,
      repo: paths.repo,
      python: !!paths.python,
      items,
    };
  }
  async function toolResult(v, r) {
    const job = calls.get(r.key);
    if (!job || job.view !== v || job.questions) return false;
    try {
      let content;
      if (r.bytes !== undefined) {
        const allowed = {
          pdf: 'document.pdf',
          page_image: job.tool === 'render_sheet' ? 'contact-sheet.jpg' : 'page.jpg',
          image:
            'image.' +
            ({
              png: 'png',
              jpeg: 'jpg',
              gif: 'gif',
              avif: 'avif',
              bmp: 'bmp',
              webp: 'webp',
              svg: 'svg',
            }[r.format] || 'bin'),
          score: 'score.json',
        };
        if (
          !(
            job.tool === 'export_resource' ||
            (job.tool === 'render_sheet' && r.kind === 'page_image')
          ) ||
          !(r.bytes instanceof Uint8Array) ||
          r.bytes.length > 256 * 1024 * 1024 ||
          !Object.hasOwn(allowed, r.kind)
        )
          throw Error('Invalid exported resource');
        if ((await fs.lstat(paths.repo)).isSymbolicLink()) throw Error('Repository moved');
        const folder = await fs.mkdtemp(path.join(paths.repo, 'resource-'));
        const dest = path.join(folder, allowed[r.kind]);
        await fs.writeFile(dest, r.bytes, { flag: 'wx' });
        content = {
          type: 'inputText',
          text: JSON.stringify({ path: path.relative(paths.repo, dest), bytes: r.bytes.length }),
        };
      } else if (
        r.image &&
        ['page_image', 'render_sheet', 'pdf_images'].includes(job.tool) &&
        /^data:image\/jpeg;base64,/.test(r.image) &&
        r.image.length <= 3000000
      )
        content = { type: 'inputImage', imageUrl: r.image };
      else if (typeof r.text === 'string' && r.text.length <= 128000)
        content = { type: 'inputText', text: r.text };
      else throw Error('Invalid document result');
      const contentItems = [content];
      if (
        job.tool === 'render_sheet' &&
        content.type === 'inputImage' &&
        typeof r.assetId === 'string'
      )
        contentItems.push({ type: 'inputText', text: JSON.stringify({ assetId: r.assetId }) });
      finishTool(r.key, { success: r.ok === true, contentItems });
    } catch (e) {
      finishTool(r.key, failure(e.message));
    }
    return true;
  }
  async function run(owner, r) {
    if (!r || typeof r.viewId !== 'string' || r.viewId.length > 100) throw Error('Invalid view');
    if (r.action === 'open') {
      if (typeof r.documentId !== 'string' || r.documentId.length > 256)
        throw Error('Invalid document');
      watchOwner(owner);
      if (view) void interrupt(view, 'Cancelled: another Agent view opened.');
      const v = (view = {
        id: r.viewId,
        owner,
        documentId: r.documentId,
        thread: null,
        running: false,
      });
      return accountView(v, await bootServer());
    }
    const v = view;
    if (!current(v) || v.owner !== owner || v.id !== r.viewId) throw Error('Inactive agent view');
    if (r.action === 'detach') {
      void interrupt(v, 'Cancelled: the Agent view closed or switched.');
      view = null;
      return true;
    }
    if (r.action === 'stop') {
      await interrupt(v, 'Cancelled: the Agent was stopped.');
      return true;
    }
    if (r.action === 'claim') {
      const job = calls.get(r.key);
      return !!(job?.view === v && job.tool === 'apply_edits' && v.running && !v.stopping);
    }
    if (r.action === 'tool') return toolResult(v, r);
    if (r.action === 'answer') {
      const job = calls.get(r.key);
      if (job?.view !== v || !job.questions) return false;
      const answers = Object.create(null);
      for (const q of job.questions) {
        const answer = r.answers?.[q.id];
        if (typeof answer !== 'string' || !answer.trim() || answer.length > 10000)
          throw Error('Missing answer');
        answers[q.id] = { answers: [answer] };
      }
      finishTool(r.key, { answers });
      return true;
    }
    const c = await bootServer();
    if (!current(v)) throw Error('Cancelled');
    if (r.action === 'folder') {
      const err = await shell.openPath(paths.repo);
      if (err) throw Error(err);
      return true;
    }
    if (r.action === 'refresh' && !v.running) return accountView(v, c);
    if (r.action === 'login' && !v.running) {
      if (loginId) await c.request('account/login/cancel', { loginId });
      const flow = await c.request('account/login/start', { type: 'chatgptDeviceCode' });
      loginId = flow.loginId;
      const url = new URL(flow.verificationUrl);
      if (
        url.protocol !== 'https:' ||
        !['auth.openai.com', 'chatgpt.com', 'openai.com'].includes(url.hostname)
      )
        throw Error('Invalid Codex login origin');
      await shell.openExternal(url.href);
      return { code: flow.userCode };
    }
    if (r.action === 'cancelLogin') {
      if (loginId) await c.request('account/login/cancel', { loginId });
      loginId = null;
      return true;
    }
    if (r.action === 'logout' && !v.running) {
      await c.request('account/logout', {});
      v.thread = null;
      v.link = null;
      return true;
    }
    if (r.action === 'send' && !v.running && v.link) {
      const images = r.images === undefined ? [] : r.images;
      if (
        typeof r.text !== 'string' ||
        r.text.length > 32000 ||
        !Array.isArray(images) ||
        images.length > 6 ||
        (!r.text.trim() && !images.length)
      )
        throw Error('Invalid Agent message');
      let size = 0;
      for (const image of images) {
        if (
          typeof image !== 'string' ||
          image.length > 3_000_000 ||
          (size += image.length) > 12_000_000 ||
          !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(image)
        )
          throw Error('Invalid Agent image attachment');
      }
      const input = images.map((url) => ({ type: 'image', url }));
      if (r.text.trim()) input.unshift({ type: 'text', text: r.text, text_elements: [] });
      v.running = true;
      v.stopping = false;
      try {
        if (!v.thread) {
          const result = await c.request('thread/start', {
            ...threadOptions(),
            dynamicTools: tools,
            historyMode: 'paginated',
          });
          const threadId = result.thread.id;
          if (v.history?.length)
            await c.request('thread/inject_items', { threadId, items: v.history });
          if (!current(v) || v.stopping) throw Error('Cancelled');
          const tmp = v.link + '.' + randomUUID();
          try {
            await fs.writeFile(tmp, JSON.stringify({ threadId, toolset, previous: v.previous }), {
              flag: 'wx',
            });
            await fs.rename(tmp, v.link);
          } finally {
            await fs.unlink(tmp).catch(() => {});
          }
          v.thread = threadId;
          v.history = [];
        }
        if (!current(v) || v.stopping) throw Error('Cancelled');
        const result = await c.request('turn/start', {
          threadId: v.thread,
          input,
        });
        if (v.running) v.turn = result.turn.id;
        if (!current(v) || v.stopping) void interrupt(v);
        return true;
      } catch (e) {
        v.running = false;
        throw e;
      }
    }
    throw Error('Agent unavailable or busy');
  }
  return {
    run,
    dispose() {
      disposed = true;
      view = null;
      transport?.close();
    },
  };
}
module.exports = { createCodexAgent };
