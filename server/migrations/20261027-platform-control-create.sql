-- Initial control schema for a database selected by the operator.
-- Preconditions: inspect all seven target tables; existing incompatible tables must stop the operation.
-- Re-running only creates missing tables and never overwrites data or alters existing tables.
-- Always run the matching game-platform-server verify-schema after execution.
CREATE TABLE IF NOT EXISTS gp_applications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '表内自增主键，不对外暴露',
  environment VARBINARY(16) NOT NULL DEFAULT '' COMMENT '应用所属环境，当前部署固定值',
  app_id VARBINARY(64) NOT NULL DEFAULT '' COMMENT '外部应用编号，八位十进制字符串',
  document VARBINARY(64000) NOT NULL DEFAULT '' COMMENT '完整应用JSON字节，非空且不超过64000字节',
  PRIMARY KEY(id),
  UNIQUE KEY uniq_application(environment,app_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='游戏控制层外部应用登记';

CREATE TABLE IF NOT EXISTS gp_games (
  mg_id BIGINT NOT NULL COMMENT '稳定游戏平台游戏编号，必须大于零',
  game_key VARBINARY(64) NOT NULL DEFAULT '' COMMENT '内部游戏登记键，全平台唯一',
  document VARBINARY(64000) NOT NULL DEFAULT '' COMMENT '完整游戏JSON字节，非空且不超过64000字节',
  PRIMARY KEY(mg_id),
  UNIQUE KEY uniq_game_key(game_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='游戏控制层可接入游戏目录';

CREATE TABLE IF NOT EXISTS gp_rooms (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '表内自增主键，不是外部房间编号',
  environment VARBINARY(16) NOT NULL DEFAULT '' COMMENT '实例所属环境',
  app_id VARBINARY(64) NOT NULL DEFAULT '' COMMENT '外部应用编号',
  mg_id VARBINARY(20) NOT NULL DEFAULT '' COMMENT '游戏编号的十进制字符串',
  room_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '外部应用分配的玩法实例标识',
  internal_id VARBINARY(64) NOT NULL DEFAULT '' COMMENT '控制层预留的唯一内部标识，服务必须显式写入非空值',
  module VARBINARY(64) NOT NULL DEFAULT '' COMMENT '已绑定游戏模块，空串表示尚未绑定业务房间',
  generation BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '实例授权代次，关闭时递增以拒绝旧授权',
  state VARBINARY(16) NOT NULL DEFAULT '' COMMENT '实例生命周期状态，服务写入open或closed',
  closed_response VARBINARY(64000) NOT NULL DEFAULT '' COMMENT '关闭结果JSON字节，未关闭为空，最大64000字节',
  updated_ms BIGINT NOT NULL DEFAULT 0 COMMENT '控制层实例最近更新时间，Unix毫秒',
  PRIMARY KEY(id),
  UNIQUE KEY uniq_room_scope(environment,app_id,mg_id,room_id),
  UNIQUE KEY uniq_internal(internal_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='游戏控制层外部玩法实例及关闭事实';

CREATE TABLE IF NOT EXISTS gp_sessions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '表内自增主键，不作为客户端会话标识',
  session_id VARBINARY(64) NOT NULL DEFAULT '' COMMENT '平台分配给SDK的不可预测会话标识',
  environment VARBINARY(16) NOT NULL DEFAULT '' COMMENT '会话所属环境',
  app_id VARBINARY(64) NOT NULL DEFAULT '' COMMENT '会话所属外部应用编号',
  actor_key VARBINARY(64) NOT NULL DEFAULT '' COMMENT '按环境应用用户计算的内部参与者标识',
  external_uid VARBINARY(200) NOT NULL DEFAULT '' COMMENT '外部原始用户标识，用于返回及历史结果反查',
  ticket_hash VARBINARY(64) NOT NULL DEFAULT '' COMMENT '当前票据的小写十六进制SHA256摘要',
  state VARBINARY(16) NOT NULL DEFAULT '' COMMENT '会话状态，服务写入active或needs_auth或revoked',
  release_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '会话配对的平台发布标识',
  version BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '会话并发控制版本，服务从一开始递增',
  expires_ms BIGINT NOT NULL DEFAULT 0 COMMENT '会话当前票据过期时间，Unix毫秒',
  document VARBINARY(49152) NOT NULL DEFAULT '' COMMENT '完整会话JSON字节，非空且最大49152字节',
  encrypted_token VARBINARY(12288) NOT NULL DEFAULT '' COMMENT 'SS token加密字节，非空且最大12288字节',
  PRIMARY KEY(id),
  UNIQUE KEY uniq_session_id(session_id),
  KEY idx_actor(environment,app_id,actor_key),
  UNIQUE KEY uniq_ticket(ticket_hash),
  KEY idx_app_sessions(environment,app_id,state)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='游戏控制层用户会话及凭证续期';

CREATE TABLE IF NOT EXISTS gp_nonces (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '表内自增主键',
  environment VARBINARY(16) NOT NULL DEFAULT '' COMMENT '签名所属环境',
  app_id VARBINARY(64) NOT NULL DEFAULT '' COMMENT '签名所属外部应用编号',
  direction VARBINARY(32) NOT NULL DEFAULT '' COMMENT '签名通信方向，区分两个方向的nonce',
  nonce VARBINARY(128) NOT NULL DEFAULT '' COMMENT '已占用的随机签名nonce',
  expires_ms BIGINT NOT NULL DEFAULT 0 COMMENT '防重放记录过期时间，Unix毫秒',
  PRIMARY KEY(id),
  UNIQUE KEY uniq_nonce(environment,app_id,direction,nonce),
  KEY idx_nonce_expiry(expires_ms)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='游戏控制层签名防重放记录';

CREATE TABLE IF NOT EXISTS gp_server_request_receipts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '表内自增主键',
  environment VARBINARY(16) NOT NULL DEFAULT '' COMMENT '后台请求所属环境',
  app_id VARBINARY(64) NOT NULL DEFAULT '' COMMENT '后台请求所属外部应用编号',
  path VARBINARY(128) NOT NULL DEFAULT '' COMMENT '参与幂等身份的精确后台接口路径',
  request_id VARBINARY(128) NOT NULL DEFAULT '' COMMENT '外部服务端持久化的逻辑请求标识',
  body_hash VARBINARY(64) NOT NULL DEFAULT '' COMMENT '原始请求正文的小写十六进制SHA256摘要',
  response VARBINARY(64000) NOT NULL DEFAULT '' COMMENT '稳定结果JSON字节，事务处理中为空，最大64000字节',
  created_ms BIGINT NOT NULL DEFAULT 0 COMMENT '回执创建时间，Unix毫秒',
  PRIMARY KEY(id),
  UNIQUE KEY uniq_server_request(environment,app_id,path,request_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='游戏控制层后台请求事务幂等回执';

CREATE TABLE IF NOT EXISTS gp_application_games (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '表内自增主键，不参与授权身份',
  app_id VARBINARY(64) NOT NULL DEFAULT '' COMMENT '应用编号；环境由数据库隔离',
  mg_id BIGINT NOT NULL DEFAULT 0 COMMENT '稳定游戏编号，服务须显式写入正数',
  platform VARBINARY(16) NOT NULL DEFAULT '' COMMENT 'android或ios',
  enabled BOOLEAN NOT NULL DEFAULT 0 COMMENT '应用在该平台的游戏授权状态',
  min_sdk_version VARBINARY(16) NOT NULL DEFAULT '' COMMENT '最低SDK版本，三段0..999整数',
  resource_url VARBINARY(2048) NOT NULL DEFAULT '' COMMENT '当前授权ZIP的HTTPS地址',
  resource_size BIGINT NOT NULL DEFAULT 0 COMMENT '当前ZIP字节数',
  resource_sha256 VARBINARY(64) NOT NULL DEFAULT '' COMMENT '当前ZIP小写SHA256',
  revision BIGINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '配置并发控制版本',
  created_ms BIGINT NOT NULL DEFAULT 0 COMMENT '创建时间Unix毫秒',
  updated_ms BIGINT NOT NULL DEFAULT 0 COMMENT '更新时间Unix毫秒',
  updated_by VARBINARY(128) NOT NULL DEFAULT '' COMMENT '最近配置操作者',
  PRIMARY KEY(id),
  UNIQUE KEY uniq_application_game_platform(app_id,mg_id,platform),
  KEY idx_game_platform(mg_id,platform)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='应用游戏平台授权及当前资源，唯一业务授权来源';
