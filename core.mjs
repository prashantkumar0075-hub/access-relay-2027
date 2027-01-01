import {createHash,randomUUID} from 'node:crypto';
export class GateError extends Error {constructor(code,message,status=400){super(message);this.code=code;this.status=status}}
const fail=(c,m,s)=>{throw new GateError(c,m,s)};
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const text=(v,max,label)=>{if(typeof v!=='string'||!v.trim()||v.length>max||/[\u0000-\u001f]/.test(v))fail('INPUT',label+' is invalid');return v.trim()};
const roles=['coordinator','reviewer','closer'];
const systems=['Salesforce CRM','Marketo Engage','Marketing Cloud','Other SaaS'];
export function actorFor(claim,members){
 if(!claim||typeof claim.sub!=='string'||!claim.sub)fail('UNAUTHENTICATED','Sign in with SSOJet.',401);
 const m=Object.hasOwn(members,claim.sub)?members[claim.sub]:null;
 if(!m||!roles.includes(m.role)||typeof m.tenant!=='string'||!m.tenant)fail('NO_MEMBERSHIP','Your identity has no configured workspace membership.',403);
 return {sub:claim.sub,tenant:m.tenant,role:m.role};
}
export const empty=()=>({schema:1,events:[]});
export function verifyLedger(l){
 if(!l||l.schema!==1||!Array.isArray(l.events))fail('CORRUPT','Invalid audit ledger',503);
 let prev='GENESIS';
 for(let i=0;i<l.events.length;i++){const {digest,...e}=l.events[i];if(e.seq!==i+1||e.prev!==prev||digest!==hash(e))fail('CORRUPT','Audit chain integrity failure; no changes accepted.',503);prev=digest;}
 return true;
}
function append(l,e,now){
 const item={seq:l.events.length+1,prev:l.events.at(-1)?.digest||'GENESIS',at:new Date(now).toISOString(),...e};
 l.events.push({...item,digest:hash(item)});
}
export function readCases(l,actor,now=Date.now()){
 verifyLedger(l);const map=new Map();
 for(const e of l.events.filter(e=>e.tenant===actor.tenant)){
  if(e.action==='request')map.set(e.id,{id:e.id,system:e.system,entitlement:e.entitlement,reason:e.reason,requestedBy:e.actor,expiresAt:e.expiresAt,risk:e.risk,status:'requested',revision:1,reviewer:null,evidence:null,eventCount:1});
  else {const c=map.get(e.id);if(!c)fail('CORRUPT','Orphan event',503);c.revision++;c.eventCount++;if(e.action==='approve'){c.status='approved';c.reviewer=e.actor;}else if(e.action==='reject'){c.status='rejected';}else if(e.action==='close'){c.status='closed';c.evidence=e.evidence;} }
 }
 return [...map.values()].map(c=>({...c,expired:['requested','approved'].includes(c.status)&&Date.parse(c.expiresAt)<=now}));
}
export function act(l,actor,input,now=Date.now()){
 verifyLedger(l);
 if(!actor||!roles.includes(actor.role)||typeof actor.tenant!=='string'||typeof actor.sub!=='string')fail('FORBIDDEN','Invalid actor',403);
 if(!input||typeof input!=='object'||Array.isArray(input))fail('INPUT','Action body required');
 const a=input.action;
 if(a==='request'){
  if(actor.role!=='coordinator')fail('ROLE','Only the coordinator can open access review.',403);
  const system=text(input.system,60,'System');if(!systems.includes(system))fail('INPUT','Choose a listed system');
  const entitlement=text(input.entitlement,100,'Entitlement');const reason=text(input.reason,240,'Reason');
  if(!['standard','high'].includes(input.risk))fail('INPUT','Invalid risk class');
  const expire=Date.parse(input.expiresAt);if(!Number.isFinite(expire)||expire<=now||expire-now>30*86400000)fail('EXPIRY','Expiry must be a future time within 30 days.');
  const id=randomUUID();
  append(l,{action:a,id,tenant:actor.tenant,actor:actor.sub,system,entitlement,reason,risk:input.risk,expiresAt:new Date(expire).toISOString()},now);
  return {id,revision:1};
 }
 const c=readCases(l,actor,now).find(c=>c.id===input.id);
 if(!c)fail('NOT_FOUND','Review not found in your workspace.',404);
 if(!Number.isSafeInteger(input.revision)||input.revision!==c.revision)fail('STALE','This record changed. Refresh before acting.',409);
 if(c.expired)fail('EXPIRED','Review has expired. Open a new request.',409);
 if(a==='approve'||a==='reject'){
   if(actor.role!=='reviewer'||actor.sub===c.requestedBy)fail('DUAL_CONTROL','An independent reviewer must decide.',403);
   if(c.status!=='requested')fail('STATE','Only requested reviews can be decided.',409);
   const note=text(input.note,240,'Review rationale');
   append(l,{action:a,id:c.id,tenant:actor.tenant,actor:actor.sub,note},now);
 }else if(a==='close'){
   if(actor.role!=='closer'||actor.sub===c.requestedBy||actor.sub===c.reviewer)fail('DUAL_CONTROL','A separate closer must verify evidence.',403);
   if(c.status!=='approved')fail('STATE','Only approved reviews can be closed.',409);
   const evidence=text(input.evidence,240,'Closure evidence reference');
   if(!/^(?:TICKET|AUDIT|CASE)-[A-Z0-9-]{3,40}$/i.test(evidence))fail('EVIDENCE','Use a ticket reference such as TICKET-1234, not a secret or customer record.');
   append(l,{action:a,id:c.id,tenant:actor.tenant,actor:actor.sub,evidence},now);
 }else fail('ACTION','Unsupported action');
 return {id:c.id,revision:c.revision+1};
}
export function metrics(cases){
 return {open:cases.filter(c=>c.status==='requested'&&!c.expired).length,approved:cases.filter(c=>c.status==='approved'&&!c.expired).length,expired:cases.filter(c=>c.expired).length,closed:cases.filter(c=>c.status==='closed').length,highOpen:cases.filter(c=>c.risk==='high'&&['requested','approved'].includes(c.status)).length}
}

/** Tenant-scoped judge-facing presentation. Internal identity subjects and tokens never leave this endpoint. */
export function presentCases(l,actor,now=Date.now()){
 const cases=readCases(l,actor,now), trails=new Map();
 for(const e of l.events){if(e.tenant!==actor.tenant)continue;const t=trails.get(e.id)||[];t.push({action:e.action,at:e.at,revision:t.length+1,role:e.action==='request'?'Coordinator':e.action==='close'?'Closer':'Reviewer'});trails.set(e.id,t);}
 return cases.map(({requestedBy,reviewer,...c})=>({...c,trail:trails.get(c.id)||[]}));
}
