import {readFileSync,writeFileSync,renameSync,mkdirSync,existsSync} from 'node:fs';
import {dirname} from 'node:path';
import {empty,verifyLedger,GateError} from './core.mjs';
const parse=raw=>{const ledger=JSON.parse(raw);verifyLedger(ledger);return ledger};
const encode=ledger=>{verifyLedger(ledger);return JSON.stringify(ledger)};

/** Local, single-process development only. */
export function fileStore(path){
 mkdirSync(dirname(path),{recursive:true});
 if(existsSync(path))parse(readFileSync(path,'utf8'));
 let ledger=existsSync(path)?parse(readFileSync(path,'utf8')):empty();
 return {
  async read(){return structuredClone(ledger)},
  async mutate(fn){
   const candidate=structuredClone(ledger),result=fn(candidate),serialized=encode(candidate);
   const tmp=path+'.tmp';writeFileSync(tmp,serialized,{mode:0o600});renameSync(tmp,path);ledger=candidate;return result
  }
 }
}
/** Accepts a pg Pool-compatible interface; row lock serializes concurrent mutations.
 * TEXT is intentional: JSONB reorders object keys and would invalidate SHA links. */
export async function sqlStore(pool){
 await pool.query('CREATE TABLE IF NOT EXISTS access_relay_ledger (id integer PRIMARY KEY CHECK (id = 1), payload text NOT NULL)');
 await pool.query('INSERT INTO access_relay_ledger (id,payload) VALUES (1,$1) ON CONFLICT (id) DO NOTHING',[encode(empty())]);
 const load=async(q,lock=false)=>{
  const r=await q.query('SELECT payload FROM access_relay_ledger WHERE id = 1'+(lock?' FOR UPDATE':''));
  if(r.rows.length!==1)throw new GateError('STORAGE','Audit ledger unavailable.',503);
  return parse(r.rows[0].payload);
 };
 await load(pool);
 return {
  async read(){return load(pool)},
  async mutate(fn){
   const c=await pool.connect();
   try{
    await c.query('BEGIN');
    const ledger=await load(c,true),result=fn(ledger);
    await c.query('UPDATE access_relay_ledger SET payload = $1 WHERE id = 1',[encode(ledger)]);
    await c.query('COMMIT');return result
   }catch(err){try{await c.query('ROLLBACK')}catch{}throw err}
   finally{c.release()}
  }
 };
}
