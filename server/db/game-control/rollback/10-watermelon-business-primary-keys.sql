-- Explicit recovery only, never part of forward migration enumeration.
-- Stop and drain all Go writers first. Pair this with the original binary.
-- Remove only unreferenced internal row numbers, preserving all business
-- columns, records and original uniqueness. No DROP TABLE or data deletion.
-- Execute this complete file on ONE connection and stop on the first error.
-- A completed table is validated and skipped on replay, including mixed states.

-- watermelon_rooms: only the exact pre-upgrade or final structure is supported.
SET @wm_pk_rooms_columns = (
 SELECT GROUP_CONCAT(CONCAT(column_name, ':', column_type, ':', is_nullable, ':', IF(column_default IS NULL, 'NULL', HEX(column_default)), ':', extra) ORDER BY ordinal_position SEPARATOR ',')
 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='watermelon_rooms'
);
SET @wm_pk_rooms_indexes = (
 SELECT GROUP_CONCAT(CONCAT(index_name, ':', non_unique, ':', seq_in_index, ':', IFNULL(column_name, '<expression>'), ':', IFNULL(sub_part, 0), ':', index_type, ':', IFNULL(collation, ''), ':', is_visible) ORDER BY BINARY index_name, seq_in_index SEPARATOR ',')
 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='watermelon_rooms'
);
SET @wm_pk_rooms_engine = (SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='watermelon_rooms');
SET @wm_pk_rooms_state = CASE
 WHEN @wm_pk_rooms_engine='InnoDB' AND BINARY @wm_pk_rooms_columns='room_id:varbinary(80):NO:NULL:,code:varbinary(6):NO::,revision:bigint unsigned:NO:30:,document:longblob:NO:NULL:' AND BINARY @wm_pk_rooms_indexes='PRIMARY:0:1:room_id:0:BTREE:A:YES,uniq_room_code:0:1:code:0:BTREE:A:YES' THEN 'legacy'
 WHEN @wm_pk_rooms_engine='InnoDB' AND BINARY @wm_pk_rooms_columns='room_id:varbinary(80):NO:NULL:,code:varbinary(6):NO::,revision:bigint unsigned:NO:30:,document:longblob:NO:NULL:,id:bigint unsigned:NO:NULL:auto_increment' AND BINARY @wm_pk_rooms_indexes='PRIMARY:0:1:id:0:BTREE:A:YES,uniq_room_code:0:1:code:0:BTREE:A:YES,uniq_room_id:0:1:room_id:0:BTREE:A:YES' THEN 'current'
 ELSE 'unknown' END;

-- watermelon_players: only the exact pre-upgrade or final structure is supported.
SET @wm_pk_players_columns = (
 SELECT GROUP_CONCAT(CONCAT(column_name, ':', column_type, ':', is_nullable, ':', IF(column_default IS NULL, 'NULL', HEX(column_default)), ':', extra) ORDER BY ordinal_position SEPARATOR ',')
 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='watermelon_players'
);
SET @wm_pk_players_indexes = (
 SELECT GROUP_CONCAT(CONCAT(index_name, ':', non_unique, ':', seq_in_index, ':', IFNULL(column_name, '<expression>'), ':', IFNULL(sub_part, 0), ':', index_type, ':', IFNULL(collation, ''), ':', is_visible) ORDER BY BINARY index_name, seq_in_index SEPARATOR ',')
 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='watermelon_players'
);
SET @wm_pk_players_engine = (SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='watermelon_players');
SET @wm_pk_players_state = CASE
 WHEN @wm_pk_players_engine='InnoDB' AND BINARY @wm_pk_players_columns='user_id:varbinary(80):NO:NULL:,room_id:varbinary(80):NO::' AND BINARY @wm_pk_players_indexes='PRIMARY:0:1:user_id:0:BTREE:A:YES,idx_player_room:1:1:room_id:0:BTREE:A:YES' THEN 'legacy'
 WHEN @wm_pk_players_engine='InnoDB' AND BINARY @wm_pk_players_columns='user_id:varbinary(80):NO:NULL:,room_id:varbinary(80):NO::,id:bigint unsigned:NO:NULL:auto_increment' AND BINARY @wm_pk_players_indexes='PRIMARY:0:1:id:0:BTREE:A:YES,idx_player_room:1:1:room_id:0:BTREE:A:YES,uniq_user_id:0:1:user_id:0:BTREE:A:YES' THEN 'current'
 ELSE 'unknown' END;

-- watermelon_results: only the exact pre-upgrade or final structure is supported.
SET @wm_pk_results_columns = (
 SELECT GROUP_CONCAT(CONCAT(column_name, ':', column_type, ':', is_nullable, ':', IF(column_default IS NULL, 'NULL', HEX(column_default)), ':', extra) ORDER BY ordinal_position SEPARATOR ',')
 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='watermelon_results'
);
SET @wm_pk_results_indexes = (
 SELECT GROUP_CONCAT(CONCAT(index_name, ':', non_unique, ':', seq_in_index, ':', IFNULL(column_name, '<expression>'), ':', IFNULL(sub_part, 0), ':', index_type, ':', IFNULL(collation, ''), ':', is_visible) ORDER BY BINARY index_name, seq_in_index SEPARATOR ',')
 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='watermelon_results'
);
SET @wm_pk_results_engine = (SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='watermelon_results');
SET @wm_pk_results_state = CASE
 WHEN @wm_pk_results_engine='InnoDB' AND BINARY @wm_pk_results_columns='match_id:varbinary(80):NO:NULL:,room_id:varbinary(80):NO::,document:longblob:NO:NULL:' AND BINARY @wm_pk_results_indexes='PRIMARY:0:1:match_id:0:BTREE:A:YES,idx_result_room:1:1:room_id:0:BTREE:A:YES' THEN 'legacy'
 WHEN @wm_pk_results_engine='InnoDB' AND BINARY @wm_pk_results_columns='match_id:varbinary(80):NO:NULL:,room_id:varbinary(80):NO::,document:longblob:NO:NULL:,id:bigint unsigned:NO:NULL:auto_increment' AND BINARY @wm_pk_results_indexes='PRIMARY:0:1:id:0:BTREE:A:YES,idx_result_room:1:1:room_id:0:BTREE:A:YES,uniq_match_id:0:1:match_id:0:BTREE:A:YES' THEN 'current'
 ELSE 'unknown' END;

-- Validate every table before the first ALTER. MySQL 8 cannot PREPARE SIGNAL.
-- A column reference without FROM deliberately raises error 1054 on an unknown
-- shape. Do not use --force or continue past this guard error.
SELECT @wm_pk_rooms_state AS rooms_state, @wm_pk_players_state AS players_state, @wm_pk_results_state AS results_state;
SET @wm_pk_guard = IF(@wm_pk_rooms_state IN ('legacy','current') AND @wm_pk_players_state IN ('legacy','current') AND @wm_pk_results_state IN ('legacy','current'), 'SELECT 1', 'SELECT watermelon_primary_key_schema_mismatch');
PREPARE wm_pk_statement FROM @wm_pk_guard;
EXECUTE wm_pk_statement;
DEALLOCATE PREPARE wm_pk_statement;

-- Restore the business primary key. Newly assigned internal ids are disposable.
SET @wm_pk_ddl = IF(@wm_pk_rooms_state='current', 'ALTER TABLE watermelon_rooms DROP PRIMARY KEY, DROP INDEX uniq_room_id, DROP COLUMN id, ADD PRIMARY KEY (room_id)', 'SELECT 1');
PREPARE wm_pk_statement FROM @wm_pk_ddl;
EXECUTE wm_pk_statement;
DEALLOCATE PREPARE wm_pk_statement;

-- Restore the business primary key. Newly assigned internal ids are disposable.
SET @wm_pk_ddl = IF(@wm_pk_players_state='current', 'ALTER TABLE watermelon_players DROP PRIMARY KEY, DROP INDEX uniq_user_id, DROP COLUMN id, ADD PRIMARY KEY (user_id)', 'SELECT 1');
PREPARE wm_pk_statement FROM @wm_pk_ddl;
EXECUTE wm_pk_statement;
DEALLOCATE PREPARE wm_pk_statement;

-- Restore the business primary key. Newly assigned internal ids are disposable.
SET @wm_pk_ddl = IF(@wm_pk_results_state='current', 'ALTER TABLE watermelon_results DROP PRIMARY KEY, DROP INDEX uniq_match_id, DROP COLUMN id, ADD PRIMARY KEY (match_id)', 'SELECT 1');
PREPARE wm_pk_statement FROM @wm_pk_ddl;
EXECUTE wm_pk_statement;
DEALLOCATE PREPARE wm_pk_statement;
