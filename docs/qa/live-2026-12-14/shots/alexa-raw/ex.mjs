import {conn} from './db.mjs';
const [file,key,...qs]=process.argv.slice(2);
const sql=conn(file,key);
const T='00000000-0000-4000-8000-000000000001';
for(const q of qs){
  const rows=await sql.begin('read only',async tx=>{
    await tx.unsafe(`select set_config('app.tenant_id','${T}',true), set_config('app.location_ids','',true), set_config('app.verticals','',true)`);
    return tx.unsafe('EXPLAIN '+q);
  });
  console.log('--- '+q.slice(0,110).replace(/\s+/g,' ')); console.log(rows.map(r=>r['QUERY PLAN']).join('\n').slice(0,1500));
}
await sql.end();
