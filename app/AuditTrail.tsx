"use client";
import{useEffect,useState}from"react";
import{ArrowRight,Download,Search}from"lucide-react";
import{useRemembered}from"../lib/remembered";
import{downloadCsv,downloadXlsx}from"../lib/sheet-download";
import{Pager}from"./WorkforceShared";

/* Audit Trail - who did what and when, across the application. Read only, for the
   Administrator and the Audit Head (the servers check that too).

   Three sources, one look: payment requests and the workforce / audit log come from
   this app's API, Material (MRs, POs, enquiries) from the Material API. Each tab keeps
   its own filters, remembered for the browser tab. */

type Source="payments"|"material"|"workforce";
type Row={id:string;at:string;reference:string;recordId?:number|null;link?:string|null;detail:string;
  area:string;action:string;before:string;after:string;actor:string};
type Data={total:number;actors:string[];actions:string[];areas?:{value:string;label:string}[];rows:Row[]};

const SOURCES:[Source,string,string][]=[
  ["payments","Payment requests","Every step of every payment request - raised, approved, queried, corrected, released or deleted."],
  ["material","Material","MRs, purchase orders and enquiries - submitted, approved, validated, changed, issued or cancelled."],
  ["workforce","Vendors, audit & others","Vendor master, employees, audit tasks, receivables, consolidated payments, companies and settings."]];

const LIMIT=50;

/* When, in India time, as people read it. */
const when=(iso:string)=>{const d=new Date(iso);return Number.isNaN(d.getTime())?iso:
  d.toLocaleString("en-GB",{timeZone:"Asia/Kolkata",day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",hour12:false})};
const istDay=()=>new Date(Date.now()+330*60000).toISOString().slice(0,10);

function urlFor(source:Source,f:Record<string,string|number>){
  const q=new URLSearchParams();
  for(const[k,v]of Object.entries(f))if(v!==""&&v!==0)q.set(k,String(v));
  return source==="material"?`/material/api/audit-trail?${q}`:`/api/audit-trail?source=${source}&${q}`}

async function load(url:string):Promise<Data>{
  const res=await fetch(url,{credentials:"include",cache:"no-store"});
  const body=await res.json().catch(()=>({})) as Data&{error?:string;message?:string};
  if(!res.ok)throw new Error(body.error||body.message||"The audit trail could not be loaded.");
  return body}

/* openMaterial is left out for a role with no Material access: those rows then do not open. */
export default function AuditTrail({openPayment,openMaterial}:{openPayment:(id:number)=>void;openMaterial?:(path:string)=>void}){
  const[source,setSource]=useRemembered<Source>("pay.auditTrail.source","payments");
  return <div className="page audit-list-page audit-trail">
    <div className="intro"><div><small>AUDIT</small><h2>Audit Trail</h2>
      <p>Who did what, and when, across the application. Nothing here can be changed.</p></div></div>
    <section className="panel audit-list">
      <div className="audit-list-tabs" role="tablist">{SOURCES.map(([k,l])=>
        <button key={k} role="tab" aria-selected={source===k} className={source===k?"active":""} onClick={()=>setSource(k)}>{l}</button>)}</div>
      <Trail key={source} source={source} openPayment={openPayment} openMaterial={openMaterial}/>
    </section></div>}

function Trail({source,openPayment,openMaterial}:{source:Source;openPayment:(id:number)=>void;openMaterial?:(path:string)=>void}){
  const key=(k:string)=>`pay.auditTrail.${source}.${k}`;
  const[raw,setRaw]=useRemembered(key("q"),"");
  const[q,setQ]=useState(raw);
  const[area,setArea]=useRemembered(key("area"),"");
  const[actor,setActor]=useRemembered(key("actor"),"");
  const[action,setAction]=useRemembered(key("action"),"");
  const[from,setFrom]=useRemembered(key("from"),"");
  const[to,setTo]=useRemembered(key("to"),"");
  const[offset,setOffset]=useRemembered(key("offset"),0);
  const[data,setData]=useState<Data|null>(null);
  const[error,setError]=useState("");
  const[loading,setLoading]=useState(true);
  const[exporting,setExporting]=useState(false);

  // the search waits for a pause in typing, and starts again from the first page
  useEffect(()=>{if(raw===q)return;const t=setTimeout(()=>{setQ(raw);setOffset(0)},300);return()=>clearTimeout(t)},[raw,q,setOffset]);

  const filters={q,area,actor,action,from,to};
  const url=urlFor(source,{...filters,offset,limit:LIMIT});
  useEffect(()=>{
    let dead=false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);setError("");
    load(url).then(d=>{if(!dead)setData(d)}).catch(e=>{if(!dead)setError(e instanceof Error?e.message:String(e))})
      .finally(()=>{if(!dead)setLoading(false)});
    return()=>{dead=true}},[url]);

  const set=(f:(v:string)=>void)=>(e:React.ChangeEvent<HTMLInputElement|HTMLSelectElement>)=>{f(e.target.value);setOffset(0)};
  const narrowed=!!(raw||area||actor||action||from||to);
  const clear=()=>{setRaw("");setQ("");setArea("");setActor("");setAction("");setFrom("");setTo("");setOffset(0)};

  const download=async(format:"csv"|"xlsx")=>{
    setExporting(true);
    try{
      const all=await load(urlFor(source,{...filters,all:1}));
      const columns=["When (India time)","Reference","Details","Area","Action","Before","After / note","By"];
      const rows=all.rows.map(r=>[when(r.at),r.reference,r.detail,r.area,r.action,r.before,r.after,r.actor]);
      const name=`audit-trail-${source}-${istDay()}.${format}`;
      if(format==="xlsx")downloadXlsx(name,"Audit Trail",columns,rows);else downloadCsv(name,columns,rows);
    }catch(e){setError(e instanceof Error?e.message:String(e))}
    finally{setExporting(false)}};

  const open=(r:Row)=>{
    if(source==="payments"&&r.recordId)openPayment(r.recordId);
    else if(source==="material"&&r.link&&openMaterial)openMaterial(r.link)};
  const opens=(r:Row)=>(source==="payments"&&!!r.recordId)||(source==="material"&&!!r.link&&!!openMaterial);
  const about=SOURCES.find(s=>s[0]===source)?.[2];

  return <>
    <div className="audit-list-tools pa-filters">
      <label><Search/><input value={raw} onChange={e=>setRaw(e.target.value)} aria-label="Search the audit trail"
        placeholder={source==="payments"?"Search request no., vendor, action, person or value":"Search reference, action, person or note"}/></label>
      {data?.areas&&<select value={area} onChange={set(setArea)} aria-label="Area">
        <option value="">All areas</option>{data.areas.map(a=><option key={a.value} value={a.value}>{a.label}</option>)}</select>}
      <select value={actor} onChange={set(setActor)} aria-label="Done by">
        <option value="">Everyone</option>{(data?.actors||(actor?[actor]:[])).map(a=><option key={a}>{a}</option>)}</select>
      <select value={action} onChange={set(setAction)} aria-label="Action">
        <option value="">All actions</option>{(data?.actions||(action?[action]:[])).map(a=><option key={a}>{a}</option>)}</select>
      <label className="pa-date">From<input type="date" value={from} max={to||undefined} onChange={set(setFrom)} aria-label="From"/></label>
      <label className="pa-date">To<input type="date" value={to} min={from||undefined} onChange={set(setTo)} aria-label="To"/></label>
      <button type="button" className={from===istDay()&&to===istDay()?"pa-chip on":"pa-chip"}
        onClick={()=>{const d=istDay();setFrom(d);setTo(d);setOffset(0)}}>Today</button>
      {narrowed&&<button type="button" className="pa-chip" onClick={clear}>Clear</button>}
      <span className="at-downloads">
        <button type="button" disabled={exporting||!data?.total} onClick={()=>download("csv")}
          title="Everything matching these filters, as a CSV file"><Download/>Excel (CSV)</button>
        <button type="button" disabled={exporting||!data?.total} onClick={()=>download("xlsx")}
          title="Everything matching these filters, as an Excel file"><Download/>{exporting?"Preparing…":"Excel (.xlsx)"}</button>
      </span>
    </div>
    <p className="at-about">{about} {data?<b>{data.total.toLocaleString("en-IN")} {data.total===1?"entry":"entries"}{narrowed?" match":""}.</b>:null}</p>
    {error?<p className="queue-empty">{error}</p>:null}
    <div className="table-wrap"><table className="at-table">
      <thead><tr><th>WHEN</th><th>REFERENCE</th><th>AREA</th><th>ACTION</th><th>CHANGE / NOTE</th><th>BY</th></tr></thead>
      <tbody>{(data?.rows||[]).map(r=><tr key={r.id} className={opens(r)?"at-opens":""} onClick={()=>opens(r)&&open(r)}
        title={opens(r)?"Open it":undefined}>
        <td data-label="When" className="at-when">{when(r.at)}</td>
        <td data-label="Reference"><b>{r.reference||"—"}</b>{r.detail&&<small>{r.detail}</small>}</td>
        <td data-label="Area">{r.area}</td>
        <td data-label="Action">{r.action}</td>
        <td data-label="Change / note" className="at-change">{r.before&&r.after
          ?<><span className="at-before">{r.before}</span><ArrowRight aria-label="changed to"/><span>{r.after}</span></>
          :(r.after||r.before||<span className="at-none">—</span>)}</td>
        <td data-label="By">{r.actor||"—"}</td>
      </tr>)}</tbody></table>
      {!loading&&!error&&data&&!data.rows.length&&<p className="queue-empty">{narrowed?"Nothing matches these filters.":"Nothing recorded yet."}</p>}
      {loading&&!data&&<p className="queue-empty">Loading…</p>}
    </div>
    {data&&<Pager total={data.total} limit={LIMIT} offset={offset} setOffset={setOffset}/>}
  </>}
