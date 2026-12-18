import { defineTestConfig } from '@prism/vitest-config';

export default defineTestConfig({
  isolated: [
    'src/disk/__tests__/exact-stats.test.ts',
    'src/disk/__tests__/read-folder.test.ts',
    'src/disk/safe-write/__tests__/safe-writer-busy.test.ts',
    'src/disk/trash/__tests__/share-batch-move.test.ts',
    'src/library/__tests__/full-reads.test.ts',
    'src/library/__tests__/moves.test.ts',
    'src/library/__tests__/scope-walks.test.ts',
    'src/library/__tests__/unchanged-folders.test.ts',
    'src/scheduler/__tests__/thumbnail-slots.test.ts',
    'src/trash/__tests__/share-trash-move.test.ts',
    'src/trash/__tests__/trash-place.test.ts',
    'src/trash/__tests__/trash-service.test.ts',
  ],
});
