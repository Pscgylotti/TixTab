import { expect, it } from 'vitest';
import {
  pageSelectionRange,
  pageActionIndices,
  moveSelectedPages,
  pageNumberRanges,
} from './pageSelection';
it('adds/removes a reversible range without losing independent selections', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  expect(pageSelectionRange(ids, ['e'], 1, 3)).toEqual(['b', 'c', 'd', 'e']);
  expect(pageSelectionRange(ids, ['e'], 1, 2)).toEqual(['b', 'c', 'e']);
  expect(pageSelectionRange(ids, ids, 3, 1, false)).toEqual(['a', 'e']);
});

it('uses selected page IDs in document order and isolates an unselected context-menu target', () => {
  const ids = ['a', 'b', 'c', 'd'];
  expect(pageActionIndices(ids, ['d', 'b', 'gone'], true)).toEqual([1, 3]);
  expect(pageActionIndices(ids, ['d', 'b'], true, 1)).toEqual([1, 3]);
  expect(pageActionIndices(ids, ['d', 'b'], true, 2)).toEqual([2]);
  expect(pageActionIndices(ids, [], true)).toEqual([]);
  expect(pageActionIndices(ids, ['d', 'b'], false, 2)).toEqual([2]);
  expect(pageActionIndices(ids, [], false, -1)).toEqual([]);
});

it('moves contiguous and separate selections without reversing their order or losing pages', () => {
  const pages = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }));
  const moved = (ids: string[], direction: -1 | 1) =>
    moveSelectedPages(pages, ids, direction).map((p) => p.id);
  expect(moved(['b', 'c'], -1)).toEqual(['b', 'c', 'a', 'd', 'e']);
  expect(moved(['b', 'c'], 1)).toEqual(['a', 'd', 'b', 'c', 'e']);
  expect(moved(['a', 'c', 'e'], -1)).toEqual(['a', 'c', 'b', 'e', 'd']);
  expect(moved(['a', 'c', 'e'], 1)).toEqual(['b', 'a', 'd', 'c', 'e']);
  expect(
    moved(
      pages.map((p) => p.id),
      1,
    ),
  ).toEqual(pages.map((p) => p.id));
  expect(pageNumberRanges([4, 0, 1, 4, 6])).toBe('1-2, 5, 7');
});
