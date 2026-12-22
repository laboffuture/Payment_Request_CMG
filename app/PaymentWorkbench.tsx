"use client";
import MultiSelect from"./MultiSelect";
import {AlertTriangle,Layers,Wallet,X,CheckCircle2,CircleDollarSign,Clock3,Download,FileCheck2,Plus,Search,ShieldCheck,Trash2,WalletCards,ClipboardCheck} from "lucide-react";
import{stamp}from"../lib/stamp";
import {csv} from "./workforce-store";
import{amountColumn,paymentReport}from"../lib/payment-report";
import type{ReportRow}from"../lib/payment-report";
import {useEffect,useMemo,useRef,useState} from "react";
import{QS_VERIFICATION,isPartPaid,remainingOf,stageIndexFor,stagesFor}from"../lib/payment-stages";
import{roleLabel}from"../lib/roles";
import{CONSOLIDATION_ROLES,moneyList,totalsOf}from"../lib/consolidation";
import type{BatchPayment}from"../lib/consolidation";
import{MoveToConsolidated,loadConsolidations}from"./ConsolidatedPayments";
import{BudgetBadge,ProjectBudgets}from"./JobBudget";
import{useRemembered}from"../lib/remembered";
type Payment={paidAmount?:number;jbCode?:string;project?:string;deptPriority?:string;deptPriorityBy?:string;id:number;requestNo:string;company:string;vendor:string;amount:number;currency:string;due:string;urgency:string;status:string;owner:string;department:string;nature?:string;tds?:string;tdsPercent?:string;tdsValue?:string;projectCode?:string;invoiceNumber?:string;invoiceDate?:string;paymentTerms?:string;period?:string;lastActionBy?:string;lastActionNote?:string;latestRemark?:string;latestRemarkBy?:string;lastActionAt?:string;rejectionNote?:string;resubmitNote?:string;poNumber?:string;raisedBy?:string;createdAt?:string};
const allQueues=[
 ["All","All requests"],["AccountsAvailable","Accounts available"],["AccountsMine","My Accounts tasks"],["AuditAvailable","Audit available"],["AuditMine","My Audit tasks"],["Observations","Audit observations & queries"],["Recheck","Audit reconfirmation"],["Management","Management approval"],["Finance","Finance release"],["Closed","Completed"],["Rejected","Rejected"]
] as const;
/* The payment QS's queue: Procurement requests only, the ones waiting for QS verification first. */
const qsQueues=[["QS","Waiting for QS verification"],["QSQuery","Queried to requestor"],["QSPassed","Verified - with accounts onwards"],["Closed","Completed"],["Rejected","Rejected"],["All","All Procurement requests"]] as const;
const statusTone=(s:string)=>s==="Query Raised"||s==="Audit Query"?"amber":s.includes("Observation")||s.includes("Rejected")?"red":s.includes("Closed")||s.includes("Released")||s.includes("Booked")?"green":s.includes("Audit")?"blue":s.includes("Finance")?"violet":"amber";
export default function PaymentWorkbench({rows,role,search,setSearch,open,create,onDelete,departments=[],companies=[],qs=false}:{departments?:string[];companies?:string[];rows:Payment[];role:string;search:string;setSearch:(s:string)=>void;open:(p:Payment)=>void;create:()=>void;onDelete?:(p:Payment)=>void;qs?:boolean}){
 const queues:readonly(readonly[string,string])[]=qs?qsQueues:allQueues;
 const[tab,setTab]=useRemembered(qs?"pay.qsqueue.tab":"pay.workbench.tab",qs?"QS":"All"),[department,setDepartment]=useRemembered("pay.workbench.department","All departments"),[companyPicks,setCompanyPicks]=useRemembered<string[]>("pay.workbench.companyPicks",[]),[status,setStatus]=useRemembered("pay.workbench.status","All statuses"),[from,setFrom]=useRemembered("pay.workbench.from",""),[to,setTo]=useRemembered("pay.workbench.to","");
 /* Tick boxes on All requests, for the roles that keep consolidated payments: the ticked
    requests are combined into a batch there. Requests already in a batch show its number. */
 const canConsolidate=CONSOLIDATION_ROLES.includes(role)&&tab==="All";
 const[budgets,setBudgets]=useState(false);
 const[ticked,setTicked]=useState<number[]>([]),[moving,setMoving]=useState(false),
   [cp,setCp]=useState<Awaited<ReturnType<typeof loadConsolidations>>|null>(null),[cpNote,setCpNote]=useState("");
 const loadCp=()=>loadConsolidations().then(setCp).catch(()=>setCp(null));
 useEffect(()=>{if(CONSOLIDATION_ROLES.includes(role))loadCp()},[role]);
 useEffect(()=>{if(!canConsolidate)setTicked([])},[canConsolidate]);
 const inBatch=(id:number)=>cp?.inBatch[id]||"";
 const closed=["Audit Closed","Payment Released","Expenses Booked","Reconciliation"];
 const match=(p:Payment)=>tab==="QS"&&p.status===QS_VERIFICATION||tab==="QSQuery"&&p.status==="Query Raised"||tab==="QSPassed"&&![QS_VERIFICATION,"Query Raised","Rejected",...closed].includes(p.status)||tab==="All"||tab==="Management"&&p.status==="Management Approval"||tab==="AccountsAvailable"&&["Submitted","Requested"].includes(p.status)||tab==="AccountsMine"&&["Accountant Accepted","Accountant Review"].includes(p.status)||tab==="AuditAvailable"&&p.status==="Pre-Audit Queue"||tab==="AuditMine"&&p.status==="Audit Accepted"||tab==="Observations"&&["Observation - Audit Action","Audit Query"].includes(p.status)||tab==="Recheck"&&p.status==="Audit Reconfirmation"||tab==="Finance"&&["Approved by Auditor – Ready to Release","Management Approval: Yes","Finance Queue"].includes(p.status)||tab==="Closed"&&["Audit Closed","Payment Released","Expenses Booked","Reconciliation"].includes(p.status)||tab==="Rejected"&&p.status==="Rejected";
 /* Every department and company on the registers, not just the ones the requests in
    view happen to carry - otherwise a filter can only ever choose what is already on
    screen. A value a request carries that is no longer on the register (an old
    "Projects") is kept at the end, so those requests can still be found. */
 const withRegister=(register:string[],used:string[])=>{
  const seen=new Set(register);
  return[...register,...Array.from(new Set(used.filter(Boolean))).filter(x=>!seen.has(x)).sort()]};
 const deptChoices=withRegister(departments,rows.map(p=>p.department));
 /* A company name that is not on the register is offered only while some request under it is
    still live. One left behind on rejected requests alone - a mistyped name, turned down for
    exactly that - is not a company anybody filters by; those requests stay in the list under
    "All companies" and in the search. */
 const companyChoices=withRegister(companies,rows.filter(p=>p.status!=="Rejected").map(p=>p.company));
 const shown=useMemo(()=>rows.filter(p=>match(p)&&(department==="All departments"||p.department===department)&&(!companyPicks.length||companyPicks.includes(p.company))&&(status==="All statuses"||p.status===status)&&(!from&&!to||!!p.due&&(!from||p.due>=from)&&(!to||p.due<=to))),[rows,tab,department,companyPicks,status,from,to]);
 const free=shown.filter(p=>!inBatch(p.id));
 const tickedRows=rows.filter(p=>ticked.includes(p.id));
 const allTicked=free.length>0&&free.every(p=>ticked.includes(p.id));
 const toggle=(id:number)=>setTicked(v=>v.includes(id)?v.filter(x=>x!==id):[...v,id]);
 const download=()=>{
  /* Every field of the requests, the same columns as the requestor's report. */
  const report=paymentReport(shown as unknown as ReportRow[]);
  const total=shown.reduce((n,p)=>n+(Number(p.amount)||0),0);
  /* Currencies are mixed in these queues, so the total is only meaningful when one
     is in play - otherwise the figure would silently add dirhams to rupees. */
  const only=Array.from(new Set(shown.map(p=>p.currency)));
  const at=amountColumn(report);
  const foot=only.length===1?[[],report[0].map((_,i)=>i===at-1?only[0]:i===at?total:"")]:[];
  const queue=(queues.find(([k])=>k===tab)||["","All requests"])[1];
  const slug=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");
  const span=from||to?`-due-${from||"start"}-to-${to||"end"}`:"";
  const picked=(!companyPicks.length?"":companyPicks.length===1?"-"+slug(companyPicks[0]):`-${companyPicks.length}-companies`)+(status==="All statuses"?"":"-"+slug(status));
  csv([...report,...foot],
    `payments-${slug(queue)}${department==="All departments"?"":"-"+slug(department)}${picked}${span}-${new Date().toISOString().slice(0,10)}.csv`);
 };
 const qsCounts={waiting:rows.filter(p=>p.status===QS_VERIFICATION).length,query:rows.filter(p=>p.status==="Query Raised").length,
   passed:rows.filter(p=>![QS_VERIFICATION,"Query Raised","Rejected",...closed].includes(p.status)).length,closed:rows.filter(p=>closed.includes(p.status)).length,
   rejected:rows.filter(p=>p.status==="Rejected").length};
 const counts={mgmt:rows.filter(p=>p.status==="Management Approval").length,accounts:rows.filter(p=>["Submitted","Requested"].includes(p.status)).length,audit:rows.filter(p=>p.status==="Pre-Audit Queue").length,obs:rows.filter(p=>["Observation - Audit Action","Audit Query"].includes(p.status)).length,recheck:rows.filter(p=>p.status==="Audit Reconfirmation").length,finance:rows.filter(p=>["Approved by Auditor – Ready to Release","Management Approval: Yes","Finance Queue"].includes(p.status)).length};
 /* The tabs and filters stay pinned while the list scrolls, and the column headings pin under
    them; the tabs can wrap onto two rows, so the block's height is measured for the headings. */
 const panel=useRef<HTMLElement>(null),pin=useRef<HTMLDivElement>(null);
 useEffect(()=>{const el=pin.current;if(!el||typeof ResizeObserver==="undefined")return;
   const set=()=>panel.current?.style.setProperty("--wb-pin-h",`${Math.round(el.getBoundingClientRect().height)}px`);
   set();const ro=new ResizeObserver(set);ro.observe(el);return()=>ro.disconnect()},[]);
 return <div className="page payment-workbench">
  {qs?<><div className="wb-head"><div><small>PROCUREMENT PAYMENT REQUESTS</small><h2>QS verification</h2><p>Every payment request raised under the Procurement department waits here for QS verification before it reaches accounts.</p></div><div className="wb-head-actions"><span className="wb-role"><ShieldCheck/>{roleLabel(role)} view</span></div></div>
  <div className="wb-kpis">
   <article className={qsCounts.waiting?"danger":""}><ClipboardCheck/><span><b>{qsCounts.waiting}</b><small>Waiting for QS</small></span></article>
   <article><AlertTriangle/><span><b>{qsCounts.query}</b><small>Queried to requestor</small></span></article>
   <article><ShieldCheck/><span><b>{qsCounts.passed}</b><small>With accounts onwards</small></span></article>
   <article><CircleDollarSign/><span><b>{qsCounts.closed}</b><small>Completed</small></span></article>
   <article><X/><span><b>{qsCounts.rejected}</b><small>Rejected</small></span></article>
  </div>
  <section className="wb-flow qs"><div className="done"><i><CheckCircle2/></i><b>Request</b><span>Raised by Procurement</span></div><div><i>2</i><b>QS</b><span>Verify the request</span></div><div><i>3</i><b>Accounts</b><span>Match & reconcile</span></div><div><i>4</i><b>Audit</b><span>Verify or observe</span></div><div><i>5</i><b>Management</b><span>Approve for release</span></div><div><i>6</i><b>Finance</b><span>Release after approval</span></div></section></>:<>
  <div className="wb-head"><div><small>{role==="Accountant"?"ACCOUNTS DEPARTMENT WORKSPACE":role==="Auditor"?"AUDIT DEPARTMENT WORKSPACE":"END-TO-END PAYMENT CONTROL"}</small><h2>{role==="Accountant"?"Accounts payment queue":role==="Auditor"?"Audit payment queue":"Accounts & Audit workbench"}</h2><p>Work department-wise while retaining read-only visibility of every payment.</p></div><div className="wb-head-actions">{CONSOLIDATION_ROLES.includes(role)||role==="Management"?<button className="wb-budgets" onClick={()=>setBudgets(true)}><Wallet/>Project budgets</button>:null}<span className="wb-role"><ShieldCheck/>{role} view</span></div></div>
  <div className="wb-kpis">
   <article><WalletCards/><span><b>{counts.accounts}</b><small>Accounts to verify</small></span></article>
   <article><ShieldCheck/><span><b>{counts.audit}</b><small>Audit queue</small></span></article>
   <article className={counts.obs?"danger":""}><AlertTriangle/><span><b>{counts.obs}</b><small>Corrections open</small></span></article>
   <article><FileCheck2/><span><b>{counts.recheck}</b><small>Audit rechecks</small></span></article>
   <article><CircleDollarSign/><span><b>{counts.finance}</b><small>Ready for Finance</small></span></article>
  </div>
  <section className="wb-flow"><div className="done"><i><CheckCircle2/></i><b>Request</b><span>Documents uploaded</span></div><div><i>2</i><b>Accounts</b><span>Match & reconcile</span></div><div><i>3</i><b>Audit</b><span>Verify or observe</span></div><div><i>4</i><b>Correction</b><span>Fix with proof</span></div><div><i>5</i><b>Recheck</b><span>Audit confirms</span></div><div><i>6</i><b>Management</b><span>Approve for release</span></div><div><i>7</i><b>Finance</b><span>Release after approval</span></div></section></>}
  <section className="panel wb-panel" ref={panel}><div className="wb-pin" ref={pin}><div className="wb-tabs">{queues.map(([k,n])=><button key={k} className={tab===k?"active":""} onClick={()=>setTab(k)}>{n}{k==="Observations"&&counts.obs>0?<i>{counts.obs}</i>:k==="Management"&&counts.mgmt>0?<i>{counts.mgmt}</i>:k==="QS"&&qsCounts.waiting>0?<i>{qsCounts.waiting}</i>:null}</button>)}</div><div className="wb-tools"><label><Search/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search request, company, vendor or amount"/></label><select value={department} onChange={e=>setDepartment(e.target.value)}><option>All departments</option>{deptChoices.map(d=><option key={d}>{d}</option>)}</select><MultiSelect options={companyChoices} value={companyPicks} onChange={setCompanyPicks} allLabel="All companies" noun="companies"/><select value={status} onChange={e=>setStatus(e.target.value)}><option>All statuses</option>{Array.from(new Set(rows.map(p=>p.status))).filter(Boolean).sort().map(x=><option key={x}>{x}</option>)}</select><label className="wb-range" title="Filters on the due date shown in the table"><span>Due</span><input type="date" value={from} max={to||undefined} onChange={ev=>setFrom(ev.target.value)} aria-label="Due from"/><i>to</i><input type="date" value={to} min={from||undefined} onChange={ev=>setTo(ev.target.value)} aria-label="Due to"/>{(from||to)&&<button type="button" className="wb-range-clear" title="Clear the date range" onClick={()=>{setFrom("");setTo("")}}>×</button>}</label><button className="wb-export" onClick={download} disabled={!shown.length} title={shown.length?`Download these ${shown.length} requests as a spreadsheet`:"There is nothing in this queue to download"}><Download/>Download report</button></div></div>
   {canConsolidate&&(ticked.length>0||cpNote)&&<div className="cp-bar">{ticked.length>0?<><b>{ticked.length} ticked</b><span>{moneyList(totalsOf(tickedRows as unknown as BatchPayment[]))}</span>
     <button className="primary" onClick={()=>setMoving(true)}><Layers/>Move to consolidated payments</button><button onClick={()=>setTicked([])}><X/>Clear</button></>
     :<span className="cp-done">{cpNote}</span>}</div>}
   <div className="table-wrap"><table className="wb-cols12"><thead><tr><th>{canConsolidate&&<input type="checkbox" className="cp-tick" aria-label="Tick every request shown" title="Tick every request shown that is not in a consolidated payment yet" checked={allTicked} disabled={!free.length} onChange={()=>setTicked(allTicked?[]:free.map(p=>p.id))}/>}REQUEST</th><th>COMPANY / DEPT</th><th>VENDOR</th><th>PROJECT NAME</th><th>JOB CODE / PO</th><th>AMOUNT</th><th>DUE</th><th>VERIFIED BY</th><th>REMARKS</th><th>CURRENT STEP</th><th>STATUS TRACKER</th><th>NEXT ACTION</th></tr></thead><tbody>{shown.map(p=><tr key={p.id} className={ticked.includes(p.id)?"cp-ticked":""} onClick={()=>open(p)}><td>{canConsolidate&&<input type="checkbox" className="cp-tick" aria-label={`Tick ${p.requestNo}`} disabled={!!inBatch(p.id)} title={inBatch(p.id)?`Already in ${inBatch(p.id)}`:"Tick to consolidate"} checked={ticked.includes(p.id)} onClick={e=>e.stopPropagation()} onChange={()=>toggle(p.id)}/>}<b>{p.requestNo}</b>{inBatch(p.id)&&<small><span className="badge violet" title="In this consolidated payment">{inBatch(p.id)}</span></small>}{p.deptPriority?<small><span className={`badge ${p.deptPriority.toLowerCase()}`} title={`Priority set by the department head${p.deptPriorityBy?` (${p.deptPriorityBy})`:""}`}>{p.deptPriority}</span></small>:<small>{p.urgency} priority</small>}{p.createdAt&&<small className="req-when" title="Requested on">{stamp(p.createdAt)}</small>}</td><td>{p.company}<small>{p.department}</small></td><td title={p.vendor}>{p.vendor}</td><td className="wb-project" title={p.project||undefined}>{p.project?<span>{p.project}</span>:"—"}</td><td className="wb-project" title={[p.jbCode||p.projectCode,p.poNumber&&`PO ${p.poNumber}`].filter(Boolean).join(" · ")||undefined}>{(p.jbCode||p.projectCode)?<span>{p.jbCode||p.projectCode}</span>:(p.poNumber?null:"—")}{p.poNumber&&<small>PO {p.poNumber}</small>}<BudgetBadge code={p.jbCode||p.projectCode}/></td><td><b>{p.currency} {p.amount.toLocaleString()}</b></td><td>{p.due}</td><td className="wb-actor">{p.lastActionBy||"—"}
              {p.lastActionAt&&<small>{new Date(p.lastActionAt).toLocaleDateString("en-GB",{day:"numeric",month:"short"})}</small>}</td>
            <td className="wb-remark" title={p.lastActionNote||p.latestRemark||p.rejectionNote||p.resubmitNote||""}>
              {p.lastActionNote||p.latestRemark||p.rejectionNote||p.resubmitNote||"—"}</td>
            <td><span className={`badge ${statusTone(p.status)}`}>{p.status}</span>{isPartPaid(p)&&<small className="part-paid">Part paid · {p.currency} {remainingOf(p).toLocaleString("en-IN")} left</small>}</td><td>{(()=>{const st=stagesFor(p.department),at=stageIndexFor(p.status,p.department);return <div className="stage-track" title={`${st[at]} — step ${at+1} of ${st.length}`}>
              {st.map((x,i)=><i key={x} className={i<=at?"on":""}/>)}
              <small>{st[at]}</small></div>})()}</td><td><div className="wb-row-actions"><Next status={p.status}/>{role==="Administrator"&&onDelete&&<button className="wb-delete" title="Delete this request" onClick={e=>{e.stopPropagation();onDelete(p)}}><Trash2/></button>}</div></td></tr>)}</tbody></table>{!shown.length&&<div className="wb-empty"><CheckCircle2/><b>No items in this queue</b><span>There is nothing requiring action here.</span></div>}</div>
  </section>
  {budgets&&<ProjectBudgets close={()=>setBudgets(false)}/>}
  {moving&&<MoveToConsolidated rows={tickedRows as unknown as BatchPayment[]} batches={cp?.consolidations||[]} close={()=>setMoving(false)}
    done={msg=>{setMoving(false);setTicked([]);setCpNote(`${msg}. Open Consolidated payments for the summary and the PDF.`);loadCp();setTimeout(()=>setCpNote(""),8000)}}/>}
 </div>
}
function Next({status}:{status:string}){let text="Open request";if(status===QS_VERIFICATION)text="QS: verify";else if(["Submitted","Requested","Accountant Review"].includes(status))text="Accounts: accept & verify";else if(status==="Pre-Audit Queue")text="Audit: accept";else if(status==="Audit Accepted")text="Audit: verify checklist";else if(status==="Observation - Audit Action")text="Accounts: fix & add proof";else if(status==="Audit Query")text="Accounts: answer audit query";else if(status==="Audit Reconfirmation")text="Audit: reconfirm & approve";else if(status==="Query Raised")text="Requestor: correct & resubmit";else if(status==="Management Approval")text="Management: approve";else if(status==="Rejected")text="Rejected - closed";else if(["Approved by Auditor – Ready to Release","Management Approval: Yes","Finance Queue"].includes(status))text="Finance: approved & ready to release";return <button className="wb-next">{text}</button>}
