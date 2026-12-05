import { expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
const { createProjectDrag } = createRequire(import.meta.url)('../electron/project-drag.cjs');

it.each([0, 1, 2])(
  'hands off a portable file and restores the tab window after native result %s',
  async (code) => {
    const root = await mkdtemp(path.join(tmpdir(), 'tixtab-project-drag-test-'));
    const owner = {
      isDestroyed: () => false,
      getBounds: () => ({ x: -1300, y: 20 }),
      getContentBounds: () => ({ x: -1292, y: 52, width: 900, height: 600 }),
      webContents: { getZoomFactor: () => 1.25 },
      getNativeWindowHandle: () => Buffer.from([12, 0, 0, 0]),
    };
    const screen = {
      dipToScreenRect: (_: unknown, rect: Record<string, number>) =>
        Object.fromEntries(Object.entries(rect).map(([k, v]) => [k, v * 2])),
    };
    let file = '';
    const native = {
      begin: vi.fn(() => 1),
      pending: vi.fn(() => true),
      drop: vi.fn((name: string) => {
        file = name;
        return code;
      }),
      end: vi.fn(),
    };
    const drag = createProjectDrag({ root, owner, screen, native });
    const region = { x: 0, y: 40, width: 720, height: 32, workBottom: 112 };
    try {
      const { token } = drag.begin(region);
      expect(native.begin).toHaveBeenCalledWith(12n, -2584, 40, 1800, 344);
      expect(await readdir(root)).toEqual([]);
      expect(drag.begin(region).ok).toBe(false);
      expect((await drag.drop(token, '乐谱:3/4', '{"version":1,"name":"演奏"}')).ok).toBe(code < 2);
      expect(native.end).toHaveBeenCalledTimes(1);
      expect(path.basename(file)).toBe('乐谱_3_4.tixtab');
      if (code === 0) expect(await readFile(file, 'utf8')).toContain('演奏');
      else expect(await readdir(root)).toEqual([]);
      const next = drag.begin(region);
      native.pending.mockReturnValue(false);
      await vi.waitFor(() => expect(native.end).toHaveBeenCalledTimes(2));
      expect((await drag.drop(next.token, 'late', 'late')).ok).toBe(true);
      expect(native.drop).toHaveBeenCalledTimes(1);
    } finally {
      drag.reset();
      await rm(root, { recursive: true, force: true });
    }
  },
);
