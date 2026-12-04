-- Recovery for the 20261022 upgrade, with Gomoku stopped and new id values unreferenced.
-- Restoring legacy keys/defaults is rejected by the current Archery DDL policy.
-- A DBA-approved recovery channel or verified backup is required before upgrading.
-- Review current per-table state and data ranges before any recovery execution.
-- Apply only to tables whose upgrade completed. Keep the existing CHECK unchanged.
ALTER TABLE gomoku_rooms
 DROP PRIMARY KEY,
 DROP INDEX uniq_gomoku_rooms,
 DROP COLUMN id,
 MODIFY COLUMN room_id VARBINARY(128) NOT NULL COMMENT '',
 MODIFY COLUMN revision BIGINT UNSIGNED NOT NULL COMMENT '',
 MODIFY COLUMN due_ms BIGINT NOT NULL COMMENT '',
 MODIFY COLUMN document LONGBLOB NOT NULL COMMENT '',
 ADD PRIMARY KEY(room_id),
 COMMENT='';
ALTER TABLE gomoku_operations
 DROP PRIMARY KEY,
 DROP INDEX uniq_gomoku_operations,
 DROP COLUMN id,
 MODIFY COLUMN room_id VARBINARY(128) NOT NULL COMMENT '',
 MODIFY COLUMN operation_id VARBINARY(128) NOT NULL COMMENT '',
 MODIFY COLUMN match_id VARBINARY(128) NOT NULL COMMENT '',
 MODIFY COLUMN user_id VARBINARY(128) NOT NULL COMMENT '',
 MODIFY COLUMN request_hash BINARY(32) NOT NULL COMMENT '',
 MODIFY COLUMN request_body BLOB NOT NULL COMMENT '',
 MODIFY COLUMN receipt BLOB NOT NULL COMMENT '',
 MODIFY COLUMN created_ms BIGINT NOT NULL COMMENT '',
 ADD PRIMARY KEY(room_id,operation_id),
 COMMENT='';
ALTER TABLE gomoku_results
 DROP PRIMARY KEY,
 DROP INDEX uniq_gomoku_results,
 DROP COLUMN id,
 MODIFY COLUMN match_id VARBINARY(128) NOT NULL COMMENT '',
 MODIFY COLUMN room_id VARBINARY(128) NOT NULL COMMENT '',
 MODIFY COLUMN document BLOB NOT NULL COMMENT '',
 MODIFY COLUMN created_ms BIGINT NOT NULL COMMENT '',
 ADD PRIMARY KEY(match_id),
 COMMENT='';
ALTER TABLE gomoku_growth_rules
 DROP PRIMARY KEY,
 DROP INDEX uniq_gomoku_growth_rules,
 DROP COLUMN id,
 MODIFY COLUMN version INT NOT NULL COMMENT '',
 MODIFY COLUMN document BLOB NOT NULL COMMENT '',
 ADD PRIMARY KEY(version),
 COMMENT='';
ALTER TABLE gomoku_growth_accounts
 DROP PRIMARY KEY,
 DROP INDEX uniq_gomoku_growth_accounts,
 DROP COLUMN id,
 MODIFY COLUMN account_key VARBINARY(256) NOT NULL COMMENT '',
 MODIFY COLUMN lifetime_trophies BIGINT NOT NULL DEFAULT 0 COMMENT '',
 MODIFY COLUMN growth_version BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '',
 ADD PRIMARY KEY(account_key),
 COMMENT='';
ALTER TABLE gomoku_daily_trophies
 DROP PRIMARY KEY,
 DROP INDEX uniq_gomoku_daily_trophies,
 DROP COLUMN id,
 MODIFY COLUMN account_key VARBINARY(256) NOT NULL COMMENT '',
 MODIFY COLUMN business_date DATE NOT NULL COMMENT '',
 MODIFY COLUMN earned INT NOT NULL DEFAULT 0 COMMENT '',
 MODIFY COLUMN bucket_version BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '',
 ADD PRIMARY KEY(account_key,business_date),
 COMMENT='';
ALTER TABLE gomoku_settlement_jobs
 DROP PRIMARY KEY,
 DROP INDEX uniq_gomoku_settlement_jobs,
 DROP COLUMN id,
 MODIFY COLUMN match_id VARBINARY(128) NOT NULL COMMENT '',
 MODIFY COLUMN account_key VARBINARY(256) NOT NULL COMMENT '',
 MODIFY COLUMN seat INT NOT NULL COMMENT '',
 MODIFY COLUMN status VARCHAR(16) NOT NULL DEFAULT 'pending' COMMENT '',
 MODIFY COLUMN retry_at_ms BIGINT NOT NULL DEFAULT 0 COMMENT '',
 MODIFY COLUMN displayed_ms BIGINT NOT NULL DEFAULT 0 COMMENT '',
 ADD PRIMARY KEY(match_id,account_key),
 COMMENT='';
ALTER TABLE gomoku_settlements
 DROP PRIMARY KEY,
 DROP INDEX uniq_gomoku_settlements,
 DROP COLUMN id,
 MODIFY COLUMN match_id VARBINARY(128) NOT NULL COMMENT '',
 MODIFY COLUMN account_key VARBINARY(256) NOT NULL COMMENT '',
 MODIFY COLUMN document BLOB NOT NULL COMMENT '',
 MODIFY COLUMN created_ms BIGINT NOT NULL COMMENT '',
 ADD PRIMARY KEY(match_id,account_key),
 COMMENT='';
