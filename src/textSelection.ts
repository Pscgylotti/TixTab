import RBush from 'rbush';

export interface GlyphHit {
  node: Text;
  start: number;
  end: number;
  rect: DOMRect;
  boundary?: number;
}
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const boundaries = new WeakMap<
  Text,
  { text: string; visibleEnd: number; segments: { index: number; segment: string }[] }
>();
interface TextBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  node: Text;
  horizontal: boolean;
  rtl: boolean;
  openLeft: boolean;
  openRight: boolean;
}
interface TextRow {
  center: number;
  height: number;
  boxes: TextBox[];
}
function visualRows(boxes: TextBox[]) {
  const centerY = (b: TextBox) => (b.minY + b.maxY) / 2;
  const rows: TextRow[] = [];
  for (const box of boxes.filter((b) => b.horizontal).sort((a, b) => centerY(a) - centerY(b))) {
    const center = centerY(box),
      height = box.maxY - box.minY;
    const last = rows.at(-1);
    if (!last || center - last.center > Math.max(height, last.height) * 0.45) {
      rows.push({ center, height, boxes: [box] });
    } else {
      last.boxes.push(box);
      // The body text gives a better row center than a small gutter number.
      if (height > last.height) Object.assign(last, { center, height });
    }
  }
  for (const row of rows) {
    row.boxes.sort((a, b) => a.minX - b.minX);
    row.boxes.forEach((box, index) => {
      const previous = row.boxes[index - 1],
        next = row.boxes[index + 1];
      box.openLeft = !previous || box.minX - previous.maxX > row.height * 2;
      box.openRight = !next || next.minX - box.maxX > row.height * 2;
    });
  }
  return rows;
}
function rowAtY(rows: TextRow[], y: number, previous?: Text) {
  let low = 0,
    high = rows.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (rows[mid].center < y) low = mid + 1;
    else high = mid;
  }
  const above = rows[low - 1],
    below = rows[low];
  if (!above || !below) return above ?? below;
  let split = (above.center + below.center) / 2;
  if (previous) {
    const tolerance = Math.min(below.center - above.center, above.height, below.height) * 0.12;
    if (above.boxes.some((b) => b.node === previous)) split += tolerance;
    else if (below.boxes.some((b) => b.node === previous)) split -= tolerance;
  }
  return y <= split ? above : below;
}
const layouts = new WeakMap<
  HTMLElement,
  {
    width: number;
    height: number;
    tree: RBush<TextBox>;
    rows: TextRow[];
  }
>();
export function invalidateTextLayout(root: HTMLElement) {
  layouts.delete(root);
}
function textLayout(root: HTMLElement, bounds: DOMRect) {
  let layout = layouts.get(root);
  if (layout?.width === bounds.width && layout.height === bounds.height) return layout;
  const boxes: TextBox[] = [];
  for (const span of root.querySelectorAll('span')) {
    const node = span.firstChild;
    if (!(node instanceof Text) || !node.data.trim() || span.getAttribute('role') === 'img')
      continue;
    const rect = span.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    // Cache page-relative geometry: scrolling/panning only changes the root origin.
    boxes.push({
      minX: rect.left - bounds.left,
      minY: rect.top - bounds.top,
      maxX: rect.right - bounds.left,
      maxY: rect.bottom - bounds.top,
      node,
      horizontal:
        !parseFloat(span.style.getPropertyValue('--rotate')) &&
        !Number(
          span.closest<HTMLElement>('[data-main-rotation]')?.dataset.mainRotation ??
            root.dataset.mainRotation,
        ),
      rtl: span.dir === 'rtl',
      openLeft: false,
      openRight: false,
    });
  }
  layout = {
    width: bounds.width,
    height: bounds.height,
    tree: new RBush<TextBox>().load(boxes),
    rows: visualRows(boxes),
  };
  layouts.set(root, layout);
  return layout;
}
function spatialText(root: HTMLElement, x: number, y: number, strict: boolean, previous?: Text) {
  const bounds = root.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return null;
  const { tree, rows } = textLayout(root, bounds);
  const px = x - bounds.left,
    py = y - bounds.top;
  let best: TextBox | null = null,
    score = Infinity;
  for (const box of tree.search({ minX: px - 28, maxX: px + 28, minY: py - 6, maxY: py + 6 })) {
    const height = box.maxY - box.minY;
    const dy = Math.max(box.minY - py, 0, py - box.maxY);
    if (dy > Math.min(6, height * 0.2)) continue;
    const dx = Math.max(box.minX - px, 0, px - box.maxX);
    if (dx > 6) {
      // Extend both visual edges of a line, but not gaps between adjacent words.
      if (!box.horizontal || dx > Math.min(28, Math.max(12, height * 0.8))) continue;
      if (!(px < box.minX ? box.openLeft : box.openRight)) continue;
    }
    const nextScore = dy * 8 + dx;
    if (nextScore < score) {
      best = box;
      score = nextScore;
    }
  }
  // While dragging in whitespace, resolve the row before the horizontal
  // distance. A longer neighboring line must not attract the selection end.
  if (!strict && (!best || best.horizontal)) {
    const row = rowAtY(rows, py, previous);
    if (
      row &&
      !(best && best.minX <= px && px <= best.maxX && best.minY <= py && py <= best.maxY)
    ) {
      let distance = Infinity;
      for (const box of row.boxes) {
        const dx = Math.max(box.minX - px, 0, px - box.maxX);
        if (dx < distance) {
          distance = dx;
          best = box;
        }
      }
    }
  }
  if (!best) return null;
  const side = !best.horizontal ? null : px < best.minX ? 'left' : px >= best.maxX ? 'right' : null;
  return { box: best, edge: side && ((side === 'left') !== best.rtl ? 'start' : 'end') };
}
/** Use character boxes, not the nearest caret boundary: touching the right half
 * of the first glyph must still include that glyph when starting a drag. */
export function glyphAtPoint(
  root: HTMLElement,
  x: number,
  y: number,
  strict = false,
  previous?: GlyphHit,
): GlyphHit | null {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  const caret = doc.caretPositionFromPoint?.(x, y),
    range = caret ? null : doc.caretRangeFromPoint?.(x, y);
  const nativeNode = caret?.offsetNode ?? range?.startContainer,
    offset = caret?.offset ?? range?.startOffset ?? 0;
  const spatial = spatialText(root, x, y, strict, previous?.node);
  const node = spatial?.box.node ?? (!strict ? nativeNode : null);
  if (!(node instanceof Text) || !node.length || !root.contains(node)) return null;
  let cached = boundaries.get(node);
  if (!cached || cached.text !== node.data) {
    cached = {
      text: node.data,
      visibleEnd: node.data.trimEnd().length,
      segments: [...graphemes.segment(node.data)],
    };
    boundaries.set(node, cached);
  }
  const segments = cached.segments;
  const boxAt = (i: number) => {
    const segment = segments[i],
      r = document.createRange();
    r.setStart(node, segment.index);
    r.setEnd(node, segment.index + segment.segment.length);
    return r.getBoundingClientRect();
  };
  if (spatial?.edge) {
    const startEdge = spatial.edge === 'start';
    let i = startEdge ? 0 : segments.length - 1;
    while (!segments[i].segment.trim()) i += startEdge ? 1 : -1;
    const start = segments[i].index,
      end = start + segments[i].segment.length;
    return { node, start, end, rect: boxAt(i), boundary: startEdge ? start : end };
  }
  let low = 0,
    high = segments.length;
  if (node === nativeNode) {
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (segments[mid].index < offset) low = mid + 1;
      else high = mid;
    }
  } else {
    // Browser caret lookup can return an entirely different line in blank
    // margins. Locate a glyph inside the geometrically chosen span instead.
    const first = boxAt(0),
      last = boxAt(segments.length - 1);
    const vertical = Math.abs(last.top - first.top) > Math.abs(last.left - first.left);
    const center = (r: DOMRect) => (vertical ? (r.top + r.bottom) / 2 : (r.left + r.right) / 2);
    const direction = center(last) >= center(first) ? 1 : -1;
    const point = (vertical ? y : x) * direction;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (center(boxAt(mid)) * direction < point) low = mid + 1;
      else high = mid;
    }
  }
  let best: GlyphHit | null = null,
    distance = Infinity;
  for (const segment of segments.slice(Math.max(0, low - 2), low + 2)) {
    const start = segment.index,
      end = start + segment.segment.length;
    const r = document.createRange();
    r.setStart(node, start);
    r.setEnd(node, end);
    const rect = r.getBoundingClientRect();
    const dx = Math.max(rect.left - x, 0, x - rect.right),
      dy = Math.max(rect.top - y, 0, y - rect.bottom),
      d = Math.hypot(dx, dy);
    if (d < distance) {
      best = { node, start, end, rect };
      distance = d;
    }
  }
  if (strict && distance > 6) return null;
  const box = spatial?.box;
  if (
    strict &&
    best &&
    box &&
    (box.rtl ? box.openLeft : box.openRight) &&
    best.end >= cached.visibleEnd
  ) {
    if (
      best.start >= cached.visibleEnd ||
      (box.rtl
        ? x < best.rect.left + best.rect.width / 2
        : x > best.rect.left + best.rect.width / 2)
    ) {
      // A final punctuation mark (possibly followed by PDF padding spaces)
      // previews its trailing boundary. Keep ordinary drag hits inclusive.
      best.boundary = cached.visibleEnd;
    }
  }
  return best;
}
/** Preview the same boundary that will anchor a drag. */
export function glyphCaret(hit: GlyphHit) {
  const range = document.createRange();
  range.setStart(hit.node, hit.boundary ?? hit.start);
  range.collapse(true);
  const rect = range.getBoundingClientRect();
  return rect.height || rect.width
    ? rect
    : new DOMRect(
        (hit.boundary === hit.end) !== (hit.node.parentElement?.dir === 'rtl')
          ? hit.rect.right
          : hit.rect.left,
        hit.rect.top,
        0,
        hit.rect.height,
      );
}
export function selectGlyphs(anchor: GlyphHit, focus: GlyphHit) {
  const start = document.createRange(),
    end = document.createRange();
  start.setStart(anchor.node, anchor.start);
  start.collapse(true);
  end.setStart(focus.node, focus.start);
  end.collapse(true);
  const forward = start.compareBoundaryPoints(Range.START_TO_START, end) <= 0;
  getSelection()?.setBaseAndExtent(
    anchor.node,
    anchor.boundary ?? (forward ? anchor.start : anchor.end),
    focus.node,
    focus.boundary ?? (forward ? focus.end : focus.start),
  );
}
export function selectWord(hit: GlyphHit) {
  const segments = [
    ...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(hit.node.data),
  ];
  const segment = segments.find(
    (s) => hit.start >= s.index && hit.start < s.index + s.segment.length,
  );
  if (segment)
    getSelection()?.setBaseAndExtent(
      hit.node,
      segment.index,
      hit.node,
      segment.index + segment.segment.length,
    );
}
