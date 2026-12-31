-- Has every sidecar read again: builds before this one read only the edits from it, not the photo's
-- rating and keywords. What was read stays until then. Only photos with a sidecar or edits have a
-- row here, so this reads few rows, however large the library.
UPDATE `entry_adjustments` SET `read_state` = 0 WHERE `source` = 'sidecar';
