import type { Notebook, Page, ReviewNote } from './model';
import { withCapturedPage, type PageRegion } from './capturePage';
import { editablePages } from './scratchPaper';
import { cullingInkBounds } from './ink';
import { inkLayerIndex } from './pageLayers';
import type { PDFDocumentProxy } from './pdfTypes';

type Tile = {
  pageId: string;
  objectIds?: string[];
  region?: PageRegion;
  frame?: PageRegion;
  label?: string;
};
function number(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    throw Error('Invalid contact sheet dimensions');
  return value;
}
function rectangle(r: PageRegion) {
  if (!r || ![r.x, r.y, r.width, r.height].every(Number.isFinite) || r.width <= 0 || r.height <= 0)
    throw Error('Invalid render rectangle');
  return r;
}
export function planSheet(args: Record<string, unknown>) {
  const tiles = args.tiles as Tile[];
  if (!Array.isArray(tiles) || tiles.length < 1 || tiles.length > 32)
    throw Error('Expected 1–32 tiles');
  const columns = number(args.columns ?? Math.ceil(Math.sqrt(tiles.length)), 1, 32);
  const w = number(args.tileWidth ?? 320, 32, 2048),
    h = number(args.tileHeight ?? 240, 32, 2048),
    gap = number(args.gap ?? 8, 0, 128);
  const frames = tiles.map((tile, i) => {
    if (
      !tile ||
      typeof tile.pageId !== 'string' ||
      (tile.label !== undefined && (typeof tile.label !== 'string' || tile.label.length > 160))
    )
      throw Error('Invalid tile');
    if (tile.region) rectangle(tile.region);
    const frame = rectangle(
      tile.frame ?? {
        x: (i % columns) * (w + gap),
        y: Math.floor(i / columns) * (h + gap),
        width: w,
        height: h,
      },
    );
    if (frame.x < 0 || frame.y < 0 || frame.width < 1 || frame.height < (tile.label ? 24 : 1))
      throw Error('Invalid tile frame');
    return frame;
  });
  const width = Math.ceil(Math.max(...frames.map((r) => r.x + r.width))),
    height = Math.ceil(Math.max(...frames.map((r) => r.y + r.height)));
  if (
    width > 4096 ||
    height > 4096 ||
    width * height > 4_000_000 ||
    frames.reduce((a, r) => a + r.width * r.height, 0) > 12_000_000
  )
    throw Error('Contact sheet exceeds render budget; use fewer or smaller tiles');
  return { tiles, frames, width, height };
}
function content(page: Page, tile: Tile) {
  let region: PageRegion = { x: 0, y: 0, width: page.width, height: page.height };
  if (tile.objectIds !== undefined) {
    if (!Array.isArray(tile.objectIds) || !tile.objectIds.length || tile.objectIds.length > 256)
      throw Error('Invalid object selection');
    const ids = new Set(tile.objectIds);
    const images = page.images.filter((o) => ids.has(o.id)),
      strokes = page.strokes.filter((o) => ids.has(o.id));
    const reviews = (page.reviews ?? []).filter((note) => ids.has(note.id));
    if (images.length + strokes.length + reviews.length !== ids.size)
      throw Error('Unknown object ID on page ' + page.id);
    const bounds = [
      ...strokes.map(cullingInkBounds),
      ...[...images, ...reviews.map((n) => n.region)].map((o) => ({
        minX: o.x,
        minY: o.y,
        maxX: o.x + o.width,
        maxY: o.y + o.height,
      })),
    ];
    const x = Math.min(...bounds.map((b) => b.minX)),
      y = Math.min(...bounds.map((b) => b.minY));
    region = {
      x,
      y,
      width: Math.max(1, Math.max(...bounds.map((b) => b.maxX)) - x),
      height: Math.max(1, Math.max(...bounds.map((b) => b.maxY)) - y),
    };
    page = {
      ...page,
      sourceIndex: null,
      paper: 'plain',
      paperColor: '#ffffff',
      inkLayer: page.images.slice(0, inkLayerIndex(page)).filter((o) => ids.has(o.id)).length,
      images,
      strokes,
      reviews,
    };
  }
  return { page, region: tile.region ?? region };
}
function drawReview(
  ctx: CanvasRenderingContext2D,
  n: ReviewNote,
  region: PageRegion,
  left: number,
  top: number,
  scale: number,
  showText: boolean,
) {
  const x = left + (n.region.x - region.x) * scale,
    y = top + (n.region.y - region.y) * scale,
    w = n.region.width * scale,
    h = n.region.height * scale;
  ctx.strokeStyle = '#bd8722';
  ctx.strokeRect(x + 0.5, y + 0.5, Math.max(0, w - 1), Math.max(0, h - 1));
  if (!showText || w < 8 || h < 8) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = '#fff5d8';
  ctx.fillRect(x + 1, y + 1, w - 2, h - 2);
  ctx.fillStyle = '#40321e';
  ctx.font = '14px sans-serif';
  let line = '',
    baseline = y + 16;
  for (const ch of n.text) {
    if (ch === '\n' || (line && ctx.measureText(line + ch).width > w - 8)) {
      ctx.fillText(line, x + 4, baseline);
      line = '';
      baseline += 17;
      if (baseline > y + h) break;
    }
    if (ch !== '\n') line += ch;
  }
  if (line) ctx.fillText(line, x + 4, baseline);
  ctx.restore();
}
export async function renderSheet(
  n: Notebook,
  pdf: PDFDocumentProxy | null,
  args: Record<string, unknown>,
  signal: AbortSignal,
) {
  const { tiles, frames, width, height } = planSheet(args),
    pages = new Map(editablePages(n).map((p) => [p.id, p]));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#edf0f4';
    ctx.fillRect(0, 0, width, height);
    for (const [i, tile] of tiles.entries()) {
      signal.throwIfAborted();
      const source = pages.get(tile.pageId);
      if (!source) throw Error('Unknown page ' + tile.pageId);
      const { page, region } = content(source, tile),
        frame = frames[i],
        labelHeight = tile.label ? 22 : 0;
      if (
        tile.region &&
        (region.x < 0 ||
          region.y < 0 ||
          region.x + region.width > source.width + 0.001 ||
          region.y + region.height > source.height + 0.001)
      )
        throw Error('Crop outside page');
      const scale = Math.min(
        frame.width / region.width,
        (frame.height - labelHeight) / region.height,
      );
      const w = region.width * scale,
        h = region.height * scale;
      ctx.fillStyle = 'white';
      ctx.fillRect(frame.x, frame.y, frame.width, frame.height);
      const left = frame.x + (frame.width - w) / 2,
        top = frame.y + (frame.height - labelHeight - h) / 2;
      await withCapturedPage(
        page,
        pdf,
        region,
        { scale, signal, night: args.night === true },
        (tileCanvas) => ctx.drawImage(tileCanvas, left, top, w, h),
      );
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, top, w, h);
      ctx.clip();
      for (const note of page.reviews ?? [])
        drawReview(ctx, note, region, left, top, scale, !!tile.objectIds);
      ctx.restore();
      if (tile.label) {
        ctx.fillStyle = '#253249';
        ctx.font = '14px sans-serif';
        ctx.fillText(
          tile.label,
          frame.x + 4,
          frame.y + frame.height - 6,
          Math.max(1, frame.width - 8),
        );
      }
    }
    for (const quality of [0.83, 0.55, 0.32]) {
      const url = canvas.toDataURL('image/jpeg', quality);
      if (args.output === 'file' || url.length <= 3_000_000) return url;
    }
    throw Error('Image too large for model input. Use smaller tiles or output=file.');
  } finally {
    canvas.width = canvas.height = 1;
  }
}
