import { splitIntoSteps } from '#components/folder-picker/typed-path';
import { Breadcrumbs } from '#components/window/breadcrumbs';

/**
 * The folder the picker would use, as the steps to it. A click on a step opens it, so going up
 * several folders takes one click.
 */
export function ChosenFolderTrail({
  folderPath,
  onOpenFolder,
}: {
  /** The folder, or `null` while none is chosen. */
  folderPath: string | null;
  onOpenFolder: (folderPath: string | null) => void;
}) {
  const steps = [
    { name: 'Computer', path: null },
    ...(folderPath === null ? [] : splitIntoSteps(folderPath)),
  ];
  return (
    <div
      // A new trail starts over, so that it scrolls to its end, the chosen folder.
      key={folderPath}
      ref={(element) => {
        const trail = element?.firstElementChild;
        if (trail) {
          trail.scrollLeft = trail.scrollWidth;
        }
      }}
      className="border-separator flex shrink-0 border-t px-1.5 py-1"
    >
      <Breadcrumbs
        label="Chosen folder"
        className="text-sm"
        items={steps.map(({ name, path }) => ({ key: path ?? '', label: name }))}
        onSelect={(index) => {
          onOpenFolder(steps[index]?.path ?? null);
        }}
      />
    </div>
  );
}
