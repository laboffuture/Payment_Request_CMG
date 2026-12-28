import{and,asc,desc,eq,inArray,like,or,sql}from"drizzle-orm";
import{getDb}from"../../../db";
import{auditLogs,paymentReleases,paymentRequests,wfAttachments}from"../../../db/schema";
import{deleteFile}from"../../../lib/storage";
import{companyLock,departmentPeers,hasWriteRole,inCompany,requireAuth}from"../../../lib/auth";
import{emailsForRoles,notify,rolesActingOn}from"../../../lib/notify";
import{FIELD_ORDER,REQUIRED_ON_SAVE,labelFor,ruleFor,isExpenseSubmission}from"../../../lib/payment-fields";
import{checkExpenseLines}from"../../../lib/expense-lines";
import{EXPENSES_BOOKED,FINANCE_STAGES,MANAGEMENT_APPROVAL,MANAGEMENT_SETTING,MANAGEMENT_ROLES,PAID_STAGES,QS_VERIFICATION,approversOf,isQsDepartment,needsManagementApproval}from"../../../lib/payment-stages";
import{PAYMENT_QS}from"../../../lib/roles";
import type{ManagementSetting}from"../../../lib/payment-stages";
import{managementSetting,managementUsers}from"../../../lib/app-settings";
import{rememberVendor}from"../../../lib/vendors";
import type{FieldKey}from"../../../lib/payment-fields";
import{bad,oops,str}from"../../../lib/workforce-api";

/* Payment requests.

   This route used to have no guard at all: an anonymous caller could list every
   request in the group and PATCH any of them to "Payment Released". It is now held to
   the same rule as the rest of the API — a session for every call, and only a
   controlling role may move a request along. Raising a request is deliberately at
   `read` level, because a Requestor is not a write role and raising work of your own
   is not the same as changing somebody else's. */

/* The facts an email about a payment carries, whoever is reading it. The bell shows a
   title and one line; an email has room to say what the request actually is, so the
   reader can judge it without opening anything. Empty values are dropped by the template
   rather than printed as blanks. */
const paymentDetail=(p:{vendor?:string|null;currency?:string|null;amount?:number|null;
  company?:string|null;department?:string|null;nature?:string|null;due?:string|null;
  raisedBy?:string|null;paymentMode?:string|null;utrNumber?:string|null;voucherNumber?:string|null})=>[
  {label:"Vendor",value:String(p.vendor||"")},
  {label:"Amount",value:`${p.currency||""} ${Number(p.amount||0).toLocaleString()}`.trim()},
  {label:"Company",value:[p.company,p.department].filter(Boolean).join(" · ")},
  {label:"Nature",value:String(p.nature||"")},
  {label:"Paid by",value:String(p.paymentMode||"")},
  {label:"Due",value:String(p.due||"")},
  {label:"UTR number",value:String(p.utrNumber||"")},
  {label:"Voucher number",value:String(p.voucherNumber||"")},
  {label:"Raised by",value:String(p.raisedBy||"")}];

/* Two ways to send a request back, and they are not the same thing.
   Query Raised returns it to the person who raised it to correct and resubmit - the same
   request, same number, same trail. Rejected closes it: nothing further happens to it, and
   if the payment is still wanted the requestor raises a new request. */
const QUERY="Query Raised",REJECTED="Rejected";
/* Audit's question for accounts, as opposed to one for the requestor. Accounts answer it
   and the request goes straight back to the audit queue. */
const AUDIT_QUERY="Audit Query";
/* Where audit holds a request. A query raised from one of these came from audit, and the
   requestor's answer goes back to audit rather than through accounts a second time. */
const AUDIT_STAGES=["Pre-Audit Queue","Audit Accepted","Audit Reconfirmation"];
/* Cleared by audit and waiting for finance release. */
const READY="Approved by Auditor – Ready to Release";

/* The flow for a company that needs management approval (Settings -> Payment approvals):
   Request -> Accounts -> Audit -> Management -> Finance. Audit's approval takes the request to
   management, and management's approval takes it to finance release.

   Until December 2026 management came first, before accounts. A request raised then and
   approved by management already goes from audit straight to finance, as it always would
   have - it is never asked for management approval twice. */
type Db=Awaited<ReturnType<typeof getDb>>;
/** Reached management approval from audit: the new order, so approval sends it to finance. */
async function cameFromAudit(db:Db,id:number){
  const[r]=await db.select({id:auditLogs.id}).from(auditLogs).where(and(eq(auditLogs.recordId,id),
    inArray(auditLogs.previousValue,AUDIT_STAGES),like(auditLogs.newValue,`${MANAGEMENT_APPROVAL}%`))).limit(1);
  return!!r}
/** Already approved by management (in either order). */
async function managementApproved(db:Db,id:number){
  const[r]=await db.select({id:auditLogs.id}).from(auditLogs).where(and(eq(auditLogs.recordId,id),
    eq(auditLogs.previousValue,MANAGEMENT_APPROVAL),or(like(auditLogs.newValue,"Submitted%"),like(auditLogs.newValue,`${READY}%`)))).limit(1);
  return!!r}
/* The moves the person who raised a request is emailed about: accepted, queried, accepted
   by audit, approved, paid, rejected. What passes between accounts and audit on the way -
   sent to audit, a query to accounts and its answer, an observation - still reaches their
   bell, but is not worth an email. */
const REQUESTOR_EMAIL=["Accountant Accepted",QUERY,"Audit Accepted",
  "Approved by Auditor – Ready to Release","Payment Released",EXPENSES_BOOKED,REJECTED];

const STATUSES=[QS_VERIFICATION,"Submitted","Requested",REJECTED,QUERY,"Accountant Review","Accountant Accepted",
  "Pre-Audit Queue","Audit Accepted","Audit Query","Audit Rejected","Audit Reconfirmation",
  "Observation - Audit Action","Management Approval","Management Approval: Yes",
  "Management Approval: No","Approved by Auditor – Ready to Release","Finance Queue",
  "Payment Released",EXPENSES_BOOKED,"Reconciliation","Audit Cleared"];

/* Who approves a company's requests for management: the managers an administrator named for
   it (Settings -> Payment approvals), else everyone holding the Management role, else - while
   nobody holds it - the administrators, rather than a request waiting on an empty inbox. */
async function approvers(company:string,setting?:ManagementSetting){
  const named=approversOf(setting||await managementSetting(),company);
  if(named.length){
    const active=(await managementUsers()).map(m=>m.email).filter(e=>named.includes(e.toLowerCase()));
    if(active.length)return{to:active,roles:undefined as string[]|undefined}}
  const managers=await emailsForRoles(["Management"]);
  return managers.length?{to:managers,roles:["Management"]}:{to:await emailsForRoles(["Administrator"]),roles:["Administrator"]}}

/** Whether this reader may decide a request waiting for management: an administrator, a
    manager named for its company, or - when nobody is named - anyone in Management. */
const mayApprove=(setting:ManagementSetting,company:string,actor:{email?:string;roles?:string[]}|null|undefined)=>{
  const roles=actor?.roles||[];
  if(roles.includes("Administrator"))return true;
  const named=approversOf(setting,company);
  return named.length?named.includes((actor?.email||"").toLowerCase()):roles.includes("Management")};

/* A short fingerprint of what the register shows this reader: counts, highest ids and
   latest change times of the tables it is built from, and the reader's scope. Read as one
   small row, never the rows themselves. */
async function registerVersion(db:Awaited<ReturnType<typeof getDb>>,peers:string[]|null,
  lock:Awaited<ReturnType<typeof companyLock>>){
  const[row]=await db.all<{v:string}>(sql`SELECT
    (SELECT COUNT(*)||'.'||COALESCE(MAX(id),0)||'.'||COALESCE(MAX(updated_at),'')||'.'||COALESCE(MAX(last_action_at),'')
       FROM payment_requests)
    ||'|'||(SELECT COUNT(*)||'.'||COALESCE(MAX(id),0) FROM audit_logs)
    ||'|'||(SELECT COUNT(*)||'.'||COALESCE(MAX(id),0) FROM payment_releases)
    ||'|'||COALESCE((SELECT value FROM app_settings WHERE key=${MANAGEMENT_SETTING}),'') AS v`);
  const text=`${row?.v??""}|${peers?peers.slice().sort().join(","):"*"}|${lock?JSON.stringify(lock):"*"}`;
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
  return[...new Uint8Array(digest).slice(0,12)].map(b=>b.toString(16).padStart(2,"0")).join("")}

export async function GET(req:Request){
  try{
    const{actor,response}=await requireAuth(req,"read");
    if(response)return response;
    const peers=await departmentPeers(actor);
    const lock=await companyLock(actor);
    const db=await getDb();
    /* One request's trail - every decision, who took it, when, and the remark with it -
       so the request panel can show the real history rather than a description of one.
       Held to the same scope as the list: a reader who cannot see the request cannot
       read its trail either. */
    const historyOf=Number(new URL(req.url).searchParams.get("history"));
    if(historyOf){
      const[p]=await db.select({raisedBy:paymentRequests.raisedBy,company:paymentRequests.company}).from(paymentRequests)
        .where(eq(paymentRequests.id,historyOf)).limit(1);
      if(!p||(peers&&!peers.includes((p.raisedBy||"").toLowerCase()))||!inCompany(lock,{name:p.company}))
        return bad("Not found",404);
      const history=await db.select().from(auditLogs).where(eq(auditLogs.recordId,historyOf))
        .orderBy(asc(auditLogs.id));
      return Response.json({history});
    }
    /* Has anything the register shows changed since the reader's last copy? Every open tab
       asks once a minute, and reading the whole register each time is what made the
       service's memory climb until it was killed: the local database keeps part of every
       large result it hands back. So the screen sends the version it holds, and a reader
       whose copy is current gets one short row instead of the register. The version
       covers every write the list reflects - a request added, changed or deleted, a step
       on any trail, a payment recorded - and what decides this reader's view of it: their
       scope, their company and the management approvers. */
    const version=await registerVersion(db,peers,lock);
    const since=new URL(req.url).searchParams.get("since");
    if(since&&since===version)return Response.json({unchanged:true,version});
    /* The whole register, newest first, and only then filtered to the reader. Any window
       hides the oldest requests from everybody once the register outgrows it - at 50 a
       requestor's own work vanished, and at 500 the oldest 51 (still awaiting release,
       answers to queries and audit observations among them) could not be found even by
       an administrator searching the request number. */
    const rows=await db.select().from(paymentRequests)
      .orderBy(desc(paymentRequests.id));
    /* A department head's scope is enforced here, not by the screen. Without this the
       whole register is one fetch away for anybody with a session, whatever the menu
       shows. Compared in lower case because addresses are stored as they were typed.
       null means the reader is not scoped at all; an empty list would mean nobody. */
    /* And to the reader's company, when an administrator has limited them to one. */
    const mine=(peers
      ?rows.filter(r=>peers.includes((r.raisedBy||"").toLowerCase()))
      :rows).filter(r=>inCompany(lock,{name:r.company}));
    /* The last remark anybody left, with who left it. lastActionNote is only the most
       recent step's note, and most steps are taken without one - so a request accounts
       had written about arrived in the audit queue showing no remark at all. Status
       changes are logged as "<status> — <remark>", so a remark is whatever follows the
       separator. */
    const latest=new Map<number,{remark:string;by:string}>();
    if(mine.length){
      /* Filtered to the listed requests here rather than with an IN list: five hundred ids
         would pass D1's bound-parameter limit, and a failure here must not empty the list. */
      const ids=new Set(mine.map(r=>r.id));
      const logs=await db.select({recordId:auditLogs.recordId,newValue:auditLogs.newValue,
        actor:auditLogs.actor}).from(auditLogs)
        .where(like(auditLogs.newValue,"% — %")).orderBy(asc(auditLogs.id)).catch(()=>[]);
      for(const l of logs){
        if(!ids.has(l.recordId))continue;
        const remark=l.newValue.slice(l.newValue.indexOf(" — ")+3).trim();
        if(remark)latest.set(l.recordId,{remark,by:l.actor});
      }
    }
    /* When each request was released - the dashboard counts spend by the week money went
       out, not the week it was asked for. From the activity log; the last release wins. */
    const releasedAt=new Map<number,string>();
    if(mine.some(r=>r.status==="Payment Released"||r.status===EXPENSES_BOOKED)){
      const logs=await db.select({recordId:auditLogs.recordId,at:auditLogs.createdAt}).from(auditLogs)
        .where(and(eq(auditLogs.action,"Status changed"),like(auditLogs.newValue,"Payment Released%")))
        .orderBy(asc(auditLogs.id)).catch(()=>[]);
      for(const l of logs)releasedAt.set(l.recordId,String(l.at||""));
    }
    /* The payments made against each request, oldest first - several when it was paid in
       parts. Read whole and grouped here, for the same reason as the trail above. A release
       recorded this way also gives the day the money went out. */
    type Release=typeof paymentReleases.$inferSelect;
    const releases=new Map<number,Release[]>();
    if(mine.some(r=>r.paidAmount>0||r.status==="Payment Released")){
      const ids=new Set(mine.map(r=>r.id));
      const all=await db.select().from(paymentReleases).orderBy(asc(paymentReleases.id)).catch(()=>[] as Release[]);
      for(const r of all)if(ids.has(r.paymentId))(releases.get(r.paymentId)||releases.set(r.paymentId,[]).get(r.paymentId)!).push(r);
      for(const[id,rs]of releases)if(rs.length)releasedAt.set(id,rs.reduce((a,r)=>r.paidOn>a?r.paidOn:a,""));
    }
    /* Whether this reader may decide each request waiting for management, so the screen offers
       Approve only to the managers named for its company. The PATCH checks it again. */
    const setting=mine.some(r=>r.status===MANAGEMENT_APPROVAL)?await managementSetting():null;
    /* Which of those reached management from audit, so the screen says where approval sends them:
       to finance release, or - a request raised before the flow changed - to accounts. */
    const waiting=mine.filter(r=>r.status===MANAGEMENT_APPROVAL).map(r=>r.id);
    const fromAudit=new Set(waiting.length?(await db.select({id:auditLogs.recordId}).from(auditLogs)
      .where(and(inArray(auditLogs.recordId,waiting),inArray(auditLogs.previousValue,AUDIT_STAGES),
        like(auditLogs.newValue,`${MANAGEMENT_APPROVAL}%`)))).map(r=>r.id):[]);
    return Response.json({version,payments:mine.map(r=>({...r,
      canApprove:!!setting&&r.status===MANAGEMENT_APPROVAL&&mayApprove(setting,r.company,actor),
      afterAudit:r.status===MANAGEMENT_APPROVAL&&fromAudit.has(r.id),
      latestRemark:latest.get(r.id)?.remark||"",latestRemarkBy:latest.get(r.id)?.by||"",
      releases:releases.get(r.id)||[],
      releasedAt:r.status==="Payment Released"||r.status===EXPENSES_BOOKED?releasedAt.get(r.id)||r.lastActionAt||"":""}))});
  }catch{return Response.json({payments:[]})}}

export async function POST(req:Request){
  try{
    const{actor,response}=await requireAuth(req,"read");
    if(response)return response;
    const p=(await req.json()) as typeof paymentRequests.$inferInsert&{amount?:number};
    /* An expense submission's amount is the total of its breakup, worked out here rather than
       taken from the browser; any other request carries no breakup and no advance. */
    if(isExpenseSubmission(String(p.nature||""))){
      const{lines,error}=checkExpenseLines((p as {expenseLines?:unknown}).expenseLines);
      if(error)return bad(error,422);
      const advance=Number(p.advance);
      if(String(p.advance??"").trim()===""||!Number.isFinite(advance)||advance<0)
        return bad("Enter the advance amount received (0 if none).",422);
      p.advance=String(Math.round(advance*100)/100);
      p.expenseLines=JSON.stringify(lines);
      p.amount=Math.round(lines.reduce((t,l)=>t+l.amount,0)*100)/100;
    }else{p.expenseLines="";p.advance=""}
    const amount=Number(p.amount);
    /* The beneficiary is not named here any more: whether a request needs one depends on
       its payment type, and the rules below decide it. A statutory payment has no vendor
       to name. What stays is what no rule can express - an amount that is a real number
       above zero. */
    if(!p.company||!Number.isFinite(amount)||amount<=0)
      return bad("A company and an amount above zero are required");
    const lock=await companyLock(actor);
    if(!inCompany(lock,{name:String(p.company)}))
      return bad(`You raise requests for ${lock?.name} only.`,403);
    if(p.status&&STATUSES.indexOf(String(p.status))<0)return bad("Unknown status");

    /* The payment type decides which fields a request must carry. Enforced here as well
       as on the form: a field the type hides is cleared rather than trusted, so a value
       cannot be smuggled in against a type that does not use it. */
    const nature=String(p.nature||"");
    const missing:string[]=[];
    for(const field of REQUIRED_ON_SAVE as FieldKey[]){
      const need=ruleFor(nature,field);
      const raw=(p as Record<string,unknown>)[field];
      const value=String(raw??"").trim();
      if(need==="M"&&!value)missing.push(labelFor(nature,field));
      /* Absent means empty, not missing-from-the-row: vendor, department and currency are
         NOT NULL columns with no default, so a type that asks for none of them - a
         statutory payment has no vendor - would otherwise fail on insert. */
      if(need==="H")(p as Record<string,unknown>)[field]="";
      else if(field!=="amount"&&(raw===undefined||raw===null))(p as Record<string,unknown>)[field]="";
    }
    if(missing.length)
      return bad(`${nature||"This payment type"} needs ${missing.join(", ")}.`,422);
    const db=await getDb();

    /* The request number is the server's to give. The browser used to invent one -
       "PAY-2026-" and a random number between 1050 and 1149 - against a column that must
       be unique, so with two dozen requests already in that range roughly one submission
       in four collided and the insert was refused. The number now follows the highest
       already issued, and a collision between two people submitting at the same moment is
       retried rather than thrown at the requestor. */
    const year=new Date().getFullYear();
    const issued=await db.select({no:paymentRequests.requestNo}).from(paymentRequests);
    let next=issued.reduce((top,r)=>{
      const m=/^PAY-\d{4}-(\d+)$/.exec(r.no||"");
      return m?Math.max(top,Number(m[1])):top},1049)+1;

    /* Every new request goes to the accounts queue, whatever the browser sent. A company an
       administrator has listed under Settings -> Payment approvals (Top Rock Global) reaches
       management after audit, before finance release. */
    /* A Procurement request waits for the payment QS first: Request -> QS -> Accounts -> Audit ->
       Management -> Finance. Every other department goes straight to accounts. */
    const viaQs=isQsDepartment(String(p.department||""));
    const start=viaQs?{status:QS_VERIFICATION,owner:"QS queue"}
      :{status:p.status&&![MANAGEMENT_APPROVAL,QS_VERIFICATION].includes(String(p.status))?p.status:"Submitted",owner:p.owner||"Accountant queue"};
    let payment;
    for(let attempt=0;attempt<6&&!payment;attempt++){
      try{
        [payment]=await db.insert(paymentRequests)
          .values({...p,...start,amount,requestNo:`PAY-${year}-${next}`,raisedBy:actor?.email||""})
          .returning();
      }catch(e){
        const taken=String(e).toLowerCase().includes("unique");
        if(!taken||attempt===5)throw e;
        next++;                       // somebody else took it between the read and the write
      }
    }
    if(!payment)return bad("Could not issue a request number. Please try again.",503);
    await db.insert(auditLogs).values({recordId:payment.id,action:"Payment submitted",
      actor:actor?.name||actor?.email||"system",newValue:payment.status});
    /* A new request waits on accounts - or, from Procurement, on the payment QS. */
    const firstRole=viaQs?PAYMENT_QS:"Accountant";
    await notify(await emailsForRoles([firstRole]),{
      title:viaQs?`New Procurement payment request ${payment.requestNo} for QS verification`:`New payment request ${payment.requestNo}`,
      body:`${payment.vendor} · ${payment.currency} ${Number(payment.amount).toLocaleString()} · raised by ${actor?.name||actor?.email||"a requestor"}`,
      reference:payment.requestNo,detail:paymentDetail(payment),
      action:viaQs?"Verify it and send it to accounts, or query or reject it with a reason."
        :"Accept it into the accounts queue to start, or send it back to the requestor with a reason.",
      module:viaQs?"qsqueue":"payments",recordId:String(payment.id)},actor?.email,[firstRole]);
    /* A vendor the register does not hold yet is added, so the next requestor is offered
       it rather than typing it again - and spelling it differently. */
    await rememberVendor(String(p.vendor||""),actor?.email);
    return Response.json({payment},{status:201});
  }catch(e){return oops(e)}}

export async function PATCH(req:Request){
  try{
    /* Read level here, then the rule below. A requestor is not a write role, but a
       request that was sent back to them is theirs to answer - and answering it is the
       only change they may make, only on their own request, and only back into the
       accounts queue. Everything else still needs a write role. */
    const{actor,response}=await requireAuth(req,"read");
    if(response)return response;
    const{id,status:asked,owner:askedOwner,note,fields}=(await req.json()) as{id:number;status:string;owner?:string;note?:string;fields?:Record<string,unknown>};
    /* Not always what was asked for: a resubmission is routed back to whoever raised the
       query, which the browser does not decide. */
    let status=asked,owner=askedOwner;
    if(!Number.isFinite(Number(id)))return bad("id is required");
    if(STATUSES.indexOf(String(status))<0)return bad("Unknown status");
    const db=await getDb();
    const[old]=await db.select().from(paymentRequests).where(eq(paymentRequests.id,Number(id))).limit(1);
    if(!old)return bad("Not found",404);
    if(!inCompany(await companyLock(actor),{name:old.company}))return bad("Not found",404);

    const ownResubmit=old.status===QUERY&&status==="Submitted"
      &&!!actor?.email&&(old.raisedBy||"")===actor.email;
    /* QS verification. While a Procurement request waits there, only the payment QS (or an
       administrator) may move it: verified on to accounts, queried back to the requestor, or
       rejected. Nobody puts a request into QS verification by hand. */
    const qsMove=old.status===QS_VERIFICATION;
    if(qsMove){
      if(!(actor?.roles||[]).some(r=>r===PAYMENT_QS||r==="Administrator"))
        return bad(`${old.requestNo} is waiting for QS verification.`,403);
      if(!["Submitted",QUERY,REJECTED].includes(String(status)))
        return bad("From QS verification a request is verified, queried or rejected.",422);
      if(status==="Submitted")owner="Accountant queue";
    }
    if(status===QS_VERIFICATION)
      return bad("A request reaches QS verification when it is raised, not by hand.",422);
    /* The person who raised it, asking to resubmit a request that is no longer waiting on
       them - usually a second click after the first had already worked. Said as it is,
       rather than as a question of role. */
    if(!qsMove&&!hasWriteRole(actor?.roles)&&!ownResubmit&&status==="Submitted"
      &&!!actor?.email&&(old.raisedBy||"").toLowerCase()===actor.email.toLowerCase())
      return bad(old.status===REJECTED
        ?"This request was rejected and is closed. Raise a new request instead."
        :`${old.requestNo} is not waiting on you - it is at "${old.status}". Reload the page to see where it is now.`,409);
    if(!qsMove&&!hasWriteRole(actor?.roles)&&!ownResubmit)
      return bad("Your role cannot change this data.",403);
    /* Management approval. While a request waits there, only management (or an
       administrator) may move it, only to approve it, query the requestor or reject it - and
       never the person who raised it. Approval sends it to finance release when it came from
       audit, or to accounts when it was raised before the flow changed. Nobody puts a request
       into management approval by hand: audit's approval takes it there, or a resubmission
       returns it there. */
    if(old.status===MANAGEMENT_APPROVAL&&!(ownResubmit)){
      const setting=await managementSetting();
      if(!(actor?.roles||[]).some(r=>MANAGEMENT_ROLES.includes(r))||!mayApprove(setting,old.company,actor))
        return bad(approversOf(setting,old.company).length
          ?`${old.requestNo} is approved by the managers named for ${old.company}.`
          :`${old.requestNo} is waiting for management approval.`,403);
      if(![ "Submitted",READY,QUERY,REJECTED].includes(String(status)))
        return bad("From management approval a request is approved, queried or rejected.",422);
      if((old.raisedBy||"").toLowerCase()===(actor?.email||"").toLowerCase())
        return bad("You raised this request, so someone else in management must approve it.",403);
      if(status==="Submitted"||status===READY){
        if(await cameFromAudit(db,old.id)){status=READY;owner="Accounts & Finance"}
        else{status="Submitted";owner="Accountant queue"}}
    }
    if(status===MANAGEMENT_APPROVAL&&old.status!==MANAGEMENT_APPROVAL)
      return bad("A request reaches management approval from audit, not by hand.",422);
    /* Audit's approval. For a company that needs management approval it goes to management,
       not straight to finance - unless management approved it already (raised before the
       flow changed, when management came first). */
    if(status===READY&&old.status!==MANAGEMENT_APPROVAL
      &&needsManagementApproval(old.company,await managementSetting())&&!(await managementApproved(db,old.id))){
      status=MANAGEMENT_APPROVAL;owner="Management"}
    /* A rejection is final. Only an administrator can move a rejected request again - to
       undo a rejection made in error - and nobody can resubmit one. */
    if(old.status===REJECTED&&!(actor?.roles||[]).includes("Administrator"))
      return bad("This request was rejected and is closed. Raise a new request instead.",409);
    /* At finance release, and after the payment is released, only an administrator may
       reject it - and a paid request moves nowhere else. */
    if(status===REJECTED&&[...FINANCE_STAGES,...PAID_STAGES].includes(old.status)
      &&!(actor?.roles||[]).includes("Administrator"))
      return bad(`${old.requestNo} is at "${old.status}" - only an administrator can reject it now.`,403);
    /* Both ends of a return have to say something. A query or rejection must say what is
       wrong, and the resubmission must say what was done about it - otherwise accounts
       reopens the request knowing only that it came back. The original reason stays on
       the record beside the reply until the next decision is taken. */
    const remark=str(note).trim().slice(0,1000);
    const isResubmit=old.status===QUERY&&status==="Submitted";
    if(status===QUERY&&remark.length<5)
      return bad("Say what the requestor needs to correct before resubmitting.",422);
    if(status===REJECTED&&remark.length<5)
      return bad("Give a reason for the rejection so the requestor knows why it was closed.",422);
    if(status===AUDIT_QUERY&&remark.length<5)
      return bad("Say what audit needs accounts to clarify.",422);
    if(old.status===AUDIT_QUERY&&status==="Pre-Audit Queue"&&remark.length<5)
      return bad("Answer audit's query before sending the request back to audit.",422);
    if(isResubmit){
      const[asking]=await db.select({previousValue:auditLogs.previousValue}).from(auditLogs)
        .where(and(eq(auditLogs.recordId,Number(id)),eq(auditLogs.action,"Query raised to requestor")))
        .orderBy(desc(auditLogs.id)).limit(1);
      if(asking&&AUDIT_STAGES.includes(asking.previousValue)){status="Pre-Audit Queue";owner="Audit queue"}
      /* Queried by the QS: the answer goes back to the QS. */
      else if(asking&&asking.previousValue===QS_VERIFICATION){status=QS_VERIFICATION;owner="QS queue"}
      /* Queried by management: the answer goes back to management, not past it. */
      else if(asking&&asking.previousValue===MANAGEMENT_APPROVAL){status=MANAGEMENT_APPROVAL;owner="Management"}
    }
    if(isResubmit&&remark.length<5)
      return bad("Say what you corrected, so accounts can see what changed.",422);

    /* A returned request can be corrected, not only re-sent with a note. What sends one
       back is usually a wrong figure or a missing invoice, so a resubmission that could
       not change them would be theatre.

       Held to the same rules as raising one: only the person who raised it, only while it
       is back with them, and only the fields the form itself offers. The request number,
       who raised it, the status and the owner are not in that list and cannot be reached
       from here. Every field the type hides is cleared rather than trusted, and every
       field it demands is checked again - the browser is not the authority on either. */
    const sent=fields&&typeof fields==="object"?fields:null;
    /* Declared before either path fills them: the TDS branch below and the requestor's
       correction after it both write here, and whichever comes first must not find them
       undeclared. */
    const edits:Record<string,string|number>={};
    const changed:[FieldKey,string,string][]=[];
    /* Accounts record TDS while a request is with them. This is deliberately its own
       narrow path rather than an extension of the requestor's correction: that one lets
       the raiser rewrite any field its payment type asks for, and an accountant must not
       be able to reach a vendor or an amount through it. Only these three keys, only a
       write role, and only while the request is actually in the accounts queue. */
    const TDS_KEYS=["tds","tdsPercent","tdsValue"];
    /* Verification, not acceptance. TDS is asked for where accounts do the checking, so
       the server accepts it only from there - the acceptance step no longer offers the
       field and must not be able to write it either. It is accepted again where accounts
       answer audit - a query or an observation - since the answer is often a corrected
       TDS; the change is logged field by field like any other. */
    const ACCOUNTS_STAGES=["Accountant Accepted","Accountant Review","Audit Query","Observation - Audit Action"];
    const tdsOnly=!!sent&&Object.keys(sent).length>0
      &&Object.keys(sent).every(k=>TDS_KEYS.includes(k));
    if(tdsOnly&&sent){
      if(!hasWriteRole(actor?.roles))return bad("Your role cannot record TDS.",403);
      if(!ACCOUNTS_STAGES.includes(old.status))
        return bad("TDS is recorded while a request is with accounts.",422);
      const applies=String(sent.tds??"").trim();
      if(applies!=="Yes"&&applies!=="No")
        return bad("Say whether TDS applies before accepting the request.",422);
      if(applies==="No"){edits.tds="No";edits.tdsPercent="";edits.tdsValue=""}
      else{
        const pct=Number(String(sent.tdsPercent??"").trim());
        const val=Number(String(sent.tdsValue??"").trim());
        if(!Number.isFinite(pct)||pct<=0||pct>100)
          return bad("Enter a TDS percentage between 0 and 100.",422);
        if(!Number.isFinite(val)||val<=0)
          return bad("Enter a TDS value above zero.",422);
        if(val>Number(old.amount))
          return bad("TDS cannot be more than the amount of the request.",422);
        edits.tds="Yes";edits.tdsPercent=String(pct);edits.tdsValue=String(val);
      }
      for(const k of TDS_KEYS){
        const before=String((old as Record<string,unknown>)[k]??"");
        const after=String(edits[k]??"");
        if(before!==after)changed.push([k as FieldKey,before||"(empty)",after||"(empty)"]);
      }
    }
    /* Releasing carries the bank's reference for the payment. Its own narrow path, like
       TDS: only this key, only a write role, only when marking the request released. */
    const releaseOnly=!!sent&&Object.keys(sent).length>0&&Object.keys(sent).every(k=>k==="utrNumber");
    if(releaseOnly&&sent){
      if(!hasWriteRole(actor?.roles))return bad("Your role cannot release payments.",403);
      if(status!=="Payment Released")return bad("The UTR number is recorded when the payment is released.",422);
      const utr=str(sent.utrNumber).trim().slice(0,60);
      if(utr!==(old.utrNumber||"")){edits.utrNumber=utr;changed.push(["utrNumber" as FieldKey,old.utrNumber||"",utr])}
    }
    /* A payment is released with its UTR number: without the bank's reference there is
       nothing to reconcile the payment against. */
    if(status==="Payment Released"&&old.status!=="Payment Released"&&!String(edits.utrNumber??old.utrNumber??"").trim())
      return bad("Enter the UTR number to release the payment.",422);
    /* Booking it as an expense instead of paying it: the other way finance closes a request
       at release. It carries the accounts voucher number, as a release carries the UTR,
       and is only taken from the finance release stage. */
    const bookOnly=!!sent&&Object.keys(sent).length>0&&Object.keys(sent).every(k=>k==="voucherNumber");
    if(bookOnly&&sent){
      if(!hasWriteRole(actor?.roles))return bad("Your role cannot book expenses.",403);
      if(status!==EXPENSES_BOOKED)return bad("The voucher number is recorded when the expense is booked.",422);
      const voucher=str(sent.voucherNumber).trim().slice(0,60);
      if(voucher!==(old.voucherNumber||"")){edits.voucherNumber=voucher;changed.push(["voucherNumber" as FieldKey,old.voucherNumber||"",voucher])}
    }
    if(status===EXPENSES_BOOKED&&old.status!==EXPENSES_BOOKED){
      if(!FINANCE_STAGES.includes(old.status))
        return bad(`${old.requestNo} is at "${old.status}" - an expense is booked from finance release.`,422);
      if(Number(old.paidAmount)>0)
        return bad(`Part of ${old.requestNo} has already been paid - release the rest instead of booking it as an expense.`,422);
      if(!String(edits.voucherNumber??old.voucherNumber??"").trim())
        return bad("Enter the voucher number to book the expense.",422);
    }
    if(sent&&!tdsOnly&&!releaseOnly&&!bookOnly){
      if(!ownResubmit)
        return bad("Only the person who raised a returned request can correct it.",403);
      const nature=String(sent.nature??old.nature??"");
      for(const key of FIELD_ORDER){
        if(!(key in sent))continue;
        /* An expense submission's total comes from its breakup, which a correction does not
           change - nor may the type be switched to or from one, which would strand it. */
        if(key==="amount"&&isExpenseSubmission(nature))continue;
        if(key==="nature"&&isExpenseSubmission(String(sent.nature??""))!==isExpenseSubmission(String(old.nature??"")))
          return bad("An expense submission cannot be changed to another type, or another type to one. Raise a new request instead.",422);
        if(key==="advance"&&isExpenseSubmission(nature)){
          const n=Number(String(sent.advance??"").trim());
          if(String(sent.advance??"").trim()===""||!Number.isFinite(n)||n<0)
            return bad("Enter the advance amount received (0 if none).",422);
        }
        const need=ruleFor(nature,key);
        const value=need==="H"?"":String(sent[key]??"").trim();
        if(need==="M"&&!value)
          return bad(`${labelFor(nature,key)} is required for ${nature||"this payment type"}.`,422);
        const before=String((old as Record<string,unknown>)[key]??"");
        if(key==="amount"){
          const n=Number(value);
          if(!Number.isFinite(n)||n<=0)return bad("Enter an amount above zero.",422);
          if(n!==Number(old.amount)){edits.amount=n;changed.push([key,before,String(n)])}
          continue;
        }
        if(value!==before){edits[key]=value;changed.push([key,before,value])}
      }
    }
    /* Queried by management after audit and resubmitted with a figure changed: audit has not seen
       the change, so the request goes through accounts and audit again rather than back to
       management alone. Resubmitted with nothing changed, it returns to management. */
    if(isResubmit&&status===MANAGEMENT_APPROVAL&&changed.length&&await cameFromAudit(db,old.id)){
      status="Submitted";owner="Accountant queue"}
    const now=new Date().toISOString();
    /* The rejection columns carry the reason for either kind of return; the status says
       which it was. */
    const rejectionFields=status===REJECTED||status===QUERY
      ?{rejectionNote:remark,rejectedBy:actor?.name||actor?.email||"",rejectedAt:now,
        resubmitNote:"",resubmittedAt:""}
      :isResubmit
      ?{resubmitNote:remark,resubmittedAt:now}
      :old.status===REJECTED||old.status===QUERY
      ?{rejectionNote:"",rejectedBy:"",rejectedAt:"",resubmitNote:"",resubmittedAt:""}:{};
    const[payment]=await db.update(paymentRequests)
      /* Who moved it on and what they said, kept on the request so the queue can show it
         without reading the trail once per row. */
      .set({status,owner:str(owner,old.owner).slice(0,120),updatedAt:now,
        lastActionBy:actor?.name||actor?.email||"",lastActionNote:remark,lastActionAt:now,...edits,
        ...rejectionFields})
      .where(eq(paymentRequests.id,Number(id))).returning();
    await db.insert(auditLogs).values({recordId:Number(id),
      action:status===REJECTED?"Rejected with remarks"
        :status===QUERY?"Query raised to requestor"
        :isResubmit?"Corrected and resubmitted":"Status changed",
      actor:actor?.name||actor?.email||"system",previousValue:old.status,
      newValue:remark?`${status} — ${remark}`:status});
    /* One row per field that moved. The note is the requestor's account of what they
       corrected; these are the record of it. Without them a figure could change between a
       rejection and the resubmission with nothing on the trail to show it, which would
       leave the rejection worth very little. */
    const effective=String(edits.nature??old.nature??"");
    for(const[field,before,after]of changed)
      await db.insert(auditLogs).values({recordId:Number(id),
        action:(field as string)==="utrNumber"?"UTR number recorded"
          :(field as string)==="voucherNumber"?"Voucher number recorded":`Corrected ${labelFor(effective,field)}`,
        actor:actor?.name||actor?.email||"system",
        previousValue:before||"(empty)",newValue:after||"(empty)"});
    /* Tell whoever the request now waits on, and keep the person who raised it informed
       of every move - a rejection most of all, with the reason. */
    /* Management may have nobody in it yet; the administrators are asked instead. */
    const mgmt=status===MANAGEMENT_APPROVAL?await approvers(payment.company):null;
    const waitingOn=mgmt?mgmt.roles||["Management"]:status===QS_VERIFICATION?[PAYMENT_QS]:rolesActingOn(status);
    if(waitingOn.length)await notify(mgmt?mgmt.to:await emailsForRoles(waitingOn),{
      title:status===AUDIT_QUERY?`${payment.requestNo}: audit has a query for accounts`
        :`${payment.requestNo} is waiting for ${waitingOn[0]==="Finance"?"release":waitingOn[0]==="Auditor"?"audit":status===MANAGEMENT_APPROVAL?"management approval":status===QS_VERIFICATION?"QS verification":"accounts"}`,
      body:`${payment.vendor} · ${payment.currency} ${Number(payment.amount).toLocaleString()} · ${status}`,
      /* The roles decide where the email goes, not whether one is sent: audit has a group
         address, everybody else is written to individually. */
      reference:payment.requestNo,detail:paymentDetail(payment),
      action:status===AUDIT_QUERY?"Audit has a query about this request. Answer it and send the request back to audit."
        :waitingOn[0]==="Finance"?"Release the approved amount and attach the payment proof."
        :waitingOn[0]==="Auditor"?"Accept it from the audit queue and verify the documents."
        :status===MANAGEMENT_APPROVAL&&old.status===QUERY?"The requestor has answered your query. Approve it, or query or reject it."
        :status===MANAGEMENT_APPROVAL?"Audit has cleared this request. Approve it to send it to finance for release, or query or reject it."
        :status===QS_VERIFICATION?"The requestor has answered your query. Verify it and send it to accounts, or query or reject it."
        :"Pick it up from the accounts queue.",
      module:status===QS_VERIFICATION?"qsqueue":"payments",recordId:String(payment.id)},actor?.email,waitingOn);
    const approvedByManagement=old.status===MANAGEMENT_APPROVAL&&(status==="Submitted"||status===READY);
    const verifiedByQs=old.status===QS_VERIFICATION&&status==="Submitted";
    await notify([old.raisedBy||""],{
      title:verifiedByQs?`${payment.requestNo} verified by QS - now with accounts`
        :approvedByManagement?`${payment.requestNo} approved by management - now with ${status===READY?"finance for release":"accounts"}`
        :status===QUERY?`${payment.requestNo}: query raised - please correct and resubmit`
        :status===REJECTED?`${payment.requestNo} was rejected`
        :`Your request ${payment.requestNo}: ${status}`,
      body:remark||`${payment.vendor} · ${payment.currency} ${Number(payment.amount).toLocaleString()}`,
      /* The requestor's own copy. A query or a rejection is the one that matters most, so
         it is marked as such and says plainly what to do about it. */
      reference:payment.requestNo,detail:paymentDetail(payment),
      tone:status===QUERY||status===REJECTED?"warning":status==="Payment Released"||status===EXPENSES_BOOKED?"good":"normal",
      action:status===QUERY
        ?"Open the request, correct what is noted above, say what you changed, and resubmit it."
        :status===REJECTED
        ?"This request is closed and cannot be resubmitted. If the payment is still needed, raise a new request."
        :status==="Payment Released"||status===EXPENSES_BOOKED?"Nothing further is needed from you."
        :"No action is needed from you yet; this is where the request has reached.",
      email:REQUESTOR_EMAIL.includes(status)||approvedByManagement,
      module:"payments",recordId:String(payment.id)},actor?.email);
    return Response.json({payment});
  }catch(e){return oops(e)}}

/* Deleting a payment request is an administrator's action alone. The workflow otherwise
   only ever moves a request forward, and rejecting one leaves the record and its trail
   intact - which is the point of an audit system. This exists for a request raised in
   error, so its documents go with it rather than being orphaned in storage, and the
   deletion is itself written to the trail.

   requireAuth's "admin" level admits Audit Head as well, so the role is checked
   explicitly here: this is Administrator only. */
export async function DELETE(req:Request){
  try{
    const{actor,response}=await requireAuth(req,"admin");
    if(response)return response;
    if(!(actor?.roles||[]).includes("Administrator"))
      return bad("Only an administrator can delete a payment request.",403);
    const id=Number(new URL(req.url).searchParams.get("id"));
    if(!Number.isFinite(id)||id===0)return bad("A numeric id is required");
    const db=await getDb();
    const [row]=await db.select().from(paymentRequests).where(eq(paymentRequests.id,id)).limit(1);
    if(!row)return bad("Not found",404);

    // the documents attached to it, out of object storage as well as the table
    const files=await db.select().from(wfAttachments)
      .where(and(eq(wfAttachments.entityType,"payment"),eq(wfAttachments.entityId,String(id))));
    for(const f of files){
      try{await deleteFile(f.storageKey)}catch{}
      await db.delete(wfAttachments).where(eq(wfAttachments.id,f.id));
    }
    await db.delete(paymentRequests).where(eq(paymentRequests.id,id));
    await db.insert(auditLogs).values({recordId:id,action:"Payment request deleted",
      actor:actor?.name||actor?.email||"system",
      previousValue:`${row.requestNo} · ${row.vendor} · ${row.currency} ${row.amount}`,
      newValue:`deleted with ${files.length} document(s)`});
    return Response.json({deleted:true,requestNo:row.requestNo,documents:files.length});
  }catch(e){return oops(e)}}
