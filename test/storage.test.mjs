import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {sqlStore} from '../storage.mjs';
import {act,presentCases,verifyLedger} from '../core.mjs';
const coord={sub:'synthetic-c',tenant:'a',role:'coordinator'},review={sub:'synthetic-r',tenant:'a',role:'reviewer'},closer={sub:'synthetic-x',tenant:'a',role:'closer'},other={sub:'synthetic-y',tenant:'b',role:'reviewer'};
const request=()=>({action:'request',system:'Marketo Engage',entitlement:'Reporting',reason:'Synthetic handover',risk:'high',expiresAt:new Date(Date.now()+3600000).toISOString()});
function embedded(db){return {query:(...args)=>db.query(...args),async connect(){return {query:(...args)=>db.query(...args),release(){}}}}}
test('actual embedded PostgreSQL: exact JSON hash, rollback, restart, tenant privacy, stale transition',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'relay-storage-'));let db;
 try{
  db=new PGlite(dir);let store=await sqlStore(embedded(db));
  const {id}=await store.mutate(l=>act(l,coord,request()));
  await assert.rejects(store.mutate(l=>{act(l,review,{id,revision:1,action:'approve',note:'must rollback'});throw Error('simulated crash before commit')}),/simulated crash/);
  assert.equal((await store.read()).events.length,1);
  await store.mutate(l=>act(l,review,{id,revision:1,action:'approve',note:'verified'}));
  await assert.rejects(store.mutate(l=>act(l,closer,{id,revision:1,action:'close',evidence:'TICKET-123'})),e=>e.code==='STALE');
  await db.close();db=new PGlite(dir);
  store=await sqlStore(embedded(db));const before=await store.read();assert(verifyLedger(before));assert.equal(before.events.length,2);
  assert.equal(presentCases(before,other).length,0);
  await store.mutate(l=>act(l,closer,{id,revision:2,action:'close',evidence:'TICKET-123'}));
  const final=presentCases(await store.read(),coord)[0];assert.equal(final.status,'closed');assert.equal(final.trail.length,3);assert(!JSON.stringify(final).includes('synthetic-c'));
  await db.query("UPDATE access_relay_ledger SET payload = $1 WHERE id = 1",['{"schema":1,"events":[{}]}']);
  await assert.rejects(store.read(),e=>e.code==='CORRUPT');
  await assert.rejects(store.mutate(l=>act(l,coord,request())),e=>e.code==='CORRUPT');
 }finally{if(db)await db.close();rmSync(dir,{recursive:true,force:true})}
});
test('real PostgreSQL network concurrency: competing independent reviews, independent requests, durable visibility',{skip:!process.env.RELAY_QA_DATABASE_URL},async()=>{
 const pool=new pg.Pool({connectionString:process.env.RELAY_QA_DATABASE_URL,max:5});
 try{
  const a=await sqlStore(pool),b=await sqlStore(pool);const {id}=await a.mutate(l=>act(l,coord,request()));
  const outcomes=await Promise.allSettled([a.mutate(l=>act(l,review,{id,revision:1,action:'approve',note:'one'})),b.mutate(l=>act(l,review,{id,revision:1,action:'reject',note:'two'}))]);
  assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(outcomes.filter(x=>x.status==='rejected'&&x.reason.code==='STALE').length,1);
  const additions=await Promise.all(Array.from({length:6},(_,i)=>(i%2?a:b).mutate(l=>act(l,coord,request()))));
  assert.equal(new Set(additions.map(x=>x.id)).size,6);
  const final=await a.read();assert(verifyLedger(final));
  assert.equal(presentCases(final,coord).filter(x=>additions.some(y=>y.id===x.id)).length,6);
 }finally{await pool.end()}
});
