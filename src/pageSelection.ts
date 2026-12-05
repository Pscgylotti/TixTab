/** IDs survive reorder/insert; a gesture is recomputed from its initial set so reversing shrinks it. */
export function pageSelectionRange(
  ids: readonly string[],
  base: readonly string[],
  from: number,
  to: number,
  selected = true,
) {
  const result = new Set(base);
  for (
    let i = Math.max(0, Math.min(from, to));
    i <= Math.min(ids.length - 1, Math.max(from, to));
    i++
  ) {
    if (selected) result.add(ids[i]);
    else result.delete(ids[i]);
  }
  return ids.filter((id) => result.has(id));
}

/** A context menu on an unselected page targets that page; toolbar actions use the selection. */
export function pageActionIndices(
  ids: readonly string[],
  selected: readonly string[],
  selectionMode: boolean,
  anchor?: number,
) {
  if (anchor !== undefined && (!selectionMode || !selected.includes(ids[anchor])))
    return Number.isInteger(anchor) && ids[anchor] ? [anchor] : [];
  if (!selectionMode) return [];
  const chosen = new Set(selected);
  return ids.flatMap((id, index) => (chosen.has(id) ? [index] : []));
}

/** Move each selected run by one unselected neighbor, retaining page and selection order. */
export function moveSelectedPages<T extends { id: string }>(
  pages: readonly T[],
  ids: readonly string[],
  direction: -1 | 1,
) {
  const chosen = new Set(ids),
    result = [...pages];
  for (
    let i = direction === -1 ? 1 : result.length - 2;
    direction === -1 ? i < result.length : i >= 0;
    i -= direction
  ) {
    const adjacent = i + direction;
    if (chosen.has(result[i].id) && !chosen.has(result[adjacent].id))
      [result[i], result[adjacent]] = [result[adjacent], result[i]];
  }
  return result;
}

export function pageNumberRanges(indices: readonly number[]) {
  const sorted = [...new Set(indices)].sort((a, b) => a - b);
  const ranges: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    let end = start;
    while (sorted[i + 1] === end + 1) end = sorted[++i];
    ranges.push(start === end ? String(start + 1) : `${start + 1}-${end + 1}`);
  }
  return ranges.join(', ');
}
