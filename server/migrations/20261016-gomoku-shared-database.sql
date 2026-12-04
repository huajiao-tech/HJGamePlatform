-- Additive Gomoku schema for the existing billiards database/schema.
-- Review and run only after the preflight query returns zero rows.
-- Never use mysql --force. Do not drop, alter or grant access to billiards_*.
SELECT TABLE_NAME FROM information_schema.TABLES
 WHERE TABLE_SCHEMA=DATABASE() AND LEFT(TABLE_NAME,7)='gomoku_';

CREATE TABLE gomoku_rooms (
 room_id VARBINARY(128) NOT NULL PRIMARY KEY,
 revision BIGINT UNSIGNED NOT NULL,
 due_ms BIGINT NOT NULL,
 document LONGBLOB NOT NULL,
 INDEX idx_gomoku_due(due_ms)
) ENGINE=InnoDB;

CREATE TABLE gomoku_operations (
 room_id VARBINARY(128) NOT NULL,
 operation_id VARBINARY(128) NOT NULL,
 match_id VARBINARY(128) NOT NULL,
 user_id VARBINARY(128) NOT NULL,
 request_hash BINARY(32) NOT NULL,
 request_body BLOB NOT NULL,
 receipt BLOB NOT NULL,
 created_ms BIGINT NOT NULL,
 PRIMARY KEY(room_id,operation_id),
 INDEX idx_gomoku_operation_match(match_id,created_ms)
) ENGINE=InnoDB;

CREATE TABLE gomoku_results (
 match_id VARBINARY(128) NOT NULL PRIMARY KEY,
 room_id VARBINARY(128) NOT NULL,
 document BLOB NOT NULL,
 created_ms BIGINT NOT NULL,
 INDEX idx_gomoku_results_room(room_id)
) ENGINE=InnoDB;

CREATE TABLE gomoku_growth_rules (
 version INT NOT NULL PRIMARY KEY,
 document BLOB NOT NULL
) ENGINE=InnoDB;

CREATE TABLE gomoku_growth_accounts (
 account_key VARBINARY(256) NOT NULL PRIMARY KEY,
 lifetime_trophies BIGINT NOT NULL DEFAULT 0,
 growth_version BIGINT UNSIGNED NOT NULL DEFAULT 1
) ENGINE=InnoDB;

CREATE TABLE gomoku_daily_trophies (
 account_key VARBINARY(256) NOT NULL,
 business_date DATE NOT NULL,
 earned INT NOT NULL DEFAULT 0,
 bucket_version BIGINT UNSIGNED NOT NULL DEFAULT 1,
 PRIMARY KEY(account_key,business_date),
 CONSTRAINT gomoku_daily_range CHECK(earned >= 0 AND earned <= 120)
) ENGINE=InnoDB;

CREATE TABLE gomoku_settlement_jobs (
 match_id VARBINARY(128) NOT NULL,
 account_key VARBINARY(256) NOT NULL,
 seat INT NOT NULL,
 status VARCHAR(16) NOT NULL DEFAULT 'pending',
 retry_at_ms BIGINT NOT NULL DEFAULT 0,
 displayed_ms BIGINT NOT NULL DEFAULT 0,
 PRIMARY KEY(match_id,account_key),
 INDEX idx_gomoku_settlement_due(status,retry_at_ms)
) ENGINE=InnoDB;

CREATE TABLE gomoku_settlements (
 match_id VARBINARY(128) NOT NULL,
 account_key VARBINARY(256) NOT NULL,
 document BLOB NOT NULL,
 created_ms BIGINT NOT NULL,
 PRIMARY KEY(match_id,account_key),
 INDEX idx_gomoku_account_settlements(account_key,created_ms)
) ENGINE=InnoDB;

INSERT INTO gomoku_growth_rules(version,document) VALUES(1,'{"version":1,"initial":0,"win":3,"loss":1,"escape":0,"draw":2,"escapeOpponent":3,"dailyLimit":120,"timezone":"Asia/Shanghai","trophiesPerStar":20,"starsPerLevel":3,"levelsPerDan":10,"maxDisplayTrophies":5400}');

SHOW CREATE TABLE gomoku_rooms;
SHOW CREATE TABLE gomoku_operations;
SHOW CREATE TABLE gomoku_results;
SHOW CREATE TABLE gomoku_growth_rules;
SHOW CREATE TABLE gomoku_growth_accounts;
SHOW CREATE TABLE gomoku_daily_trophies;
SHOW CREATE TABLE gomoku_settlement_jobs;
SHOW CREATE TABLE gomoku_settlements;
