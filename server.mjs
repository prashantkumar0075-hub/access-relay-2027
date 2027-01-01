import express from 'express';
import {ssojet,requiresAuth} from '@ssojet/express';
import {readFileSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import pg from 'pg';
import {fileStore,sqlStore} from './storage.mjs';
import {actorFor,presentCases,act,metrics,GateError} from './core.mjs';
for(const k of ['SSOJET_DOMAIN','SSOJET_CLIENT_ID','SSOJET_CLIENT_SECRET','SSOJET_SESSION_ENCRYPTION_KEY','APP_BASE_URL'])if(!process.env[k]){console.error('Missing required SSOJet/URL configuration; refusing to start authenticated service.');process.exit(1)}
const base=new URL(process.env.APP_BASE_URL);if(process.env.NODE_ENV==='production'&&base.protocol!=='https:')throw Error('Production requires HTTPS');
const membersPath=resolve(process.env.ACCESS_RELAY_MEMBERS||'private/members.json');
const ledgerPath=resolve(process.env.ACCESS_RELAY_LEDGER||'private/ledger.json');
if(!process.env.ACCESS_RELAY_MEMBERS_JSON&&!existsSync(membersPath))throw Error('Configure server-owned membership map before starting.');
const members=JSON.parse(process.env.ACCESS_RELAY_MEMBERS_JSON||readFileSync(membersPath,'utf8'));
if(process.env.NODE_ENV==='production'&&!process.env.ACCESS_RELAY_DATABASE_URL)throw Error('Hosted service requires durable PostgreSQL storage.');
let store;
if(process.env.ACCESS_RELAY_DATABASE_URL){
 const url=new URL(process.env.ACCESS_RELAY_DATABASE_URL);
 if(!['postgres:','postgresql:'].includes(url.protocol))throw Error('Invalid database configuration');
 if(process.env.NODE_ENV==='production'&&(url.searchParams.get('sslmode')!=='verify-full'||[...url.searchParams.keys()].some(k=>k!=='sslmode')))throw Error('Database requires certificate-verified TLS');
 const pool=new pg.Pool({connectionString:url.href,max:3,connectionTimeoutMillis:10000,idleTimeoutMillis:20000});
 pool.on('error',()=>console.error('Database connection lost; waiting for the next authorized request.'));
 store=await sqlStore(pool);
}else store=fileStore(ledgerPath);
const app=express();app.disable('x-powered-by');
app.use((req,res,next)=>{res.set('Cache-Control','no-store');res.set('X-Content-Type-Options','nosniff');res.set('Referrer-Policy','no-referrer');res.set('Content-Security-Policy',"default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");next()});
app.use(ssojet({logout:{allowGet:false}}));
app.use(express.json({limit:'16kb'}));
app.use(express.static('public',{index:'index.html',dotfiles:'deny'}));
app.use('/api',requiresAuth(),(req,res,next)=>{
 try{req.relayActor=actorFor(req.ssojet.user,members);next()}catch(e){next(e)}
});
app.get('/api/reviews',async(req,res,next)=>{try{const cases=presentCases(await store.read(),req.relayActor);res.json({actor:req.relayActor.role,cases,metrics:metrics(cases)})}catch(e){next(e)}});
app.post('/api/reviews',async(req,res,next)=>{
 try{
  if(req.get('origin')!==base.origin)throw new GateError('ORIGIN','Same-origin request required.',403);
  const result=await store.mutate(candidate=>act(candidate,req.relayActor,req.body));res.json(result);
 }catch(e){next(e)}
});
app.use((err,req,res,next)=>{let code=err instanceof GateError?err.status:500;res.status(code).json({error:err instanceof GateError?err.code:'SERVER',message:err instanceof GateError?err.message:'Request failed safely.'})});
app.listen(Number(process.env.PORT||3000),'0.0.0.0',()=>console.log('Access Relay ready; SSOJet authentication required.'));
