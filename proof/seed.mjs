import {DatabaseSync} from 'node:sqlite';import {readdirSync} from 'node:fs';
const dir='.wrangler/state/v3/do/raiden-Session';
for(const file of readdirSync(dir).filter(x=>x.endsWith('.sqlite')&&x!=='metadata.sqlite')){
 const db=new DatabaseSync(dir+'/'+file);const name=db.prepare('select name from __miniflare_do_name').get()?.name;if(!name?.startsWith('reading-')){db.close();continue;}
 const text=Array.from({length:150},(_,i)=>`Paragraph ${i+1}: Reading should keep focus on this passage while notes collect in the existing composer.`).join('\n\n');
 const entries=[{kind:'pi.user',model:[{role:'user',content:'Explain the reading workflow',timestamp:Date.now()}]}, {kind:'pi.assistant',model:[{role:'assistant',content:[{type:'toolCall',id:'fixture-read',name:'read',arguments:{path:'/workspace/README.md'}}],timestamp:Date.now()}]}, {kind:'pi.tool-result',model:[{role:'toolResult',toolCallId:'fixture-read',content:[{type:'text',text:'Fixture repository README output.'}],isError:false}]}, {kind:'pi.assistant',model:[{role:'assistant',content:[{type:'text',text}],timestamp:Date.now()}]}];
 db.exec('begin');for(let n=0;n<entries.length;n++){const id=100+n,record={id,conversationId:1,...entries[n]};db.prepare('insert or replace into pi_record_ids values (?,?)').run(id,'entry');db.prepare('insert or replace into pi_entries values (?,1,NULL,?,?)').run(id,n+2,JSON.stringify(record));}db.prepare("update pi_durable_metadata set next_id='104',next_seq=6").run();db.exec('commit');console.log(name,'seeded',entries.length,'stored entries');db.close();
}
