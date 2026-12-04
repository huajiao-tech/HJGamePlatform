#pragma once
// Original casual table geometry, SI units. No external engine/math dependency.
namespace billiards::pocket_geometry {
inline constexpr double W=1.27,H=2.54,R=.028575,C=.085,S=.070,J=.035,Depth=.050,Throat=.046,Q=.7071067811865475244;
struct Segment {double ax,ay,bx,by;};
// Counter-clockwise cloth boundary. Each directed face has cloth on its left.
inline constexpr Segment segments[]{
    {C,0,W-C,0}, {W-C,0,W-J,-J}, {W+J,J,W,C},
    {W,C,W,H/2-S}, {W,H/2-S,W+Depth,H/2-Throat}, {W+Depth,H/2+Throat,W,H/2+S},
    {W,H/2+S,W,H-C}, {W,H-C,W+J,H-J}, {W-J,H+J,W-C,H},
    {W-C,H,C,H}, {C,H,J,H+J}, {-J,H-J,0,H-C},
    {0,H-C,0,H/2+S}, {0,H/2+S,-Depth,H/2+Throat}, {-Depth,H/2-Throat,0,H/2-S},
    {0,H/2-S,0,C}, {0,C,-J,J}, {J,-J,C,0},
};
// Visual well and historical outward plane n.p=k. Table 3 captures at the
// circular well itself; nx/ny/k remain in the unchanged geometry ABI.
struct Pocket {double x,y,rx,ry,nx,ny,k;};
inline constexpr Pocket pockets[]{
    {-.028,-.028,.054,.054,-Q,-Q,.025*Q},
    {W+.028,-.028,.054,.054,Q,-Q,(W+.025)*Q},
    {-.047,H/2,.056,.057,-1,0,.070},
    {W+.047,H/2,.056,.057,1,0,W+.070},
    {-.028,H+.028,.054,.054,-Q,Q,(H+.025)*Q},
    {W+.028,H+.028,.054,.054,Q,Q,(W+H+.025)*Q},
};
// Table 3 is a separate geometry; the table-2 arrays above stay byte-for-byte
// unchanged for persisted rooms and replays. Units are metres, not artwork pixels.
// Measured reference: 290x580 cloth, 36px rails, 35px corner/31px side wells.
// Pixel ratios describe geometry only; the reference's colours are not copied.
inline constexpr double ReferenceUnit=W/290.,NewR=.0381,NewC=24*ReferenceUnit,NewS=20*ReferenceUnit;
inline constexpr double CornerEndOut=11*ReferenceUnit,CornerEndAlong=13*ReferenceUnit,CornerDropSum=2*ReferenceUnit;
inline constexpr double NewDepth=6*ReferenceUnit,NewThroat=14*ReferenceUnit,SideDrop=4*ReferenceUnit;
inline constexpr double CornerOffset=7*ReferenceUnit,SideOffset=17*ReferenceUnit;
inline constexpr double CornerRadius=17.5*ReferenceUnit,SideRadius=15.5*ReferenceUnit;
inline constexpr Segment modernSegments[]{
    {NewC,0,W-NewC,0}, {W-NewC,0,W-CornerEndAlong,-CornerEndOut}, {W+CornerEndOut,CornerEndAlong,W,NewC},
    {W,NewC,W,H/2-NewS}, {W,H/2-NewS,W+NewDepth,H/2-NewThroat}, {W+NewDepth,H/2+NewThroat,W,H/2+NewS},
    {W,H/2+NewS,W,H-NewC}, {W,H-NewC,W+CornerEndOut,H-CornerEndAlong}, {W-CornerEndAlong,H+CornerEndOut,W-NewC,H},
    {W-NewC,H,NewC,H}, {NewC,H,CornerEndAlong,H+CornerEndOut}, {-CornerEndOut,H-CornerEndAlong,0,H-NewC},
    {0,H-NewC,0,H/2+NewS}, {0,H/2+NewS,-NewDepth,H/2+NewThroat}, {-NewDepth,H/2-NewThroat,0,H/2-NewS},
    {0,H/2-NewS,0,NewC}, {0,NewC,-CornerEndOut,CornerEndAlong}, {CornerEndAlong,-CornerEndOut,NewC,0},
};
inline constexpr Pocket modernPockets[]{
    {-CornerOffset,-CornerOffset,CornerRadius,CornerRadius,-Q,-Q,-CornerDropSum*Q},
    {W+CornerOffset,-CornerOffset,CornerRadius,CornerRadius,Q,-Q,(W-CornerDropSum)*Q},
    {-SideOffset,H/2,SideRadius,SideRadius,-1,0,SideDrop},
    {W+SideOffset,H/2,SideRadius,SideRadius,1,0,W+SideDrop},
    {-CornerOffset,H+CornerOffset,CornerRadius,CornerRadius,-Q,Q,(H-CornerDropSum)*Q},
    {W+CornerOffset,H+CornerOffset,CornerRadius,CornerRadius,Q,Q,(W+H-CornerDropSum)*Q},
};
struct Geometry { double radius,corner,sideGate; const Segment* edges; const Pocket* wells; bool unifiedDrop=false; };
inline constexpr Geometry legacy{R,C,.10,segments,pockets};
inline constexpr Geometry modern{NewR,NewC,.135,modernSegments,modernPockets,true};
inline const Geometry& forTable(int table){return table==3?modern:legacy;}
inline bool supports(int physics,int table){
    return (table==1&&(physics==1||physics==2)) || (table==2&&(physics==2||physics==3)) || (table==3&&physics==4);
}
inline double sqrt(double v){return __builtin_sqrt(v);}
inline double abs(double v){return v<0?-v:v;}
inline double clamp(double v,double lo,double hi){return v<lo?lo:v>hi?hi:v;}
inline double distance2(const Segment& s,double x,double y){
    const double dx=s.bx-s.ax,dy=s.by-s.ay,t=clamp(((x-s.ax)*dx+(y-s.ay)*dy)/(dx*dx+dy*dy),0,1);
    const double a=x-s.ax-t*dx,b=y-s.ay-t*dy;return a*a+b*b;
}
inline bool gate(int i,double x,double y,const Geometry& geometry=legacy){
    const double C=geometry.corner;
    switch(i){case 0:return x<C&&y<C;case 1:return x>W-C&&y<C;
        case 2:case 3:return abs(y-H/2)<geometry.sideGate;
        case 4:return x<C&&y>H-C;default:return x>W-C&&y>H-C;}
}
inline constexpr double restingTolerance=1e-9; // metres
inline bool dropRegion(int i,double x,double y,const Geometry& geometry,double tolerance=0){
    const auto& p=geometry.wells[i];
    if(geometry.unifiedDrop){
        const double dx=x-p.x,dy=y-p.y,r=p.rx+tolerance;
        return gate(i,x,y,geometry)&&dx*dx+dy*dy<=r*r;
    }
    if(!gate(i,x,y,geometry)||p.nx*x+p.ny*y<p.k-tolerance)return false;
    // A supported ball must hit/lean on its jaw instead of being swallowed.
    for(int edge=0;edge<18;++edge)
        if(sqrt(distance2(geometry.edges[edge],x,y))<=geometry.radius+restingTolerance)return false;
    return true;
}
inline bool captured(int i,double x,double y,const Geometry& geometry=legacy){
    if(geometry.unifiedDrop)return dropRegion(i,x,y,geometry,restingTolerance);
    const auto& p=geometry.wells[i];return gate(i,x,y,geometry)&&p.nx*x+p.ny*y>=p.k;
}
inline int restingPocket(double x,double y,const Geometry& geometry){
    if(geometry.unifiedDrop){for(int i=0;i<6;++i)if(dropRegion(i,x,y,geometry,restingTolerance))return i;return -1;}
    for(int i=0;i<6;++i){
        const auto& p=geometry.wells[i];
        const double radius=p.rx<p.ry?p.rx:p.ry;
        const double dx=x-p.x,dy=y-p.y;
        if(!gate(i,x,y,geometry)||sqrt(dx*dx+dy*dy)+geometry.radius>radius+restingTolerance)continue;
        for(int edge=0;edge<18;++edge)
            if(sqrt(distance2(geometry.edges[edge],x,y))+restingTolerance<geometry.radius)return -1;
        return i;
    }
    return -1;
}
struct Hit {double time,nx=0,ny=0;int segment=-1,pocket=-1;};
inline Hit sweep(double x,double y,double vx,double vy,double limit,const Geometry& geometry=legacy){
    const double R=geometry.radius;
    Hit hit{limit};
    // A centre already inside the mouth cannot escape, even at zero speed or
    // while touching a jaw. Restores reject such active centres separately.
    if(geometry.unifiedDrop)for(int i=0;i<6;++i)if(captured(i,x,y,geometry)){
        const auto& p=geometry.wells[i];return {0,p.nx,p.ny,-1,i};
    }
    if(vx*vx+vy*vy<1e-20)return hit;
    auto accept=[&](double t,double nx,double ny,int segment,int pocket){
        if(t>=-1e-10&&t<=limit&&(t<=hit.time||(geometry.unifiedDrop&&pocket>=0&&t<=hit.time+1e-10))){
            if(geometry.unifiedDrop&&abs(t-hit.time)<=1e-10&&hit.pocket>=0&&(pocket<0||pocket>hit.pocket))return;
            hit={t<0?0:t,nx,ny,segment,pocket};
        }
    };
    for(int i=0;i<18;i++){
        const auto& s=geometry.edges[i];const double dx=s.bx-s.ax,dy=s.by-s.ay,length=sqrt(dx*dx+dy*dy);
        const double tx=dx/length,ty=dy/length,nx=-ty,ny=tx;
        const double d=(x-s.ax)*nx+(y-s.ay)*ny,vn=vx*nx+vy*ny;
        if(vn<-1e-12&&d>=-1e-9){
            const double t=d<R?0:(R-d)/vn,along=(x+vx*t-s.ax)*tx+(y+vy*t-s.ay)*ty;
            if(along>=0&&along<=length)accept(t,nx,ny,i,-1);
        }
        // Circular Minkowski caps round the ball's path around actual segment endpoints.
        for(int end=0;end<2;end++){
            const double px=x-(end?s.bx:s.ax),py=y-(end?s.by:s.ay);
            const double a=vx*vx+vy*vy,b=px*vx+py*vy,c=px*px+py*py-R*R,disc=b*b-a*c;
            if(a<1e-20||b>=-1e-12||disc<0)continue;
            const double t=c<=0?0:c/(-b+sqrt(disc));
            const double rx=px+vx*t,ry=py+vy*t,len=sqrt(rx*rx+ry*ry);
            if(len>1e-12)accept(t,rx/len,ry/len,i,-1);
        }
    }
    for(int i=0;i<6;i++){
        const auto& p=geometry.wells[i];
        if(geometry.unifiedDrop){
            // Solve the actual circle; the predicate's 1nm margin absorbs
            // rounding of the event position, instead of solving its outer rim.
            const double dx=x-p.x,dy=y-p.y,r=p.rx;
            const double a=vx*vx+vy*vy,b=dx*vx+dy*vy,c=dx*dx+dy*dy-r*r,disc=b*b-a*c;
            if(b>=0||disc<0)continue;
            const double t=c/(-b+sqrt(disc));
            if(gate(i,x+vx*t,y+vy*t,geometry))accept(t,p.nx,p.ny,-1,i);
            continue;
        }
        const double vn=vx*p.nx+vy*p.ny;
        if(vn<=1e-12)continue;
        const double d=p.k-p.nx*x-p.ny*y,t=d<0?0:d/vn;
        const double px=x+vx*t,py=y+vy*t;
        if(gate(i,px,py,geometry))accept(t,p.nx,p.ny,-1,i);
    }
    return hit;
}
inline void separate(int id,double& x,double& y,double nx,double ny,const Geometry& geometry=legacy){
    const double R=geometry.radius;
    const double distance=sqrt(distance2(geometry.edges[id],x,y));
    if(distance<R){x+=nx*(R-distance+1e-10);y+=ny*(R-distance+1e-10);}
}
}
