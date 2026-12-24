import type { FrameTVPlace } from '@prism/shared';
import { Tv } from 'lucide-react';
import { use } from 'react';

/** The Frame TVs found on the network, to choose one from. */
export function TVChoices({
  finding,
  chosen,
  onChoose,
}: {
  finding: Promise<FrameTVPlace[]>;
  /** The address of the TV chosen. */
  chosen: string;
  onChoose: (tv: FrameTVPlace) => void;
}) {
  const found = use(finding);
  if (found.length === 0) {
    return (
      <p role="status" className="text-label-secondary text-sm">
        No Frame TVs found. Turn the TV on, or type its address.
      </p>
    );
  }
  return (
    <ul
      aria-label="Frame TVs on this network"
      className="border-separator divide-separator rounded-field flex flex-col divide-y border"
    >
      {found.map((tv) => (
        <li key={tv.address}>
          <button
            type="button"
            aria-pressed={tv.address === chosen}
            onClick={() => onChoose(tv)}
            className="hover:bg-fill aria-pressed:bg-fill-focused icon-sm flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors"
          >
            <Tv aria-hidden className="text-label-secondary shrink-0" />
            <span className="min-w-0 flex-1 truncate font-medium">{tv.name}</span>
            <span className="text-label-secondary text-xs">{tv.address}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
