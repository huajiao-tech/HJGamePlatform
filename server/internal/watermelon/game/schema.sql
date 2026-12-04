CREATE TABLE watermelon_rooms (
 room_id VARBINARY(80) NOT NULL COMMENT '平台作用域内的游戏房间标识',
 code VARBINARY(6) NOT NULL DEFAULT '' COMMENT '房间六位邀请码',
 revision BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '权威状态乐观锁版本',
 document LONGBLOB NOT NULL COMMENT '完整权威房间状态JSON',
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '表内自增行号，不参与业务身份',
 is_playing TINYINT GENERATED ALWAYS AS (COALESCE(JSON_UNQUOTE(JSON_EXTRACT(CONVERT(document USING utf8mb4),'$.phase'))='playing',0)) VIRTUAL COMMENT '由权威JSON派生的调度候选标记',
 PRIMARY KEY (id),
 KEY idx_room_playing (is_playing,room_id),
 UNIQUE KEY uniq_room_id (room_id),
 UNIQUE KEY uniq_room_code (code)
) ENGINE=InnoDB COMMENT='大西瓜权威房间';
CREATE TABLE watermelon_players (
 user_id VARBINARY(80) NOT NULL COMMENT '平台作用域内的玩家标识',
 room_id VARBINARY(80) NOT NULL DEFAULT '' COMMENT '玩家所属的游戏房间标识',
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '表内自增行号，不参与业务身份',
 PRIMARY KEY (id),
 UNIQUE KEY uniq_user_id (user_id),
 KEY idx_player_room (room_id)
) ENGINE=InnoDB COMMENT='大西瓜玩家入座映射';
CREATE TABLE watermelon_operations (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '表内自增行号，业务仍以玩家和操作标识去重',
 user_id VARBINARY(80) NOT NULL DEFAULT '' COMMENT '平台作用域内的玩家标识',
 operation_id VARBINARY(80) NOT NULL DEFAULT '' COMMENT '玩家请求的幂等操作标识',
 request_hash BINARY(32) NOT NULL DEFAULT '' COMMENT '原始请求的SHA256摘要',
 receipt BLOB NOT NULL COMMENT '已提交操作的权威回执JSON',
 PRIMARY KEY (id),
 UNIQUE KEY uniq_player_operation (user_id, operation_id)
) ENGINE=InnoDB COMMENT='大西瓜幂等操作回执';
CREATE TABLE watermelon_results (
 match_id VARBINARY(80) NOT NULL COMMENT '平台作用域内的对局标识',
 room_id VARBINARY(80) NOT NULL DEFAULT '' COMMENT '对局所属的游戏房间标识',
 document LONGBLOB NOT NULL COMMENT '完整权威结算结果JSON',
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '表内自增行号，不参与业务身份',
 PRIMARY KEY (id),
 UNIQUE KEY uniq_match_id (match_id),
 KEY idx_result_room (room_id)
) ENGINE=InnoDB COMMENT='大西瓜对局结算';
CREATE TABLE watermelon_presentation_frames (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '表内自增行号，不参与帧身份',
 room_id VARBINARY(80) NOT NULL COMMENT '平台作用域内的游戏房间标识',
 user_id VARBINARY(80) NOT NULL COMMENT '房间内的玩家标识',
 frame_sequence BIGINT UNSIGNED NOT NULL COMMENT '当前对局内的展示帧序号',
 document MEDIUMBLOB NOT NULL COMMENT '单帧权威展示JSON，不含私有恢复状态',
 PRIMARY KEY (id),
 UNIQUE KEY uniq_room_player_frame (room_id,user_id,frame_sequence)
) ENGINE=InnoDB COMMENT='大西瓜当前展示帧窗口';
