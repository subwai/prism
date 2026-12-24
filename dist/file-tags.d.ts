import { type FileTags, type TagChanges, type TagOptions } from '#tags';
/** What `writeTags` changes. Whatever is left out stays as it is. */
export type TagWrite = TagChanges & {
    /** Keywords to add to those the file has, or to `keywords`. */
    addKeywords?: string[];
    /** Keywords to take out, whatever their case. */
    removeKeywords?: string[];
};
/** Whether `file` is of a kind that can hold tags, by its extension. */
export declare function canHoldTags(file: string): boolean;
/** Reads the tags a photo or video keeps in its file. */
export declare function readTags(file: string, options?: TagOptions): Promise<FileTags>;
/**
 * Changes the tags a photo or video keeps in its file, and reads them back to check them. The
 * picture and sound stay as they are. Rejects with a `TagsError` that says why if the file can't be
 * changed safely, leaving it as it was.
 */
export declare function writeTags(file: string, write: TagWrite, options?: TagOptions): Promise<void>;
