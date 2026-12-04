-- Additive upgrade before deploying the incremental-frame writer. Existing room
-- documents remain readable and migrate in their next successful transaction.
-- Repeating CREATE is safe and the candidate CheckSchema verifies the exact shape.
-- Keep this table on rollback. Drain active watermelon matches before returning
-- to an old binary, which cannot read external frame windows.
CREATE TABLE IF NOT EXISTS watermelon_presentation_frames (
 id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '表内自增行号，不参与帧身份',
 room_id VARBINARY(80) NOT NULL COMMENT '平台作用域内的游戏房间标识',
 user_id VARBINARY(80) NOT NULL COMMENT '房间内的玩家标识',
 frame_sequence BIGINT UNSIGNED NOT NULL COMMENT '当前对局内的展示帧序号',
 document MEDIUMBLOB NOT NULL COMMENT '单帧权威展示JSON，不含私有恢复状态',
 PRIMARY KEY (id),
 UNIQUE KEY uniq_room_player_frame (room_id,user_id,frame_sequence)
) ENGINE=InnoDB COMMENT='大西瓜当前展示帧窗口';
