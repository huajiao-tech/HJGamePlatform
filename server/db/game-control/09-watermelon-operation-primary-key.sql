-- Upgrade an existing watermelon ledger. SQL08 already creates this final shape.
-- Preserve the player/operation unique key and every committed receipt. Never
-- initialize/drop the business database. Repeat execution keeps the same rows.
SET @wm_operation_id_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='watermelon_operations' AND COLUMN_NAME='id');
SET @wm_operation_id_ddl = IF(@wm_operation_id_exists=0, 'ALTER TABLE watermelon_operations ADD COLUMN id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT ''表内自增行号，业务仍以玩家和操作标识去重'' FIRST, DROP PRIMARY KEY, ADD PRIMARY KEY (id), ADD UNIQUE KEY uniq_player_operation (user_id, operation_id)', 'SELECT 1');
PREPARE wm_operation_id_statement FROM @wm_operation_id_ddl;
EXECUTE wm_operation_id_statement;
DEALLOCATE PREPARE wm_operation_id_statement;
