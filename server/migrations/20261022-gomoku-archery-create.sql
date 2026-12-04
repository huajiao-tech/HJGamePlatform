-- Fresh Gomoku tables only. Confirm that no gomoku_* tables exist before execution.
-- Keep v1 growth rules byte-for-byte unchanged. No automatic schema repair.
-- BLOB NOT NULL is intentional; resolve the conflicting Archery warnings before execution.
CREATE TABLE gomoku_rooms (
 room_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '房间标识',
 revision BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '房间状态版本',
 due_ms BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '下次处理时间毫秒，0表示无需调度',
 document LONGBLOB NOT NULL COMMENT '权威房间状态文档',
 INDEX idx_gomoku_due(due_ms),
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '自增主键',
 PRIMARY KEY(id),
 UNIQUE KEY uniq_gomoku_rooms(room_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='五子棋房间权威快照';
CREATE TABLE gomoku_operations (
 room_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '房间标识',
 operation_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '操作幂等标识',
 match_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '对局标识',
 user_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '玩家标识',
 request_hash BINARY(32) NOT NULL DEFAULT '' COMMENT '请求内容SHA256',
 request_body BLOB NOT NULL COMMENT '请求内容快照',
 receipt BLOB NOT NULL COMMENT '操作回执',
 created_ms BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '创建时间毫秒，由服务显式写入',
 INDEX idx_gomoku_operation_match(match_id,created_ms),
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '自增主键',
 PRIMARY KEY(id),
 UNIQUE KEY uniq_gomoku_operations(room_id,operation_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='五子棋操作幂等流水';
CREATE TABLE gomoku_results (
 match_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '对局标识',
 room_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '房间标识',
 document BLOB NOT NULL COMMENT '不可变对局结果文档',
 created_ms BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '创建时间毫秒，由服务显式写入',
 INDEX idx_gomoku_results_room(room_id),
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '自增主键',
 PRIMARY KEY(id),
 UNIQUE KEY uniq_gomoku_results(match_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='五子棋对局结果';
CREATE TABLE gomoku_growth_rules (
 version INT UNSIGNED NOT NULL DEFAULT 1 COMMENT '成长规则版本',
 document BLOB NOT NULL COMMENT '指定版本的成长规则文档',
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '自增主键',
 PRIMARY KEY(id),
 UNIQUE KEY uniq_gomoku_growth_rules(version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='五子棋成长规则版本';
CREATE TABLE gomoku_growth_accounts (
 account_key VARBINARY(256) NOT NULL DEFAULT '' COMMENT '玩家成长账户标识',
 lifetime_trophies BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '累计奖杯数',
 growth_version BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '成长账户版本',
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '自增主键',
 PRIMARY KEY(id),
 UNIQUE KEY uniq_gomoku_growth_accounts(account_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='五子棋玩家成长账户';
CREATE TABLE gomoku_daily_trophies (
 account_key VARBINARY(256) NOT NULL DEFAULT '' COMMENT '玩家成长账户标识',
 business_date DATE NOT NULL DEFAULT '1970-01-01' COMMENT '北京时间业务日期，由服务显式写入',
 earned INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '当日已获得奖杯数',
 bucket_version BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '每日奖杯记录版本',
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '自增主键',
 PRIMARY KEY(id),
 UNIQUE KEY uniq_gomoku_daily_trophies(account_key,business_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='五子棋每日奖杯';
CREATE TABLE gomoku_settlement_jobs (
 match_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '对局标识',
 account_key VARBINARY(256) NOT NULL DEFAULT '' COMMENT '玩家成长账户标识',
 seat INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '玩家座位编号',
 status VARCHAR(16) NOT NULL DEFAULT 'pending' COMMENT '结算任务状态',
 retry_at_ms BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '允许重试时间毫秒，0表示可立即执行',
 displayed_ms BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '展示确认时间毫秒，0表示未确认',
 INDEX idx_gomoku_settlement_due(status,retry_at_ms),
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '自增主键',
 PRIMARY KEY(id),
 UNIQUE KEY uniq_gomoku_settlement_jobs(match_id,account_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='五子棋结算任务';
CREATE TABLE gomoku_settlements (
 match_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '对局标识',
 account_key VARBINARY(256) NOT NULL DEFAULT '' COMMENT '玩家成长账户标识',
 document BLOB NOT NULL COMMENT '玩家结算回执文档',
 created_ms BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '创建时间毫秒，由服务显式写入',
 INDEX idx_gomoku_account_settlements(account_key,created_ms),
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '自增主键',
 PRIMARY KEY(id),
 UNIQUE KEY uniq_gomoku_settlements(match_id,account_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='五子棋玩家结算回执';
INSERT INTO gomoku_growth_rules(version,document) VALUES(1,'{"version":1,"initial":0,"win":3,"loss":1,"escape":0,"draw":2,"escapeOpponent":3,"dailyLimit":120,"timezone":"Asia/Shanghai","trophiesPerStar":20,"starsPerLevel":3,"levelsPerDan":10,"maxDisplayTrophies":5400}');
