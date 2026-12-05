import { it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const { createCaptureDrag } = createRequire(import.meta.url)('../electron/capture-drag.cjs');
const directories: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const dir of directories.splice(0)) {
    if (
      path.dirname(path.resolve(dir)) !== path.resolve(tmpdir()) ||
      !path.basename(dir).startsWith('tixtab-drag-test-')
    )
      throw Error('Unexpected test directory');
    await rm(dir, { recursive: true, force: true });
  }
});
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'tixtab-drag-test-'));
  directories.push(root);
  const bars: any[] = [];
  class Bar {
    dead = false;
    options: any;
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() });
    constructor(options: any) {
      this.options = options;
      bars.push(this);
    }
    isDestroyed = () => this.dead;
    destroy = vi.fn(() => {
      this.dead = true;
    });
    setMenu = vi.fn();
    loadFile = vi.fn(async () => {});
    setBounds = vi.fn();
    showInactive = vi.fn();
    setAlwaysOnTop = vi.fn();
    moveTop = vi.fn();
    hide = vi.fn();
  }
  const owner = {
    isDestroyed: () => false,
    isVisible: () => true,
    hide: vi.fn(),
    show: vi.fn(),
    showInactive: vi.fn(),
    webContents: { startDrag: vi.fn() },
  };
  const bitmap = {
    getSize: () => ({ width: 100, height: 60 }),
    isEmpty: () => false,
    toPNG: () => Buffer.from('png'),
    resize: () => 'icon',
  };
  const service = createCaptureDrag({
    root,
    owner,
    platform: 'win32',
    BrowserWindow: Bar,
    nativeImage: { createFromDataURL: () => bitmap },
    screen: {
      getCursorScreenPoint: () => ({ x: -100, y: 30 }),
      getDisplayNearestPoint: () => ({ workArea: { x: -1200, y: 20, width: 1200, height: 800 } }),
    },
  });
  const prepare = () => service.prepare({ image: 'data:image/png;base64,AAAA', locale: 'zh-CN' });
  return { root, bars, owner, service, prepare };
}
it('exports only a prepared PNG, hides the editor during drag and restores without stealing focus', async () => {
  const { root, owner, service, prepare, bars } = await fixture();
  const prepared = await prepare();
  expect(prepared.ok).toBe(true);
  expect(bars[0].options).toMatchObject({ show: false, skipTaskbar: true, focusable: false });
  owner.webContents.startDrag.mockImplementation(({ file }: any) => {
    expect(path.dirname(file)).toBe(root);
    expect(owner.hide).toHaveBeenCalledOnce();
    expect(bars[0].showInactive).toHaveBeenCalledOnce();
  });
  const result = await service.start(prepared.token);
  expect(result).toEqual({ ok: true, action: 'external' });
  expect(owner.showInactive).toHaveBeenCalledOnce();
  expect(owner.show).not.toHaveBeenCalled();
  expect(bars[0].setBounds).toHaveBeenCalledWith({ x: -1050, y: 20, width: 900, height: 64 });
  expect(await readFile(path.join(root, (await readdir(root))[0]), 'utf8')).toBe('png');
  service.dispose();
});
it('raises the visible bar after the underlying window is exposed on every drag', async () => {
  const { owner, service, prepare, bars } = await fixture();
  const { token } = await prepare();
  const bar = bars[0];
  for (let i = 0; i < 2; i++) {
    await service.start(token);
    expect(bar.setAlwaysOnTop.mock.calls.slice(i * 2, i * 2 + 2)).toEqual([
      [true, 'screen-saver'],
      [false],
    ]);
    const order = [
      owner.hide,
      bar.showInactive,
      bar.moveTop,
      owner.webContents.startDrag,
      bar.hide,
      owner.showInactive,
    ].map((fn) => fn.mock.invocationCallOrder[i]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(bar.setAlwaysOnTop.mock.invocationCallOrder[i * 2]).toBeGreaterThan(order[1]);
    expect(bar.setAlwaysOnTop.mock.invocationCallOrder[i * 2]).toBeLessThan(order[2]);
  }
  service.dispose();
});
it.each(['cancel', 'insert'])(
  'accepts %s only from its toolbar and restores the editor',
  async (action) => {
    const { owner, service, prepare, bars } = await fixture();
    const { token } = await prepare();
    owner.webContents.startDrag.mockImplementation(() => {
      expect(service.drop({}, token, action)).toBe(false);
      expect(service.drop(bars[0].webContents, 'stale', action)).toBe(false);
      expect(service.drop(bars[0].webContents, token, action)).toBe(true);
    });
    expect(await service.start(token)).toEqual({ ok: true, action });
    expect(owner.show).toHaveBeenCalledOnce();
    service.dispose();
  },
);
it('recovers from a native exception, permits another drag and rejects stale capabilities', async () => {
  const { owner, service, prepare, bars } = await fixture();
  const { token } = await prepare();
  owner.webContents.startDrag.mockImplementationOnce(() => {
    throw Error('native');
  });
  expect(await service.start(token)).toEqual({ ok: false });
  expect(owner.showInactive).toHaveBeenCalledOnce();
  expect((await service.start(token)).ok).toBe(true);
  service.release(token);
  expect(bars[0].destroy).toHaveBeenCalledOnce();
  expect((await service.start(token)).ok).toBe(false);
  service.dispose();
});
it('defers teardown until the native drag ends and does not reopen an exiting application', async () => {
  const { owner, service, prepare, bars } = await fixture();
  const { token } = await prepare();
  owner.webContents.startDrag.mockImplementation(() => {
    service.release(token);
    expect(bars[0].destroy).not.toHaveBeenCalled();
    service.dispose();
  });
  await service.start(token);
  expect(bars[0].isDestroyed()).toBe(true);
  expect(owner.showInactive).not.toHaveBeenCalled();
});
it('rejects external paths and unsupported image data without hiding the editor', async () => {
  const { service, owner, bars } = await fixture();
  expect((await service.prepare({ image: 'file:///private.png' })).ok).toBe(false);
  expect((await service.start('../../private.png')).ok).toBe(false);
  expect(bars).toHaveLength(0);
  expect(owner.hide).not.toHaveBeenCalled();
  service.dispose();
});
