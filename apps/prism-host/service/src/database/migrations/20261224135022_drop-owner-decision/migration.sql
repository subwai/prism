-- Owners no longer answer for edits. One an owner set aside may still wait for its device to ask, and
-- its reason, `by-owner`, is gone, so it is kept under a reason devices can read.
UPDATE `note_results`
SET `result_json` = replace(`result_json`, '"reason":"by-owner"', '"reason":"cannot-apply"');--> statement-breakpoint
ALTER TABLE `notes` DROP COLUMN `owner_decision`;
