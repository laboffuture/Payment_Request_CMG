import{and,count,desc,eq,gte,like,lt,or,sql,type SQL}from"drizzle-orm";
import{getDb}from"../../../db";
import{auditLogs,paymentRequests,wfLogs}from"../../../db/schema";
import{requireAuth}from"../../../lib/auth";
import{bad,oops}from"../../../lib/workforce-api";

/* The Audit Trail: who did what, when, read only. Administrators and the Audit Head
   ("admin" level) and nobody else.

   ?source=payments   every step of every payment request (audit_logs)
   ?source=workforce  vendors, employees, audit tasks, receivables, settings… (wf_logs)
   Material's own trail is served by the Material API.

   Filters: q (words, all must match), actor, action, area (workforce only), from / to (India days), and
   offset / limit for the page. ?all=1 returns every match (up to EXPORT_MAX) for the
   Excel downloads. */

const PAGE_MAX=200,EXPORT_MAX=50000;

/* An India day's start, as UTC, in the two stamp formats the tables keep. */
const istStart=(day:string)=>new Date(Date.parse(day+"T00:00:00Z")-330*60000);
const plusDay=(d:Date)=>new Date(d.getTime()+864e5);
const sqliteStamp=(d:Date)=>d.toISOString().slice(0,19).replace("T"," ");
const isDay=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&!Number.isNaN(Date.parse(s+"T00:00:00Z"));

export async function GET(req:Request){
  try{
    const{response}=await requireAuth(req,"admin");
    if(response)return response;
    const u=new URL(req.url);
    const p=(k:string)=>(u.searchParams.get(k)||"").trim();
    const source=p("source")||"payments";
    if(source!=="payments"&&source!=="workforce")return bad("Unknown source.");
    const from=p("from"),to=p("to");
    if((from&&!isDay(from))||(to&&!isDay(to)))return bad("Dates are YYYY-MM-DD.");
    const all=p("all")==="1";
    const limit=all?EXPORT_MAX:Math.min(PAGE_MAX,Math.max(1,Number(p("limit"))||50));
    const offset=all?0:Math.max(0,Number(p("offset"))||0);
    const words=p("q").toLowerCase().split(/\s+/).filter(Boolean).slice(0,8);
    const db=await getDb();

    if(source==="payments"){
      const ref=sql<string>`coalesce(${paymentRequests.requestNo},'')`;
      const where:SQL[]=[];
      if(p("actor"))where.push(eq(auditLogs.actor,p("actor")));
      if(p("action"))where.push(eq(auditLogs.action,p("action")));
      if(from)where.push(gte(auditLogs.createdAt,sqliteStamp(istStart(from))));
      if(to)where.push(lt(auditLogs.createdAt,sqliteStamp(plusDay(istStart(to)))));
      for(const w of words){
        const like_=`%${w.replace(/[%_\\]/g,"\\$&")}%`;
        where.push(or(sql`lower(${ref}) like ${like_} escape '\\'`,
          sql`lower(coalesce(${paymentRequests.vendor},'')) like ${like_} escape '\\'`,
          sql`lower(${auditLogs.action}) like ${like_} escape '\\'`,sql`lower(${auditLogs.actor}) like ${like_} escape '\\'`,
          sql`lower(${auditLogs.previousValue}) like ${like_} escape '\\'`,sql`lower(${auditLogs.newValue}) like ${like_} escape '\\'`)!)}
      const cond=where.length?and(...where):undefined;
      const base=db.select({id:auditLogs.id,at:auditLogs.createdAt,recordId:auditLogs.recordId,action:auditLogs.action,
          before:auditLogs.previousValue,after:auditLogs.newValue,actor:auditLogs.actor,
          requestNo:paymentRequests.requestNo,vendor:paymentRequests.vendor,company:paymentRequests.company,
          status:paymentRequests.status})
        .from(auditLogs).leftJoin(paymentRequests,eq(paymentRequests.id,auditLogs.recordId));
      const[rows,[total],actors,actions]=await Promise.all([
        base.where(cond).orderBy(desc(auditLogs.createdAt),desc(auditLogs.id)).limit(limit).offset(offset),
        db.select({n:count()}).from(auditLogs).leftJoin(paymentRequests,eq(paymentRequests.id,auditLogs.recordId)).where(cond),
        all?[]:db.selectDistinct({v:auditLogs.actor}).from(auditLogs).orderBy(auditLogs.actor),
        all?[]:db.selectDistinct({v:auditLogs.action}).from(auditLogs).orderBy(auditLogs.action)]);
      return Response.json({
        total:total?.n??0,
        actors:actors.map(a=>a.v).filter(Boolean),
        actions:actions.map(a=>a.v).filter(Boolean),
        rows:rows.map(r=>({
          id:`p${r.id}`,
          at:r.at.replace(" ","T")+"Z",
          // a deleted request keeps its number in the entry that records the deletion
          reference:r.requestNo||(r.action==="Payment request deleted"?r.before.split(" · ")[0]:"")||`Request #${r.recordId}`,
          recordId:r.requestNo?r.recordId:null,
          detail:[r.vendor,r.company].filter(Boolean).join(" · "),
          area:"Payment request",
          action:r.action,before:r.before,after:r.after,actor:r.actor}))})}

    const where:SQL[]=[];
    if(p("area"))where.push(eq(wfLogs.entity,p("area")));
    if(p("actor"))where.push(eq(wfLogs.actor,p("actor")));
    if(p("action"))where.push(eq(wfLogs.action,p("action")));
    if(from)where.push(gte(wfLogs.at,istStart(from).toISOString()));
    if(to)where.push(lt(wfLogs.at,plusDay(istStart(to)).toISOString()));
    for(const w of words){
      const like_=`%${w}%`;
      where.push(or(like(sql`lower(${wfLogs.entity})`,like_),like(sql`lower(${wfLogs.entityId})`,like_),
        like(sql`lower(${wfLogs.action})`,like_),like(sql`lower(${wfLogs.actor})`,like_),like(sql`lower(${wfLogs.detail})`,like_))!)}
    const cond=where.length?and(...where):undefined;
    const[rows,[total],actors,actions,areas]=await Promise.all([
      db.select().from(wfLogs).where(cond).orderBy(desc(wfLogs.at),desc(wfLogs.id)).limit(limit).offset(offset),
      db.select({n:count()}).from(wfLogs).where(cond),
      all?[]:db.selectDistinct({v:wfLogs.actor}).from(wfLogs).orderBy(wfLogs.actor),
      all?[]:db.selectDistinct({v:wfLogs.action}).from(wfLogs).orderBy(wfLogs.action),
      all?[]:db.selectDistinct({v:wfLogs.entity}).from(wfLogs)]);
    return Response.json({
      total:total?.n??0,
      actors:actors.map(a=>a.v).filter(Boolean),
      actions:actions.map(a=>a.v).filter(Boolean),
      areas:areas.map(a=>({value:a.v,label:areaOf(a.v)})).filter(a=>a.value).sort((a,b)=>a.label.localeCompare(b.label)),
      rows:rows.map(r=>({id:`w${r.id}`,at:r.at,reference:r.entityId,recordId:null,detail:"",
        area:areaOf(r.entity),
        action:r.action,before:"",after:r.detail,actor:r.actor}))});
  }catch(e){return oops(e)}}

/* The workforce log's entity names, as people say them. */
const AREA:Record<string,string>={vendor:"Vendor master",employee:"Employee","audit-task":"Audit task",setting:"Settings",
  task:"Task",consolidation:"Consolidated payment",company:"Company",observation:"Observation",token:"Access token",
  receivable:"Accounts receivable",batch:"Consolidated batch",planning:"Planning & procurement",collection:"Debt collection",
  completion:"Completion billing","billing-job":"Completion billing job",department:"Department",role:"Role",user:"User"};
const areaOf=(e:string)=>AREA[e]||e.replace(/-/g," ").replace(/^\w/,c=>c.toUpperCase());
