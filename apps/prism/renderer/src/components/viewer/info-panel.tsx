import { useShareOffline } from '#data/activity/activity-store';
import { useMinuteClock } from '#data/clocks';
import { describeUnsupported, fileInfoAsText, filterFileInfo, summaryOf } from '#data/file-info';
import { siteCountFields } from '#data/site-counts';
import { useLibrary } from '#hooks/use-library';
import { runCommand } from '#keyboard/commands';
import { useShortcut } from '#keyboard/shortcuts';
import {
  FilterField,
  IconButton,
  Inspector,
  InspectorSection,
  Property,
  PropertyList,
  Spinner,
  useCopiedFeedback,
} from '@prism/design-system';
import type {
  FileInfoField,
  FileInfoGroup,
  FileInfoResult,
  PhotoEntry,
  SiteCounts,
} from '@prism/shared';
import { useQuery } from '@tanstack/react-query';
import { Check, Copy, X } from 'lucide-react';
import { useState } from 'react';

/** How long the copy button shows that it copied. */
const COPIED_MS = 1500;

function Fields({ fields }: { fields: FileInfoField[] }) {
  return (
    <PropertyList>
      {fields.map(({ name, value }) => (
        // A group can hold two fields of one name, such as two XMP histories, but not with the
        // same value too.
        <Property key={`${name}\n${value}`} name={name}>
          {value}
        </Property>
      ))}
    </PropertyList>
  );
}

/** Copies the fields shown to the clipboard, as text, and says so for a moment. */
function CopyButton({ groups }: { groups: FileInfoGroup[] }) {
  const { copied, markCopied } = useCopiedFeedback(COPIED_MS);
  return (
    <IconButton
      label={copied ? 'Copied' : 'Copy the fields shown'}
      disabled={groups.length === 0}
      onClick={async () => {
        await navigator.clipboard.writeText(fileInfoAsText(groups));
        markCopied();
      }}
    >
      {copied ? <Check /> : <Copy />}
    </IconButton>
  );
}

/** Hides the panel, as the toolbar's Info button and Cmd-I do. */
function CloseButton() {
  const shortcut = useShortcut();
  return (
    <IconButton label="Hide info" shortcut={shortcut('info')} onClick={() => runCommand('info')}>
      <X />
    </IconButton>
  );
}

/** Says the file is being read, or why it could not be. */
function ReadState({ result }: { result: FileInfoResult | undefined }) {
  const offline = useShareOffline();
  if (result === undefined) {
    return (
      <p role="status" className="text-label-secondary flex items-center gap-2 text-sm">
        <Spinner />
        Reading the file…
      </p>
    );
  }
  if (result.kind === 'read') {
    return null;
  }
  return (
    <p role="alert" className="text-label-secondary text-sm">
      {offline
        ? 'The share is offline. What the file holds shows once the share is back.'
        : `Couldn’t read the file. ${result.error}`}
    </p>
  );
}

/**
 * What the site the file was saved from counted of it, which the catalog keeps, and how long ago,
 * which moves on as the panel stays open.
 */
function SiteCountsSection({ counts }: { counts: SiteCounts }) {
  const now = useMinuteClock();
  return (
    <InspectorSection title="From the site">
      <Fields fields={siteCountFields(counts, now)} />
    </InspectorSection>
  );
}

/**
 * The edits made to the photo in Lightroom, as the catalog has them, and what of them Prism can't
 * show.
 */
function LightroomEditsSection({ entry }: { entry: PhotoEntry }) {
  const library = useLibrary();
  const { data: summary } = useQuery(library.fileInfo.adjustmentsQuery(entry));
  if (!summary) {
    return null;
  }
  const { fields, unsupported } = summary;
  return (
    <InspectorSection title="Lightroom edits">
      {fields.length > 0 && <Fields fields={fields} />}
      {unsupported.length > 0 && (
        <p className="text-label-secondary text-sm">{describeUnsupported(unsupported)}</p>
      )}
    </InspectorSection>
  );
}

/**
 * Everything about the photo or video `entry`, beside it in the viewer. What the catalog knows,
 * the site's counts and Lightroom's edits among it, shows at once; everything the file holds, its
 * EXIF, XMP, IPTC, maker notes and tracks, is read from the file as the panel shows it, and can be
 * filtered and copied. The filter stays as the viewer moves to the next photo, to compare one field
 * across several.
 */
export function InfoPanel({ entry }: { entry: PhotoEntry }) {
  const library = useLibrary();
  const result = useQuery(library.fileInfo.query(entry.id)).data;
  const [filter, setFilter] = useState('');
  const groups = result?.kind === 'read' ? filterFileInfo(result.groups, filter) : [];
  return (
    <Inspector
      label="Info"
      title={entry.name}
      accessory={
        <>
          <CopyButton groups={groups} />
          <CloseButton />
        </>
      }
    >
      <InspectorSection title="Summary">
        <Fields fields={summaryOf(entry)} />
      </InspectorSection>
      {entry.exif?.siteCounts && <SiteCountsSection counts={entry.exif.siteCounts} />}
      {entry.kind === 'image' && <LightroomEditsSection entry={entry} />}
      <InspectorSection title="Everything in the file">
        <FilterField label="Filter fields" value={filter} onChange={setFilter} />
        <ReadState result={result} />
        {result?.kind === 'read' && groups.length === 0 && (
          <p className="text-label-secondary text-sm">
            {filter ? 'No fields match.' : 'The file holds no fields.'}
          </p>
        )}
      </InspectorSection>
      {groups.map((group) => (
        <InspectorSection key={group.name} title={group.name}>
          <Fields fields={group.fields} />
        </InspectorSection>
      ))}
    </Inspector>
  );
}
