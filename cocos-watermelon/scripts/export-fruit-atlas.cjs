// Lossless packing of the fixed RGBA8 fruit sources. No resizing or artwork changes.
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib'), crypto = require('node:crypto');
const assert = require('node:assert/strict');
const SIZE = 384, GUTTER = 2, STRIDE = SIZE + 2 * GUTTER, WIDTH = 4 * STRIDE, HEIGHT = 3 * STRIDE;
const SIGNATURE = Buffer.from([137,80,78,71,13,10,26,10]);
const COLOR = new Set(['sRGB','gAMA','cHRM','iCCP']);
const crcTable = Array.from({length:256}, (_,i) => { let c=i; for(let n=0;n<8;n++)c=c&1?0xedb88320^(c>>>1):c>>>1; return c>>>0; });
function crc(data) { let c=0xffffffff; for(const byte of data)c=crcTable[(c^byte)&255]^(c>>>8); return (c^0xffffffff)>>>0; }
function chunk(type, data) {
  const name=Buffer.from(type), length=Buffer.alloc(4), checksum=Buffer.alloc(4);
  length.writeUInt32BE(data.length);checksum.writeUInt32BE(crc(Buffer.concat([name,data])));
  return Buffer.concat([length,name,data,checksum]);
}
function paeth(a,b,c) { const p=a+b-c, x=Math.abs(p-a), y=Math.abs(p-b), z=Math.abs(p-c); return x<=y&&x<=z?a:y<=z?b:c; }
function decodeRGBA8(png) {
  assert(png.subarray(0,8).equals(SIGNATURE));
  const compressed=[],colors=[];let width,height,ended=false;
  for(let offset=8;offset<png.length;) {
    const size=png.readUInt32BE(offset),type=png.toString('ascii',offset+4,offset+8),data=png.subarray(offset+8,offset+8+size);
    assert(offset+12+size<=png.length);assert.equal(crc(png.subarray(offset+4,offset+8+size)),png.readUInt32BE(offset+8+size));
    if(type==='IHDR') {width=data.readUInt32BE(0);height=data.readUInt32BE(4);assert.deepEqual([...data.subarray(8)],[8,6,0,0,0]);}
    else if(type==='IDAT')compressed.push(data);
    else if(COLOR.has(type))colors.push({type,data:Buffer.from(data)});
    else if(type==='IEND'){ended=true;break;}
    offset+=size+12;
  }
  assert(ended&&width>0&&height>0&&width<=2048&&height<=2048);
  const rowBytes=width*4,raw=zlib.inflateSync(Buffer.concat(compressed),{maxOutputLength:(rowBytes+1)*height});
  assert.equal(raw.length,(rowBytes+1)*height);
  const pixels=Buffer.alloc(rowBytes*height);
  for(let y=0;y<height;y++) {
    const filter=raw[y*(rowBytes+1)];assert(filter<=4);
    for(let x=0;x<rowBytes;x++) {
      const at=y*rowBytes+x,a=x>=4?pixels[at-4]:0,b=y?pixels[at-rowBytes]:0,c=y&&x>=4?pixels[at-rowBytes-4]:0;
      const predictor=filter===1?a:filter===2?b:filter===3?Math.floor((a+b)/2):filter===4?paeth(a,b,c):0;
      pixels[at]=(raw[y*(rowBytes+1)+1+x]+predictor)&255;
    }
  }
  return {width,height,pixels,colors};
}
function packFruitAtlas(sources) {
  assert.equal(sources.length,11);
  const pixels=Buffer.alloc(WIDTH*HEIGHT*4),rects=[],images=sources.map(decodeRGBA8),colors=images[0].colors;
  for(let level=0;level<images.length;level++) {
    const image=images[level];assert.equal(image.width,SIZE);assert.equal(image.height,SIZE);assert.deepEqual(image.colors,colors);
    const x=level%4*STRIDE+GUTTER,y=Math.floor(level/4)*STRIDE+GUTTER;rects.push([x,y,SIZE,SIZE]);
    for(let row=0;row<SIZE;row++)image.pixels.copy(pixels,((y+row)*WIDTH+x)*4,row*SIZE*4,(row+1)*SIZE*4);
  }
  const header=Buffer.alloc(13);header.writeUInt32BE(WIDTH,0);header.writeUInt32BE(HEIGHT,4);header[8]=8;header[9]=6;
  const scan=Buffer.alloc((WIDTH*4+1)*HEIGHT);
  for(let y=0;y<HEIGHT;y++)pixels.copy(scan,y*(WIDTH*4+1)+1,y*WIDTH*4,(y+1)*WIDTH*4);
  const png=Buffer.concat([SIGNATURE,chunk('IHDR',header),...colors.map(c=>chunk(c.type,c.data)),chunk('IDAT',zlib.deflateSync(scan,{level:9})),chunk('IEND',Buffer.alloc(0))]);
  return {png,rects,width:WIDTH,height:HEIGHT};
}
function exportAtlas(root) {
  const folder=path.join(root,'assets/resources/appearance/garden');
  const atlas=packFruitAtlas(Array.from({length:11},(_,level)=>fs.readFileSync(path.join(folder,`fruit-${level}.png`))));
  const imagePath=path.join(folder,'fruits-atlas.png');fs.writeFileSync(imagePath,atlas.png);
  const layoutPath=path.join(root,'assets/scripts/game/FruitAtlasLayout.ts');
  fs.writeFileSync(layoutPath,'// Generated losslessly by scripts/export-fruit-atlas.cjs. Top-left pixel coordinates.\n'+
    'export const FRUIT_ATLAS_RESOURCE = "appearance/garden/fruits-atlas";\n'+
    `export const FRUIT_ATLAS_WIDTH = ${WIDTH}, FRUIT_ATLAS_HEIGHT = ${HEIGHT};\n`+
    'export const FRUIT_ATLAS_RECTS: ReadonlyArray<readonly [number, number, number, number]> = '+JSON.stringify(atlas.rects)+';\n');
  if(!fs.existsSync(imagePath+'.meta')) {
    const meta=JSON.parse(fs.readFileSync(path.join(folder,'fruit-0.png.meta'),'utf8')),id=crypto.randomUUID();
    meta.uuid=id;const texture=meta.subMetas['6c48a'];texture.uuid=id+'@6c48a';texture.displayName='fruits-atlas';
    texture.userData.imageUuidOrDatabaseUri=id;texture.userData.wrapModeS=texture.userData.wrapModeT='clamp-to-edge';meta.userData.redirect=id+'@6c48a';
    fs.writeFileSync(imagePath+'.meta',JSON.stringify(meta,null,2)+'\n');
  }
  if(!fs.existsSync(layoutPath+'.meta'))fs.writeFileSync(layoutPath+'.meta',JSON.stringify({ver:'4.0.24',importer:'typescript',imported:true,uuid:crypto.randomUUID(),files:[],subMetas:{},userData:{}},null,2)+'\n');
  console.log(JSON.stringify({fruitAtlas:`${WIDTH}x${HEIGHT}`,fruits:11,sourcePixels:'unchanged',rgbaBytes:WIDTH*HEIGHT*4}));
}
module.exports={decodeRGBA8,packFruitAtlas};
if(require.main===module)exportAtlas(path.resolve(__dirname,'..'));
