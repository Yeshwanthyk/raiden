import ts from '../../node_modules/.pnpm/typescript@5.9.3/node_modules/typescript/lib/typescript.js';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const roots=['src/session/legacy.test.ts','tools/sandbox/worker.ts','vitest.config.ts'];
const graphs=[];
for(const root of ['/workspace/work/release-base','/workspace']){
  const seen=new Set();
  const visit=relative=>{
    if(seen.has(relative))return;seen.add(relative);
    const text=fs.readFileSync(path.join(root,relative),'utf8');
    for(const item of ts.preProcessFile(text,true,true).importedFiles){
      if(!item.fileName.startsWith('.'))continue;
      let next=path.normalize(path.join(path.dirname(relative),item.fileName));
      if(!fs.existsSync(path.join(root,next)))next+='.ts';
      if(fs.existsSync(path.join(root,next)))visit(next);
    }
  };
  roots.forEach(visit);
  const hash=createHash('sha256');
  for(const file of [...seen].sort())hash.update(file+'\0').update(fs.readFileSync(path.join(root,file))).update('\0');
  graphs.push({root,files:[...seen].sort(),sha256:hash.digest('hex'),uiFiles:[...seen].filter(f=>f.startsWith('src/ui/'))});
}
fs.writeFileSync('work/legacy-diagnosis/import-graphs.json',JSON.stringify(graphs,null,2));
console.log(graphs.map(({root,files,sha256,uiFiles})=>({root,count:files.length,sha256,uiFiles})));
