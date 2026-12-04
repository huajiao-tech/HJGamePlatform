-- Explicit recovery only. Stop Go writers and pair with the pre-SQL12 binary.
-- Remove only the derived flag/index. All authoritative JSON, business IDs,
-- revisions, membership, frame windows, results and receipts are retained.
-- Execute the complete file on one connection and stop on the first error.
SET @wm_list_column_count = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='watermelon_rooms' AND COLUMN_NAME='is_playing');
SET @wm_list_column_ok = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='watermelon_rooms' AND COLUMN_NAME='is_playing' AND COLUMN_TYPE='tinyint' AND IS_NULLABLE='YES' AND EXTRA='VIRTUAL GENERATED' AND COLUMN_DEFAULT IS NULL AND BINARY REPLACE(REPLACE(REPLACE(REPLACE(GENERATION_EXPRESSION,CHAR(96),''),CHAR(92),''),' ',''),'_utf8mb4','') = BINARY 'coalesce((json_unquote(json_extract(convert(documentusingutf8mb4),''$.phase''))=''playing''),0)');
SET @wm_list_index_count = (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='watermelon_rooms' AND INDEX_NAME='idx_room_playing');
SET @wm_list_index_shape = (SELECT GROUP_CONCAT(CONCAT(SEQ_IN_INDEX,':',COLUMN_NAME,':',NON_UNIQUE,':',IFNULL(SUB_PART,0),':',INDEX_TYPE,':',COLLATION,':',IS_VISIBLE) ORDER BY SEQ_IN_INDEX SEPARATOR ',') FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='watermelon_rooms' AND INDEX_NAME='idx_room_playing');
SET @wm_list_state = CASE
 WHEN @wm_list_column_count=0 AND @wm_list_index_count=0 THEN 'before'
 WHEN @wm_list_column_ok=1 AND @wm_list_index_count=2 AND BINARY @wm_list_index_shape='1:is_playing:1:0:BTREE:A:YES,2:room_id:1:0:BTREE:A:YES' THEN 'current'
 ELSE 'unknown' END;
SET @wm_list_ddl = CASE @wm_list_state
 WHEN 'current' THEN 'ALTER TABLE watermelon_rooms DROP INDEX idx_room_playing, DROP COLUMN is_playing'
 WHEN 'before' THEN 'SELECT 1'
 ELSE 'SELECT watermelon_active_room_index_schema_mismatch' END;
PREPARE wm_list_statement FROM @wm_list_ddl;
EXECUTE wm_list_statement;
DEALLOCATE PREPARE wm_list_statement;
