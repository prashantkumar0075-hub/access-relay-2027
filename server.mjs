import express from 'express';
import {ssojet,requiresAuth} from '@ssojet/express';
import {readFileSync,writeFileSync,renameSync,mkdirSync,existsSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {actorFor,empty,verifyLedger,readCases,presentCases,act,metrics,GateError} from './core.mjs';
for(const k of ['SSOJET_DOMAIN','SSOJET_CLIENT_ID','SSOJET_CLIENT_SECRET','SSOJET_SESSION_ENCRYPTION_KEY','APP_BASE_URL'])if(!process.env[k]){console.error('Missing required SSOJet/URL configuration; refusing to start authenticated service.');process.exit(1)}
const base=new URL(process.env.APP_BASE_URL);if(process.env.NODE_ENV==='production'&&base.protocol!=='https:')throw Error('Production requires HTTPS');
const membersPath=resolve(process.env.ACCESS_RELAY_MEMBERS||'private/members.json');
const ledgerPath=resolve(process.env.ACCESS_RELAY_LEDGER||'private/ledger.json');
if(!existsSync(membersPath))throw Error('Configure server-owned membership map before starting.');
const members=JSON.parse(readFileSync(membersPath,'utf8'));
mkdirSync(dirname(ledgerPath),{recursive:true});
let ledger=existsSync(ledgerPath)?JSON.parse(readFileSync(ledgerPath,'utf8')):empty();verifyLedger(ledger);
const app=express();app.disable('x-powered-by');
app.use((req,res,next)=>{res.set('Cache-Control','no-store');res.set('X-Content-Type-Options','nosniff');res.set('Referrer-Policy','no-referrer');res.set('Content-Security-Policy',"default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");next()});
app.use(ssojet({logout:{allowGet:false}}));
app.use(express.json({limit:'16kb'}));
app.use(express.static('public',{index:'index.html',dotfiles:'deny'}));
app.use('/api',requiresAuth(),(req,res,next)=>{
 try{req.relayActor=actorFor(req.ssojet.user,members);next()}catch(e){next(e)}
});
app.get('/api/reviews',(req,res,next)=>{try{const cases=presentCases(ledger,req.relayActor);res.json({actor:req.relayActor.role,cases,metrics:metrics(cases)})}catch(e){next(e)}});
app.post('/api/reviews',(req,res,next)=>{
 try{
  if(req.get('origin')!==base.origin)throw new GateError('ORIGIN','Same-origin request required.',403);
  const candidate=structuredClone(ledger);let result=act(candidate,req.relayActor,req.body);
  const tmp=ledgerPath+'.tmp';writeFileSync(tmp,JSON.stringify(candidate,null,2),{mode:0o600});renameSync(tmp,ledgerPath);ledger=candidate;res.json(result);
 }catch(e){next(e)}
});
app.use((err,req,res,next)=>{let code=err instanceof GateError?err.status:500;res.status(code).json({error:err instanceof GateError?err.code:'SERVER',message:err instanceof GateError?err.message:'Request failed safely.'})});
app.listen(Number(process.env.PORT||3000),'0.0.0.0',()=>console.log('Access Relay ready; SSOJet authentication required.'));
