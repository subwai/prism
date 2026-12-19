import { describeSetAsideEdit, setAsideEditsQuery } from '#data/outbox/set-aside-edits';
import { Button, Dialog, DialogFooter, DialogTitle, ListRow } from '@prism/design-system';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId } from 'react';

/**
 * Lists the edits the library's primary host set aside rather than made, such as a rating of a
 * photo something outside Prism changed since, with why, until the user dismisses them. The
 * library already shows each file as the host has it.
 */
export function SetAsideEditsDialog({ onClose }: { onClose: () => void }) {
  const titleId = useId();
  const queries = useQueryClient();
  const { data: edits = [] } = useQuery(setAsideEditsQuery());
  async function dismiss(opIds: string[]) {
    await globalThis.app.outbox.dismissSetAsideEdits(opIds);
    await queries.invalidateQueries(setAsideEditsQuery());
  }
  return (
    <Dialog labelledBy={titleId} onClose={onClose}>
      <DialogTitle id={titleId}>Edits the host set aside</DialogTitle>
      <p className="text-label-secondary">
        The host didn’t make these edits, so the library shows these files as the host has them.
      </p>
      <ul aria-label="Set-aside edits" className="max-h-80 overflow-y-auto">
        {edits.map((edit) => {
          const { title, why } = describeSetAsideEdit(edit);
          return (
            <ListRow key={edit.opId} title={title}>
              <span className="flex items-baseline justify-between gap-4">
                <span>{why}</span>
                <Button onClick={() => dismiss([edit.opId])}>Dismiss</Button>
              </span>
            </ListRow>
          );
        })}
      </ul>
      <DialogFooter>
        <Button onClick={onClose}>Close</Button>
        <Button
          variant="primary"
          disabled={edits.length === 0}
          onClick={async () => {
            await dismiss(edits.map(({ opId }) => opId));
            onClose();
          }}
        >
          Dismiss All
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
