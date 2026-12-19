-- A host made primary before primary records existed, which only development builds did, goes
-- back to read-only, so an owner makes it primary again with a signed record that starts its log.
UPDATE `host_identity` SET `role` = 'read-only'
WHERE `role` = 'primary' AND NOT EXISTS (SELECT 1 FROM `primary_records`);
