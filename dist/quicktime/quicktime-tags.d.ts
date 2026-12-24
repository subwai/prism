import { type XtraEntry } from '#quicktime/xtra-box';
import type { WindowedFile } from '#windowed-file';
/** What a tag edit changes: the XMP packet, and the Xtra box's entries. */
export interface QuickTimeEdit {
    /** The packet as it should be, from the packet as it is, or an empty one if there is none. */
    xmp: (packet: string) => string;
    /** The Xtra box's entries as they should be, from the entries as they are. */
    xtra: (entries: XtraEntry[]) => XtraEntry[];
}
/** The tags a QuickTime file holds: its XMP packet, if any, and its Xtra box's entries. */
export interface QuickTimeTags {
    packet: string | null;
    xtra: XtraEntry[];
}
/**
 * The tags of the QuickTime file `file`. An Xtra box laid out otherwise than Windows writes it
 * counts as none, so a broken one doesn't hide the XMP.
 */
export declare function readQuickTimeTags(file: WindowedFile): Promise<QuickTimeTags>;
/** Makes `edit` to the tags of the QuickTime file `file`, moving none of its frames. */
export declare function editQuickTimeTags(file: WindowedFile, edit: QuickTimeEdit): Promise<void>;
