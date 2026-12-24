import type { TagChanges, TagOptions } from '#tags';
/**
 * Makes `changes` to the tags of `photo` by putting a new photo in its place, whose tags were read
 * back first. A photo that already has them is left alone. Rejects with a `TagsError` for a photo
 * that can't be changed safely, or that another program changes meanwhile, leaving it as it was.
 */
export declare function replacePhotoWithTags(photo: string, changes: TagChanges, options: TagOptions): Promise<void>;
