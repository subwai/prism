/**
 * What the site a photo or video was saved from counted of it, as whatever saved the file wrote
 * into it. Each count is missing where the file gives none.
 */
export interface SiteCounts {
  /** How many people liked it. */
  likeCount?: number;
  /** How many times it was viewed. */
  viewCount?: number;
  /** The share of votes that were likes, from 0 to 100. */
  approvalPercent?: number;
  /** When the site counted them. */
  countedMs: number;
}
