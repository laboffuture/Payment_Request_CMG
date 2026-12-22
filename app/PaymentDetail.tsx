"use client";
import{BudgetBox}from"./JobBudget";
import{PAYMENT_QS,actsAsRequestor}from"../lib/roles";
import{DEPT_PRIORITIES,DEPT_PRIORITY_ROLES,EXPENSES_BOOKED,FINANCE_STAGES,PAID_STAGES,QS_VERIFICATION,paidOf,priorityOpen,remainingOf,stageIndexFor,stagesFor}from"../lib/payment-stages";
import type{PartPayment}from"../lib/payment-stages";
import{FIELD_ORDER,labelFor,ruleFor,fieldsFor,choicesFor,isExpenseSubmission}from"../lib/payment-fields";
import{ExpenseBreakupView}from"./ExpenseBreakup";
import{payableToEmployee,readExpenseLines}from"../lib/expense-lines";
import type{FieldKey}from"../lib/payment-fields";
import{useEffect,useMemo,useState}from"react";
import{AlertTriangle,Check,Clock3,FileCheck2,HelpCircle,Paperclip,ShieldCheck,X}from"lucide-react";
import Attachments,{asDataUrl,type Attachment}from"./Attachments";
import{stamp as stampAt}from"../lib/stamp";
import{distinct,jobFor}from"../lib/jobs";
import type{Job}from"../lib/jobs";
type Payment={advance?:string;expenseLines?:string;canApprove?:boolean;afterAudit?:boolean;jbCode?:string;projectCode?:string;invoiceNumber?:string;invoiceDate?:string;paymentTerms?:string;period?:string;extra?:string;tds?:string;nature?:string;poNumber?:string;resubmitNote?:string;resubmittedAt?:string;rejectionNote?:string;rejectedBy?:string;rejectedAt?:string;raisedBy?:string;tdsPercent?:string;tdsValue?:string;
  /* The note left by whoever moved the request last. This panel declares its own Payment
     type rather than sharing page.tsx's, so a field added there does not arrive here. */
  deptPriority?:string;deptPriorityBy?:string;deptPriorityAt?:string;lastActionNote?:string;lastActionBy?:string;utrNumber?:string;voucherNumber?:string;paidAmount?:number;releases?:PartPayment[];id:number;requestNo:string;company:string;vendor:string;amount:number;currency:string;due:string;urgency:string;status:string;owner:string;department:string};
/* The badge was hardcoded blue, so a rejected request looked the same as one in
   progress. Colour follows the status. */
const statusTone=(s:string)=>s==="Query Raised"||s==="Audit Query"?"amber":/reject|query/i.test(s)?"red"
  :/released|approved|cleared|booked/i.test(s)?"green"
  :/observation|correction|reconfirm/i.test(s)?"amber":"blue";
/* One row of the trail. Status changes are logged as "<status> — <remark>"; a corrected
   field carries its old and new value instead. */
type Entry={id:number;action:string;actor:string;previousValue:string;newValue:string;createdAt:string};
const readEntry=(e:Entry)=>{
  const cut=e.newValue.indexOf(" — ");
  const status=cut<0?e.newValue:e.newValue.slice(0,cut);
  const remark=cut<0?"":e.newValue.slice(cut+3).trim();
  const field=e.action.startsWith("Corrected ")&&e.action!=="Corrected and resubmitted";
  return{...e,status,remark,field}};
const when=stampAt;
/* TDS as accounts recorded it, with what is left to pay. Audit verifies the deduction, so
   the rate and the amount have to be in front of them, not just "Yes". */
const tdsLine=(p:{tds?:string;tdsPercent?:string;tdsValue?:string;currency:string;amount:number})=>{
  if(p.tds!=="Yes")return p.tds==="No"?"Not applicable":"";
  const value=Number(p.tdsValue);
  return[`Yes${p.tdsPercent?` · ${p.tdsPercent}%`:""}`,
    p.tdsValue&&Number.isFinite(value)?`${p.currency} ${value.toLocaleString()}`:"",
    p.tdsValue&&Number.isFinite(value)?`Net payable ${p.currency} ${(p.amount-value).toLocaleString()}`:""]
    .filter(Boolean).join(" · ")};
const stamp=(v:string)=>v?new Date(v).toLocaleDateString("en-GB",{day:"2-digit",month:"short",year:"numeric"}):"";

/* The department head's priority. Optional, and beside the workflow rather than in it:
   choosing one - or none - changes no status and moves the request nowhere. The head (or an
   administrator) can set it once management has approved the request and until it is
   closed; everybody else who opens the request sees what was chosen, if anything was. */
const priorityTone=(v?:string)=>v==="Critical"?"critical":v==="High"?"high":v==="Medium"?"medium":v==="Delivered"?"delivered":"";
function DeptPriority({p,role,onSaved}:{p:Payment;role:string;onSaved?:(saved:Partial<Payment>&{id:number})=>void}){
  const[saving,setSaving]=useState(false);
  const[error,setError]=useState("");
  const maySet=DEPT_PRIORITY_ROLES.includes(role)&&priorityOpen(p.status)&&!!onSaved;
  if(!maySet&&!p.deptPriority)return null;
  const choose=async(value:string)=>{
    setSaving(true);setError("");
    try{
      const r=await fetch("/api/payments/priority",{method:"PATCH",headers:{"content-type":"application/json"},
        body:JSON.stringify({id:p.id,priority:value})});
      const b=await r.json().catch(()=>({})) as{payment?:Partial<Payment>&{id:number};error?:string};
      if(!r.ok||!b.payment)setError(b.error||"The priority could not be saved. Try again.");
      else onSaved?.(b.payment);
    }catch{setError("The priority could not be saved. Check the connection and try again.")}
    setSaving(false)};
  return <section className="wf-priority" aria-label="Priority set by the department head">
    <div><small>PRIORITY · DEPARTMENT HEAD{maySet?" · OPTIONAL":""}</small>
      {p.deptPriority
        ?<p><span className={`badge ${priorityTone(p.deptPriority)}`}>{p.deptPriority}</span>
           {(p.deptPriorityBy||p.deptPriorityAt)&&<em>set{p.deptPriorityBy?` by ${p.deptPriorityBy}`:""}{p.deptPriorityAt?` · ${when(p.deptPriorityAt)}`:""}</em>}</p>
        :<p><em>No priority set. The request moves on as usual either way.</em></p>}</div>
    {maySet&&<div className="wf-priority-pick" role="group" aria-label="Set priority">
      {DEPT_PRIORITIES.map(v=><button type="button" key={v} disabled={saving} aria-pressed={p.deptPriority===v}
        className={p.deptPriority===v?`on ${priorityTone(v)}`:""} onClick={()=>choose(v)}>{v}</button>)}
      {!!p.deptPriority&&<button type="button" className="clear" disabled={saving} onClick={()=>choose("")}>Remove</button>}</div>}
    {error&&<p className="wf-priority-error" role="alert">{error}</p>}
  </section>}

export default function PaymentDetail({payment:p,busy=false,role,onClose,onAction,onDelete,onPriority,onReleased,userEmail="",userName="",companies=[],departments=[],natures=[],currencies=[],tdsChoices=[],termsChoices=[],modeChoices=[],jobs=[]}:{payment:Payment;busy?:boolean;role:string;onClose:()=>void;onAction:(s:string,note?:string,fields?:Record<string,string>)=>void;onDelete?:()=>void;onPriority?:(saved:Partial<Payment>&{id:number})=>void;onReleased?:(saved:Partial<Payment>&{id:number},message:string)=>void;userEmail?:string;userName?:string;companies?:{id:string;name:string}[];departments?:string[];natures?:string[];currencies?:string[];tdsChoices?:string[];termsChoices?:string[];modeChoices?:string[];jobs?:Job[]}){
 const isPrivileged=["Administrator","Audit Head","Management","Accountant","Auditor","Finance"].includes(role);
 const isOwnRequest=!p.raisedBy||!userEmail||p.raisedBy.trim().toLowerCase()===userEmail.trim().toLowerCase();
 const mayRemoveAttachment=(a:Attachment)=>{
   if(isPrivileged)return true;
   const by=(a.uploadedBy||"").trim().toLowerCase();
   const meName=(userName||"").trim().toLowerCase();
   const meEmail=(userEmail||"").trim().toLowerCase();
   const isUploader=(!!meName&&by===meName)||(!!meEmail&&by===meEmail);
   return isOwnRequest||isUploader||actsAsRequestor(role);
 };
 const qsQueue=p.status===QS_VERIFICATION,mayVerifyQs=qsQueue&&(role===PAYMENT_QS||role==="Administrator");
 const stages=stagesFor(p.department);
 const mgmtQueue=p.status==="Management Approval",accountQueue=["Submitted","Requested"].includes(p.status),accountWork=["Accountant Accepted","Accountant Review"].includes(p.status),auditQueue=p.status==="Pre-Audit Queue",auditWork=p.status==="Audit Accepted",correction=p.status==="Observation - Audit Action",recheck=p.status==="Audit Reconfirmation",auditQuery=p.status==="Audit Query",approved=p.status==="Approved by Auditor – Ready to Release",released=p.status==="Payment Released";
 const[sendBack,setSendBack]=useState<""|"accounts"|"query"|"reject">(""),[remark,setRemark]=useState(""),[fixing,setFixing]=useState(false),[fixNote,setFixNote]=useState(""),[stageNote,setStageNote]=useState(""),[checks,setChecks]=useState<Record<string,boolean>>({}),[observation,setObservation]=useState("Supporting documents do not reconcile with the ledger balance."),[proof,setProof]=useState("");
 const active=useMemo(()=>stageIndexFor(p.status,p.department),[p.status,p.department]);
 /* The request's real trail. Every decision is logged with who took it and the remark
    they gave; this panel used to show three fixed lines describing a trail instead, so an
    auditor opening a request could not see what accounts had written about it. Re-read
    whenever the status moves, since each move adds a row. */
 const[history,setHistory]=useState<Entry[]>([]);
 useEffect(()=>{
   let dead=false;
   fetch(`/api/payments?history=${encodeURIComponent(String(p.id))}`)
     .then(r=>r.ok?r.json() as Promise<{history?:Entry[]}>:{history:[]})
     .then(b=>{if(!dead)setHistory(b.history||[])}).catch(()=>{});
   return()=>{dead=true}},[p.id,p.status,p.deptPriority,p.paidAmount]);
 const remarks=history.map(readEntry).filter(e=>e.remark).reverse();
 /* A query audit raised goes back to audit when it is answered - the server decides that;
    this only names it on the button. */
 const lastQuery=[...history].reverse().find(e=>e.action==="Query raised to requestor");
 const queriedByAudit=!!lastQuery&&["Pre-Audit Queue","Audit Accepted","Audit Reconfirmation"].includes(lastQuery.previousValue);
 const queriedByQs=!!lastQuery&&lastQuery.previousValue===QS_VERIFICATION;
 /* Seeded from the request itself when the correction form opens, so a field nobody
    touches resubmits exactly as it was rather than as an empty string. */
 const[edit,setEdit]=useState<Record<string,string>>({});
 const startFix=()=>{
   const seed:Record<string,string>={};
   for(const k of FIELD_ORDER)seed[k]=String((p as unknown as Record<string,unknown>)[k]??"");
   setEdit(seed);setFixing(true)};
 /* The same rules the original form applied. The server checks them again - this only
    stops the reader sending something it already knows will be refused. */
 /* Asked of the fields this form actually draws, not of every field in the model. It used
    to check all of them while the form skipped description - so a request saved without
    one could never be resubmitted: the button stayed disabled and there was nothing on
    screen to fill in. PAY-2026-1079 was in exactly that state. A readiness check must only
    demand what it also offers. */
 const fixShows=(k:FieldKey)=>ruleFor(edit.nature||"",k)!=="H";
 const fixMissing=FIELD_ORDER.filter(fixShows)
   .filter(k=>ruleFor(edit.nature||"",k)==="M"&&!String(edit[k]||"").trim());
 const fixReady=!fixMissing.length;
 /* Who may correct a returned request is a question of identity, not of which role the
    reader happens to have selected. The server allows it only for the person who raised
    it - not even an administrator - so gating this on a role showed the form to people
    whose submission the server would refuse, and hid it from the owner whenever their
    first role was not Requestor. It now asks exactly what the server asks. */
 const mayCorrect=!!p.raisedBy&&p.raisedBy===userEmail;
 /* Each stage belongs to one role. An administrator or audit head may also act, so a
    request is never stuck because the responsible person is unavailable. */
 const can=(r:string)=>role===r||role==="Administrator"||role==="Audit Head";
 /* From finance release on, rejecting is the administrator's call alone (the server holds the same rule). */
 const adminReject=role==="Administrator"&&[...FINANCE_STAGES,...PAID_STAGES].includes(p.status);
 /* The ways a request goes back. A query to the requestor returns it to be corrected and
    resubmitted; a rejection closes it for good, and a new request is raised instead. Audit
    can also put a query to accounts, who answer it and send the request back to audit.
    Each has to say why, so each button opens a remark box rather than acting immediately. */
 const SEND_BACK={
   accounts:{status:"Audit Query",label:"Query to Accounts",confirm:"Send query to Accounts",
     cls:"wf-query",ask:"What does audit need accounts to clarify?",
     hint:"Which entry, figure or document needs explaining? Accounts answer it and the request comes back to audit.",
     title:"Ask accounts a question. They answer it and the request returns to audit"},
   query:{status:"Query Raised",label:"Query to Requestor",confirm:"Send query to requestor",
     cls:"wf-query",ask:"What does the requestor need to correct?",
     hint:"Which figure is wrong, or which document is wrong or missing? The requestor corrects it and resubmits.",
     title:"Return to the requestor to correct and resubmit"},
   reject:{status:"Rejected",label:"Reject",confirm:"Reject and close",
     cls:"wf-reject",ask:"Why is this request being rejected?",
     hint:"The request is closed and cannot be resubmitted. If the payment is still needed, the requestor raises a new one.",
     title:"Close the request. The requestor must raise a new one"}} as const;
 const rejectForm=(fromAudit=false,only?:(keyof typeof SEND_BACK)[])=>{
   const offered=only||(fromAudit?["accounts","query","reject"]:["query","reject"]) as (keyof typeof SEND_BACK)[];
   const open=sendBack?SEND_BACK[sendBack]:null;
   return open
   ?<div className="wf-reject-form">
      <label className="wf-note">{open.ask}
        <textarea autoFocus value={remark} onChange={e=>setRemark(e.target.value)} placeholder={open.hint}/></label>
      <div className="wf-actions">
        <button onClick={()=>{setSendBack("");setRemark("")}}>Cancel</button>
        <button className={open.cls} disabled={remark.trim().length<5}
          onClick={()=>onAction(open.status,remark.trim())}>{open.cls==="wf-reject"?<X/>:<HelpCircle/>}{open.confirm}</button>
      </div>
    </div>
   :<>{offered.map(k=><button key={k} className={SEND_BACK[k].cls} onClick={()=>setSendBack(k)}
        title={SEND_BACK[k].title}>{SEND_BACK[k].cls==="wf-reject"?<X/>:<HelpCircle/>}{SEND_BACK[k].label}</button>)}</>};
 /* Every decision can carry a remark. It is optional here - only a rejection or a
    resubmission demands one - and it goes into the audit trail beside the status so
    the record says why, not just what. */
 const noteBox=(label:string,hint:string)=><label className="wf-note">{label}
   <textarea value={stageNote} onChange={e=>setStageNote(e.target.value)} placeholder={hint}/></label>;
 const withNote=()=>stageNote.trim()||undefined;
 const[utr,setUtr]=useState(""),[releaseFile,setReleaseFile]=useState<File|null>(null),[releaseErr,setReleaseErr]=useState("");
 /* Finance closes an approved request one of two ways: paid (UTR number) or booked as an
    expense (voucher number). The same proof upload and remarks serve both. */
 const[closeAs,setCloseAs]=useState<"release"|"book">("release"),[voucher,setVoucher]=useState("");
 /* The proof goes up first, so a failed upload stops the release rather than leaving a
    released request with no proof and nobody told. */
 /* Paying in parts: how much is paid now and the day it was paid. It starts at what is
    left, so a request paid in one go is released exactly as before. */
 const total=Number(p.amount)||0,paidSoFar=paidOf(p as {status:string;amount:number;paidAmount?:number}),
   left=remainingOf(p as {status:string;amount:number;paidAmount?:number});
 const[todayIn]=useState(()=>new Date(Date.now()+330*60000).toISOString().slice(0,10));
 const[payNow,setPayNow]=useState(()=>String(left||"")),[paidOn,setPaidOn]=useState(todayIn),[paying,setPaying]=useState(false);
 const payNum=Math.round((Number(payNow)||0)*100)/100;
 const leftAfter=Math.round((left-payNum)*100)/100;
 const payProblem=!(payNum>0)?"Enter the amount paid":payNum>left+0.001?`Only ${p.currency} ${fmtAmt(left)} is left to pay`
   :!paidOn?"Enter the date it was paid":paidOn>todayIn?"The date paid cannot be in the future":"";
 const release=async()=>{
   setReleaseErr("");
   const booking=closeAs==="book";
   if(!booking&&payProblem){setReleaseErr(payProblem+".");return}
   if(booking&&!voucher.trim()){setReleaseErr("Enter the voucher number to book the expense.");return}
   if(!booking&&!utr.trim()){setReleaseErr("Enter the UTR number to release the payment.");return}
   if(releaseFile){
     try{const r=await fetch("/api/attachments",{method:"POST",headers:{"content-type":"application/json"},
       body:JSON.stringify({entityType:"payment",entityId:String(p.id),kind:"Bank/payment proof",
         fileName:releaseFile.name,dataUrl:await asDataUrl(releaseFile)})});
       if(!r.ok){const b=await r.json().catch(()=>({})) as {error?:string};throw new Error(b.error||"upload refused")}}
     catch(e){setReleaseErr(`The proof did not upload (${e instanceof Error?e.message:"error"}). Try again, or go ahead without it.`);return}
   }
   if(booking){onAction(EXPENSES_BOOKED,withNote(),{voucherNumber:voucher.trim()});return}
   setPaying(true);
   try{const r=await fetch("/api/payments/release",{method:"POST",headers:{"content-type":"application/json"},
       body:JSON.stringify({id:p.id,amount:payNum,paidOn,utrNumber:utr.trim(),note:withNote()||""})});
     const b=await r.json().catch(()=>({})) as {payment?:Partial<Payment>&{id:number};full?:boolean;left?:number;error?:string};
     if(!r.ok||!b.payment){setReleaseErr(b.error||"The payment could not be recorded. Try again.");setPaying(false);return}
     /* A part payment leaves the request where it is, so the form is cleared for the next one. */
     setUtr("");setReleaseFile(null);setStageNote("");setPayNow(String(b.left||""));setPaidOn(todayIn);setPaying(false);
     onReleased?.(b.payment,b.full?`${p.requestNo} released`:`${p.currency} ${fmtAmt(payNum)} paid on ${p.requestNo} - ${p.currency} ${fmtAmt(b.left||0)} still to pay`)}
   catch{setReleaseErr("The payment could not be recorded. Check the connection and try again.");setPaying(false)}};

 /* TDS is an accounts determination, not something a requestor asserts, which is why it
    left the request form and arrives here instead. Whatever the requestor answered before
    is carried in as the starting value rather than discarded: the requests already in the
    queue then cost a confirmation rather than fresh data entry. */
 const[tdsOn,setTdsOn]=useState(p.tds||"");
 const[tdsPct,setTdsPct]=useState(p.tdsPercent||"");
 const[tdsVal,setTdsVal]=useState(p.tdsValue||"");
 /* Both figures are typed. The value was calculated from the amount and the rate at
    first, which assumed the two always agree - they do not. A rate can be applied to part
    of an invoice, rounded to the rupee, or set by an assessment that owes nothing to the
    amount on the request. Accounts enter what they are actually deducting. */
 /* An unanswered question becomes "No" by the time anybody notices, and no later stage
    asks again - so the answer is required before the request moves on. */
 const tdsReady=tdsOn==="No"||(tdsOn==="Yes"&&!!String(tdsPct).trim()&&!!String(tdsVal).trim());
 const tdsFields=()=>tdsOn==="Yes"
   ?{tds:"Yes",tdsPercent:String(tdsPct).trim(),tdsValue:String(tdsVal).trim()}
   :{tds:"No",tdsPercent:"",tdsValue:""};
 const tdsBox=<div className="wf-tds">
   <label className="wf-note">TDS applicable
     <select value={tdsOn} onChange={e=>{const v=e.target.value;setTdsOn(v);
       if(v!=="Yes"){setTdsPct("");setTdsVal("")}}}>
       <option value="">— choose —</option><option>Yes</option><option>No</option></select></label>
   {tdsOn==="Yes"&&<div className="wf-tds-pair">
     <label className="wf-note">TDS percentage
       <input type="number" min="0" max="100" step="0.01" value={tdsPct}
         onChange={e=>setTdsPct(e.target.value)}/></label>
     <label className="wf-note">TDS value ({p.currency})
       <input type="number" min="0" step="0.01" value={tdsVal}
         onChange={e=>setTdsVal(e.target.value)}/></label></div>}
 </div>;
 const toggle=(k:string)=>setChecks(v=>({...v,[k]:!v[k]})),complete=(ks:string[])=>ks.every(k=>checks[k]);
 const accountKeys=["PO / Invoice / DO matched","Balance reconciled"],auditKeys=["Documents verified","GL posting correct","Balance reconciled"];
 const list=(ks:string[])=><div className="wf-checks">{ks.map(k=><label key={k} className={checks[k]?"done":""}><input type="checkbox" checked={!!checks[k]} onChange={()=>toggle(k)}/><span>{checks[k]?<Check/>:null}</span><b>{k}</b></label>)}</div>;
 let action=<div className="wf-callout"><Clock3/>This request is visible to you. Switch to its responsible role to perform the next action.</div>;
 /* Management approval, after audit and before finance - Top Rock Global's requests. Management
    (or an administrator) approves it for finance release, or queries or rejects it; the person
    who raised it cannot approve it. A request raised before the flow changed still goes to
    accounts when approved (afterAudit is false). The server holds the same rules and decides
    where approval sends it. */
 /* Who may decide it comes from the server: the managers named for the company in Settings,
    or anyone in Management when nobody is named. */
 if(mgmtQueue&&["Management","Administrator"].includes(role)&&!p.canApprove)action=<div className="wf-callout"><Clock3/>
   {p.company} requests are approved by the managers named for it in Settings. This one is waiting for them.</div>;
 if(mgmtQueue&&["Management","Administrator"].includes(role)&&p.canApprove)action=<>
   <div className="wf-callout"><ShieldCheck/>{p.afterAudit?`Audit has cleared this request. ${p.company} requests need management approval before finance release.`
     :`${p.company} requests need management approval. This one was raised before the flow changed, so approval sends it to accounts.`}</div>
   {p.resubmitNote&&<div className="wf-success wf-reply"><Check/><div><small>CORRECTED AND RESUBMITTED</small><b>{p.resubmitNote}</b><span>{p.rejectionNote?`Returned for: ${p.rejectionNote}`:""}{p.resubmittedAt?` · ${stamp(p.resubmittedAt)}`:""}</span></div></div>}
   {isOwnRequest&&!!p.raisedBy?<div className="wf-callout"><Clock3/>You raised this request, so someone else in management must approve it.</div>
   :<>{noteBox("Remarks (optional)","Anything worth recording with this approval")}
     <div className="wf-actions">{rejectForm()}<button className="wf-primary" onClick={()=>onAction(p.afterAudit?"Approved by Auditor – Ready to Release":"Submitted",withNote())}><Check/>{p.afterAudit?"Approve - send to Finance":"Approve - send to Accounts"}</button></div></>}</>;
 /* QS verification - Procurement requests only, before accounts. The payment QS (or an
    administrator) verifies it on to accounts, or queries or rejects it. The server holds the
    same rule. */
 if(qsQueue&&!mayVerifyQs)action=<div className="wf-callout"><Clock3/>Procurement request - waiting for QS verification before it reaches accounts.</div>;
 if(mayVerifyQs)action=<>{p.resubmitNote&&<div className="wf-success wf-reply"><Check/><div><small>CORRECTED AND RESUBMITTED</small><b>{p.resubmitNote}</b><span>{p.rejectionNote?`Returned for: ${p.rejectionNote}`:""}{p.resubmittedAt?` · ${stamp(p.resubmittedAt)}`:""}</span></div></div>}
   <div className="wf-callout"><ShieldCheck/>Procurement request. Verify it to send it to accounts, or query or reject it.</div>
   {noteBox("Remarks (optional)","Anything worth recording with this verification")}
   <div className="wf-actions">{rejectForm()}<button className="wf-primary" onClick={()=>onAction("Submitted",withNote())}><Check/>Verify - send to Accounts</button></div></>;
 if(accountQueue&&can("Accountant"))action=<>{p.resubmitNote&&<div className="wf-success wf-reply"><Check/><div><small>CORRECTED AND RESUBMITTED</small><b>{p.resubmitNote}</b><span>{p.rejectionNote?`Returned for: ${p.rejectionNote}`:""}{p.resubmittedAt?` · ${stamp(p.resubmittedAt)}`:""}</span></div></div>}<div className="wf-callout"><Clock3/>Available in the common Accounts queue.</div>{noteBox("Remarks (optional)","Anything worth recording with this decision")}<div className="wf-actions">{rejectForm()}<button className="wf-primary" onClick={()=>onAction("Accountant Accepted",withNote())}><Check/>Accept to Start</button></div></>;
 if(accountWork&&can("Accountant"))action=<>{list(accountKeys)}{noteBox("Issues fixed / accountant note","Record issues and how they were fixed")}{tdsBox}<div className="wf-actions">{rejectForm()}<button className="wf-primary" disabled={!complete(accountKeys)||!tdsReady} title={tdsReady?"":"Say whether TDS applies first"} onClick={()=>onAction("Pre-Audit Queue",withNote(),tdsFields())}>Send to Audit</button></div></>;
 if(auditQueue&&can("Auditor"))action=<><div className="wf-callout wf-tds-seen"><ShieldCheck/>{p.tds?`TDS recorded by Accounts: ${tdsLine(p)}`:"Accounts have not recorded TDS on this request."}</div>{p.resubmitNote&&<div className="wf-success wf-reply"><Check/><div><small>CORRECTED AND RESUBMITTED</small><b>{p.resubmitNote}</b><span>{p.rejectionNote?`Returned for: ${p.rejectionNote}`:""}{p.resubmittedAt?` · ${stamp(p.resubmittedAt)}`:""}</span></div></div>}<div className="wf-callout"><ShieldCheck/>Available in the common Audit queue.</div>{noteBox("Remarks (optional)","Anything worth recording with this decision")}<div className="wf-actions">{rejectForm(true)}<button className="wf-primary" onClick={()=>onAction("Audit Accepted",withNote())}><Check/>Accept to Start</button></div></>;
 if(auditWork&&can("Auditor"))action=<><div className="wf-callout wf-tds-seen"><ShieldCheck/>{p.tds?`TDS recorded by Accounts: ${tdsLine(p)}`:"Accounts have not recorded TDS on this request."}</div>{list(auditKeys)}<label className="wf-note">Audit observation<textarea value={observation} onChange={e=>setObservation(e.target.value)}/></label><div className="wf-actions"><button className="wf-reject" onClick={()=>onAction("Observation - Audit Action",observation.trim()||undefined)}><AlertTriangle/>Raise observation to Accounts</button>{rejectForm(true)}<button className="wf-primary" disabled={!complete(auditKeys)} onClick={()=>onAction("Approved by Auditor – Ready to Release",withNote())}>Approve for release</button></div></>;
 if(correction&&can("Accountant"))action=<><div className="wf-observation"><AlertTriangle/><div><small>AUDIT OBSERVATION RECEIVED</small><b>OBS-{Math.abs(p.id)+300}</b><p>{p.lastActionNote||"No observation was recorded."}</p><span>Assigned to Accounts · Due in 2 days</span></div></div>{noteBox("Accountant response","Explain what was corrected")}{tdsBox}<label className="wf-proof"><Paperclip/>Upload correction proof<input type="file" onChange={e=>setProof(e.target.files?.[0]?.name||"")}/>{proof&&<b>{proof}</b>}</label>{noteBox("Remarks (optional)","Anything worth recording with the release")}<div className="wf-actions">{rejectForm()}<button className="wf-primary" disabled={!proof||!tdsReady} title={!tdsReady?"Say whether TDS applies first":""} onClick={()=>onAction("Audit Reconfirmation",withNote(),tdsFields())}>Respond with Proof</button></div></>;
 /* Audit's question for accounts. The answer is the point, so it is required; the request
    then goes straight back to the audit queue. Accounts can still send it on to the
    requestor instead if only they can answer it. */
 if(auditQuery&&can("Accountant"))action=<><div className="wf-observation"><HelpCircle/><div>
   <small>AUDIT QUERY FOR ACCOUNTS</small><b>{p.lastActionNote||"No question was recorded."}</b>
   <span>{p.lastActionBy?`From ${p.lastActionBy}`:""}</span></div></div>
   {noteBox("Reply to audit","Answer the query - what you checked, what you found, or what you corrected")}
   {/* The query is often about TDS, so accounts can correct it here; it goes to audit with the reply. */}
   {tdsBox}
   <div className="wf-actions">{rejectForm()}<button className="wf-primary" disabled={stageNote.trim().length<5||!tdsReady}
     title={stageNote.trim().length<5?"Write your reply to audit first":!tdsReady?"Say whether TDS applies first":""}
     onClick={()=>onAction("Pre-Audit Queue",stageNote.trim(),tdsFields())}><Check/>Reply and send back to Audit</button></div></>;
 if(recheck&&can("Auditor"))action=<><div className="wf-callout wf-tds-seen"><ShieldCheck/>{p.tds?`TDS recorded by Accounts: ${tdsLine(p)}`:"Accounts have not recorded TDS on this request."}</div><div className="wf-callout"><FileCheck2/>Accounts responded with correction proof. Reconfirm before approval.</div>{list(auditKeys)}<div className="wf-actions"><button className="wf-reject" onClick={()=>onAction("Observation - Audit Action")}>Return Again</button>{rejectForm(true)}<button className="wf-primary" disabled={!complete(auditKeys)} onClick={()=>onAction("Approved by Auditor – Ready to Release")}>Reconfirm & Approve</button></div></>;
 /* Release. The proof is optional and, when chosen, is uploaded to the request as a bank /
    payment proof - it used to be read for its name alone, to enable the button, and never
    saved. The UTR is the bank's reference for the payment; remarks go into the trail. */
 if(approved&&(can("Accountant")||can("Finance")))action=<><div className="wf-success"><FileCheck2/><div><b>Approved by Auditor</b>
   <p>Release the payment with its UTR number, or book it as an expense with the voucher number. Attach the proof if you have it, and any remarks.</p></div></div>
   {paidSoFar>0?<div className="wf-callout"><Clock3/>Part paid: {p.currency} {fmtAmt(paidSoFar)} of {p.currency} {fmtAmt(total)} has gone out. Release the rest, in one payment or more.</div>
   :<div className="wf-close-as" role="radiogroup" aria-label="How is this request closed">
     <label className={closeAs==="release"?"on":""}><input type="radio" name="closeAs" checked={closeAs==="release"} onChange={()=>{setCloseAs("release");setReleaseErr("")}}/>Payment released</label>
     <label className={closeAs==="book"?"on":""}><input type="radio" name="closeAs" checked={closeAs==="book"} onChange={()=>{setCloseAs("book");setReleaseErr("")}}/>Expenses booked</label>
   </div>}
   {closeAs==="release"&&<div className="wf-pay">
     <div className="wf-pay-pair">
       <label className="wf-note">Amount paid ({p.currency}) <i className="wf-req" aria-hidden="true">*</i>
         <input type="number" min="0.01" step="0.01" max={left} inputMode="decimal" required value={payNow} onChange={e=>setPayNow(e.target.value)}/></label>
       <label className="wf-note">Paid on <i className="wf-req" aria-hidden="true">*</i>
         <input type="date" required max={todayIn} value={paidOn} onChange={e=>setPaidOn(e.target.value)}/></label></div>
     <dl className="wf-pay-sum">
       <div><dt>Request amount</dt><dd>{p.currency} {fmtAmt(total)}</dd></div>
       <div><dt>Paid before</dt><dd>{p.currency} {fmtAmt(paidSoFar)}</dd></div>
       <div><dt>Paying now</dt><dd>{p.currency} {fmtAmt(payNum>0?payNum:0)}</dd></div>
       <div className={leftAfter>0.001?"left":"done"}><dt>Remaining after this</dt><dd>{p.currency} {fmtAmt(Math.max(0,leftAfter))}</dd></div>
     </dl>
     <p className="wf-pay-note">{payProblem&&payNow!==""?payProblem+".":leftAfter>0.001?"This is a part payment: the request stays at Ready to Release until the rest is paid.":"This pays the request in full and marks it Payment Released."}</p>
   </div>}
   {closeAs==="release"
     ?<label className="wf-note">UTR number <i className="wf-req" aria-hidden="true">*</i><input className="wf-utr" required value={utr} onChange={e=>setUtr(e.target.value)} placeholder="Bank reference for this payment"/></label>
     :<label className="wf-note">Voucher No <i className="wf-req" aria-hidden="true">*</i><input className="wf-utr" required value={voucher} onChange={e=>setVoucher(e.target.value)} placeholder="Accounts voucher number for this expense"/></label>}
   <label className="wf-proof"><Paperclip/>{releaseFile?(closeAs==="book"?"Voucher / proof":"Release proof"):closeAs==="book"?"Upload voucher / proof (optional)":"Upload release proof (optional)"}
     <input type="file" accept="image/*,application/pdf" onChange={e=>setReleaseFile(e.target.files?.[0]||null)}/>
     {releaseFile&&<b>{releaseFile.name}</b>}</label>
   {noteBox("Remarks","Anything worth recording with the release (optional)")}
   {releaseErr&&<p className="wf-release-error">{releaseErr}</p>}
   <div className="wf-actions">{adminReject&&rejectForm(false,["reject"])}
   {!sendBack&&(closeAs==="book"
     ?<button className="wf-primary" disabled={!voucher.trim()} title={voucher.trim()?"":"Enter the voucher number first"} onClick={release}>Mark as Expenses Booked</button>
     :<button className="wf-primary" disabled={!utr.trim()||!!payProblem||paying} title={!utr.trim()?"Enter the UTR number first":payProblem} onClick={release}>{paying?"Saving…":leftAfter>0.001?"Record part payment":paidSoFar>0?"Pay the rest - mark as Released":"Mark as Released"}</button>)}</div></>;
 if(p.status==="Rejected")action=<><div className="wf-observation"><X/><div>
   <small>REQUEST REJECTED</small>
   <b>{p.rejectionNote||"No reason was recorded."}</b>
   <span>{p.rejectedBy?`Rejected by ${p.rejectedBy}`:""}{p.rejectedAt?` · ${stamp(p.rejectedAt)}`:""}</span>
 </div></div>
 <div className="wf-callout"><Clock3/>This request is closed and cannot be resubmitted. If the payment is still needed, raise a new payment request.</div></>;
 if(p.status==="Query Raised")action=<><div className="wf-observation"><AlertTriangle/><div>
   <small>QUERY RAISED - CORRECT AND RESUBMIT</small>
   <b>{p.rejectionNote||"No reason was recorded."}</b>
   <span>{p.rejectedBy?`Query from ${p.rejectedBy}`:""}{p.rejectedAt?` · ${stamp(p.rejectedAt)}`:""}</span>
 </div></div>
 {!mayCorrect&&<div className="wf-callout"><Clock3/>
    {p.raisedBy?`Only ${p.raisedBy} can correct and resubmit this request.`
      :"This request records nobody as having raised it, so it cannot be corrected here."}</div>}
  {mayCorrect&&(fixing
   ?<div className="wf-reject-form">
      {/* Editable, not just re-sendable: what sends a request back is usually a figure or
          an invoice, and a correction that could only add a note would not be a correction.
          Drawn from the same field rules as the original form, so the type still decides
          what is asked for. */}
      <div className="wf-fix-fields">
        {fieldsFor(edit.nature||"").map(key=>{
          const need=ruleFor(edit.nature||"",key);
          /* description is drawn here too. It is mandatory in the base rules, so leaving it
             out made a form that demanded something it never showed. */
          if(need==="H")return null;
          /* An expense submission's total is its breakup's, shown above; not corrected here. */
          if(key==="amount"&&isExpenseSubmission(edit.nature||""))return null;
          const must=need==="M";
          const choices=key==="company"?companies.map(c=>c.name):key==="department"?departments
            :key==="nature"?natures:key==="tds"?tdsChoices:key==="currency"?currencies
            :key==="paymentMode"?(choicesFor(edit.nature||"","paymentMode")||modeChoices)
            :key==="paymentTerms"?termsChoices
            /* The job register, as on the new-request form. A request raised before the
               job fields existed arrives here without them, and a free-text box would
               invite a code the register does not hold. */
            :key==="jbCode"?jobs.map(j=>j.code)
            :key==="project"?distinct(jobs,"project")
            :key==="jobLocation"?distinct(jobs,"location"):null;
          const empty=must&&!String(edit[key]||"").trim();
          return <label key={key} className={(key==="vendor"?"wide ":"")+(empty?"wf-missing":"")}>
            {labelFor(edit.nature||"",key)}{!must&&<i className="field-optional">optional</i>}
            {empty&&<i className="field-required">required</i>}
            {choices
              ?<select value={edit[key]||""} onChange={e=>{
                  /* Choosing a JB code carries its project and location with it. */
                  const picked=e.target.value;
                  const job=key==="jbCode"?jobFor(jobs,picked):undefined;
                  setEdit(job?{...edit,jbCode:picked,project:job.project,jobLocation:job.location}
                    :{...edit,[key]:picked})}}>
                 {(!must||!edit[key])&&<option value="">— choose —</option>}
                 {/* A value saved before the list changed still has to be offered. Live
                     requests carry natures like "Payroll" that the dropdown no longer
                     lists, and a select whose value matches no option shows a different
                     one - so an untouched field would be read back as something it is
                     not. Kept as its own option, marked, rather than silently replaced. */}
                 {!!edit[key]&&!choices.includes(edit[key])&&
                   <option value={edit[key]}>{edit[key]} (no longer offered)</option>}
                 {choices.map(o=><option key={o}>{o}</option>)}</select>
              :<input value={edit[key]||""}
                 type={key==="amount"?"number":key==="due"||key==="invoiceDate"?"date":"text"}
                 onChange={e=>setEdit({...edit,[key]:e.target.value})}/>}
          </label>})}
      </div>
      <label className="wf-note">What did you correct?
        <textarea value={fixNote} onChange={e=>setFixNote(e.target.value)}
          placeholder="Say what changed - which figure you fixed, or which document you replaced - so accounts can see it at a glance."/></label>
      {/* A greyed-out button with no reason is what made a returned request look
          impossible to resubmit. A request raised before a field became required arrives
          without it, so say exactly what is still needed. */}
      {!fixReady&&<p className="wf-fix-missing">Fill in {fixMissing.map(k=>labelFor(edit.nature||"",k)).join(", ")} to resubmit.</p>}
      {fixReady&&fixNote.trim().length<5&&<p className="wf-fix-missing">Say what you corrected to resubmit.</p>}
      <div className="wf-actions">
        <button onClick={()=>{setFixing(false);setFixNote("")}}>Cancel</button>
        <button className="wf-primary" disabled={fixNote.trim().length<5||!fixReady}
          onClick={()=>onAction("Submitted",fixNote.trim(),edit)}><Check/>Send back to {queriedByAudit?"Audit":queriedByQs?"QS":"Accounts"}</button>
      </div>
    </div>
   :<><div className="wf-callout"><Clock3/>Correct what is noted above, change any detail that was wrong, attach any replacement document, then say what you changed.</div>
     <button className="wf-primary" onClick={startFix}><Check/>Correct and resubmit</button></>)}</>;
 if(released||p.status==="Reconciliation")action=<><div className="wf-success"><FileCheck2/><div><b>Payment Released</b><p>Release proof and the complete approval history are retained.</p></div></div>
   {adminReject&&<><div className="wf-callout"><AlertTriangle/>Administrator: reject this released payment if it bounced, was paid in error or must be reversed. Give the reason - it is kept on the record with the UTR.</div>
   <div className="wf-actions">{rejectForm(false,["reject"])}</div></>}</>;
 if(p.status===EXPENSES_BOOKED)action=<><div className="wf-success"><FileCheck2/><div><b>Expenses Booked</b><p>Booked against voucher <b>{p.voucherNumber||"—"}</b>. The proof and the complete approval history are retained.</p></div></div>
   {adminReject&&<><div className="wf-callout"><AlertTriangle/>Administrator: reject this booked expense if it was booked in error or must be reversed. Give the reason - it is kept on the record with the voucher number.</div>
   <div className="wf-actions">{rejectForm(false,["reject"])}</div></>}</>;
 /* Waiting at finance release in a stage with no release form: the administrator can still reject it. */
 if(adminReject&&!approved&&FINANCE_STAGES.includes(p.status))action=<><div className="wf-callout"><Clock3/>Waiting for finance release.</div>
   <div className="wf-actions">{rejectForm(false,["reject"])}</div></>;
 /* A requestor only watches the accounts and audit stages - but a query is theirs to
    answer and a rejection is theirs to read, so this notice must not overwrite either. */
 if((actsAsRequestor(role)||role==="Payment Requestor")&&p.status!=="Rejected"&&p.status!=="Query Raised"&&!mayVerifyQs)
   action=<div className="wf-callout"><Clock3/>Status-only access. Accounts and Audit actions are hidden.</div>;
 const title=qsQueue?"QS verification":p.status==="Rejected"?"Rejected - closed":p.status==="Query Raised"?"Query - correct and resubmit":accountQueue?"Accounts acceptance":accountWork?"Accountant verification":auditQueue?"Audit acceptance":auditWork?"Audit verification":correction?"Respond to audit observation":recheck?"Audit reconfirmation":approved?"Upload proof & release":p.status===EXPENSES_BOOKED?"Expenses booked":auditQuery?"Answer audit query":mgmtQueue?"Management approval":"Completed";
 return <><button className="overlay" onClick={onClose}/><aside className="detail workflow-detail"><header><div><small>PAYMENT CONTROL · {role.toUpperCase()}</small><h2>{p.requestNo}</h2></div><button onClick={onClose}><X/></button></header><div className="detail-body"><div className="wf-summary"><div><span className={`badge ${statusTone(p.status)}`}>{p.status}</span><h3>{p.vendor}</h3><b className="amount">{p.currency} {p.amount.toLocaleString()}</b></div><dl><div><dt>Company</dt><dd>{p.company}</dd></div><div><dt>Department</dt><dd>{p.department}</dd></div>{p.poNumber&&<div><dt>PO number</dt><dd>{p.poNumber}</dd></div>}{!!p.nature&&<div><dt>Nature</dt><dd>{p.nature}</dd></div>}{!!p.utrNumber&&<div><dt>UTR number</dt><dd>{p.utrNumber}</dd></div>}{!!p.voucherNumber&&<div><dt>Voucher No</dt><dd>{p.voucherNumber}</dd></div>}{!!p.tds&&<div className={p.tds==="Yes"?"wide":""}><dt>TDS</dt><dd>{tdsLine(p)}</dd></div>}{!!p.projectCode&&<div><dt>Project code</dt><dd>{p.projectCode}</dd></div>}
      {!!p.invoiceNumber&&<div><dt>Invoice</dt><dd>{p.invoiceNumber}{p.invoiceDate?` · ${p.invoiceDate}`:""}</dd></div>}
      {!!p.paymentTerms&&<div><dt>Payment terms</dt><dd>{p.paymentTerms}</dd></div>}
      {!!p.period&&<div><dt>Period</dt><dd>{p.period}</dd></div>}{(()=>{try{return(JSON.parse(p.extra||"[]") as {id:string;label:string;value:string}[])
  .map(x=><div key={x.id}><dt>{x.label}</dt><dd>{x.value}</dd></div>)}catch{return null}})()}{!!p.due&&<div><dt>Due</dt><dd>{p.due}</dd></div>}{isExpenseSubmission(p.nature||"")&&<><div><dt>Advance received</dt><dd>{p.currency} {(Number(p.advance)||0).toLocaleString()}</dd></div><div><dt>{payableToEmployee(p.advance||0,readExpenseLines(p.expenseLines))<0?"Employee to return":"Payable to employee"}</dt><dd>{p.currency} {Math.abs(payableToEmployee(p.advance||0,readExpenseLines(p.expenseLines))).toLocaleString()}</dd></div></>}<div><dt>Owner</dt><dd>{p.owner}</dd></div></dl></div>{!!p.expenseLines&&<ExpenseBreakupView raw={p.expenseLines} advance={p.advance||""} currency={p.currency} paymentId={p.id}/>}{!!(p.jbCode||p.projectCode)&&<BudgetBox code={p.jbCode||p.projectCode} amount={p.amount} currency={p.currency} own={p.status!=="Rejected"&&p.status!=="Audit Rejected"}/>}<div className="wf-stage">{stages.map((s,i)=><div className={i<active?"past":i===active?"now":""} key={s}><i>{i<active?<Check/>:i+1}</i><span>{s}</span></div>)}</div><DeptPriority p={p} role={role} onSaved={onPriority}/>{(p.releases?.length||paidSoFar>0&&!PAID_STAGES.includes(p.status))?<PaymentsMade p={p} paid={paidSoFar} left={left}/>:null}<section className="wf-work"><div className="wf-title"><div><small>CURRENT ACTION</small><h4>{title}</h4></div><span className="badge amber">{role}</span></div>
   {/* Everything said about this request so far, newest first, above whatever is asked
       of the reader now - the reason accounts sent it on is what audit reads it by. */}
   {!!remarks.length&&<div className="wf-remarks"><small>REMARKS SO FAR</small>
     {remarks.map(r=><p key={r.id}><b>{r.remark}</b>
       <span>{r.actor} · {r.status} · {when(r.createdAt)}</span></p>)}</div>}
   {/* Every button in the current action is held while a decision is saving, so a second
       click cannot send it again. */}
   <fieldset className="wf-action-set" disabled={busy}>{action}</fieldset>
   {busy&&<p className="wf-saving">Saving…</p>}</section><Attachments entityType="payment" entityId={String(p.id)} flash={()=>{}}
   canRemove={mayRemoveAttachment}/><section className="wf-history"><h4>Controlled audit trail</h4>
   {!history.length&&<p><i/><span><b>No history recorded for this request yet.</b></span></p>}
   {history.map(readEntry).map(e=><p key={e.id}><i/><span>
     <b>{e.field?`${e.action}: ${e.previousValue} → ${e.newValue}`
       :e.action==="Status changed"?`${e.previousValue||"—"} → ${e.status}`
       :e.previousValue?`${e.action} · ${e.previousValue} → ${e.status}`:`${e.action} · ${e.status}`}</b>
     {e.remark&&<em>{e.remark}</em>}
     <small>{e.actor} · {when(e.createdAt)}</small></span></p>)}</section>{/* Removing a request is not part of the workflow - rejecting one keeps the record and
    its trail. This is for a request raised in error, so it is an administrator's
    action alone and the server checks the role again. */}
{role==="Administrator"&&onDelete&&<section className="wf-danger-zone"><h4>Administrator</h4><p>Deleting removes this request and its documents for everybody. Rejecting it instead keeps the record and the audit trail.</p><button type="button" className="wf-delete-request" onClick={onDelete}><X/>Delete this request</button></section>}</div></aside></>
}

function fmtAmt(n:number){return(Number(n)||0).toLocaleString("en-IN",{minimumFractionDigits:0,maximumFractionDigits:2})}
const dayText=(d:string)=>{const t=new Date(d+"T00:00:00Z");return Number.isFinite(t.getTime())?t.toLocaleDateString("en-GB",{day:"2-digit",month:"short",year:"numeric",timeZone:"UTC"}):d};

/* The payments made against a request, with what is still to pay. */
function PaymentsMade({p,paid,left}:{p:{currency:string;amount:number;status:string;releases?:PartPayment[]};paid:number;left:number}){
  const rows=p.releases||[];
  const done=PAID_STAGES.includes(p.status);
  return <section className="wf-paid" aria-label="Payments made">
    <div className="wf-paid-head"><small>PAYMENTS MADE</small>
      <b>{p.currency} {fmtAmt(paid)} paid of {p.currency} {fmtAmt(Number(p.amount)||0)}</b>
      <span className={`badge ${done||left<=0.001?"green":"amber"}`}>{done||left<=0.001?"Paid in full":`${p.currency} ${fmtAmt(left)} still to pay`}</span></div>
    {rows.length>0&&<div className="wf-paid-scroll"><table><thead><tr><th>#</th><th>Paid on</th><th className="num">Amount</th><th>UTR</th><th>Recorded by</th></tr></thead>
      <tbody>{rows.map((r,i)=><tr key={r.id}><td>{i+1}</td><td>{dayText(r.paidOn)}</td><td className="num">{p.currency} {fmtAmt(r.amount)}</td>
        <td>{r.utrNumber||"—"}</td><td>{r.createdBy||"—"}{r.note?<small>{r.note}</small>:null}</td></tr>)}</tbody></table></div>}
  </section>}
