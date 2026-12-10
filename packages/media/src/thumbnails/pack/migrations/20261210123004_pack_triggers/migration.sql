-- Each change to `packed_thumbnails` keeps `packs.live_bytes` and `packs.live_count` in sync inside
-- the transaction that made it, so `stats()` and compaction only read the few hundred pack rows.
CREATE TRIGGER `packed_thumbnails_added` AFTER INSERT ON `packed_thumbnails` BEGIN
  UPDATE `packs`
  SET `live_bytes` = `live_bytes` + new.`length`, `live_count` = `live_count` + 1
  WHERE `id` = new.`pack_id`;
END;
--> statement-breakpoint
CREATE TRIGGER `packed_thumbnails_moved` AFTER UPDATE OF `pack_id`, `length` ON `packed_thumbnails` BEGIN
  UPDATE `packs`
  SET `live_bytes` = `live_bytes` - old.`length`, `live_count` = `live_count` - 1
  WHERE `id` = old.`pack_id`;
  UPDATE `packs`
  SET `live_bytes` = `live_bytes` + new.`length`, `live_count` = `live_count` + 1
  WHERE `id` = new.`pack_id`;
END;
--> statement-breakpoint
CREATE TRIGGER `packed_thumbnails_removed` AFTER DELETE ON `packed_thumbnails` BEGIN
  UPDATE `packs`
  SET `live_bytes` = `live_bytes` - old.`length`, `live_count` = `live_count` - 1
  WHERE `id` = old.`pack_id`;
END;
