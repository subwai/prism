import { largeTreeListingText } from '#data/__tests__/tree-listings';
import { EMPTY_TREE, subfoldersIn, withWholeTree } from '#data/tree/tree-state';
import { treeListingFromText } from '@prism/shared';
import { expect, test, vi } from 'vitest';

test("a library's tree listing is applied without parsing its covers, then a tile's at a time", () => {
  // 3 + 6 + 12 = 21 folders, enough to exercise lazy cover parsing without generating 20 MB of JSON.
  const text = largeTreeListingText([3, 2, 2]);
  const parse = vi.spyOn(JSON, 'parse');
  const tree = withWholeTree(EMPTY_TREE, treeListingFromText(text));
  // Only the folders section is parsed up front, not the covers lines.
  expect(parse).toHaveBeenCalledOnce();
  expect(String(parse.mock.calls[0]?.[0]).length).toBeLessThan(text.length / 4);
  expect([...tree.children.values()].flat()).toHaveLength(21);

  // The tiles on screen read their own covers, and only once.
  parse.mockClear();
  const [first, second] = subfoldersIn(tree, '.');
  expect(first?.summary?.covers).toHaveLength(0);
  expect(second?.summary?.covers.map((cover) => cover.id.split('/').at(-1))).toEqual([
    'DSC_000004 edited.JPG',
    'DSC_000005 edited.JPG',
    'DSC_000006 edited.JPG',
    'DSC_000007 edited.JPG',
  ]);
  expect(second?.summary?.covers).toBe(second?.summary?.covers);
  expect(parse).toHaveBeenCalledOnce();
  parse.mockRestore();
});
