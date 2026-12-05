const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

/** Prepared PNG capabilities: the renderer never supplies a filesystem path. */
function createCaptureDrag({
  BrowserWindow,
  nativeImage,
  screen,
  root,
  owner,
  platform = process.platform,
}) {
  const entries = new Map();
  let active = null,
    disposed = false;
  const eraseLater = (entry) => {
    const remove = () => fs.unlink(entry.file).catch(() => {});
    // Some external editors read the dropped file after their drop handler returns.
    if (entry.used) setTimeout(remove, 10 * 60 * 1000).unref();
    else void remove();
  };
  const release = (entry) => {
    if (!entry) return;
    entry.released = true;
    if (active === entry) return;
    entries.delete(entry.token);
    if (!entry.bar.isDestroyed()) entry.bar.destroy();
    eraseLater(entry);
  };
  const restore = (entry) => {
    if (!entry.bar.isDestroyed()) {
      entry.bar.hide();
      entry.bar.setAlwaysOnTop(false);
    }
    if (!disposed && entry.wasVisible && !owner.isDestroyed()) {
      if (entry.action) owner.show();
      else owner.showInactive();
    }
  };
  return {
    async prepare(request) {
      if (disposed || owner.isDestroyed() || active || platform !== 'win32') return { ok: false };
      const data = request?.image;
      if (
        typeof data !== 'string' ||
        data.length > 48 * 1024 * 1024 ||
        !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(data)
      )
        return { ok: false };
      const bitmap = nativeImage.createFromDataURL(data);
      const size = bitmap.getSize();
      if (bitmap.isEmpty() || !size.width || !size.height || size.width * size.height > 64_000_000)
        return { ok: false };
      const token = randomUUID();
      const file = path.join(root, `capture-${token}.png`);
      let bar;
      try {
        await fs.mkdir(root, { recursive: true });
        await fs.writeFile(file, bitmap.toPNG(), { flag: 'wx' });
        if (disposed || owner.isDestroyed()) throw new Error('closed');
        bar = new BrowserWindow({
          width: 720,
          height: 60,
          show: false,
          frame: false,
          skipTaskbar: true,
          resizable: false,
          minimizable: false,
          maximizable: false,
          focusable: false,
          autoHideMenuBar: true,
          backgroundColor: '#202733',
          webPreferences: {
            preload: path.join(__dirname, 'capture-drag-preload.cjs'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        });
        bar.setMenu(null);
        bar.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        bar.webContents.on('will-navigate', (event) => event.preventDefault());
        const entry = {
          token,
          file,
          bar,
          used: false,
          released: false,
          icon: bitmap.resize(size.width >= size.height ? { width: 120 } : { height: 120 }),
          action: null,
          wasVisible: false,
        };
        entries.set(token, entry);
        await bar.loadFile(path.join(__dirname, 'capture-drag.html'), {
          query: {
            token,
            lang: request?.locale === 'zh-CN' ? 'zh-CN' : 'en',
          },
        });
        if (disposed || owner.isDestroyed() || entry.released) {
          release(entry);
          return { ok: false };
        }
        return { ok: true, token };
      } catch {
        entries.delete(token);
        if (bar && !bar.isDestroyed()) bar.destroy();
        await fs.unlink(file).catch(() => {});
        return { ok: false };
      }
    },
    async start(token) {
      const entry = entries.get(token);
      if (
        disposed ||
        active ||
        !entry ||
        entry.released ||
        entry.bar.isDestroyed() ||
        owner.isDestroyed()
      )
        return { ok: false };
      active = entry;
      entry.action = null;
      entry.wasVisible = owner.isVisible();
      try {
        const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
        const width = Math.min(900, area.width);
        entry.bar.setBounds({
          x: Math.round(area.x + (area.width - width) / 2),
          y: area.y,
          width,
          height: 64,
        });
        owner.hide();
        // Hiding the foreground editor lets Windows raise the drop target.
        // Place the visible bar above it after that handoff, without activation.
        entry.bar.showInactive();
        entry.bar.setAlwaysOnTop(true, 'screen-saver');
        entry.bar.moveTop();
        entry.used = true;
        // Windows StartDragAndDrop runs a nested native loop until drop / Escape.
        // Keep the source webContents alive while its window is hidden.
        owner.webContents.startDrag({ file: entry.file, icon: entry.icon });
        // Let the toolbar's renderer drop event reach IPC before hiding it.
        await new Promise((resolve) => setTimeout(resolve, 150));
        return { ok: true, action: entry.action || 'external' };
      } catch {
        return { ok: false };
      } finally {
        active = null;
        restore(entry);
        if (entry.released || disposed) release(entry);
      }
    },
    drop(sender, token, action) {
      if (
        !active ||
        active.bar.webContents !== sender ||
        active.token !== token ||
        !['cancel', 'insert'].includes(action)
      )
        return false;
      active.action = action;
      return true;
    },
    release(token) {
      release(entries.get(token));
    },
    dispose(restoreWindow = false) {
      if (restoreWindow && active?.wasVisible && !owner.isDestroyed()) owner.show();
      disposed = true;
      for (const entry of entries.values()) {
        entry.released = true;
        if (!entry.bar.isDestroyed()) entry.bar.destroy();
        if (active !== entry) release(entry);
      }
    },
  };
}
module.exports = { createCaptureDrag };
