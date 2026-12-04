const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const coreDir=path.join(__dirname,'../assets/scripts/core');
const sourceFile=path.join(coreDir,'WatermelonSimulation.ts');
const creatorModules=path.join(process.env.WATERMELON_CREATOR_RESOURCES||'/Applications/CocosCreator.app/Contents/Resources',
  'resources/3d/engine/node_modules');
const babelPath=path.join(creatorModules,'@babel/core'),spreadPath=path.join(creatorModules,'@babel/plugin-transform-spread');
const hasCreator=fs.existsSync(babelPath)&&fs.existsSync(spreadPath);

function observedLooseSpread(source,file){
  // Reproduce the iterableIsArray assumption observed in Creator 3.8.8's
  // generated bundle. A single array spread becomes concat, including Map
  // iterators, which concat keeps as one opaque object instead of iterating.
  const parsed=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const transformed=ts.transform(parsed,[context=>{
    const visit=node=>ts.isArrayLiteralExpression(node)&&node.elements.length===1&&ts.isSpreadElement(node.elements[0])
      ?ts.factory.createCallExpression(ts.factory.createPropertyAccessExpression(ts.factory.createArrayLiteralExpression([]),'concat'),undefined,[node.elements[0].expression])
      :ts.visitEachChild(node,visit,context);
    return node=>ts.visitNode(node,visit);
  }]);
  const result=ts.createPrinter().printFile(transformed.transformed[0]);transformed.dispose();return result;
}
function productionCore(mode){
  const config={};new Function('exports',ts.transpileModule(fs.readFileSync(path.join(coreDir,'config.ts'),'utf8'),
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText)(config);
  let source=fs.readFileSync(sourceFile,'utf8');
  if(mode==='observed')source=observedLooseSpread(source,sourceFile);
  let code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  if(mode==='babel')code=require(babelPath).transformSync(code,{assumptions:{iterableIsArray:true},
    plugins:[require(spreadPath)],configFile:false,babelrc:false}).code;
  const api={};new Function('require','exports',code)(id=>{assert.equal(id,'./config');return config},api);return api;
}
for(const mode of ['typescript','observed','babel'])test(`strong collision events remain serializable after ${mode} compilation`,
  {skip:mode==='babel'&&!hasCreator},()=>{
  const {WatermelonSimulation:Sim}=productionCore(mode),sim=new Sim(719);sim.ticks=120;sim.nextId=2;
  sim.fruits.push({id:1,level:10,x:292,y:130,vx:0,vy:-500,angle:0,angularVelocity:0,bornAt:0});
  sim.step();const events=sim.drainEvents();
  assert.ok(events.every(event=>typeof event.type==='string'),'no opaque MapIterator can become an event');
  const impacts=events.filter(event=>event.type==='impact');assert.ok(impacts.length>0,'the collision must produce an impact');
  for(const impact of impacts){assert.equal(impact.id,1);assert.ok(impact.strength>0&&impact.strength<=1);
    assert.ok(Math.abs(Math.hypot(impact.nx,impact.ny)-1)<1e-9);assert.deepEqual(JSON.parse(JSON.stringify(impact)),impact);}
});

test('shared core never spreads a Map/Set iterator into an array under the Creator assumption',()=>{
  for(const file of ['config.ts','WatermelonSimulation.ts','PhysicsTrajectory.ts','PhysicsBenchmark.ts']){
    const parsed=ts.createSourceFile(file,fs.readFileSync(path.join(coreDir,file),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
    const visit=node=>{if(ts.isSpreadElement(node)&&ts.isCallExpression(node.expression)&&
      ts.isPropertyAccessExpression(node.expression.expression)&&['values','keys','entries'].includes(node.expression.expression.name.text))
      assert.fail(`${file}: use Array.from(iterator); Creator compiles iterator spread to concat(iterator)`);
      ts.forEachChild(node,visit);};visit(parsed);
  }
});

test('an explicitly supplied Creator bundle preserves the impact iterator conversion',
  {skip:!process.env.WATERMELON_CORE_BUNDLE},()=>{
  const bundle=fs.readFileSync(process.env.WATERMELON_CORE_BUNDLE,'utf8');
  assert.match(bundle,/Array\.from\([^)]*\.impactCandidates\.values\(\)\)|for\s*\([^)]*\bof\s+this\.impactCandidates\.values\(\)\s*\)|_createForOfIteratorHelper\w*\(this\.impactCandidates\.values\(\)\)/);
  assert.doesNotMatch(bundle,/\.concat\([^)]*\.impactCandidates\.values\(\)\)/);
});
