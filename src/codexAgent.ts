import type { Notebook } from './model';
import type { PDFDocumentProxy } from './pdfTypes';
import { listWorkspace, loadWorkspaceDocument } from './workspaceStore';
import { editablePages } from './scratchPaper';
import {
  findText,
  findObjectText,
  findBitmapText,
  readPageText,
  objectText,
} from './documentNavigation';
import { groupLeaves } from './objectGroup';
import { destroyPdf, loadPdf, retainPdf } from './pdf';
import { renderSheet } from './agentRender';
import { revisionOf } from './agentEdits';

export interface AgentItem {
  id: string;
  kind: string;
  text: string;
  detail?: string;
  imageCount?: number;
  status?: string;
}
export interface AgentQuestion {
  id: string;
  question: string;
  isOther: boolean;
  isSecret: boolean;
  options?: { label: string; description: string }[];
}
export interface AgentState {
  account: string | null;
  repo: string;
  python: boolean;
  items: AgentItem[];
}
export type Args = Record<string, unknown>;
export type AgentEvent = { viewId: string } & (
  | { type: 'request'; key: string; tool: string; args: Args }
  | { type: 'expired'; key: string }
  | { type: 'questions'; key: string; questions: AgentQuestion[] }
  | { type: 'item'; item: AgentItem }
  | { type: 'delta'; id: string; text: string }
  | { type: 'done' | 'disconnect' | 'login'; error?: string; status?: string }
);
export interface AgentBridge {
  run(request: Args): Promise<{ ok: boolean; data?: unknown; error?: string }>;
  onEvent(handler: (msg: AgentEvent) => void): () => void;
}
export interface AgentDocument {
  documentId: string;
  notebook: Notebook;
  pdf: PDFDocumentProxy | null;
  pageId: string;
  selection?: string;
}
const json = (data: unknown) => ({ ok: true, text: JSON.stringify(data) });
function bytes(url: string) {
  const match =
    /^data:image\/(png|jpeg|gif|avif|bmp|webp|svg\+xml)(?:;charset=[\w-]+)?(;base64)?,(.*)$/is.exec(
      url,
    );
  if (!match) throw Error('Unsupported embedded image');
  return {
    bytes: match[2]
      ? Uint8Array.from(atob(match[3]), (c) => c.charCodeAt(0))
      : new TextEncoder().encode(decodeURIComponent(match[3])),
    format: match[1].replace('+xml', ''),
  };
}
function pageOffset(value: unknown) {
  if (value === undefined) return 0;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw Error('Invalid offset');
  return value;
}
export async function readAgentResource(
  tool: string,
  args: Args,
  active: AgentDocument,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const offset = pageOffset(args.offset);
  if (tool === 'workspace') {
    const { documents, folders } = await listWorkspace();
    const query = String(args.query ?? '').toLowerCase(),
      matches = documents.filter((d) => d.name.toLowerCase().includes(query));
    return json({
      activeDocumentId: active.documentId,
      total: matches.length,
      documents: matches.slice(offset, offset + 50).map((d) => ({
        id: d.id,
        name: d.name,
        folder: folders.find((f) => f.id === d.folderId)?.name,
        updatedAt: d.updatedAt,
        pages: d.pageIds.length,
      })),
    });
  }
  const id = args.documentId ?? active.documentId;
  if (typeof id !== 'string') throw Error('Invalid document ID');
  const current = id === active.documentId;
  const n = current ? active.notebook : (await loadWorkspaceDocument(id, false)).notebook;
  const pages = editablePages(n),
    revision = revisionOf(n);
  const needsPdf =
    tool === 'search' ||
    tool === 'page' ||
    tool === 'page_image' ||
    tool === 'render_sheet' ||
    args.kind === 'page_image';
  const release = current && needsPdf ? retainPdf(active.pdf) : () => {};
  let loaded: PDFDocumentProxy | null = null;
  try {
    const pdf = needsPdf
      ? current && active.pdf
        ? active.pdf
        : n.source
          ? (loaded = await loadPdf(n.source))
          : null
      : null;
    signal.throwIfAborted();
    if (tool === 'document')
      return json({
        documentId: id,
        name: n.name,
        revision,
        activePageId: current ? active.pageId : undefined,
        selectedText: current ? active.selection?.slice(0, 3000) : undefined,
        total: pages.length,
        pages: pages.slice(offset, offset + 50).map((p, i) => ({
          id: p.id,
          number: offset + i + 1,
          draft: n.scratchPapers?.find((s) => s.page.id === p.id)?.name,
          width: p.width,
          height: p.height,
          paper: p.paper,
          objects: p.images.length,
          notes: p.reviews?.length ?? 0,
          strokes: p.strokes.length,
        })),
        bookmarks: n.bookmarks?.slice(offset, offset + 50),
        bookmarkCount: n.bookmarks?.length ?? 0,
      });
    if (tool === 'search') {
      const query = String(args.query ?? '').trim();
      if (!query || query.length > 256) throw Error('Invalid query');
      const hits = [],
        start = Math.max(0, pageOffset(args.startPage) - 1);
      let at = start;
      for (; at < pages.length && at < start + 32 && hits.length < 50; at++) {
        signal.throwIfAborted();
        const p = pages[at],
          native =
            pdf && p.sourceIndex !== null
              ? findText(await readPageText(pdf, p.sourceIndex), query, p.id)
              : [];
        const notes = (p.reviews ?? [])
          .filter((r) => r.text.toLowerCase().includes(query.toLowerCase()))
          .map((r) => ({ text: r.text, rects: [r.region] }));
        for (const hit of [
          ...native,
          ...findObjectText(p, query),
          ...findBitmapText(p, query),
          ...notes,
        ].slice(0, 50))
          hits.push({
            pageId: p.id,
            number: at + 1,
            text: hit.text.slice(0, 320),
            rects: hit.rects.slice(0, 2),
          });
      }
      return json({ revision, hits, nextPage: at < pages.length ? at + 1 : null });
    }
    if (
      tool === 'render_sheet' ||
      tool === 'page_image' ||
      (tool === 'export_resource' && args.kind === 'page_image')
    ) {
      const image = await renderSheet(
        n,
        pdf,
        tool === 'render_sheet'
          ? args
          : { tiles: [{ pageId: args.pageId }], tileWidth: 1040, tileHeight: 1280 },
        signal,
      );
      if (tool === 'export_resource' || args.output === 'file')
        return { ok: true, kind: 'page_image', ...bytes(image) };
      return { ok: true, image };
    }
    if (tool === 'export_resource' && args.kind === 'pdf') {
      if (!n.source) throw Error('This document has no PDF');
      return { ok: true, kind: 'pdf', bytes: n.source };
    }
    const p = pages.find((p) => p.id === args.pageId);
    if (!p) throw Error('Unknown page');
    if (tool === 'pdf_images') {
      const { inspectPdfImages } = await import('./agentPdfImages');
      const result = await inspectPdfImages(n, p, args, signal);
      return 'image' in result
        ? { ok: true, image: result.image }
        : json({ revision, pageId: p.id, ...result });
    }
    if (tool === 'page') {
      const objects = p.images.map((o) => ({
        id: o.id,
        kind: o.kind,
        origin: 'project',
        ...(o.kind === 'formula' ? { latex: o.latex, fontSize: o.formulaFontSize } : {}),
        ...(o.kind === 'text' ? { textBox: o.textBox } : {}),
        rotation: o.rotation ?? 0,
        x: o.x,
        y: o.y,
        width: o.width,
        height: o.height,
      }));
      const text = [
        pdf && p.sourceIndex !== null ? (await readPageText(pdf, p.sourceIndex)).text : '',
        ...p.images.map(objectText),
        ...(p.bitmapOcr ?? []).map((b) => b.result.text),
        ...p.images.flatMap(groupLeaves).map((o) => o.ocr?.text ?? ''),
      ]
        .filter(Boolean)
        .join('\n');
      const resources = [
        ...objects,
        ...(p.reviews ?? []).map((r) => ({
          id: r.id,
          kind: 'note',
          text: r.text,
          region: r.region,
        })),
        ...p.strokes.map((s) => ({
          id: s.id,
          kind: 'ink',
          origin: 'project',
          tool: s.tool,
          size: s.size,
          color: s.color,
          pointCount: s.points.length,
        })),
      ];
      const at = pageOffset(args.resourceOffset),
        selected = [];
      let size = 0;
      for (const r of resources.slice(at, at + 100)) {
        size += JSON.stringify(r).length;
        if (size > 64000) break;
        selected.push(r);
      }
      return json({
        revision,
        pageId: p.id,
        text: text.slice(offset, offset + 16000),
        nextOffset: text.length > offset + 16000 ? offset + 16000 : null,
        resources: selected,
        nextResourceOffset: at + selected.length < resources.length ? at + selected.length : null,
        score: !!p.score,
      });
    }
    if (tool === 'read_ink') {
      const stroke = p.strokes.find((s) => s.id === args.strokeId);
      if (!stroke) throw Error('Unknown stroke');
      return json({
        revision,
        pageId: p.id,
        id: stroke.id,
        tool: stroke.tool,
        size: stroke.size,
        color: stroke.color,
        points: stroke.points.slice(offset, offset + 512),
        nextOffset: stroke.points.length > offset + 512 ? offset + 512 : null,
      });
    }
    if (tool === 'export_resource' && args.kind === 'score' && p.score)
      return { ok: true, kind: 'score', bytes: new TextEncoder().encode(JSON.stringify(p.score)) };
    if (tool === 'export_resource' && args.kind === 'image') {
      const image = p.images.find((o) => o.id === args.objectId);
      if (image) return { ok: true, kind: 'image', ...bytes(image.data) };
    }
    throw Error('Requested resource not found');
  } finally {
    release();
    if (loaded) await destroyPdf(loaded);
  }
}
