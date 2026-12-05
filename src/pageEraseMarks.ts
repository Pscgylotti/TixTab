import {
  hitStroke,
  imageHitRange,
  isPicture,
  type Page,
  type PlacedImage,
  type Point,
  type Stroke,
} from './model';
import { inkLayerIndex } from './pageLayers';
import { committedInkShape } from './ink';
import { sweptBounds, type Bounds } from './spatialIndex';

/** Marks remain a preview until pointer-up, so use the original ink geometry
 * for protection even after a stroke has already turned red. */
export class PageEraseMarks {
  readonly strokes = new Map<string, Stroke>();
  readonly images = new Map<string, PlacedImage>();
  private hitContext?: CanvasRenderingContext2D | null;

  private nearInk(stroke: Stroke, point: Point, distance: number) {
    if (typeof Path2D === 'undefined') return hitStroke(stroke, point, point, distance);
    this.hitContext ??= document.createElement('canvas').getContext('2d');
    const ctx = this.hitContext;
    if (!ctx) return hitStroke(stroke, point, point, distance);
    const path = committedInkShape(stroke);
    ctx.lineWidth = distance * 2;
    ctx.lineJoin = 'round';
    return (
      ctx.isPointInPath(path, point[0], point[1]) || ctx.isPointInStroke(path, point[0], point[1])
    );
  }

  sample(
    page: Page,
    from: Point,
    to: Point,
    radius: number,
    highlightWidth: number,
    protection: number,
    findInk: (box: Bounds) => Stroke[],
    findImages: (box: Bounds) => PlacedImage[],
  ) {
    if (!(radius > 0)) return;
    const objects = findImages(sweptBounds(from, to, radius));
    const ink = findInk(
      sweptBounds(from, to, objects.length ? Math.max(radius, protection) : radius),
    );
    for (const s of ink) {
      if (this.strokes.has(s.id) || !hitStroke(s, from, to, radius)) continue;
      this.strokes.set(s.id, {
        ...s,
        tool: 'ballpoint',
        color: '#e05b62',
        size: s.size + highlightWidth,
      });
    }
    const layer = inkLayerIndex(page);
    for (const image of objects) {
      if (this.images.has(image.id)) continue;
      const range = imageHitRange(image, from, to, radius);
      if (!range) continue;
      const belowInk = layer === page.images.length || page.images.indexOf(image) < layer;
      if (belowInk && isPicture(image) && ink.length) {
        const dx = to[0] - from[0],
          dy = to[1] - from[1];
        const exposed = (t: number) => {
          const p: Point = [from[0] + t * dx, from[1] + t * dy, to[2]];
          return !ink.some((s) => this.nearInk(s, p, protection));
        };
        // Check only the part of a fast sweep that actually touches this
        // picture. Moving off its edge must not retroactively erase it.
        const [start, end] = range;
        if (!exposed(start) && !exposed(end)) {
          const steps = Math.ceil((Math.hypot(dx, dy) * (end - start)) / (protection / 4));
          let found = false;
          for (let i = 1; i < steps && !found; i++)
            found = exposed(start + ((end - start) * i) / steps);
          if (!found) continue;
        }
      }
      this.images.set(image.id, image);
    }
  }
}
