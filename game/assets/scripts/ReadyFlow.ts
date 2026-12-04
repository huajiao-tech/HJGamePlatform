/** Presentation state derived from the server room. Commands never advance the view optimistically. */
export type ReadyPhase = 'waiting' | 'aim' | 'playing' | 'placement' | 'finished';
export type ReadyPrimary = 'join' | 'ready' | 'cancelReady' | 'start' | 'localStart' | 'queueReady' | 'cancelQueuedReady' | 'retryReturn' | null;

export interface ReadyFlowInput {
    online: boolean;
    roomPhase?: ReadyPhase;
    seat: number;
    seats: [string, string];
    ready: [boolean, boolean];
    connected: boolean;
    busy: boolean;
    coreReady: boolean;
    loading: boolean;
    resultTransition?: { pendingReady: boolean; failed: boolean; submitting: boolean };
}

export interface ReadyFlowState {
    showReady: boolean;
    primary: ReadyPrimary;
    primaryLabel: string;
    primaryEnabled: boolean;
    secondary: 'leave' | null;
    secondaryLabel: string;
    secondaryEnabled: boolean;
    status: string;
}

export function readyFlow(input: ReadyFlowInput): ReadyFlowState {
    const transition = input.resultTransition;
    if (input.online && transition && (input.roomPhase === 'finished' || input.roomPhase === 'waiting')) {
        // An explicit join resets a finished empty room on the server; watch/close must not do so.
        if (input.roomPhase === 'finished' && input.seat < 0 && input.seats.every(user => !user)) {
            return { showReady: true, primary: 'join', primaryLabel: '加入新一局',
                primaryEnabled: input.coreReady && input.connected && !input.busy,
                secondary: null, secondaryLabel: '', secondaryEnabled: false,
                status: input.connected ? '座位已空 · 加入新一局' : '连接中，等待恢复' };
        }
        const seated = input.seat >= 0;
        const primary: ReadyPrimary = !seated ? null : transition.failed ? 'retryReturn' : transition.pendingReady ? 'cancelQueuedReady' : 'queueReady';
        return { showReady: true, primary,
            primaryLabel: transition.failed ? '重试' : transition.pendingReady ? '取消准备' : '准备上场',
            primaryEnabled: seated && input.coreReady && (transition.pendingReady || input.connected && !input.busy && !transition.submitting),
            secondary: seated ? 'leave' : null, secondaryLabel: seated ? '离开座位' : '',
            secondaryEnabled: seated && input.connected && !input.busy,
            status: !input.connected ? '连接中，等待恢复' : transition.failed ? '操作未成功，请重试' : input.roomPhase === 'waiting' ? '正在确认准备状态…' :
                transition.pendingReady ? '等待队长重开，随后自动准备' : '等待队长重开' };
    }
    // An ACK does not carry the next authoritative phase. Keep the ready view
    // until the room actually supplies a playable snapshot.
    if (input.roomPhase && input.roomPhase !== 'waiting') {
        return { showReady: false, primary: null, primaryLabel: '', primaryEnabled: false,
            secondary: null, secondaryLabel: '', secondaryEnabled: false, status: '' };
    }

    const available = input.coreReady && (!input.online || input.connected && !input.busy);
    const loadingStatus = input.loading ? '正在加载游戏…' : '游戏加载失败，请重试';
    if (!input.online) {
        return { showReady: true, primary: 'localStart', primaryLabel: '开始对局', primaryEnabled: available,
            secondary: null, secondaryLabel: '', secondaryEnabled: false,
            status: input.coreReady ? '一切就绪 · 开始对局' : loadingStatus };
    }

    if (!input.roomPhase) {
        return { showReady: true, primary: null, primaryLabel: '', primaryEnabled: false,
            secondary: null, secondaryLabel: '', secondaryEnabled: false,
            status: !input.coreReady ? loadingStatus : input.connected ? '正在同步房间状态…' : '正在连接房间…' };
    }

    const seat: 0 | 1 | -1 = (input.seat === 0 || input.seat === 1) && !!input.seats[input.seat]
        ? input.seat as 0 | 1 : -1;
    const secondary = seat >= 0 ? 'leave' : null;
    let primary: ReadyPrimary = null;
    let primaryLabel = '';
    let status = '';
    if (seat === -1) {
        if (input.seats.some(user => !user)) {
            primary = 'join'; primaryLabel = '加入对局'; status = '入座，与对手一较高下';
        } else {
            status = '座位已满 · 观战中';
        }
    } else if (!input.ready[seat]) {
        primary = 'ready'; primaryLabel = '准备上场'; status = '准备好了吗？迎接这场对决';
    } else if (seat === 0 && input.seats.every(Boolean) && input.ready.every(Boolean)) {
        primary = 'start'; primaryLabel = '开始对局'; status = '双方就位 · 开始对局';
    } else {
        primary = 'cancelReady'; primaryLabel = '取消准备';
        status = input.ready.every(Boolean) ? '双方就位 · 等待队长开局' : '已就位 · 等待对手';
    }

    if (!input.coreReady) status = loadingStatus;
    else if (!input.connected) status = '连接中，等待恢复';
    return { showReady: true, primary, primaryLabel, primaryEnabled: !!primary && available,
        secondary, secondaryLabel: secondary ? '离开座位' : '', secondaryEnabled: !!secondary && available,
        status };
}
