import { plan, rowAt, tree } from '#services/trash/__tests__/trash-fixtures';
import { expect, test } from 'vitest';

function nestedChain(depth: number, prefix: string, matchAllFolders: boolean) {
  const folderSpecs: string[] = [];
  const photoSpecs: string[] = [];
  const folders: string[] = [];
  let current = '';
  for (let level = 0; level < depth; level += 1) {
    current = current ? `${current}/${prefix}${level}` : `${prefix}${level}`;
    folders.push(current);
    folderSpecs.push(matchAllFolders || level === 0 ? `${current} ★1 !` : current);
    photoSpecs.push(`${current}/keep_${level}.jpg ★5`, `${current}/trash_${level}.jpg ★1 !`);
  }
  return { deepest: current, folders, specs: [...folderSpecs, ...photoSpecs] };
}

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
  // 2,000 photo+sidecar pairs in one folder would need ~8M sibling checks if O(F*N).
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
  expect(rowAt(result, 'mix/shared.jpg')?.attachments).toEqual([]);
  expect(result.targets).not.toContain('mix/SHARED.XMP');
  expect(rowAt(result, 'mix/exact.jpg')?.attachments).toEqual([
    'mix/EXACT.JPG.XMP',
    'mix/._EXACT.JPG',
  ]);
  expect(rowAt(result, 'mix/live.jpg')?.attachments).toEqual(['mix/live.aae']);
  expect(rowAt(result, 'mix/img_1999.jpg')?.attachments).toEqual(['mix/img_1999.xmp']);
  expect(result.totals).toMatchObject({ files: 2003, folders: 0, photos: 2003, videos: 0 });
});

test('deeply nested matching folders set to only or keep count conflicts in a single pass', () => {
  const depth = 30;
  const { deepest, folders, specs } = nestedChain(depth, 'd', true);
  const decisions = Object.fromEntries(folders.map((folder) => [folder, 'only' as const]));

  const result = plan(tree(...specs), { decisions });
  expect(rowAt(result, 'd0')?.conflicts).toBe(depth);
  expect(rowAt(result, deepest)?.conflicts).toBe(1);
  expect(result.targets).toHaveLength(depth);
  expect([result.targets[0], result.targets.at(-1)]).toEqual([
    `${deepest}/trash_${depth - 1}.jpg`,
    'd0/trash_0.jpg',
  ]);

  const kept = plan(tree(...specs), { decisions: { ...decisions, d0: 'keep' } });
  expect(rowAt(kept, 'd0')?.conflicts).toBe(depth);
  expect(kept.targets).toEqual([]);
});

test('deeply nested outcome merging preserves exact row, move and target order', () => {
  const depth = 60;
  const { deepest, folders, specs } = nestedChain(depth, 'f', false);
  const decisions = Object.fromEntries(
    folders.map((folder, level) => [`${folder}/keep_${level}.jpg`, 'rescue' as const]),
  );

  // One unrescued conflict at the deepest level keeps every ancestor folder expanded.
  const result = plan(tree(...specs, `${deepest}/stay.jpg ★5`), { decisions });
  expect(result.moves).toHaveLength(depth);
  expect([result.moves[0], result.moves.at(-1)]).toEqual([
    { id: `${deepest}/keep_${depth - 1}.jpg`, to: '.' },
    { id: 'f0/keep_0.jpg', to: '.' },
  ]);
  expect(result.targets).toHaveLength(depth);
  expect([result.targets[0], result.targets.at(-1)]).toEqual([
    `${deepest}/trash_${depth - 1}.jpg`,
    'f0/trash_0.jpg',
  ]);
  expect(result.groups[0]?.folderId).toBe('.');
  expect(result.groups[0]?.rows[0]?.entry.id).toBe('f0');
});
