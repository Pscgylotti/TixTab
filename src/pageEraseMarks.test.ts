import { expect, it } from 'vitest';
import { blankPage, type Point } from './model';
import { PageEraseMarks } from './pageEraseMarks';

function fixture() {
  const page = blankPage(200, 200);
  page.images = [{ id: 'photo', kind: 'image', x: 0, y: 0, width: 100, height: 100, data: '' }];
  page.strokes = [
    {
      id: 'ink',
      tool: 'pen',
      size: 2,
      color: '#123456',
      points: [
        [10, 50, 1],
        [100, 50, 1],
      ],
    },
  ];
  const marks = new PageEraseMarks();
  const sample = (a: Point, b: Point, r = 4) =>
    marks.sample(
      page,
      a,
      b,
      r,
      3,
      (0.8 * 96) / 2.54,
      () => page.strokes,
      () => page.images,
    );
  return { page, marks, sample };
}
it('protects the background photo when starting near ink, travelling along it and lifting with reduced pressure', () => {
  const { sample, marks } = fixture();
  sample([12, 54, 1], [12, 54, 1]);
  sample([12, 54, 1], [95, 56, 1]);
  sample([95, 56, 1], [95, 57, 1], 0.2);
  sample([95, 57, 1], [95, 57, 0], 0);
  expect([...marks.strokes.keys()]).toEqual(['ink']);
  expect(marks.images.size).toBe(0);
  sample([95, 57, 1], [95, 85, 1]);
  expect([...marks.images.keys()]).toEqual(['photo']);
});
it('does not erase a protected photo retrospectively after leaving its edge', () => {
  const { sample, marks } = fixture();
  sample([98, 50, 1], [98, 50, 1]);
  sample([98, 50, 1], [155, 50, 1]);
  expect(marks.images.size).toBe(0);
});
it('keeps bare photos and objects above the handwriting erasable on first contact', () => {
  for (const above of [false, true]) {
    const { page, sample, marks } = fixture();
    page.inkLayer = above ? 0 : 1;
    const p: Point = [60, above ? 50 : 15, 1];
    sample(p, p);
    expect([...marks.images.keys()]).toEqual(['photo']);
  }
});
