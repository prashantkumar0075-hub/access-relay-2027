// Real official SDK session middleware exercised with SDK-sealed synthetic test sessions.
// This deliberately does not claim a real SSOJet identity-provider login.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {SSOJetClient} from '@ssojet/server-js';
const fake={domain:'example.invalid',clientId:'test-client',clientSecret:'test-only-not-a-real-secret'};
const reserve=()=>new Promise((resolve,reject)=>{const s=createServer();s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));})});
test('HTTP SDK encrypted-session guard, tenant isolation, CSRF, dual control and persistence',async()=>{
 const temp=mkdtempSync(join(tmpdir(),'access-relay-transport-')),port=await reserve(),origin='http://localhost:'+port,secret=randomBytes(32).toString('base64');
 const members={coord:{tenant:'a',role:'coordinator'},review:{tenant:'a',role:'reviewer'},closer:{tenant:'a',role:'closer'},other:{tenant:'b',role:'reviewer'}};
 const membersFile=join(temp,'members.json'),ledgerFile=join(temp,'ledger.json');writeFileSync(membersFile,JSON.stringify(members));
 const env={...process.env,SSOJET_DOMAIN:fake.domain,SSOJET_CLIENT_ID:fake.clientId,SSOJET_CLIENT_SECRET:fake.clientSecret,SSOJET_SESSION_ENCRYPTION_KEY:secret,APP_BASE_URL:origin,PORT:String(port),ACCESS_RELAY_MEMBERS:membersFile,ACCESS_RELAY_LEDGER:ledgerFile,NODE_ENV:'test'};
 const p=spawn(process.execPath,['server.mjs'],{env,stdio:['ignore','pipe','pipe']});
 let stderr='';p.stderr.on('data',x=>stderr+=x);
 try{
  await new Promise((resolve,reject)=>{let timer=setTimeout(()=>reject(Error(stderr||'startup timeout')),8000);p.once('exit',code=>{clearTimeout(timer);reject(Error('server exit '+code+' '+stderr))});p.stdout.on('data',x=>{if(String(x).includes('Access Relay ready')){clearTimeout(timer);resolve()}})});
  const client=new SSOJetClient({...fake,appBaseUrl:origin,sessionSecrets:[secret]});
  const cookie=async sub=>'__ssojet_session='+await client.sealSession({user:{sub,iss:client.config.issuer,role:'forged-admin'},accessToken:'synthetic-access-not-real',idToken:'synthetic-id-not-real',expiresAt:Math.floor(Date.now()/1000)+300});
  async function call(path='/api/reviews',ck=null,body,source=origin){const headers={Accept:'application/json'};if(ck)headers.Cookie=ck;if(body){headers['Content-Type']='application/json';headers.Origin=source}const res=await fetch(origin+path,{method:body?'POST':'GET',headers,...(body?{body:JSON.stringify(body)}:{})});return [res.status,await res.json()]}
  assert.equal((await call())[0],401);assert.equal((await call('/api/reviews','__ssojet_session=malformed'))[0],401);
  const missing=await cookie('unmapped');assert.equal((await call('/api/reviews',missing))[0],403);
  const coord=await cookie('coord'),rev=await cookie('review'),closer=await cookie('closer'),other=await cookie('other');
  const session=await call('/auth/session',coord);assert.equal(session[0],200);assert.equal(session[1].isAuthenticated,true);assert(!JSON.stringify(session[1]).includes('synthetic-access-not-real'));
  let req={action:'request',system:'Marketo Engage',entitlement:'Reporting',reason:'Client handover',risk:'high',expiresAt:new Date(Date.now()+3600000).toISOString()};
  assert.equal((await call('/api/reviews',coord,req,'https://other.invalid'))[0],403);
  let wrongRole=await call('/api/reviews',rev,req);assert.equal(wrongRole[0],403,JSON.stringify(wrongRole));
  const [status,created]=await call('/api/reviews',coord,req);assert.equal(status,200);let id=created.id;
  assert.equal((await call('/api/reviews',other))[1].cases.length,0);
  assert.equal((await call('/api/reviews',other,{id,revision:1,action:'approve',note:'cross-tenant'}))[0],404);
  assert.equal((await call('/api/reviews',coord,{id,revision:1,action:'approve',note:'self'}))[0],403);
  assert.equal((await call('/api/reviews',rev,{id,revision:1,action:'approve',note:'approved by reviewer'}))[0],200);
  assert.equal((await call('/api/reviews',closer,{id,revision:1,action:'close',evidence:'TICKET-234'}))[0],409);
  assert.equal((await call('/api/reviews',closer,{id,revision:2,action:'close',evidence:'TICKET-234'}))[0],200);
  let publicCase=(await call('/api/reviews',coord))[1].cases[0];assert.equal(publicCase.status,'closed');assert.equal(publicCase.trail.length,3);assert.equal(publicCase.requestedBy,undefined);assert.equal(publicCase.reviewer,undefined);
  let stored=JSON.parse(readFileSync(ledgerFile,'utf8'));assert.equal(stored.events.length,3);assert.equal(stored.events.at(-1).evidence,'TICKET-234');assert(!JSON.stringify(stored).includes('synthetic-access'));
 }finally{p.kill();rmSync(temp,{recursive:true,force:true})}
});
