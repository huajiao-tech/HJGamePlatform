-- 为现有控制库增加可信房间初始化上下文；旧游戏为空，不改写房间/会话/关闭事实。
-- 仅对已评审目标库显式执行，不由服务启动执行。先扩列再升级全部Go进程，最后启用新游戏。
-- 重复执行不覆盖已保存的上下文；回退旧Go前须排空新游戏并恢复旧结构检查基线。
SET @gp_room_context_exists = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='gp_rooms' AND COLUMN_NAME='room_context');
-- closed_response已接近MySQL行预算；BLOB不占用完整内联4096字节，由Go严格限制内容大小。
SET @gp_room_context_ddl = IF(@gp_room_context_exists=0, 'ALTER TABLE gp_rooms ADD COLUMN room_context BLOB NULL COMMENT ''签名后台提供的不可变初始化JSON，最大4096字节，无上下文为NULL或空''', 'SELECT 1');
PREPARE gp_room_context_statement FROM @gp_room_context_ddl;
EXECUTE gp_room_context_statement;
DEALLOCATE PREPARE gp_room_context_statement;
