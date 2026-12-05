import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFStream,
  PDFRef,
  type PDFObject,
} from 'pdf-lib';
import { sourceImages, type ImageDrawStep, type InspectedDraw } from './pdfSourceImages';
import { polygonBox, transformPolygon } from './pdfNightGeometry';
import { PdfViewport } from './pdfViewport';
import { blankPage, uid, type Notebook, type Page } from './model';
import type { AdvancedEdit } from './agentEdits';
import { t } from './i18n';

const key = PDFName.of;
function describe(obj: PDFObject | undefined): string | undefined {
  if (obj instanceof PDFArray)
    return (
      '[' +
      obj
        .asArray()
        .slice(0, 10)
        .map((v) => describe(v))
        .join(' ') +
      ']'
    );
  if (obj instanceof PDFDict || obj instanceof PDFRawStream) return 'dictionary';
  return obj?.toString().slice(0, 200);
}
async function scan(bytes: Uint8Array, signal: AbortSignal) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const draws: InspectedDraw[][] = doc.getPages().map(() => []);
  const maskUsers = new Map<string, string[]>();
  let signed = false;
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    const dict = obj instanceof PDFRawStream ? obj.dict : obj;
    if (!(dict instanceof PDFDict)) continue;
    if (dict.get(key('Type')) === key('Sig') || dict.has(key('ByteRange'))) signed = true;
    for (const name of ['Mask', 'SMask']) {
      const used = dict.get(key(name));
      if (used instanceof PDFRef) {
        const list = maskUsers.get(used.toString()) ?? [];
        list.push(ref.toString());
        maskUsers.set(used.toString(), list);
      }
    }
  }
  await sourceImages(
    doc,
    () => signal.throwIfAborted(),
    (draw) => {
      if (draws[draw.page].length >= 4096) throw Error('Too many image drawings on one page');
      draws[draw.page].push(draw);
    },
  );
  return { doc, draws, maskUsers, signed };
}
type Audit = Awaited<ReturnType<typeof scan>>;
function refOf(d: InspectedDraw) {
  return d.image.ref && PDFRef.of(...d.image.ref).toString();
}
const drawId = (page: number, index: number) => `pdf:${page}:${index}`;
function drawIndex(id: unknown, page: number) {
  const match = typeof id === 'string' && /^pdf:(\d+):(\d+)$/.exec(id);
  if (!match || Number(match[1]) !== page)
    throw Error('Read the PDF drawing ID from this page first');
  return Number(match[2]);
}
function metadata(a: Audit, draw: InspectedDraw, index: number) {
  const p = a.doc.getPage(draw.page),
    crop = p.getCropBox(),
    unit = p.node.lookup(key('UserUnit'));
  const viewport = new PdfViewport(
    {
      view: [crop.x, crop.y, crop.x + crop.width, crop.y + crop.height],
      rotation: p.getRotation().angle,
      userUnit: unit instanceof PDFNumber ? unit.asNumber() : 1,
      objectNumber: p.ref.objectNumber,
    },
    { scale: 1 },
  );
  const ref = refOf(draw),
    polygon = transformPolygon(draw.image.polygon, viewport.transform);
  const colors = draw.path.at(-1)?.resources?.lookup(key('ColorSpace'));
  const color = draw.dict.get(key('ColorSpace'));
  const occurrences = ref
    ? a.draws.flatMap((draws, p) =>
        draws.flatMap((d, i) => (refOf(d) === ref ? [drawId(p, i)] : [])),
      )
    : [drawId(draw.page, index)];
  return {
    id: drawId(draw.page, index),
    origin: 'pdf',
    region: polygonBox(polygon),
    polygon,
    pixelWidth: draw.image.width,
    pixelHeight: draw.image.height,
    colorSpace: describe(color),
    resolvedColorSpace: describe(
      a.doc.context.lookup(
        color instanceof PDFName && colors instanceof PDFDict
          ? (colors.get(color) ?? color)
          : color,
      ),
    ),
    bitsPerComponent: describe(draw.dict.get(key('BitsPerComponent'))),
    ref,
    inline: !!draw.image.inline,
    resourcePath: draw.path.map((s) => s.operand ?? 'BI'),
    owner: draw.image.owner,
    stencil: draw.dict.get(key('ImageMask'))?.toString() === 'true',
    softMask: describe(draw.dict.get(key('SMask'))),
    mask: describe(draw.dict.get(key('Mask'))),
    maskFor: ref ? (a.maskUsers.get(ref) ?? []) : [],
    referenceCount: occurrences.length,
    references: occurrences.slice(0, 48),
    editable: !draw.annotation && !a.signed,
    annotationAppearance: draw.annotation,
  };
}
export async function inspectPdfImages(
  n: Notebook,
  p: Page,
  args: Record<string, unknown>,
  signal: AbortSignal,
) {
  const { source } = n;
  if (!source || p.sourceIndex === null) return { images: [], total: 0 };
  const a = await scan(source, signal),
    all = a.draws[p.sourceIndex],
    offset = Number(args.offset ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error('Invalid offset');
  if (args.drawingId) {
    const i = drawIndex(args.drawingId, p.sourceIndex),
      draw = all[i];
    if (!draw) throw Error('Unknown drawing');
    const meta = metadata(a, draw, i);
    if (!args.preview) return meta;
    const { isolatedImagePdf } = await import('./pdfSourceImageDecode');
    const bytes = await isolatedImagePdf(a.doc, draw.image, () => signal.throwIfAborted());
    if (!bytes) throw Error('Image unavailable');
    return { image: await renderCrop(bytes, 0, undefined, args.night === true, signal) };
  }
  return {
    origin: 'pdf',
    coordinates: 'top-left displayed page units',
    total: all.length,
    images: all.slice(offset, offset + 32).map((d, i) => metadata(a, d, offset + i)),
    nextOffset: offset + 32 < all.length ? offset + 32 : null,
  };
}
async function renderCrop(
  source: Uint8Array,
  index: number,
  region: ReturnType<typeof polygonBox> | undefined,
  night: boolean,
  signal: AbortSignal,
) {
  const { loadPdf, destroyPdf } = await import('./pdf');
  const { withCapturedPage } = await import('./capturePage');
  const pdf = await loadPdf(source);
  try {
    const view = (await pdf.getPage(index + 1)).getViewport({ scale: 1 });
    const r = region ?? { x: 0, y: 0, width: view.width, height: view.height };
    if (!(r.width > 0 && r.height > 0)) throw Error('Drawing has empty bounds');
    return await withCapturedPage(
      { ...blankPage(view.width, view.height), sourceIndex: index },
      pdf,
      r,
      { scale: Math.min(3, 900 / Math.max(r.width, r.height)), night, signal },
      (c) => c.toDataURL('image/jpeg', 0.85),
    );
  } finally {
    await destroyPdf(pdf);
  }
}

function reachableObjects(doc: PDFDocument) {
  const refs = new Set<PDFRef>(),
    visited = new Set<PDFObject>();
  const pending = Object.values(doc.context.trailerInfo).filter((v): v is PDFObject => !!v);
  while (pending.length) {
    const value = pending.pop()!;
    if (visited.has(value)) continue;
    visited.add(value);
    if (value instanceof PDFRef) {
      refs.add(value);
      const target = doc.context.lookup(value);
      if (target) pending.push(target);
    } else if (value instanceof PDFStream) pending.push(value.dict);
    else if (value instanceof PDFDict) for (const [, child] of value.entries()) pending.push(child);
    else if (value instanceof PDFArray) for (const child of value.asArray()) pending.push(child);
  }
  return refs;
}

// Omit an unused name only in scopes where every consumer can be accounted for.
// Glyph programs, patterns and Forms without their own Resources can inherit names.
function removableName(step: ImageDrawStep, objects: PDFDict) {
  if (
    !step.operand ||
    !step.resources ||
    step.resources.keys().some((k) => {
      if (['XObject', 'ProcSet', 'ColorSpace'].includes(k.decodeText())) return false;
      const scope = step.resources!.lookup(k);
      return !(scope instanceof PDFDict && scope.keys().length === 0);
    })
  )
    return;
  for (const [name] of objects.entries()) {
    const child = objects.lookup(name);
    if (!(child instanceof PDFRawStream)) return;
    const type = child.dict.get(key('Subtype'));
    if (type !== key('Image') && !(type === key('Form') && child.dict.has(key('Resources'))))
      return;
  }
  const operand = step.operand;
  // Encoded PDF names can use different spellings. Retain the dictionary entry in that case.
  if (step.data.includes(35)) return;
  for (let at = step.data.indexOf(47); at >= 0; at = step.data.indexOf(47, at + 1)) {
    if (at >= step.start && at < step.end) continue;
    let i = 1;
    while (i < operand.length && step.data[at + i] === operand.charCodeAt(i)) i++;
    if (i === operand.length) return;
  }
  return key(operand.slice(1));
}

// Clone the resource dictionary and each containing Form along this one drawing path.
// Shared forms, image streams, masks and inherited page resources stay valid for other uses.
async function rewrite(a: Audit, draw: InspectedDraw, data?: string) {
  const { doc } = a,
    ctx = doc.context,
    p = doc.getPage(draw.page);
  const reachableBefore = reachableObjects(doc);
  let replacement = data
    ? (data.startsWith('data:image/png;') ? await doc.embedPng(data) : await doc.embedJpg(data)).ref
    : undefined;
  for (let i = draw.path.length - 1; i >= 0; i--) {
    const step = draw.path[i],
      resources = step.resources?.clone(ctx) ?? ctx.obj({});
    let op = ' ';
    const original = resources.lookup(key('XObject'));
    const unused =
      original instanceof PDFDict && !p.node.Annots()?.size()
        ? removableName(step, original)
        : undefined;
    if (replacement || unused) {
      const objects = original instanceof PDFDict ? original.clone(ctx) : ctx.obj({});
      if (unused) objects.delete(unused);
      if (replacement) {
        const name = objects.uniqueKey('TixImage');
        objects.set(name, replacement);
        op = ' ' + name.toString() + ' Do ';
      }
      resources.set(key('XObject'), objects);
    }
    const inserted = new TextEncoder().encode(op);
    const bytes = new Uint8Array(step.start + inserted.length + step.data.length - step.end);
    bytes.set(step.data.subarray(0, step.start));
    bytes.set(inserted, step.start);
    bytes.set(step.data.subarray(step.end), step.start + inserted.length);
    const updated = ctx.flateStream(bytes);
    if (i > 0) {
      const form = draw.path[i - 1].form!;
      for (const [k, v] of form.dict.entries()) {
        if (!['Length', 'Filter', 'DecodeParms', 'Resources'].includes(k.decodeText()))
          updated.dict.set(k, v);
      }
      updated.dict.set(key('Resources'), resources);
      replacement = ctx.register(updated);
    } else {
      p.node.set(key('Resources'), resources);
      p.node.set(key('Contents'), ctx.register(updated));
    }
  }
  await doc.flush();
  const retained = reachableObjects(doc);
  for (const ref of reachableBefore) if (!retained.has(ref)) ctx.delete(ref);
  return doc.save();
}
export async function editPdfDrawing(
  n: Notebook,
  p: Page,
  id: string,
  removed: Map<number, Set<number>>,
  data: string | undefined,
  allowStencil: boolean,
  signal: AbortSignal,
): Promise<AdvancedEdit> {
  const index = p.sourceIndex;
  if (
    !n.source ||
    index === null ||
    n.pages.filter((page) => page.sourceIndex === index).length !== 1
  )
    throw Error('Expected an independent PDF source page');
  if (n.pages.some((p) => p.pdfEdits?.length))
    throw Error('Apply or discard staged PDF object edits first');
  const original = drawIndex(id, index),
    earlier = removed.get(index) ?? new Set<number>();
  if (earlier.has(original)) throw Error('Drawing already removed');
  const at = original - [...earlier].filter((i) => i < original).length;
  const a = await scan(n.source, signal),
    draw = a.draws[index][at];
  if (!draw || a.signed || draw.annotation) throw Error('Drawing unavailable for content editing');
  const meta = metadata(a, draw, at);
  if ((meta.stencil || meta.maskFor.length) && !allowStencil)
    throw Error(
      'This drawing is a stencil or a mask resource. Inspect it and explicitly set allowStencil to edit only its painted occurrence.',
    );
  const source = await rewrite(a, draw, data);
  // Verify every surviving placement, resource and mask, including uses of a shared Form on other pages.
  const after = await scan(source, signal);
  const sameDrawing = (left: InspectedDraw, right: InspectedDraw) =>
    refOf(left) === refOf(right) &&
    left.dict.toString() === right.dict.toString() &&
    left.image.polygon.every((v, i) => v === right.image.polygon[i]);
  for (const [j, originals] of a.draws.entries()) {
    const remaining = originals.filter((_, i) => j !== index || i !== at || !!data);
    if (
      remaining.length !== after.draws[j].length ||
      remaining.some((d, i) => {
        const result = after.draws[j][i];
        if (j === index && i === at && data)
          return (
            !refOf(result) ||
            refOf(result) === refOf(d) ||
            d.image.polygon.some((v, k) => v !== result.image.polygon[k])
          );
        return !sameDrawing(d, result);
      })
    )
      throw Error('PDF drawing verification failed');
  }
  const bounds = meta.region;
  const beforePreview = await renderCrop(n.source, index, bounds, false, signal);
  const preview = await renderCrop(source, index, bounds, false, signal);
  if (!data) {
    earlier.add(original);
    removed.set(index, earlier);
  }
  const nativeRevision = uid();
  return {
    kind: 'document',
    id,
    pageId: p.id,
    affected: [p.id],
    label: t(data ? '替换 PDF 内嵌图像' : '移除 PDF 图像绘制'),
    before: `${id} · ${meta.pixelWidth} × ${meta.pixelHeight} · ${meta.colorSpace ?? ''} · ${t('绘制引用 {0} 处', meta.referenceCount)}`,
    after: data ? t('仅替换此处绘制') : t('仅移除此处绘制'),
    beforePreview,
    preview,
    inspect(next) {
      return {
        blocked:
          next.source !== n.source ||
          !next.pages.some((v) => v.id === p.id && v.sourceIndex === index) ||
          next.pages.some((v) => v.pdfEdits?.length),
        mine: next.source !== n.source ? t('PDF 已更改，请重新读取') : undefined,
      };
    },
    apply(next) {
      return {
        ...next,
        source,
        pages: next.pages.map((v) =>
          v.id === p.id ? { ...v, nativeRevision, bitmapOcr: undefined } : v,
        ),
      };
    },
  };
}
