import { plan, rowAt, tree } from '#services/trash/__tests__/trash-fixtures';
import { expect, test } from 'vitest';

test('attachment matching stays linear on large folders while preserving case, stem and multi-owner rules', () => {
  const entries = tree(
    'mix',
    'mix/shared.jpg ★1 !',
    'mix/shared.mov ★5',
    'mix/SHARED.XMP',
    'mix/exact.jpg ★1 !',
    'mix/EXACT.JPG.XMP',
    'mix/._EXACT.JPG',
    'mix/live.jpg ★1 !',
    'mix/live.aae',
  );
  // 2,000 photos paired with 2,000 sidecars in one folder would need ~8M sibling checks if O(F*N).
  for (let index = 0; index < 2000; index += 1) {
    entries.push(
      {
        id: `mix/img_${index}.jpg`,
        kind: 'image',
        matches: true,
        modifiedMs: 1000,
        name: `img_${index}.jpg`,
        parentId: 'mix',
        size: 10,
      },
      {
        id: `mix/img_${index}.xmp`,
        kind: 'file',
        matches: false,
        modifiedMs: 1000,
        name: `img_${index}.xmp`,
        parentId: 'mix',
        size: 5,
      },
    );
  }
  const result = plan(entries);
  // `SHARED.XMP` belongs to both `shared.jpg` (trashed) and `shared.mov` (kept), so it stays.
  expect(rowAt(result, 'mix/shared.jpg')?.attachments).toEqual([]);
  expect(result.targets).not.toContain('mix/SHARED.XMP');
  // Case-insensitive exact stem (`EXACT.JPG.XMP`), AppleDouble (`._EXACT.JPG`) and `.aae` all attach.
  expect(rowAt(result, 'mix/exact.jpg')?.attachments).toEqual([
    'mix/EXACT.JPG.XMP',
    'mix/._EXACT.JPG',
  ]);
  expect(rowAt(result, 'mix/live.jpg')?.attachments).toEqual(['mix/live.aae']);
  expect(rowAt(result, 'mix/img_1999.jpg')?.attachments).toEqual(['mix/img_1999.xmp']);
  // 2,000 generated photos + 2,000 sidecars + shared.jpg + exact.jpg + 2 attachments + live.jpg + live.aae.
  expect(result.totals).toMatchObject({ files: 2003, folders: 0, photos: 2003, videos: 0 });
});

test('deeply nested matching folders set to only or keep count conflicts in a single pass', () => {
  const depth = 30;
  const folders: string[] = [];
  const photos: string[] = [];
  const decisions: Record<string, 'keep' | 'only'> = {};
  let current = '';
  for (let level = 0; level < depth; level += 1) {
    current = current ? `${current}/d${level}` : `d${level}`;
    folders.push(`${current} ★1 !`);
    photos.push(`${current}/keep_${level}.jpg ★5`, `${current}/trash_${level}.jpg ★1 !`);
    decisions[current] = 'only';
  }
  const result = plan(tree(...folders, ...photos), { decisions });
  // Every level sees its own conflict plus all deeper conflicts, with exact pre-order rows.
  expect(rowAt(result, 'd0')?.conflicts).toBe(depth);
  expect(rowAt(result, `${current}`)?.conflicts).toBe(1);
  expect(result.targets).toHaveLength(depth);
  expect(result.targets[0]).toBe(`${current}/trash_${depth - 1}.jpg`);
  expect(result.targets.at(-1)).toBe('d0/trash_0.jpg');

  // Setting the top folder to `keep` still reports the exact total conflict count underneath it.
  const kept = plan(tree(...folders, ...photos), { decisions: { ...decisions, d0: 'keep' } });
  expect(rowAt(kept, 'd0')?.conflicts).toBe(depth);
  expect(kept.targets).toEqual([]);
});

test('deeply nested outcome merging preserves exact row, move and target order', () => {
  const depth = 60;
  const folders: string[] = [];
  const photos: string[] = [];
  const decisions: Record<string, 'rescue'> = {};
  let current = '';
  for (let level = 0; level < depth; level += 1) {
    current = current ? `${current}/f${level}` : `f${level}`;
    folders.push(level === 0 ? `${current} ★1 !` : current);
    photos.push(`${current}/save_${level}.jpg ★5`, `${current}/drop_${level}.jpg ★1 !`);
    decisions[`${current}/save_${level}.jpg`] = 'rescue';
  }
  // Keep one conflict at the deepest level so none of the ancestor folders collapse.
  const deepestKeep = `${current}/stay.jpg`;
  photos.push(`${deepestKeep} ★5`);

  const result = plan(tree(...folders, ...photos), { decisions });
  expect(result.moves).toHaveLength(depth);
  // Pre-order within each folder: folder subtree first (recursive children), then sibling media.
  expect(result.moves[0]).toEqual({ id: `${current}/save_${depth - 1}.jpg`, to: '.' });
  expect(result.moves.at(-1)).toEqual({ id: 'f0/save_0.jpg', to: '.' });
  expect(result.targets).toHaveLength(depth);
  expect(result.targets[0]).toBe(`${current}/drop_${depth - 1}.jpg`);
  expect(result.targets.at(-1)).toBe('f0/drop_0.jpg');
  // Root matching folder row appears first, followed by its deepest-first conflict rows.
  expect(result.groups[0]?.folderId).toBe('.');
  expect(result.groups[0]?.rows[0]?.entry.id).toBe('f0');
});
