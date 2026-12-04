const fs=require('node:fs'),path=require('node:path'),ts=require('../../game/node_modules/typescript');
module.exports=function loader(stubs={}) {
 const cache=new Map();
 function load(file){
  if(file in stubs)return stubs[file];
  file=path.resolve(file);if(!file.endsWith('.ts'))file+='.ts';if(cache.has(file))return cache.get(file).exports;
  const module={exports:{}};cache.set(file,module);
  const output=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}});
  if(output.diagnostics?.length)throw new Error(JSON.stringify(output.diagnostics));
  new Function('require','module','exports',output.outputText)(id=>id in stubs?stubs[id]:load(path.resolve(path.dirname(file),id)),module,module.exports);return module.exports;
 }return load;
};
