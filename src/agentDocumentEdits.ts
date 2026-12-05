import {
  blankPage,
  isPicture,
  uid,
  type Notebook,
  type Page,
  type PlacedImage,
  type Stroke,
} from './model';
import { editablePages, replaceEditablePage } from './scratchPaper';
import { appendPageImages, removePageImages } from './pageLayers';
import { duplicateNotebookPage } from './duplicatePage';
import { loadMacros } from './latexMacros';
import {
  mergeEdits,
  prepareEdits,
  revisionOf,
  type AdvancedEdit,
  type EditBatch,
} from './agentEdits';
import { t } from './i18n';
import type { ImageCropRect } from './imageCrop';

type Edit = {
  op: string;
  pageId: string;
  anchorId?: string;
  newPageRef?: string;
  position?: 'before' | 'after';
  paper?: Page['paper'];
  text?: string;
  latex?: string;
  format?: 'plain' | 'markdown';
  objectId?: string;
  assetId?: string;
  sourceObjectId?: string;
  region?: ImageCropRect;
  crop?: ImageCropRect;
  rotation?: PlacedImage['rotation'];
  strokeId?: string;
  tool?: Stroke['tool'];
  points?: Stroke['points'];
  color?: string;
  size?: number;
  fontSize?: number;
  drawingId?: string;
  allowStencil?: boolean;
};
const getPage = (n: Notebook, id: string) => editablePages(n).find((p) => p.id === id);
const refIds = new WeakMap<object, string>();
function token(o: object | undefined) {
  if (!o) return '';
  if (!refIds.has(o)) refIds.set(o, uid());
  return refIds.get(o)!;
}
function text(s: unknown) {
  if (typeof s !== 'string' || !s.trim() || s.length > 10000)
    throw Error('Expected 1–10000 characters');
  return s;
}
function region(r: ImageCropRect, p: Page) {
  if (
    !r ||
    ![r.x, r.y, r.width, r.height].every(Number.isFinite) ||
    r.x < 0 ||
    r.y < 0 ||
    r.width <= 0 ||
    r.height <= 0 ||
    r.x + r.width > p.width + 0.001 ||
    r.y + r.height > p.height + 0.001
  )
    throw Error('Invalid placement rectangle');
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}
function picture(n: Notebook, e: Edit, assets: ReadonlyMap<string, string>) {
  const data =
    assets.get(e.assetId ?? '') ??
    (e.sourceObjectId &&
      editablePages(n)
        .flatMap((p) => p.images)
        .find((i) => i.id === e.sourceObjectId)?.data);
  if (!data || !/^data:image\/(png|jpeg);base64,/.test(data))
    throw Error('Supply a rendered assetId or an existing PNG/JPEG sourceObjectId');
  return data;
}
async function pageEdit(n: Notebook, base: Notebook, p: Page, e: Edit): Promise<AdvancedEdit> {
  const at = n.pages.indexOf(p),
    id = p.id,
    anchor = e.op === 'move_page' ? e.anchorId : id;
  if (
    at < 0 ||
    !anchor ||
    !n.pages.some((p) => p.id === anchor) ||
    (e.op === 'move_page' && anchor === id)
  )
    throw Error('Invalid document page or anchor');
  const before = e.position === 'before';
  if (e.position && !['before', 'after'].includes(e.position)) throw Error('Invalid page position');
  if (e.paper && !['plain', 'dots', 'grid', 'lines', 'fine-grid'].includes(e.paper))
    throw Error('Invalid paper');
  const duplicate = e.op === 'duplicate_page' ? await duplicateNotebookPage(n, at) : undefined;
  const copiesPdf = duplicate && duplicate.source !== n.source;
  const created =
    duplicate?.pages[at + 1] ??
    (e.op === 'insert_page'
      ? { ...blankPage(p.width, p.height), paper: e.paper ?? 'plain' }
      : undefined);
  const removing = e.op === 'delete_page',
    moving = e.op === 'move_page';
  if (removing && n.pages.length === 1) throw Error('Keep at least one document page');
  const basePage = base.pages.find((v) => v.id === id);
  const initialOrder = base.pages.map((p) => p.id);
  const originalBookmarks = (base.bookmarks ?? []).filter((b) => b.pageId === id);
  const indexText = (index: number) => t('第 {0} 页', index + 1);
  return {
    kind: 'document',
    pageId: id,
    id: created?.id ?? id,
    affected: created ? [id, created.id] : [id, anchor],
    label: t(removing ? '删除页面' : moving ? '移动页面' : duplicate ? '复制页面' : '插入空白页'),
    before: indexText(at),
    after: removing
      ? t('已删除')
      : indexText(
          n.pages.findIndex((p) => p.id === anchor) +
            (before ? 0 : 1) -
            (moving && at < n.pages.findIndex((p) => p.id === anchor) + (before ? 0 : 1) ? 1 : 0),
        ),
    inspect(next, live) {
      const actual = live.pages.find((v) => v.id === id),
        current = next.pages.find((v) => v.id === id);
      if (removing && !current) return {};
      if (
        !current ||
        !next.pages.some((v) => v.id === anchor) ||
        (removing && next.pages.length === 1) ||
        (created && next.pages.length >= 10000) ||
        (copiesPdf && (n.source !== next.source || next.pages.some((v) => v.pdfEdits?.length)))
      )
        return { blocked: true, mine: t('请重新读取工程') };
      const liveIds = live.pages.map((p) => p.id),
        kept = new Set(liveIds);
      const oldIds = new Set(initialOrder),
        original = initialOrder.filter((x) => kept.has(x)),
        order = liveIds.filter((x) => oldIds.has(x));
      const originalIndex = original.indexOf(id),
        liveIndex = order.indexOf(id);
      const formerlyBefore = new Set(original.slice(0, originalIndex));
      const moved =
        moving &&
        originalIndex >= 0 &&
        liveIndex >= 0 &&
        (originalIndex !== liveIndex ||
          order.slice(0, liveIndex).some((v) => !formerlyBefore.has(v)));
      const bookmarks = (live.bookmarks ?? []).filter((b) => b.pageId === id);
      const conflict =
        !!basePage &&
        (((removing || !!duplicate) && actual !== basePage) ||
          moved ||
          (removing && JSON.stringify(bookmarks) !== JSON.stringify(originalBookmarks)));
      return {
        conflict,
        mine: conflict ? t('页面已被修改') : undefined,
        signature: conflict
          ? JSON.stringify([token(actual), moving ? order : null, bookmarks])
          : '',
      };
    },
    apply(next) {
      if (removing)
        return !next.pages.some((v) => v.id === id)
          ? next
          : {
              ...next,
              pages: next.pages.filter((v) => v.id !== id),
              bookmarks: next.bookmarks?.filter((b) => b.pageId !== id),
            };
      const target = created ?? next.pages.find((v) => v.id === id)!;
      const pages = moving ? next.pages.filter((v) => v.id !== id) : [...next.pages];
      pages.splice(pages.findIndex((v) => v.id === anchor) + (before ? 0 : 1), 0, target);
      if (moving && pages.every((v, i) => v === next.pages[i])) return next;
      return { ...next, pages, source: copiesPdf ? duplicate.source : next.source };
    },
  };
}

async function objectEdit(
  n: Notebook,
  p: Page,
  e: Edit,
  assets: ReadonlyMap<string, string>,
  signal: AbortSignal,
  flowTop?: number,
): Promise<AdvancedEdit> {
  const inserting = e.op.startsWith('insert_'),
    removing = e.op === 'delete_image';
  const old = inserting ? undefined : p.images.find((i) => i.id === e.objectId);
  const isText = e.op === 'insert_text' || e.op === 'update_text';
  const isFormula = e.op === 'insert_formula' || e.op === 'update_formula';
  if (
    !inserting &&
    (!old ||
      (isFormula
        ? old.kind !== 'formula'
        : isText
          ? old.kind !== 'text'
          : !isPicture(old) || old.group))
  )
    throw Error('Unknown object of the requested type');
  const id = old?.id ?? uid();
  let patch: Partial<PlacedImage> = {},
    width = old?.width ?? 160,
    height = old?.height ?? 100;
  const typed = isText || isFormula;
  const bounds = e.region ? region(e.region, p) : undefined;
  const marginX = Math.min(36, p.width * 0.08),
    marginY = Math.min(36, p.height * 0.08);
  const x = bounds?.x ?? old?.x ?? marginX,
    y = bounds?.y ?? old?.y ?? flowTop ?? marginY;
  const columnWidth = bounds?.width ?? Math.max(1, p.width - x - (old ? 0 : marginX));
  const fontSize = e.fontSize ?? e.size ?? old?.formulaFontSize ?? old?.textBox?.fontSize ?? 14;
  if (typed && (!Number.isFinite(fontSize) || fontSize < 8 || fontSize > 72))
    throw Error('fontSize must be between 8 and 72 page units.');
  if (isFormula) {
    const latex = text(e.latex ?? old?.latex),
      macros = old?.macros ?? loadMacros();
    const { renderAgentFormula } = await import('./formulaSnapshot');
    const image = await renderAgentFormula(latex, macros, fontSize);
    patch = {
      data: image.data,
      kind: 'formula',
      latex,
      formulaFontSize: fontSize,
      macros,
      displayData: undefined,
      ocr: undefined,
    };
    width = image.width;
    height = image.height;
  } else if (isText) {
    const { defaultTextBox, textBoxImage } = await import('./textBox');
    if (e.format && !['plain', 'markdown'].includes(e.format)) throw Error('Invalid text format');
    const box = {
      ...defaultTextBox,
      ...old?.textBox,
      content: text(e.text ?? old?.textBox?.content),
      format: e.format ?? old?.textBox?.format ?? 'plain',
      fontSize,
      layoutWidth: Math.min(
        4050,
        columnWidth,
        bounds?.width ?? old?.textBox?.layoutWidth ?? columnWidth,
      ),
    };
    const image = await textBoxImage(box);
    width = image.width;
    height = image.height;
    patch = { kind: 'text', data: image.data, displayData: image.displayData, textBox: box };
  } else if (!removing) {
    if (inserting || e.assetId || e.sourceObjectId) {
      patch = {
        kind: 'image',
        data: picture(n, e, assets),
        nightData: undefined,
        displayData: undefined,
        crop: undefined,
        colorKey: undefined,
        ocr: undefined,
      };
    }
    if (e.crop) {
      if (!old) throw Error('Crop requires an existing picture');
      const { cropPlacedImage } = await import('./imageCrop');
      patch = { ...patch, ...(await cropPlacedImage({ ...old, ...patch }, e.crop, signal)) };
    }
    if (e.rotation !== undefined) {
      if (![0, 90, 180, 270].includes(e.rotation)) throw Error('Invalid rotation');
      patch.rotation = e.rotation;
    }
  }
  if (typed) {
    // Snapshot dimensions are twice the page dimensions, matching manual insertion.
    const maxHeight = bounds?.height ?? p.height - y - (old ? 0 : marginY);
    if (maxHeight <= 0) throw Error('No space left on this page. Continue on a new page.');
    let scale = Math.min(0.5, columnWidth / width);
    if (bounds || old) scale = Math.min(scale, maxHeight / height);
    else if (height * scale > maxHeight)
      throw Error('Content exceeds the remaining page height. Split it across pages.');
    Object.assign(patch, { x, y, width: width * scale, height: height * scale });
  } else if (bounds) Object.assign(patch, bounds);
  else if (inserting) {
    const scale = Math.min(1, (p.width * 0.8) / width, (p.height * 0.8) / height);
    Object.assign(patch, {
      width: width * scale,
      height: height * scale,
      x: (p.width - width * scale) / 2,
      y: (p.height - height * scale) / 2,
    });
  }
  // A drag during review can merge with a LaTeX/content edit. Only compare and replace fields this operation changes.
  const fields = (Object.keys(patch) as (keyof PlacedImage)[]).filter(
    (k) => !old || patch[k] !== old[k],
  );
  const diff = Object.fromEntries(fields.map((k) => [k, patch[k]]));
  const label = t(
    {
      insert_formula: '插入公式',
      update_formula: '更新公式',
      insert_text: '插入文本框',
      update_text: '编辑文本框',
      insert_image: '插入图片',
      update_image: '编辑图片',
      delete_image: '删除图片',
    }[e.op]!,
  );
  return {
    kind: 'document',
    pageId: p.id,
    id,
    label,
    affected: [p.id],
    before: old?.latex ?? old?.textBox?.content,
    after: patch.latex ?? patch.textBox?.content ?? label,
    preview: removing ? old?.data : patch.data,
    inspect(next) {
      const page = getPage(next, p.id),
        mine = page?.images.find((i) => i.id === id);
      if (!page || (!mine && !inserting && !removing)) return { blocked: true, mine: t('已删除') };
      const conflict = !!(
        old &&
        mine &&
        (removing ? mine !== old : fields.some((k) => mine[k] !== old[k] && mine[k] !== patch[k]))
      );
      return {
        conflict,
        signature: conflict ? token(mine) : '',
        mine: conflict ? (mine?.latex ?? t('对象已被修改')) : undefined,
      };
    },
    apply(next) {
      const page = getPage(next, p.id)!;
      const mine = page.images.find((i) => i.id === id);
      if ((removing && !mine) || (!removing && mine && fields.every((k) => patch[k] === mine[k])))
        return next;
      const changed = removing
        ? removePageImages(page, [id])
        : inserting
          ? appendPageImages(page, [{ ...patch, id } as PlacedImage])
          : { ...page, images: page.images.map((i) => (i.id === id ? { ...i, ...diff } : i)) };
      return replaceEditablePage(next, changed);
    },
  };
}
function inkEdit(p: Page, e: Edit): AdvancedEdit {
  const old = e.op === 'add_ink' ? undefined : p.strokes.find((s) => s.id === e.strokeId);
  if (!old && e.op !== 'add_ink') throw Error('Unknown stroke');
  const id = old?.id ?? uid(),
    removing = e.op === 'delete_ink';
  const stroke: Stroke = {
    id,
    tool: e.tool ?? old?.tool ?? 'pen',
    size: e.size ?? old?.size ?? 2,
    color: e.color ?? old?.color ?? '#23324d',
    points: e.points ?? old?.points ?? [],
  };
  if (
    !removing &&
    (!['pen', 'pencil', 'ballpoint', 'highlighter'].includes(stroke.tool) ||
      !/^#[0-9a-f]{6}$/i.test(stroke.color) ||
      !(Number.isFinite(stroke.size) && stroke.size > 0 && stroke.size <= 100) ||
      !Array.isArray(stroke.points) ||
      !stroke.points.length ||
      stroke.points.length > 32000 ||
      !stroke.points.every(
        (pt) =>
          Array.isArray(pt) &&
          pt.length === 3 &&
          pt.every(Number.isFinite) &&
          pt[2] >= 0 &&
          pt[2] <= 1,
      ))
  )
    throw Error('Invalid stroke');
  const fields = (['tool', 'size', 'color', 'points'] as const).filter((k) => e[k] !== undefined);
  const patch = Object.fromEntries(fields.map((k) => [k, stroke[k]]));
  const label = t(removing ? '删除笔迹' : old ? '调整笔迹' : '添加笔迹');
  return {
    kind: 'document',
    id,
    pageId: p.id,
    label,
    affected: [p.id],
    after: removing
      ? t('已删除')
      : `${stroke.tool} · ${stroke.size} · ${stroke.color} · ${stroke.points.length}`,
    inspect(n) {
      const page = getPage(n, p.id),
        mine = page?.strokes.find((s) => s.id === id);
      if (!page || (old && !mine && !removing)) return { blocked: true, mine: t('已删除') };
      const conflict = !!(
        old &&
        mine &&
        (removing ? mine !== old : fields.some((k) => mine[k] !== old[k] && mine[k] !== stroke[k]))
      );
      return {
        conflict,
        signature: conflict ? token(mine) : '',
        mine: conflict ? t('对象已被修改') : undefined,
      };
    },
    apply(n) {
      const page = getPage(n, p.id)!;
      const mine = page.strokes.find((s) => s.id === id);
      if (removing ? !mine : mine && fields.every((k) => mine[k] === stroke[k])) return n;
      return replaceEditablePage(n, {
        ...page,
        strokes: removing
          ? page.strokes.filter((s) => s.id !== id)
          : old
            ? page.strokes.map((s) => (s.id === id ? { ...s, ...patch } : s))
            : [...page.strokes, stroke],
      });
    },
  };
}

export async function prepareAgentBatch(
  base: Notebook,
  args: Record<string, unknown>,
  doc: string,
  assets: ReadonlyMap<string, string>,
  signal: AbortSignal,
) {
  if (args.documentId !== doc || args.revision !== revisionOf(base))
    throw Error('Revision changed. Read document again.');
  const id = text(args.batchId);
  if (
    id.length > 100 ||
    !Array.isArray(args.edits) ||
    !args.edits.length ||
    args.edits.length > 100
  )
    throw Error('Expected 1–100 edits');
  const batch: EditBatch = { id, batchItem: base.batch?.itemId, changes: [] };
  const aliases = new Map<string, string>();
  const removedDrawings = new Map<number, Set<number>>();
  const flowTop = new Map<string, number>();
  let n = base;
  for (const raw of args.edits) {
    signal.throwIfAborted();
    if (!raw || typeof raw.op !== 'string') throw Error('Invalid edit');
    const e: Edit = {
      ...raw,
      pageId: aliases.get(raw.pageId) ?? raw.pageId,
      anchorId: aliases.get(raw.anchorId) ?? raw.anchorId,
    };
    const p = getPage(n, e.pageId);
    if (!p) throw Error('Unknown page');
    let change: EditBatch['changes'][number];
    if (['insert_page', 'delete_page', 'duplicate_page', 'move_page'].includes(e.op)) {
      change = await pageEdit(n, base, p, e);
      if (e.newPageRef) {
        if (
          !['insert_page', 'duplicate_page'].includes(e.op) ||
          !change.id ||
          aliases.has(e.newPageRef) ||
          getPage(n, e.newPageRef)
        )
          throw Error('Invalid newPageRef');
        aliases.set(text(e.newPageRef), change.id);
      }
    } else if (
      [
        'insert_formula',
        'update_formula',
        'insert_text',
        'update_text',
        'insert_image',
        'update_image',
        'delete_image',
      ].includes(e.op)
    )
      change = await objectEdit(n, p, e, assets, signal, flowTop.get(p.id));
    else if (['add_ink', 'update_ink', 'delete_ink'].includes(e.op)) change = inkEdit(p, e);
    else if (e.op === 'remove_pdf_image' || e.op === 'replace_pdf_image') {
      const { editPdfDrawing } = await import('./agentPdfImages');
      change = await editPdfDrawing(
        n,
        p,
        text(e.drawingId),
        removedDrawings,
        e.op === 'replace_pdf_image' ? picture(n, e, assets) : undefined,
        e.allowStencil === true,
        signal,
      );
    } else
      change = prepareEdits(n, { ...args, revision: revisionOf(n), edits: [e] }, doc, assets)
        .changes[0];
    signal.throwIfAborted();
    const step = mergeEdits(n, { ...batch, changes: [change] }, {}, base);
    if (step.unresolved) throw Error('This edit cannot be applied to the selected page');
    n = step.next;
    if (change.kind === 'document' && (e.op === 'insert_text' || e.op === 'insert_formula')) {
      const placed = getPage(n, p.id)?.images.find((image) => image.id === change.id);
      if (placed) flowTop.set(p.id, Math.max(flowTop.get(p.id) ?? 0, placed.y + placed.height + 8));
    }
    batch.changes.push({ ...change, op: e.op });
  }
  return batch;
}
