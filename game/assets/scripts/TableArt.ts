import { Color, Graphics } from 'cc';
import { TABLE3_REFERENCE, tableRailRatio } from './GameLayout';
import { BALL_COLORS } from './BallSurface';
function color(hex: string): Color { return new Color().fromHEX(hex); }
function polygon(g: Graphics, points: number[], fill: string | Color): void {
    g.fillColor=typeof fill==='string'?color(fill):fill;g.moveTo(points[0],points[1]);
    for(let i=2;i<points.length;i+=2)g.lineTo(points[i],points[i+1]);g.close();g.fill();
}
function pocketRim(g: Graphics,x:number,y:number,rx:number,ry:number):void {
    // Short arcs leave the drop plane dark while catching the lamp on the upper-left lip.
    for(const [start,end,stroke] of [
        [Math.PI*.22,Math.PI*.83,new Color(216,239,238,105)],
        [Math.PI*1.18,Math.PI*1.87,new Color(0,10,15,120)],
    ] as const) {
        g.strokeColor=stroke;g.lineWidth=Math.max(.7,Math.min(rx,ry)*.075);
        for(let i=0;i<=12;i++) {
            const a=start+(end-start)*i/12,px=x+Math.cos(a)*rx,py=y+Math.sin(a)*ry;
            if(i===0)g.moveTo(px,py);else g.lineTo(px,py);
        }
        g.stroke();
    }
}
/** The room backdrop remains visible around the static table image. */
export function drawTableBackground(g: Graphics,screenW:number,screenH:number,classic=false,backgroundY=0,backgroundX=0):void {
    g.clear();g.fillColor=color(classic ? '#1D1716' : '#0B1421');g.rect(backgroundX-screenW/2,backgroundY-screenH/2,screenW,screenH);g.fill();
    if(classic) {
        polygon(g,[backgroundX-screenW/2,backgroundY-screenH/2,backgroundX+screenW/2,backgroundY+screenH/2,backgroundX+screenW/2,backgroundY+screenH/2-90,backgroundX-screenW/2,backgroundY-screenH/2+90],'#261E1C');
        polygon(g,[backgroundX-screenW/2,backgroundY+screenH/2,backgroundX+screenW/2,backgroundY-screenH/2,backgroundX+screenW/2,backgroundY-screenH/2+100,backgroundX-screenW/2,backgroundY+screenH/2-100],'#171312');
    }
}
/** Measured table-3 artwork. Pocket centres, lips and jaws come directly from
 * the shared core, so no generated bitmap can stretch them independently. */
function drawReferenceTable(g:Graphics,w:number,h:number,geometry:Float64Array):void {
    const unit=w/TABLE3_REFERENCE.clothWidth,rail=w*tableRailRatio(3),scale=w/geometry[1];
    const cornerPlate=TABLE3_REFERENCE.cornerSupport*unit,sidePlate=TABLE3_REFERENCE.sideSupport*unit;
    // One continuous silver frame forms the four L plates and side supports.
    for(let i=0;i<12;i++) {
        const inset=i*unit*.22,t=i/11,v=Math.round(78+Math.sin(t*Math.PI)*133);
        g.fillColor=new Color(v,Math.min(255,v+10),Math.min(255,v+16));
        g.roundRect(-w/2-rail+inset,-h/2-rail+inset,w+2*rail-2*inset,h+2*rail-2*inset,28*unit-inset);g.fill();
    }
    g.fillColor=color('#9BAEB7');
    g.roundRect(-w/2-rail+3*unit,-h/2-rail+3*unit,w+2*rail-6*unit,h+2*rail-6*unit,25*unit);g.fill();
    // Navy rails leave exactly 64px corner plates and 52px side plates when
    // the cloth is 290px wide, as in the supplied reference.
    for(let band=0;band<24;band++) {
        const t=band/23,v=Math.round(20+Math.sin(t*Math.PI)*17);
        g.fillColor=new Color(v,v+19,v+33);
        const d=(12+band*22/24)*unit,b=22/24*unit+.05;
        for(const side of [-1,1]) {
            g.rect(-w/2+cornerPlate,side<0?-h/2-d-b:h/2+d,w-2*cornerPlate,b);g.fill();
            for(const part of [-1,1]) {
                const y0=part<0?-h/2+cornerPlate:sidePlate,y1=part<0?-sidePlate:h/2-cornerPlate;
                g.rect(side<0?-w/2-d-b:w/2+d,y0,b,y1-y0);g.fill();
            }
        }
    }
    type Face={a:number[];b:number[];n:number[]};
    const faces:Face[]=Array.from({length:geometry[4]},(_,i)=>{
        const j=8+i*4,a=[(geometry[j]-geometry[1]/2)*scale,(geometry[j+1]-geometry[2]/2)*scale],
            b=[(geometry[j+2]-geometry[1]/2)*scale,(geometry[j+3]-geometry[2]/2)*scale],l=Math.hypot(b[0]-a[0],b[1]-a[1]);
        return {a,b,n:[-(b[1]-a[1])/l,(b[0]-a[0])/l]};
    });
    const same=(a:number[],b:number[])=>Math.hypot(a[0]-b[0],a[1]-b[1])<1e-6;
    const offsets=faces.map((f,i)=>{
        const prev=faces[(i+faces.length-1)%faces.length],next=faces[(i+1)%faces.length],depth=TABLE3_REFERENCE.cushion*unit;
        const join=(other:Face,connected:boolean)=>{
            if(!connected)return [-f.n[0]*depth,-f.n[1]*depth];
            const d=1+f.n[0]*other.n[0]+f.n[1]*other.n[1];
            return [-(f.n[0]+other.n[0])*depth/d,-(f.n[1]+other.n[1])*depth/d];
        };
        return [join(prev,same(prev.b,f.a)),join(next,same(f.b,next.a))];
    });
    const at=(p:number[],d:number[],t:number)=>[p[0]+d[0]*t,p[1]+d[1]*t];
    const wellOffset=8+geometry[4]*4;
    const wells=Array.from({length:geometry[5]},(_,i)=>{
        const j=wellOffset+i*8;return {x:(geometry[j]-geometry[1]/2)*scale,y:(geometry[j+1]-geometry[2]/2)*scale,r:geometry[j+2]*scale};
    });
    // Each unsupported jaw end meets the actual circular lip, rather than
    // leaving a rectangular cut, a silver slit or a dark shelf beside it.
    const lip=(i:number,end:number,t:number)=>{
        const f=faces[i],p=end?f.b:f.a,adj=faces[(i+(end?1:faces.length-1))%faces.length];
        const q=at(p,offsets[i][end],t);
        if(same(p,end?adj.a:adj.b))return q;
        let nearest=wells[0],distance=Infinity;
        for(const well of wells){const d=Math.hypot(p[0]-well.x,p[1]-well.y);if(d<distance){nearest=well;distance=d;}}
        const dx=q[0]-nearest.x,dy=q[1]-nearest.y,factor=nearest.r*.98/Math.hypot(dx,dy);
        return [nearest.x+dx*factor,nearest.y+dy*factor];
    };
    // Cyan extends all the way to the wells. No dark shelf or gap is drawn.
    const outline:number[]=[];
    faces.forEach((_,i)=>outline.push(...lip(i,0,1),...lip(i,1,1)));
    polygon(g,outline,'#109BB9');
    for(let strip=0;strip<100;strip++) {
        const t=strip/99,l=Math.sin(t*Math.PI);
        g.fillColor=new Color(11+5*l,135+28*l,168+30*l);
        g.rect(-w/2,-h/2+strip*h/100,w,h/100+.1);g.fill();
    }
    for(let layer=0;layer<18;layer++) {
        const t=layer/17;g.fillColor=new Color(163,238,248,3);
        g.ellipse(-w*(.04+t*.08),h*(.04+t*.05),w*(.45-t*.35),h*(.43-t*.33));g.fill();
    }
    let seed=17;g.fillColor=new Color(200,243,251,12);
    for(let i=0;i<1400;i++) {
        seed=(seed*1664525+1013904223)>>>0;const x=(seed/4294967296-.5)*w;
        seed=(seed*1664525+1013904223)>>>0;g.circle(x,(seed/4294967296-.5)*h,unit*.16);
    }g.fill();
    // Mitered joins keep every cyan cushion contiguous, including both jaws.
    faces.forEach((f,i)=>{
        for(let band=0;band<12;band++) {
            const lo=band/12,hi=(band+1)/12,l=Math.sin(hi*Math.PI);
            polygon(g,[...lip(i,0,lo),...lip(i,1,lo),...lip(i,1,hi),...lip(i,0,hi)],new Color(19+26*l,143+60*l,168+56*l));
        }
        g.strokeColor=new Color(99,221,238,160);g.lineWidth=unit*.55;
        const a=lip(i,0,0),b=lip(i,1,0);g.moveTo(a[0],a[1]);g.lineTo(b[0],b[1]);g.stroke();
    });
    // Wells are drawn last at the core's exact centre and diameter. The thin
    // lip is blue/steel; there is no separate silver donut around each well.
    const offset=8+geometry[4]*4;
    for(let i=0;i<geometry[5];i++) {
        const j=offset+i*8,x=(geometry[j]-geometry[1]/2)*scale,y=(geometry[j+1]-geometry[2]/2)*scale,rx=geometry[j+2]*scale,ry=geometry[j+3]*scale;
        g.strokeColor=color('#ADC3CA');g.lineWidth=unit*.65;g.ellipse(x,y,rx,ry);g.stroke();
        g.fillColor=color('#010709');g.ellipse(x,y,rx,ry);g.fill();
        for(let layer=0;layer<10;layer++) {
            const t=layer/9;g.fillColor=new Color(25,43,49,7);
            g.ellipse(x-rx*.22*t,y+ry*.22*t,rx*(.93-t*.40),ry*(.93-t*.40));g.fill();
        }
        pocketRim(g,x,y,rx*.98,ry*.98);
    }
    g.fillColor=color('#C5D8DF');
    for(const side of [-1,1]) {
        for(const f of [-.375,-.25,-.125,.125,.25,.375])g.circle(side*(w/2+24*unit),f*h,unit*1.15);
        for(const f of [-.25,0,.25])g.circle(f*w,side*(h/2+24*unit),unit*1.15);
    }g.fill();
}
/** The recovered table has independently ordered rail and jaw segments. */
function drawRecoveredTable(g:Graphics,w:number,h:number,geometry:Float64Array):void {
    const s=w/geometry[1],rail=w*tableRailRatio(3);
    g.fillColor=color('#748D9B');g.roundRect(-w/2-rail,-h/2-rail,w+2*rail,h+2*rail,rail*.65);g.fill();
    g.fillColor=color('#213947');g.roundRect(-w/2-rail*.85,-h/2-rail*.85,w+rail*1.7,h+rail*1.7,rail*.5);g.fill();
    g.fillColor=color('#109BB9');g.rect(-w/2,-h/2,w,h);g.fill();
    for(let i=0;i<geometry[4];i++){
        const j=8+i*4,ax=geometry[j]*s,ay=geometry[j+1]*s,bx=geometry[j+2]*s,by=geometry[j+3]*s;
        const dx=bx-ax,dy=by-ay,len=Math.hypot(dx,dy);if(!len)continue;
        let nx=-dy/len,ny=dx/len;if(nx*(ax+bx)+ny*(ay+by)>0){nx=-nx;ny=-ny;}
        const depth=w*12/290;
        polygon(g,[ax,ay,bx,by,bx-nx*depth,by-ny*depth,ax-nx*depth,ay-ny*depth],'#187B96');
        g.strokeColor=color('#78D5E5');g.lineWidth=.7;g.moveTo(ax,ay);g.lineTo(bx,by);g.stroke();
    }
    const off=8+geometry[4]*4;
    for(let i=0;i<geometry[5];i++){
        const j=off+i*8,x=geometry[j]*s,y=geometry[j+1]*s,r=geometry[j+2]*s;
        g.fillColor=color('#041116');g.circle(x,y,r);g.fill();pocketRim(g,x,y,r,r);
    }
    g.strokeColor=new Color(210,239,245,90);g.lineWidth=.7;g.moveTo(-w/2,-.5509*s);g.lineTo(w/2,-.5509*s);g.stroke();
}
/** Original procedural artwork is retained for historical geometry. */
export function drawTable(g: Graphics,w:number,h:number,r:number,screenW:number,screenH:number,geometry?:Float64Array,classic=false,backgroundY=0,backgroundX=0):void {
    drawTableBackground(g,screenW,screenH,classic,backgroundY,backgroundX);
    if(geometry?.[0]===4){drawRecoveredTable(g,w,h,geometry);return;}
    if(geometry?.[0]===3){drawReferenceTable(g,w,h,geometry);return;}
    const shaped=geometry?.[0]===2;
    const rail=r*(shaped?3.8:2.5);
    // Rounded black rail with concentric silver bevels.
    for(let i=0;i<10;i++) {
        const t=i/10, inset=rail*t*.7;
        const v=Math.round(classic ? 27+Math.sin(t*Math.PI)*62 : 26+Math.sin(t*Math.PI)*22);
        g.fillColor=classic ? new Color(v,v+3,v+4) : new Color(v,v+12,v+25);
        g.roundRect(-w/2-rail+inset,-h/2-rail+inset,w+2*rail-2*inset,h+2*rail-2*inset,rail*(1-t*.35));g.fill();
    }
    if(classic) {
        // Silver rail plates remain outside the physical cloth and jaw faces.
        for(const side of [-1,1])for(const y of [-h/2+rail,0,h/2-rail])for(let strip=0;strip<10;strip++) {
            const t=strip/9,shade=Math.round(120+100*Math.sin(t*Math.PI));
            g.fillColor=new Color(shade,shade+2,Math.min(255,shade+3));
            const left=side<0 ? -w/2-rail*.84 : w/2+rail*.12;
            g.rect(left+strip*rail*.072,y-rail*.7,rail*.075,rail*1.4);g.fill();
        }
    }
    // A single soft lamp from the upper-left catches the exposed rail surfaces.
    for(let strip=0;strip<8;strip++) {
        const t=strip/8;
        g.fillColor=new Color(199,226,232,Math.round((classic?17:14)*(1-t)));
        g.rect(-w/2+rail*.72,h/2+rail*(.17+t*.055),w-rail*1.44,rail*.055+1);g.fill();
        g.fillColor=new Color(1,9,17,Math.round((classic?12:16)*(1-t)));
        g.rect(-w/2+rail*.72,-h/2-rail*(.62-t*.055),w-rail*1.44,rail*.055+1);g.fill();
    }
    for(const side of [-1,1]) {
        const left=side<0;
        g.fillColor=left?new Color(200,229,235,classic?18:14):new Color(0,9,16,classic?15:20);
        for(const part of [-1,1]) {
            const y0=part<0?-h/2+rail*.65:rail*.46;
            const y1=part<0?-rail*.46:h/2-rail*.65;
            g.rect((left?-w/2-rail*.45:w/2+rail*.37),y0,rail*.14,y1-y0);g.fill();
        }
    }
    g.fillColor=color('#171A1A');g.roundRect(-w/2-r*1.15,-h/2-r*1.15,w+r*2.3,h+r*2.3,r);g.fill();
    // Subtle blue cloth shading; static graphics is redrawn only on resize.
    for(let i=0;i<80;i++) {
        const t=i/79,light=Math.sin(t*Math.PI);
        g.fillColor=classic ? new Color(16+light*3,123+light*25,153+light*29) : new Color(17+light*4,70+light*26,95+light*28);
        g.rect(-w/2,-h/2+i*h/80,w,h/80+1);g.fill();
    }
    // Nested low-alpha pools form a broad light field wholly inside the cloth.
    // Drawing here keeps the cushions and pocket openings above the illumination.
    for(let layer=0;layer<20;layer++) {
        const t=layer/19;
        g.fillColor=new Color(197,235,239,3);
        g.ellipse(-w*(.07+t*.13),h*(.10+t*.10),w*(.41-t*.31),h*(.39-t*.29));g.fill();
    }
    for(let strip=0;strip<14;strip++) {
        const t=strip/14,shade=Math.round((classic?12:16)*(1-t)*(1-t));
        g.fillColor=new Color(1,18,25,shade);
        const dx=w*.014,dy=h*.016;
        g.rect(-w/2+strip*dx,-h/2,dx+1,h);g.fill();
        g.rect(w/2-(strip+1)*dx,-h/2,dx+1,h);g.fill();
        g.rect(-w/2,-h/2+strip*dy,w,dy+1);g.fill();
        g.rect(-w/2,h/2-(strip+1)*dy,w,dy+1);g.fill();
    }
    g.fillColor=new Color(149,226,235,11);
    let seed=17;
    for(let i=0;i<1600;i++) {
        seed=(seed*1664525+1013904223)>>>0;const x=(seed/4294967296-.5)*w;
        seed=(seed*1664525+1013904223)>>>0;const y=(seed/4294967296-.5)*h;
        g.circle(x,y,classic ? .32 : .6);
    }g.fill();
    if(classic) for(let strip=0;strip<14;strip++) {
        g.fillColor=new Color(0,32,42,Math.round(30*(1-strip/14)));
        for(const side of [-1,1]) { g.rect(side<0 ? -w/2+strip : w/2-strip-1,-h/2,1,h);g.fill(); }
    }
    const c=r*1.25,p=r*2.2;
    if(shaped && geometry) {
        const scale=w/geometry[1];
        const point=(x:number,y:number):number[]=>[(x-geometry[1]/2)*scale,(y-geometry[2]/2)*scale];
        const face=(index:number):number[]=>Array.from(geometry.slice(8+index*4,12+index*4));
        // Cloth shelf continues between the two shared jaw faces, before the drop plane.
        for(const pair of [[16,17],[1,2],[13,14],[4,5],[10,11],[7,8]]) {
            const a=face(pair[0]),b=face(pair[1]);
            polygon(g,[...point(a[0],a[1]),...point(a[2],a[3]),...point(b[0],b[1]),...point(b[2],b[3])],'#187F99');
        }
    } else {
    polygon(g,[-w/2+p,h/2,w/2-p,h/2,w/2-p-c,h/2-c,-w/2+p+c,h/2-c],'#2C95B0');
    polygon(g,[-w/2+p,-h/2,w/2-p,-h/2,w/2-p-c,-h/2+c,-w/2+p+c,-h/2+c],'#14647C');
    for(const side of [-1,1])for(const part of [-1,1]) {
        const x=side*w/2, y0=part*p, y1=part*(h/2-p);
        polygon(g,[x,y0,x,y1,x-side*c,y1-part*c,x-side*c,y0+part*c],side<0?'#258BA3':'#15566D');
    }
    }
    // Diamond sights on the rails.
    g.fillColor=color('#B9C3C3');
    for(const side of [-1,1]) {
        for(const f of [-.375,-.25,-.125,.125,.25,.375])g.circle(side*(w/2+rail*.55),f*h,r*.12);
        for(const f of [-.25,0,.25])g.circle(f*w,side*(h/2+rail*.55),r*.12);
    }g.fill();
    if(shaped && geometry) {
        const scale=w/geometry[1],offset=8+geometry[4]*4;
        for(let i=0;i<geometry[5];i++) {
            const j=offset+i*8,x=(geometry[j]-geometry[1]/2)*scale,y=(geometry[j+1]-geometry[2]/2)*scale;
            const rx=geometry[j+2]*scale,ry=geometry[j+3]*scale;
            if(classic) {
                for(let ring=0;ring<14;ring++) {
                    const t=ring/13,shade=Math.round(93*Math.pow(1-t,3)),factor=1.12-t*.30;
                    g.fillColor=new Color(shade,shade+2,shade+3);g.ellipse(x,y,rx*factor,ry*factor);g.fill();
                }
                g.strokeColor=new Color(197,204,200,140);g.lineWidth=.55;
                g.ellipse(x,y,rx*1.10,ry*1.10);g.stroke();
            } else for(const [factor,fill] of [[1.12,'#808B8D'],[1.04,'#273233'],[1,'#030707']] as const) {
                g.fillColor=color(fill);g.ellipse(x,y,rx*factor,ry*factor);g.fill();
            }
            g.fillColor=new Color(0,6,10,95);g.ellipse(x+rx*.10,y-ry*.10,rx*.60,ry*.60);g.fill();
            pocketRim(g,x,y,rx*1.07,ry*1.07);
        }
    } else {
    for(const x of [-w/2,w/2])for(const y of [-h/2,0,h/2]) {
        g.fillColor=color('#ACB5B4');g.circle(x,y,r*2.23);g.fill();
        g.fillColor=color('#363D3E');g.circle(x,y,r*2.05);g.fill();
        g.fillColor=color('#030707');g.circle(x,y,r*1.88);g.fill();
        g.fillColor=new Color(0,6,10,95);g.circle(x+r*.18,y-r*.18,r*1.15);g.fill();
        pocketRim(g,x,y,r*2.15,r*2.15);
    }
    }
    if(shaped && geometry) {
        const scale=w/geometry[1],count=geometry[4];
        const point=(x:number,y:number):number[]=>[(x-geometry[1]/2)*scale,(y-geometry[2]/2)*scale];
        const face=(index:number):number[]=>Array.from(geometry.slice(8+index*4,12+index*4));
        for(let i=0;i<count;i++) {
            const [ax,ay,bx,by]=face(i),length=Math.hypot(bx-ax,by-ay);
            const nx=-(by-ay)/length,ny=(bx-ax)/length,depth=.030;
            const facePoints=[...point(ax,ay),...point(bx,by),...point(bx-nx*depth,by-ny*depth),...point(ax-nx*depth,ay-ny*depth)];
            polygon(g,facePoints,classic ? (nx>.3 ? '#3197AF' : '#176D86') : (nx>.3?'#258BA3':'#155F78'));
            const lamp=nx*-.62+ny*.79;
            polygon(g,facePoints,lamp>0 ? new Color(202,234,236,Math.round(8+lamp*17)) : new Color(0,15,22,Math.round(9-lamp*16)));
            const a=point(ax,ay),b=point(bx,by);
            g.strokeColor=color('#61B2C4');g.lineWidth=1;g.moveTo(a[0],a[1]);g.lineTo(b[0],b[1]);g.stroke();
        }
    }
    g.strokeColor=new Color(162,221,225,35);g.lineWidth=1;
    g.moveTo(-w/2+c,-h/4);g.lineTo(w/2-c,-h/4);g.stroke();
    // Return chute sits below the bottom rail.
    if(shaped)return;
    g.strokeColor=color('#697577');g.lineWidth=3;
    g.roundRect(-w*.38,-h/2-rail-24,w*.76,19,9);g.stroke();
}
export function drawBall(g:Graphics,x:number,y:number,r:number,id:number,alpha=255,numberPatchScale=.43):void {
    const base=color(`#${BALL_COLORS[id>8?id-8:id]}`);
    g.fillColor=new Color(0,0,0,alpha*.25);g.ellipse(x+r*.18,y-r*.18,r*1.09,r*.97);g.fill();
    g.fillColor=new Color(6,13,17,alpha);g.circle(x,y,r);g.fill();
    for(let layer=0;layer<8;layer++) {
        const t=layer/8, intensity=.63+t*.48;
        g.fillColor=new Color(Math.min(255,base.r*intensity),Math.min(255,base.g*intensity),Math.min(255,base.b*intensity),alpha);
        g.circle(x-r*.14*t,y+r*.17*t,r*(.94-t*.09));g.fill();
    }
    if(id>8) {
        g.fillColor=new Color(238,238,217,alpha);
        g.ellipse(x-r*.47,y+r*.05,r*.29,r*.68);g.fill();
        g.ellipse(x+r*.47,y-r*.05,r*.29,r*.68);g.fill();
    }
    if(id) {g.fillColor=new Color(250,247,232,alpha);g.circle(x,y,r*numberPatchScale);g.fill();}
    g.strokeColor=new Color(211,231,231,Math.min(150,alpha));g.lineWidth=Math.max(1,r*.12);g.circle(x,y,r*.94);g.stroke();
    // Match the native lacquer highlight in the Graphics fallback.
    g.fillColor=new Color(220,239,245,alpha*.17);g.ellipse(x-r*.29,y+r*.32,r*.40,r*.25);g.fill();
    g.fillColor=new Color(255,255,255,alpha*.69);g.ellipse(x-r*.33,y+r*.40,r*.20,r*.10);g.fill();
}
