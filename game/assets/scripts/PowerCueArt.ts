import { Color, Graphics, Node } from 'cc';

/** Retained Cocos graphics: the static gradient is built once, only cue/glow move. */
export class PowerCueArt {
    private node = new Node('PowerCue');
    private plate: Graphics;
    private glow: Graphics;
    private shaft: Graphics;
    private height = 0;
    private lastPower = -1;
    private lastCancelled = false;
    constructor(parent: Node) {
        parent.addChild(this.node);
        const layer = (name: string): Graphics => {
            const node = new Node(name); this.node.addChild(node); return node.addComponent(Graphics);
        };
        this.plate = layer('HeatScale'); this.glow = layer('SoftHeat'); this.shaft = layer('SlidingCue');
    }
    draw(x: number, y: number, height: number, power: number, visible: boolean, cancelled: boolean): void {
        this.node.active = visible;
        if (!visible) {
            // Cocos native UIRenderer.onDisable clears render draw infos.
            // Invalidate all cached geometry so the next turn recreates them.
            this.height = 0; this.lastPower = -1; return;
        }
        this.node.setPosition(x, y);
        if (height !== this.height) { this.height = height; this.background(); this.lastPower = -1; }
        power = Math.max(0, Math.min(1, power));
        if (Math.abs(power - this.lastPower) < .0005 && cancelled === this.lastCancelled) return;
        this.lastPower = power; this.lastCancelled = cancelled;
        const top = height / 2 - 5, bottom = -top, tip = top - power * (height - 18);
        const glow = this.glow; glow.clear();
        // A soft active region, with a Gaussian falloff around the dragged cue tip.
        // This is local geometry rather than a full-screen blur/render texture.
        if (power > 0 && !cancelled) for (let row = 0; row < 48; row++) {
            const t = (row + .5) / 48, yy = top - t * (height - 10);
            const distance = (yy - tip) / 19;
            const strength = (.22 + .30 * Math.exp(-distance * distance / 2)) * power;
            const c = this.heatColor(t);
            for (let column = 0; column < 5; column++) {
                const xx = (column - 2) * 3;
                const alpha = strength * Math.exp(-xx * xx / 32) * 180;
                glow.fillColor = new Color(Math.min(255, c[0] + 35), Math.min(255, c[1] + 28), c[2], alpha);
                glow.rect(xx - 1.5, yy - (height - 10) / 96, 3, (height - 10) / 48 + .1); glow.fill();
            }
        }
        const shaft = this.shaft; shaft.clear();
        const segment = (a: number, b: number, width: number, color: string): void => {
            const from = Math.min(top, tip - a), to = Math.max(bottom, tip - b);
            if (from <= to) return;
            shaft.strokeColor = new Color().fromHEX(color); shaft.lineWidth = width;
            shaft.moveTo(0, from); shaft.lineTo(0, to); shaft.stroke();
        };
        segment(0, height, 4.8, cancelled ? '#77736B' : '#765735');
        segment(0, height, 3.5, cancelled ? '#A6A093' : '#DEC38B');
        segment(5, 136, 1.1, '#FFF0BD');
        segment(136, height, 4.1, '#593323');
        segment(0, 2, 3.5, '#5BA9C7'); segment(2, 7, 3.5, '#ECEAE0');
    }
    /** The parent gameplay scene may be hidden without passing through draw(false). */
    invalidate(): void { this.height = 0; this.lastPower = -1; }
    private heatColor(t: number): number[] {
        const a = t < .47 ? [241, 222, 24] : [221, 131, 17];
        const b = t < .47 ? [221, 131, 17] : [148, 13, 10];
        const k = t < .47 ? t / .47 : (t - .47) / .53;
        return a.map((v, i) => v + (b[i] - v) * k);
    }
    private background(): void {
        const g = this.plate, height = this.height, top = height / 2 - 5;
        g.clear();
        const box = (w: number, h: number, radius: number, color: string): void => {
            g.fillColor = new Color().fromHEX(color); g.roundRect(-w / 2, -h / 2, w, h, radius); g.fill();
        };
        box(26, height + 1, 4, '#19191D'); box(24, height, 3, '#42434B');
        box(19, height - 7, 2, '#17181B');
        for (let row = 0; row < 96; row++) {
            const t = (row + .5) / 96, c = this.heatColor(t), step = (height - 10) / 96;
            g.fillColor = new Color(c[0] * .82, c[1] * .82, c[2] * .82, 255);
            g.rect(-7.5, top - (row + 1) * step, 15, step + .1); g.fill();
        }
        // Cylindrical inset and soft center highlight, confined to the heat well.
        for (let i = 0; i < 10; i++) {
            const x = -7.5 + i * 1.5, edge = Math.abs((i + .5) / 5 - 1);
            g.fillColor = new Color(0, 0, 0, 90 * edge * edge);
            g.rect(x, -top, 1.5, height - 10); g.fill();
        }
        g.strokeColor = new Color(21, 18, 11, 125); g.lineWidth = .65;
        for (let i = 0; i < 5; i++) { const y = top - 12 - i * (height - 22) / 4; g.moveTo(-7.5, y); g.lineTo(7.5, y); }
        g.stroke();
    }
    destroy(): void { this.node.destroy(); }
}
