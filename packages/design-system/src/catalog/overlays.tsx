import { Section } from '#catalog/section';
import {
  Button,
  ConfirmDialog,
  Dialog,
  DialogFooter,
  DialogTitle,
  EmptyState,
  FolderPickerDialog,
  PreviewSheet,
  TextField,
  Toast,
} from '#index';
import { type ComponentProps, useId, useState } from 'react';

/** Folders to pick from, one of which can't be read. */
const SAMPLE_FOLDERS: ComponentProps<typeof FolderPickerDialog>['source'] = {
  browseFolders: (folderPath) =>
    folderPath?.startsWith('/Photos')
      ? Promise.resolve({
          currentPath: '/Photos',
          entries: ['2023', '2024', 'Private', 'Scans'].map((name) => ({
            hasSubfolders: name !== 'Scans',
            name,
            path: `/Photos/${name}`,
            readable: name !== 'Private',
          })),
          parentPath: null,
        })
      : Promise.resolve({
          currentPath: null,
          entries: [
            { hasSubfolders: true, isDrive: true, name: 'Photos', path: '/Photos', readable: true },
          ],
          parentPath: null,
        }),
  describeError: (error) => (error instanceof Error ? error.message : String(error)),
};

export function Overlays() {
  const [open, setOpen] = useState<
    'confirm' | 'dialog' | 'folders' | 'sheet' | 'toast' | 'info' | null
  >(null);
  const titleId = useId();
  return (
    <Section title="Overlays">
      <div className="flex flex-wrap gap-3">
        <Button onClick={() => setOpen('dialog')}>Open dialog</Button>
        <Button onClick={() => setOpen('confirm')}>Open confirm dialog</Button>
        <Button onClick={() => setOpen('folders')}>Open folder picker</Button>
        <Button onClick={() => setOpen('sheet')}>Open preview sheet</Button>
        <Button onClick={() => setOpen(open === 'toast' ? null : 'toast')}>Toggle toast</Button>
        <Button onClick={() => setOpen(open === 'info' ? null : 'info')}>Toggle info toast</Button>
      </div>
      {open === 'confirm' && (
        <ConfirmDialog
          title="Clear Thumbnails?"
          confirmLabel="Clear Thumbnails"
          variant="danger"
          onCancel={() => setOpen(null)}
          onConfirm={() => setOpen(null)}
        >
          <p className="text-label-secondary">
            This deletes the stored thumbnails. Your photos aren’t touched.
          </p>
        </ConfirmDialog>
      )}
      {open === 'dialog' && (
        <Dialog labelledBy={titleId} size="small" onClose={() => setOpen(null)}>
          <DialogTitle id={titleId}>Rename “landscape.jpg”</DialogTitle>
          <TextField label="Name" defaultValue="landscape.jpg" autoFocus />
          <DialogFooter>
            <Button onClick={() => setOpen(null)}>Cancel</Button>
            <Button variant="primary" onClick={() => setOpen(null)}>
              Rename
            </Button>
          </DialogFooter>
        </Dialog>
      )}
      {open === 'folders' && (
        <FolderPickerDialog
          title="Choose Library Folder"
          description="Pick the folder that holds your photos."
          confirmLabel="Use This Folder"
          source={SAMPLE_FOLDERS}
          initialFolderPath="/Photos"
          isMac
          onChoose={() => Promise.reject(new Error('This sample folder can’t be used.'))}
          onClose={() => setOpen(null)}
        />
      )}
      {open === 'sheet' && (
        <PreviewSheet
          title="Iceland 2024"
          caption="Folder"
          size="medium"
          onClose={() => setOpen(null)}
        >
          <EmptyState description="No photos or folders here" />
        </PreviewSheet>
      )}
      {open === 'toast' && <Toast>The folder could not be watched for changes.</Toast>}
      {open === 'info' && (
        <Toast tone="info">You’re up to date: Prism 1.4.0 is the newest version.</Toast>
      )}
    </Section>
  );
}
