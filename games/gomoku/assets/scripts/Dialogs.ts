import type { Room } from './State';

// Same empty panel/icons for help, rank explanation and action prompts.
// Geometry is normalized from the supplied 20261016 screenshots, not host chrome.
export const DIALOG = Object.freeze({ x: 0, y: 34, width: 596, height: 548 * 596 / 784,
    titleX: -74, titleY: 207, titleWidth: 260,
    iconX: -256, iconY: 208,
    bodyX: 8, bodyY: 55, bodyWidth: 540, bodyHeight: 210,
    buttonY: -100, buttonWidth: 180, buttonOffset: 132,
});
export type DialogSpec = { title: string; text: string; icon: 'question' | 'notice'; explanation?: boolean;
    confirm?: () => void; yes?: string; cancel?: boolean };
export const HELP_TEXT = '1. 黑方先手，15×15棋盘，无禁手。连续五颗及以上同色棋子连成一线即获胜；满盘未分胜负则和棋。\n2. 单击选点，再点预选棋子中心落子。预选或改选后1秒自动确认，但不会超过当前回合截止时间。\n3. 手动回合15秒。无预选超时会随机落子并进入托管；后续本人回合3秒随机落子。\n4. 托管落子累计3次后检查逃跑；五连、满盘和棋优先。点击游戏区域可取消托管，恢复手动。\n5. 主动退出按普通失败结算；普通断线保留进行中席位，服务端继续计时。\n6. 结果面板10秒自动关闭，关闭不代表准备。“再来一局”只准备本人，双方准备后由队长开始。同一双方连续开局会交换黑白，轮流先手；成员变化不触发换色。';
export const RANK_TEXT = '1. 初段至九段，每段10级、每级3星，每20奖杯升一星。\n2. 胜利基础+3、普通失败基础+1、托管逃跑基础+0奖杯。主动退出属于普通失败。\n3. 和棋双方基础各+2奖杯。\n4. 每日最多获得120奖杯，额度不足时部分到账；北京时间跨日刷新。\n5. 5400奖杯起固定显示九段一级三星，总奖杯继续累计。\n6. 实际到账以服务端结算为准；断线、重新查询或重试不会重复发奖。';
export const START_BLOCKED_TEXT = '有玩家未准备或参与人数不足！';
export const SEATS_FULL_TEXT = '座位已经满啦！';
export function startBlocked(room: Room | undefined): boolean {
    return !room || room.phase !== 'waiting' || room.seats.length !== 2 || room.seats.some(s => !s?.ready);
}
export function dialogTextLayout(textHeight: number, explanation: boolean): { contentHeight: number; textY: number; scrollable: boolean } {
    const height = Math.max(0, textHeight);
    return { contentHeight: Math.max(DIALOG.bodyHeight, height),
        textY: !explanation && height < DIALOG.bodyHeight ? -(DIALOG.bodyHeight-height)/2 : 0,
        scrollable: height > DIALOG.bodyHeight };
}
