const reasons = ['', '未碰到目标球', '先碰错球', '白球落袋', '碰球后未进球或碰库', '开球不合法', '出杆超时'];
export function foulReason(code: number): string { return reasons[code] || '犯规'; }
export function operationMessage(code: string): string {
    const messages: Record<string, string> = {
        stale_state: '回合已更新，请按当前局面操作', not_ready: '暂时无法出杆，请等待当前回合',
        invalid_request: '操作无效，请检查后重试', invalid_phase: '当前阶段不能执行此操作',
        not_found: '对局不存在，请返回宿主重新加入', room_full: '房间已满，请加入其他对局', conflict: '操作已变化，请重新同步局面',
        invalid_command: '操作无效，请重试', invalid_input: '操作参数无效，请重试',
        invalid_shot: '出杆未被接受，请重新瞄准', invalid_placement: '此处不能放白球，请避开其他球、库边和袋口',
        forbidden: '当前不是你的操作回合', unauthenticated: '登录已失效，请等待重新连接',
        credential_expired: '登录已失效，请等待重新连接', compute_busy: '对局计算繁忙，请稍候',
        temporarily_unavailable: '服务暂时不可用，正在尝试恢复', sync_unavailable: '局面同步失败，正在尝试恢复',
        session_destroyed: '当前对局已关闭', left_room: '已离开对局',
        unsupported_game_version: '游戏版本与房间不兼容，请更新后再进入',
    };
    return messages[code] || '操作未被接受，请稍后重试';
}
