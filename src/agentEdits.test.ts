import { expect, it } from 'vitest';
import { newNotebook, type Notebook, type ReviewNote } from './model';
import { prepareEdits, mergeEdits, revisionOf, mergeText } from './agentEdits';
import { newScratchPaper } from './scratchPaper';
function fixture() {
  const n = newNotebook(),
    p = n.pages[0],
    note: ReviewNote = {
      id: 'n',
      text: 'one two three',
      region: { x: 1, y: 2, width: 30, height: 10 },
    };
  p.reviews = [note];
  function plan(...ops: Record<string, unknown>[]) {
    return prepareEdits(
      n,
      {
        documentId: 'doc',
        batchId: 'batch',
        revision: revisionOf(n),
        edits: ops.map((op) => ({ pageId: p.id, ...op })),
      },
      'doc',
    );
  }
  const revision = (r: ReviewNote | undefined): Notebook => ({
    ...n,
    pages: [{ ...p, reviews: r ? [r] : [] }],
  });
  return { n, p, note, plan, revision };
}
it('merges independent text, position, and bookmark edits into one immutable revision', () => {
  const { n, note, plan, revision } = fixture();
  const batch = plan(
    { op: 'update_note', noteId: 'n', text: 'one two four' },
    { op: 'add_bookmark', text: 'reference' },
  );
  const live = revision({ ...note, text: 'zero two three', region: { ...note.region, x: 60 } });
  const result = mergeEdits(live, batch);
  expect(result.unresolved).toBe(0);
  expect(result.applied).toBe(2);
  expect(result.next.pages[0].reviews![0]).toMatchObject({
    text: 'zero two four',
    region: { x: 60 },
  });
  expect(result.next.bookmarks![0].title).toBe('reference');
  expect(result.rows[0].after).toBe('zero two four');
  expect(live.pages[0].reviews![0].text).toBe('zero two three');
  expect(n.bookmarks).toBeUndefined();
});
it('requires a per-conflict choice and invalidates it when the live target changes', () => {
  const { note, plan, revision } = fixture(),
    batch = plan({ op: 'update_note', noteId: 'n', text: 'agent version' });
  const live = revision({ ...note, text: 'manual version' }),
    first = mergeEdits(live, batch);
  expect(first.unresolved).toBe(1);
  const signature = first.rows[0].signature;
  expect(mergeEdits(live, batch, { 0: { signature, value: 'mine' } }).next).toBe(live);
  expect(
    mergeEdits(live, batch, { 0: { signature, value: 'agent' } }).next.pages[0].reviews![0].text,
  ).toBe('agent version');
  expect(
    mergeEdits(revision({ ...note, text: 'more typing' }), batch, {
      0: { signature, value: 'agent' },
    }).unresolved,
  ).toBe(1);
});
it('handles concurrent removal in either direction and never recreates a deleted page', () => {
  const { n, note, plan, revision } = fixture(),
    update = plan({ op: 'update_note', noteId: 'n', text: 'restored' });
  const removed = revision(undefined),
    pending = mergeEdits(removed, update);
  expect(pending.unresolved).toBe(1);
  expect(
    mergeEdits(removed, update, { 0: { signature: pending.rows[0].signature, value: 'agent' } })
      .next.pages[0].reviews![0].text,
  ).toBe('restored');
  const absent = { ...n, pages: [] },
    missing = mergeEdits(absent, update);
  expect(missing.rows[0].missingPage).toBe(true);
  expect(
    mergeEdits(absent, update, { 0: { signature: missing.rows[0].signature, value: 'mine' } }).next,
  ).toBe(absent);
  const del = plan({ op: 'remove_note', noteId: 'n' });
  expect(mergeEdits(removed, del).next).toBe(removed);
  expect(mergeEdits(revision({ ...note, cardOffset: { x: 1, y: 2 } }), del).unresolved).toBe(1);
});
it('validates the entire batch against its original document and handles drafts', () => {
  const { n, p, plan } = fixture();
  expect(() =>
    plan({ op: 'add_bookmark', text: 'early' }, { op: 'remove_note', noteId: 'unknown' }),
  ).toThrow();
  expect(n.bookmarks).toBeUndefined();
  const draft = newScratchPaper([]);
  n.scratchPapers = [draft];
  const batch = plan({ op: 'add_note', pageId: draft.page.id, text: 'draft review' });
  const next = mergeEdits(n, batch).next;
  expect(next.pages[0]).toBe(p);
  expect(next.scratchPapers![0].page.reviews![0].text).toBe('draft review');
  expect(revisionOf(next)).not.toBe(revisionOf(n));
  expect(() => prepareEdits(next, { documentId: 'a', revision: revisionOf(n) }, 'a')).toThrow(
    /Revision/,
  );
});
it('does not silently order concurrent insertions at the same point', () => {
  expect(mergeText('ab', 'a1b', 'a2b')).toBeUndefined();
  expect(mergeText('ab', '1ab', 'ab2')).toBe('1ab2');
});
