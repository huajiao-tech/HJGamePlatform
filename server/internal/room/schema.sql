CREATE TABLE billiards_rooms (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '表内自增主键',
  room_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '房间业务标识，按字节区分大小写',
  revision BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '房间状态版本，有效值从1开始',
  due_ms BIGINT NOT NULL DEFAULT 0 COMMENT '下一次处理时间，Unix毫秒，0表示无到期任务',
  document LONGBLOB NULL COMMENT '房间当前权威状态，服务必须写入有效非空内容',
  PRIMARY KEY (id),
  UNIQUE KEY uniq_room_id (room_id),
  KEY idx_room_due (due_ms, room_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='桌球房间当前权威状态';

CREATE TABLE billiards_operations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '表内自增主键',
  room_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '房间业务标识，按字节区分大小写',
  operation_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '动作业务标识，同房间内唯一',
  user_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '用户标识，系统来源使用空串',
  actor_type VARCHAR(16) NOT NULL DEFAULT 'user' COMMENT '动作来源，user或system',
  kind VARCHAR(32) NOT NULL DEFAULT '' COMMENT '动作种类，服务必须写入实际值',
  match_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '动作所属局标识，空串不作为可归档局',
  revision_before BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '动作前房间版本，首次创建无前态为0',
  revision_after BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '动作后房间版本，服务必须写入有效值',
  receipt_version TINYINT UNSIGNED NOT NULL DEFAULT 2 COMMENT '收据格式版本，当前轻量收据为2',
  request_hash BINARY(32) NOT NULL DEFAULT X'0000000000000000000000000000000000000000000000000000000000000000' COMMENT '规范化请求SHA256摘要，服务必须显式写入',
  request_body BLOB NULL COMMENT '规范化请求内容，服务必须写入有效非空内容',
  response_body LONGBLOB NULL COMMENT '轻量动作收据，服务必须写入有效非空内容',
  created_ms BIGINT NOT NULL DEFAULT 0 COMMENT '动作记录时间，Unix毫秒',
  PRIMARY KEY (id),
  UNIQUE KEY uniq_room_operation (room_id, operation_id),
  KEY idx_operation_match (match_id, created_ms, operation_id),
  KEY idx_operation_archive_match (match_id, room_id, created_ms, operation_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='桌球成功动作及轻量收据热表';

CREATE TABLE billiards_operations_archive (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '归档表独立自增主键，不复制热表主键',
  room_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '房间业务标识，按字节区分大小写',
  operation_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '动作业务标识，同房间内唯一',
  user_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '用户标识，系统来源使用空串',
  actor_type VARCHAR(16) NOT NULL DEFAULT 'user' COMMENT '动作来源，user或system',
  kind VARCHAR(32) NOT NULL DEFAULT '' COMMENT '动作种类，保留热表实际值',
  match_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '动作所属局标识，仅归档有效的非当前局',
  revision_before BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '动作前房间版本，首次创建无前态为0',
  revision_after BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '动作后房间版本，保留热表实际值',
  receipt_version TINYINT UNSIGNED NOT NULL DEFAULT 2 COMMENT '收据格式版本，当前轻量收据为2',
  request_hash BINARY(32) NOT NULL DEFAULT X'0000000000000000000000000000000000000000000000000000000000000000' COMMENT '规范化请求SHA256摘要，逐字节保留热表值',
  request_body BLOB NULL COMMENT '规范化请求内容，逐字节保留热表有效非空值',
  response_body LONGBLOB NULL COMMENT '轻量动作收据，逐字节保留热表有效非空值',
  created_ms BIGINT NOT NULL DEFAULT 0 COMMENT '动作原记录时间，Unix毫秒',
  PRIMARY KEY (id),
  UNIQUE KEY uniq_room_operation (room_id, operation_id),
  KEY idx_archive_match (match_id, created_ms, operation_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='桌球非当前局动作与收据归档';

CREATE TABLE billiards_results (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '表内自增主键',
  match_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '比赛局业务标识，全表唯一',
  room_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '比赛所属房间标识，同房间允许多局结果',
  document BLOB NULL COMMENT '不可变比赛结果，服务必须写入有效非空内容',
  created_ms BIGINT NOT NULL DEFAULT 0 COMMENT '结果记录时间，Unix毫秒',
  PRIMARY KEY (id),
  UNIQUE KEY uniq_match_id (match_id),
  KEY idx_result_room (room_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='桌球不可变比赛结果';
