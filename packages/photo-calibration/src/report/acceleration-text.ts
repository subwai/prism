import type { RenderAcceleration } from '@prism/photo-engine';

/** What ran the edits, for the printed table and the report's page. */
export const ACCELERATION_TEXT: Record<RenderAcceleration, string> = {
  auto: 'Edits ran on the graphics card where that is faster, and else on the processor (auto).',
  cpu: 'Edits ran on the processor (--cpu).',
  gpu: 'Edits ran on the graphics card (--gpu).',
};
