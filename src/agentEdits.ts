import { uid, type Notebook, type Page, type PlacedImage, type ReviewNote } from './model';
import { appendPageImages } from './pageLayers';
import { editablePages, replaceEditablePage } from './scratchPaper';
import { t } from './i18n';
import { diffChars } from 'diff';

const revisions = new WeakMap<Notebook, string>();
export function revisionOf(n: Notebook) {
  let id = revisions.get(n);
  if (!id) {
    id = uid();
    revisions.set(n, id);
  }
  return id;
}
type NoteChange = {
  kind: 'note';
  pageId: string;
  id: string;
  before?: ReviewNote;
  after?: ReviewNote;
};
type PaperChange = { kind: 'paper'; pageId: string; before: Page['paper']; after: Page['paper'] };
type BookmarkChange = { kind: 'bookmark'; pageId: string; id: string; after: string };
export interface AdvancedEdit {
  kind: 'document';
  pageId: string;
  id?: string;
  label: string;
  before?: string;
  after?: string;
  preview?: string;
  beforePreview?: string;
  affected: string[];
  inspect: (
    next: Notebook,
    live: Notebook,
  ) => { conflict?: boolean; blocked?: boolean; mine?: string; signature?: string };
  apply: (next: Notebook) => Notebook;
}
type Change =
  | AdvancedEdit
  | NoteChange
  | PaperChange
  | BookmarkChange
  | { kind: 'sheet'; pageId: string; id: string; image: PlacedImage };
export interface EditBatch {
  id: string;
  batchItem?: string;
  changes: (Change & { op?: string })[];
}
export type Choice = { signature: string; value: 'mine' | 'agent' };
export interface EditRow {
  label: string;
  pageId: string;
  before?: string;
  mine?: string;
  after?: string;
  conflict: boolean;
  missingPage: boolean;
  changed?: boolean;
  blockReason?: string;
  signature: string;
}
function string(value: unknown, limit: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit)
    throw Error('Invalid or missing text / ID');
  return value;
}
export function prepareEdits(
  n: Notebook,
  args: Record<string, unknown>,
  documentId: string,
  sheets?: ReadonlyMap<string, string>,
): EditBatch {
  if (args.documentId !== documentId || args.revision !== revisionOf(n))
    throw Error('Revision changed. Read the current document again.');
  const id = string(args.batchId, 100),
    changes: Change[] = [],
    touched = new Set<string>();
  if (!Array.isArray(args.edits) || !args.edits.length || args.edits.length > 100)
    throw Error('Expected 1–100 edits');
  const pages = new Map(editablePages(n).map((p) => [p.id, p]));
  for (const edit of args.edits) {
    if (!edit || typeof edit !== 'object') throw Error('Invalid edit');
    const page = pages.get(edit.pageId);
    if (!page) throw Error('Unknown page');
    const pageId = page.id;
    switch (edit.op) {
      case 'insert_sheet':
      case 'add_note': {
        const id = uid();
        if (edit.op === 'insert_sheet' && !edit.region)
          throw Error('Specify the placement rectangle');
        const region = edit.region ?? {
          x: 0,
          y: 0,
          width: Math.min(128, page.width),
          height: Math.min(48, page.height),
        };
        const { x, y, width, height } = region;
        if (
          ![x, y, width, height].every(Number.isFinite) ||
          x < 0 ||
          y < 0 ||
          width <= 0 ||
          height <= 0 ||
          x + width > page.width + 0.001 ||
          y + height > page.height + 0.001
        )
          throw Error('Invalid placement rectangle');
        if (edit.op === 'insert_sheet') {
          const data = sheets?.get(string(edit.assetId, 100));
          if (!data) throw Error('Render this sheet again to get a current asset ID');
          changes.push({
            kind: 'sheet',
            id,
            pageId,
            image: { kind: 'image', id, data, x, y, width, height },
          });
          break;
        }
        changes.push({
          kind: 'note',
          pageId,
          id,
          after: { id, text: string(edit.text, 10000), region: { x, y, width, height } },
        });
        break;
      }
      case 'update_note':
      case 'remove_note': {
        const id = string(edit.noteId, 256),
          before = page.reviews?.find((note) => note.id === id);
        if (!before) throw Error('Unknown review note');
        changes.push({
          kind: 'note',
          pageId,
          id,
          before,
          after:
            edit.op === 'update_note' ? { ...before, text: string(edit.text, 10000) } : undefined,
        });
        break;
      }
      case 'set_paper': {
        if (
          page.sourceIndex !== null ||
          !['plain', 'dots', 'grid', 'lines', 'fine-grid'].includes(edit.paper)
        )
          throw Error('Invalid paper style for this page');
        changes.push({ kind: 'paper', pageId, before: page.paper, after: edit.paper });
        break;
      }
      case 'add_bookmark': {
        if (!n.pages.includes(page)) throw Error('Bookmarks require a document page');
        changes.push({ kind: 'bookmark', pageId, id: uid(), after: string(edit.text, 200) });
        break;
      }
      default:
        throw Error('Unknown edit operation');
    }
    const change = changes[changes.length - 1];
    const key = JSON.stringify([pageId, change.kind, 'id' in change ? change.id : null]);
    if (touched.has(key)) throw Error('Combine edits to the same target in one operation');
    touched.add(key);
  }
  return { id, batchItem: n.batch?.itemId, changes };
}

function textChanges(base: string, value: string) {
  const pieces = diffChars(base, value, { maxEditLength: 512 });
  if (!pieces) return;
  const edits: { start: number; end: number; insert: string }[] = [];
  let at = 0,
    edit: (typeof edits)[number] | undefined;
  for (const piece of pieces) {
    if (!piece.added && !piece.removed) {
      edit = undefined;
      at += piece.value.length;
      continue;
    }
    if (!edit) {
      edit = { start: at, end: at, insert: '' };
      edits.push(edit);
    }
    if (piece.added) edit.insert += piece.value;
    else {
      at += piece.value.length;
      edit.end = at;
    }
  }
  return edits;
}
export function mergeText(base: string, mine: string, agent: string): string | undefined {
  if (mine === base || mine === agent) return agent;
  if (agent === base) return mine;
  const mineChanges = textChanges(base, mine),
    agentChanges = textChanges(base, agent);
  if (!mineChanges || !agentChanges) return;
  const edits = [...mineChanges, ...agentChanges].sort(
    (a, b) => a.start - b.start || a.end - b.end,
  );
  let value = '',
    end = 0,
    previous: (typeof edits)[number] | undefined;
  for (const edit of edits) {
    if (previous?.start === edit.start && previous.end === edit.end) {
      if (previous.insert === edit.insert) continue;
      return;
    }
    if (edit.start < end) return;
    value += base.slice(end, edit.start) + edit.insert;
    end = edit.end;
    previous = edit;
  }
  value += base.slice(end);
  return value.length <= 10000 ? value : undefined;
}
const noteState = (note?: ReviewNote) =>
  note && [
    note.id,
    note.text,
    note.region.x,
    note.region.y,
    note.region.width,
    note.region.height,
    note.cardOffset?.x,
    note.cardOffset?.y,
  ];
export function mergeEdits(
  live: Notebook,
  batch: EditBatch,
  choices: Record<number, Choice> = {},
  originalLive = live,
) {
  if (live.batch?.itemId !== batch.batchItem) throw Error(t('连续批注已切换文件，请重新读取工程'));
  let next = live,
    unresolved = 0,
    applied = 0;
  const rows: EditRow[] = [];
  const pages = new Map(editablePages(live).map((p) => [p.id, p]));
  for (const [i, c] of batch.changes.entries()) {
    if (c.kind === 'document') {
      const state = c.inspect(next, originalLive);
      const signature = JSON.stringify([
        state.blocked,
        state.conflict,
        state.signature,
        state.mine,
      ]);
      const choice = choices[i]?.signature === signature ? choices[i].value : undefined;
      const conflict = !!(state.conflict || state.blocked);
      rows.push({
        label: c.label,
        pageId: c.pageId,
        before: c.before,
        after: c.after,
        mine: state.mine,
        conflict,
        missingPage: !!state.blocked,
        blockReason: state.blocked ? (state.mine ?? t('请重新读取工程')) : undefined,
        signature,
      });
      if (conflict && (!choice || (choice === 'agent' && state.blocked))) unresolved++;
      if (conflict && (choice !== 'agent' || state.blocked)) continue;
      const changed = c.apply(next);
      if (changed !== next) {
        next = changed;
        pages.clear();
        for (const p of editablePages(next)) pages.set(p.id, p);
        rows[i].changed = true;
        applied++;
      }
      continue;
    }
    const page = pages.get(c.pageId);
    const note = c.kind === 'note' ? page?.reviews?.find((n) => n.id === c.id) : undefined;
    const deleted = t('已删除');
    let label: string,
      before: string | undefined,
      mine: string | undefined,
      after: string | undefined,
      conflict = !page,
      merged: ReviewNote | undefined;
    if (c.kind === 'note') {
      label = t(!c.before ? '添加批注' : !c.after ? '删除批注' : '修改批注');
      before = c.before?.text;
      mine = note?.text;
      after = c.after?.text;
      merged = c.after;
      if (c.before && c.after && note) {
        const text = mergeText(c.before.text, note.text, c.after.text);
        conflict = text === undefined;
        merged = { ...note, text: text ?? c.after.text };
      } else if (c.before && c.after && !note) {
        conflict = c.before.text !== c.after.text;
        if (!conflict) merged = undefined;
      } else if (c.before && !c.after && !note) conflict = false;
      else if (c.before && !c.after && note)
        conflict = JSON.stringify(noteState(c.before)) !== JSON.stringify(noteState(note));
      if (conflict && note && c.before && !c.after && note.text === c.before.text)
        mine = note.text + ' · ' + t('位置已更改');
    } else if (c.kind === 'paper') {
      label = t('修改纸张样式');
      before = c.before;
      mine = page?.paper;
      after = c.after;
      if (before === after) after = mine;
      conflict = !page ? c.before !== c.after : mine !== before && mine !== after;
    } else if (c.kind === 'sheet') {
      label = t('插入缩略图拼图');
      after = Math.round(c.image.width) + ' × ' + Math.round(c.image.height);
    } else {
      label = t('添加书签');
      after = c.after;
    }
    const signature = JSON.stringify([!!page, c.kind === 'note' ? noteState(note) : mine]);
    const choice = choices[i]?.signature === signature ? choices[i].value : undefined;
    rows.push({
      label,
      pageId: c.pageId,
      before,
      mine: page ? mine : deleted,
      after: !conflict && merged ? merged.text : after,
      conflict,
      missingPage: !page,
      signature,
    });
    if (conflict) {
      if (!choice || (!page && choice === 'agent')) unresolved++;
      if (choice !== 'agent' || !page) continue;
    }
    if (!page) continue;
    if (c.kind === 'bookmark') {
      if (next.bookmarks?.some((b) => b.pageId === page.id && b.title === c.after)) continue;
      if ((next.bookmarks?.length ?? 0) >= 10000) throw Error('Bookmark limit reached');
      next = {
        ...next,
        bookmarks: [...(next.bookmarks ?? []), { id: c.id, pageId: page.id, title: c.after }],
      };
    } else {
      let changed: Page;
      if (c.kind === 'sheet') {
        changed = appendPageImages(page, [c.image]);
      } else if (c.kind === 'paper') {
        if (c.before === c.after || c.after === page.paper) continue;
        changed = { ...page, paper: c.after };
      } else {
        if (JSON.stringify(noteState(note)) === JSON.stringify(noteState(merged))) continue;
        const old = page.reviews ?? [];
        if (!note && merged && old.length >= 4096) throw Error('Review note limit reached');
        const reviews = merged
          ? note
            ? old.map((n) => (n.id === c.id ? merged! : n))
            : [...old, merged]
          : old.filter((n) => n.id !== c.id);
        changed = { ...page, reviews };
      }
      next = replaceEditablePage(next, changed);
      pages.set(page.id, changed);
    }
    rows[i].changed = true;
    applied++;
  }
  return { next, rows, unresolved, applied };
}
