import { expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
const { bindWindowFullscreen } = createRequire(import.meta.url)(
  '../electron/window-fullscreen.cjs',
);

function fixture() {
  const state = { fullscreen: false, visible: true, minimized: false, destroyed: false };
  const app = new EventEmitter();
  const win = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(),
    isDestroyed: () => state.destroyed,
    isFullScreen: () => state.fullscreen,
    isVisible: () => state.visible,
    isMinimized: () => state.minimized,
    close: vi.fn(),
    setFullScreen: vi.fn((active: boolean) => {
      state.fullscreen = active;
      win.emit(active ? 'enter-full-screen' : 'leave-full-screen');
    }),
  });
  let serial = 0;
  const blocker = { start: vi.fn(() => serial++), stop: vi.fn() };
  const controls = bindWindowFullscreen(win, app, blocker);
  const key = (name: string, modifiers: Record<string, unknown> = {}) => {
    const event = { preventDefault: vi.fn() };
    win.webContents.emit('before-input-event', event, {
      type: 'keyDown',
      key: name,
      ...modifiers,
    });
    return event;
  };
  return { state, app, win, blocker, controls, key };
}

it('keeps the display awake only in fullscreen by default without duplicate blockers', () => {
  const { win, blocker } = fixture();
  expect(blocker.start).not.toHaveBeenCalled();
  win.setFullScreen(true);
  win.emit('show');
  win.emit('enter-full-screen');
  expect(blocker.start).toHaveBeenCalledExactlyOnceWith('prevent-display-sleep');
  win.setFullScreen(false);
  expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(0);
  win.emit('closed');
  expect(blocker.stop).toHaveBeenCalledTimes(1);
});

it('applies opt-out immediately and keeps it across fullscreen transitions', () => {
  const { win, blocker, controls } = fixture();
  controls.configureKeepAwake(false);
  win.setFullScreen(true);
  expect(blocker.start).not.toHaveBeenCalled();
  controls.configureKeepAwake(true);
  controls.configureKeepAwake(true);
  expect(blocker.start).toHaveBeenCalledTimes(1);
  controls.configureKeepAwake(false);
  win.setFullScreen(false);
  win.setFullScreen(true);
  expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(0);
  expect(blocker.start).toHaveBeenCalledTimes(1);
  expect(controls.configureKeepAwake('true')).toBe(false);
  expect(blocker.start).toHaveBeenCalledTimes(1);
});

it('releases while minimized or hidden and reacquires when fullscreen is visible', () => {
  const { state, win, blocker } = fixture();
  win.setFullScreen(true);
  state.minimized = true;
  win.emit('minimize');
  expect(blocker.stop).toHaveBeenLastCalledWith(0);
  state.minimized = false;
  win.emit('restore');
  expect(blocker.start).toHaveBeenCalledTimes(2);
  state.visible = false;
  win.emit('hide');
  expect(blocker.stop).toHaveBeenLastCalledWith(1);
  state.visible = true;
  win.emit('show');
  expect(blocker.start).toHaveBeenCalledTimes(3);
});

for (const event of ['render-process-gone', 'did-start-loading'])
  it(`releases on ${event} until the renderer reapplies its preference`, () => {
    const { win, blocker, controls } = fixture();
    win.setFullScreen(true);
    win.webContents.emit(event);
    win.emit('show');
    expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(0);
    expect(blocker.start).toHaveBeenCalledTimes(1);
    controls.configureKeepAwake(true);
    expect(blocker.start).toHaveBeenCalledTimes(2);
  });

for (const event of ['closed', 'before-quit'])
  it(`cleans up on ${event} even without a fullscreen-exit event`, () => {
    const { win, app, blocker, controls } = fixture();
    win.setFullScreen(true);
    (event === 'closed' ? win : app).emit(event);
    app.emit('before-quit');
    win.emit('closed');
    win.emit('show');
    expect(controls.configureKeepAwake(true)).toBe(false);
    expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(0);
    expect(blocker.start).toHaveBeenCalledTimes(1);
    expect(win.webContents.listenerCount('before-input-event')).toBe(0);
  });

it('can quit from the closed listener after Electron invalidates the webContents getter', () => {
  const { win, app, blocker } = fixture();
  win.setFullScreen(true);
  const contents = win.webContents;
  Object.defineProperty(win, 'webContents', {
    get() {
      throw Error('Object has been destroyed');
    },
  });
  win.prependOnceListener('closed', () => app.emit('before-quit'));
  expect(() => win.emit('closed')).not.toThrow();
  expect(contents.listenerCount('before-input-event')).toBe(0);
  expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(0);
});

it('routes fullscreen Alt+F4 through normal close without bypassing cancellation', () => {
  const { win, blocker, key } = fixture();
  win.setFullScreen(true);
  expect(key('F4', { alt: true }).preventDefault).toHaveBeenCalledTimes(1);
  key('F4', { alt: true, isAutoRepeat: true });
  key('F4', { alt: true, type: 'keyUp' });
  key('F4');
  expect(key('F4', { alt: true, control: true }).preventDefault).not.toHaveBeenCalled();
  expect(win.close).toHaveBeenCalledTimes(1);
  // close() may be cancelled by the normal window/beforeunload handlers.
  expect(win.isFullScreen()).toBe(true);
  expect(blocker.stop).not.toHaveBeenCalled();
  win.emit('closed');
  expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(0);
});

it('retains F11/Escape behavior without reacting to modifiers or held-key repeats', () => {
  const { win, key } = fixture();
  key('F11', { alt: true });
  expect(win.isFullScreen()).toBe(false);
  key('F11');
  key('F11', { isAutoRepeat: true });
  expect(win.isFullScreen()).toBe(true);
  key('Escape');
  expect(win.isFullScreen()).toBe(false);
  expect(key('Escape').preventDefault).not.toHaveBeenCalled();
  expect(key('F4', { alt: true }).preventDefault).not.toHaveBeenCalled();
  expect(win.close).not.toHaveBeenCalled();
});
