import { AuthorityRoom } from './AuthorityState';

/** Short, authoritative gameplay notices for the native online view only. */
export class OnlineProgressPrompt {
    private match = '';
    private state = '';
    private connection = '';
    private viewerSeat = -2;
    private announcedGroup = 0;
    private text = '';
    private until = 0;
    private notice?: { text: string; until: number; kind: 'error' | 'connection' };
    private streakCount = 0;
    private streakUntil = 0;

    reset(): void {
        this.match = this.state = this.connection = this.text = '';
        this.viewerSeat = -2;
        this.announcedGroup = this.until = 0;
        this.notice = undefined;
        this.clearStreak();
    }

    notify(text: string, now: number, kind: 'error' | 'connection' = 'error'): void {
        this.clearStreak();
        if (kind === 'connection' && this.notice?.kind === 'error' && now < this.notice.until) return;
        this.notice = { text: text.split(/[，。；\n]/, 1)[0].replace(/\s+/g, ' ').trim(), until: now + 2000, kind };
    }

    notifyStreak(count: number, now: number): void {
        if (!Number.isSafeInteger(count) || count < 2) return;
        if (this.notice && now < this.notice.until) { this.clearStreak(); return; }
        this.streakCount = count;
        this.streakUntil = now + 2000;
    }

    clearStreak(): void { this.streakCount = this.streakUntil = 0; }

    private show(text: string, now: number): void {
        this.text = text.replace(/\s+/g, ' ').trim();
        this.until = now + 2000;
    }

    /** Run before applying authority: old context notices must be cleared before new errors are raised. */
    syncContext(room: AuthorityRoom | undefined, seat: number, connection: string, now: number): void {
        const match = room ? `${room.id}:${room.matchId}` : this.match;
        const contextChanged = !!room && (match !== this.match || seat !== this.viewerSeat);
        if (contextChanged) {
            this.match = match;
            this.viewerSeat = seat;
            this.state = '';
            this.announcedGroup = 0;
            this.text = ''; this.until = 0;
            this.notice = undefined;
            this.clearStreak();
        }
        if (connection !== this.connection) {
            this.connection = connection;
            this.state = ''; this.text = ''; this.until = 0;
            if (connection !== 'connected') this.clearStreak();
            // A state callback may already have reported a restoration error
            // while the transport was synchronizing. Connected clears only login notices.
            if (connection !== 'connected' || this.notice?.kind === 'connection') this.notice = undefined;
        } else if (!contextChanged) return;
        if (connection !== 'connected') {
            const labels: Record<string, string> = {
                connecting: '正在连接', authenticating: '正在验证身份', synchronizing: '正在同步对局',
                reconnecting: '连接中断，正在恢复', 'credential-required': '正在更新登录状态',
                left: '已离开对局', error: '连接异常，请重新进入',
            };
            this.show(labels[connection] || '等待连接', now);
        }
    }

    observe(room: AuthorityRoom | undefined, seat: number, connection: string, now: number): string {
        this.syncContext(room, seat, connection, now);
        if (connection !== 'connected') {
            this.clearStreak();
            return now < this.until ? this.text : '';
        }
        const notice = this.notice && now < this.notice.until ? this.notice.text : '';
        if (!room) return notice || (now < this.until ? this.text : '');
        // A playing snapshot can already contain the future turn and groups.
        // Wait for the settled aim/placement phase before announcing either.
        if (room.phase === 'playing') {
            this.clearStreak();
            this.text = ''; this.until = 0;
            return notice;
        }
        if (room.phase === 'waiting' || room.phase === 'finished') {
            this.clearStreak();
            this.text = ''; this.until = 0; this.notice = undefined;
            return '';
        }
        const rules = room.snapshot?.rules;
        if (!rules) return '';
        if (room.phase === 'placement' || seat < 0 || rules.turn !== seat) this.clearStreak();
        // Error/login notices have their own lifetime; turn/group/placement text cannot erase them.
        if (notice) {
            this.clearStreak(); return notice;
        }
        const key = `${room.phase}:${rules.turn}:${rules.group0}:${rules.group1}:${seat}`;
        if (key !== this.state) {
            this.state = key;
            if (room.phase === 'placement') this.show(seat < 0 ? `玩家 ${rules.turn + 1} 摆球`
                : rules.turn === seat ? '请摆白球，松手确认' : '等待对方摆球', now);
            else if (seat < 0) this.show(`玩家 ${rules.turn + 1} 击打`, now);
            else if (rules.turn !== seat) this.show('等待对方击打', now);
            else {
                const group = seat === 0 ? rules.group0 : rules.group1;
                if (group && group !== this.announcedGroup) {
                    this.announcedGroup = group;
                    this.show(group === 1 ? '你击打单色球！' : '你击打双色球！', now);
                } else this.show('轮到你了', now);
            }
        }
        if (this.streakCount >= 2 && now < this.streakUntil) return `${this.streakCount}连杆`;
        return now < this.until ? this.text : '';
    }
}

export function resultText(room: AuthorityRoom, userId: string): string {
    const result = room.result;
    if (!result) return '本局结束';
    const seat = room.seats.indexOf(result.winner);
    const name = result.winner === userId ? '你' : (seat >= 0 && room.profiles?.[seat]?.nickname) || `玩家 ${result.winner}`;
    const reason: Record<string, string> = { resign: '对方认输', leave: '对方已退出', disconnect: '对方断线超时', 'illegal-eight': '黑八违规', 'legal-eight': '合法打进黑八' };
    return `${name}获胜\n${reason[result.reason] || '本局已结束'}`;
}

export function onlineHelp(room: AuthorityRoom | undefined, seat: number, connection: string, busy: boolean, touch: boolean, dragPower = false): string {
    if (connection !== 'connected') return '连接恢复后继续对局';
    if (busy) return '请稍候';
    if (!room) return '正在同步对局';
    if (room.phase === 'waiting') {
        if (seat < 0) return room.seats.some(user => !user) ? '先加入座位，再准备' : '正在观看本房间对局';
        if (!room.ready[seat]) return '双方准备后由队长开局';
        if (room.ready.every(Boolean)) return seat === 0 ? '双方已准备，点击开局' : '等待队长开局';
        return '等待另一位玩家准备';
    }
    if (room.phase === 'finished') return room.seats.every(user => !user) ? '加入座位，开启新的对局' : '新一局需要双方重新准备';
    if (seat < 0) return '正在观看本房间对局';
    if (room.phase === 'playing') return '等待球停稳后继续';
    if (room.snapshot?.rules.turn !== seat) return room.phase === 'placement' ? '等待对方放置白球' : '等待对方出杆';
    if (room.phase === 'placement') return touch ? '拖动白球 · 松手确认位置' : '移动白球 · 左键单击确认';
    if (room.phase === 'aim' && room.snapshot?.rules.breaking && room.snapshot.rules.foul === 0) return '开球前可拖动白球 · 松手确认 · 限横线近端区域';
    return touch ? dragPower ? '拖动瞄准 · 下拉球杆出杆' : '拖动瞄准 · 停住长按蓄力' : '移动瞄准 · 长按左键蓄力';
}
