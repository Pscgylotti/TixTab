const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function projectFilename(name) {
  const stem =
    String(name || '')
      .replace(/\.tixtab$/i, '')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .trim()
      .slice(0, 120)
      .replace(/[. ]+$/, '') || 'TixTab';
  return (
    (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem) ? '_' : '') + stem + '.tixtab'
  );
}

async function removeSnapshot(entry) {
  await fs.unlink(entry.file).catch(() => {});
  await fs.rmdir(path.dirname(entry.file)).catch(() => {});
}

async function prune(root) {
  const expiry = Date.now() - 86400000;
  for (const dir of await fs.readdir(root, { withFileTypes: true })) {
    if (!dir.isDirectory() || !/^tab-[\w-]{6}$/.test(dir.name)) continue;
    const folder = path.join(root, dir.name);
    for (const child of await fs.readdir(folder, { withFileTypes: true })) {
      if (!child.isFile() || !child.name.endsWith('.tixtab')) continue;
      const file = path.join(folder, child.name);
      if ((await fs.stat(file)).mtimeMs < expiry) await removeSnapshot({ file });
    }
  }
}

function dragGeometry(owner, screen, region) {
  if (
    !region ||
    !['x', 'y', 'width', 'height', 'workBottom'].every((k) => Number.isFinite(region[k]))
  )
    return;
  const content = owner.getContentBounds(),
    frame = owner.getBounds();
  const zoom = owner.webContents.getZoomFactor();
  const x = Math.max(0, Math.round(region.x * zoom)),
    y = Math.max(0, Math.round(region.y * zoom));
  const right = Math.min(content.width, Math.round((region.x + region.width) * zoom));
  const bottom = Math.min(content.height, Math.round((region.y + region.height) * zoom));
  const workBottom = Math.min(content.height, Math.round(region.workBottom * zoom));
  if (right <= x || bottom <= y || workBottom < bottom) return;
  return screen.dipToScreenRect(owner, {
    x: content.x + x,
    y: frame.y,
    width: right - x,
    height: content.y + workBottom - frame.y,
  });
}

function nativeDrag(library) {
  const dll = require('koffi').load(library);
  return {
    begin: dll.func('int32 BeginProjectDrag(uintptr_t window, int32 x, int32 y, int32 w, int32 h)'),
    pending: dll.func('int32 ProjectDragPending()'),
    drop: dll.func('int32 DropProjectFile(str16 file)'),
    end: dll.func('void EndProjectDrag()'),
  };
}

function createProjectDrag({ owner, screen, root, library, native }) {
  let active, initialized;
  function release(token) {
    if (!active || active.token !== token || active.dropping) return;
    clearInterval(active.poll);
    active = undefined;
    native.end();
  }
  return {
    begin(region) {
      if (active || owner.isDestroyed()) return { ok: false };
      try {
        const geometry = dragGeometry(owner, screen, region);
        if (!geometry) return { ok: false };
        const handle = owner.getNativeWindowHandle();
        const hwnd = handle.length === 8 ? handle.readBigUInt64LE() : BigInt(handle.readUInt32LE());
        native ??= nativeDrag(library);
        const { x, y, width, height } = geometry;
        const result = native.begin(hwnd, x, y, width, height);
        if (result !== 1) return { ok: result === 0 };
        const token = randomUUID();
        // Re-entry, release and Escape must restore the editor even while the
        // renderer is serializing a large project or an IPC file write is pending.
        const poll = setInterval(() => {
          if (!native.pending()) release(token);
        }, 16);
        poll.unref();
        active = { token, poll, preparing: false, dropping: false };
        return { ok: true, token };
      } catch {
        return { ok: false };
      }
    },
    async drop(token, name, data) {
      const gesture = active;
      if (!gesture || gesture.token !== token) return { ok: true };
      if (gesture.preparing) return { ok: false };
      gesture.preparing = true;
      let entry,
        copied = false;
      try {
        if (typeof name !== 'string' || typeof data !== 'string' || !data.length)
          return { ok: false };
        initialized ??= fs
          .mkdir(root, { recursive: true })
          .then(() => prune(root).catch(() => {}))
          .catch((e) => {
            initialized = undefined;
            throw e;
          });
        await initialized;
        if (active !== gesture) return { ok: true };
        const folder = await fs.mkdtemp(path.join(root, 'tab-'));
        entry = { file: path.join(folder, projectFilename(name)) };
        await fs.writeFile(entry.file, data, { flag: 'wx' });
        if (active !== gesture || !native.pending()) return { ok: true };
        clearInterval(gesture.poll);
        gesture.dropping = true;
        const result = native.drop(entry.file);
        copied = result === 0;
        return { ok: copied || result === 1 };
      } catch {
        return { ok: false };
      } finally {
        gesture.dropping = false;
        release(token);
        // External programs can open the supplied path just after Drop returns.
        if (entry && !copied) await removeSnapshot(entry);
      }
    },
    release,
    reset() {
      if (active) release(active.token);
    },
  };
}
module.exports = { createProjectDrag };
