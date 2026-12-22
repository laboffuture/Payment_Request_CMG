/* How far a payment request has travelled.

   This existed twice and disagreed with itself: the request detail matched statuses
   exactly against Requested/Accounts/Audit/Correction/Recheck/Release, while the
   requestor's panel matched loosely against Requested/Accounts/Audit/Correction/
   Finance/Closed - so "Approved by Auditor - Ready to Release" was the last stage in one
   and the middle of audit in the other, because it contains the word "Audit". One
   reading, used everywhere, so a list and the request it opens cannot tell different
   stories. */

/* Management sits after audit, before release: Request -> Accounts -> Audit -> Management ->
   Finance, for a company that needs management approval. Others pass straight from audit to
   release. */
export const STAGES=["Requested","Accounts","Audit","Correction","Recheck","Management","Release"];

const AT:Record<string,number>={
  // with the requestor: sent back to them with a query, to correct and resubmit
  "Query Raised":0,
  // closed by accounts or audit - the requestor raises a new request instead
  "Rejected":0,
  // accounts
  "Submitted":1,"Requested":1,"Accountant Accepted":1,"Accountant Review":1,
  // audit
  "Pre-Audit Queue":2,"Audit Accepted":2,
  // back to accounts to put something right
  "Observation - Audit Action":3,"Audit Query":3,"Audit Rejected":3,
  "Management Approval: No":3,
  // audit looks again
  "Audit Reconfirmation":4,
  // cleared by audit, waiting for management (Top Rock Global's requests)
  "Management Approval":5,
  // cleared for release, and beyond
  "Approved by Auditor – Ready to Release":6,"Management Approval: Yes":6,
  "Finance Queue":6,"Audit Cleared":6,"Payment Released":6,"Expenses Booked":6,"Reconciliation":6,
  "Audit Closed":6};

/* 0 to 6. An unknown status sits at the start rather than pretending to progress. */
export const stageIndex=(status:string)=>AT[status]??0;
export const stageLabel=(status:string)=>STAGES[stageIndex(status)];

/* QS verification, for requests raised under the Procurement department only:
   Request -> QS -> Accounts -> Audit -> Management -> Finance. A new Procurement request waits
   for the payment QS (the "QS (Payment)" role) to verify it before it reaches accounts; every
   other department goes straight to accounts as before. */
export const QS_VERIFICATION="QS Verification";
export const QS_DEPARTMENTS=["Procurement"];
export const isQsDepartment=(department:string|null|undefined)=>
  QS_DEPARTMENTS.some(d=>squash(d)===squash(String(department||"")));
const QS_STAGES=[STAGES[0],"QS",...STAGES.slice(1)];
/** The stages a request passes through: with the QS step for a Procurement request. */
export const stagesFor=(department:string|null|undefined)=>isQsDepartment(department)?QS_STAGES:STAGES;
/** Where a request is among stagesFor(its department). */
export const stageIndexFor=(status:string,department:string|null|undefined)=>{
  if(!isQsDepartment(department))return stageIndex(status);
  if(status===QS_VERIFICATION)return 1;
  const i=stageIndex(status);
  return i===0?0:i+1};
export const stageLabelFor=(status:string,department:string|null|undefined)=>
  stagesFor(department)[stageIndexFor(status,department)];

/* Management approval after audit, before finance. A request raised for one of these companies
   goes through accounts and audit as any other, then waits for management, and reaches finance
   release only once management approves it. Matched on the name with case, spaces
   and punctuation ignored, so "TOP ROCK GLOBAL" and "TopRock Global" are one company. */
/* The companies are an administrator's setting (Settings -> Payment approvals, stored as
   payment.managementApproval); this is what applies before anyone has changed it. */
export const MANAGEMENT_FIRST_COMPANIES=["TOP ROCK GLOBAL"];
export const MANAGEMENT_APPROVAL="Management Approval";
/* Finance release onwards: approved and waiting to be paid, and paid. Rejecting a request
   here is an administrator's decision alone - it undoes what audit cleared, or money paid. */
export const FINANCE_STAGES=["Approved by Auditor – Ready to Release","Management Approval: Yes","Finance Queue"];
/* Finance closes a request at release one of two ways: paid (with the UTR number), or booked
   as an expense (with the voucher number). Both are finished in every count. */
export const EXPENSES_BOOKED="Expenses Booked";
export const PAID_STAGES=["Payment Released",EXPENSES_BOOKED,"Reconciliation"];
export const MANAGEMENT_ROLES=["Management","Administrator"];
export const MANAGEMENT_SETTING="payment.managementApproval";
/* approvers: for a company, the logins (emails) of the managers who approve its requests.
   A company with nobody named is approved by anyone holding the Management role. */
export type ManagementSetting={enabled:boolean;companies:string[];approvers?:Record<string,string[]>};
const squash=(s:string)=>String(s||"").toLowerCase().replace(/[^a-z0-9]/g,"");
/* The currency a company's payment requests start in. TOP ROCK GLOBAL pays in rupees; a
   company not listed starts on the first currency of the list, as before. The requester
   can still pick another currency for a particular payment. Matched like the companies
   above, so "TopRock Global" is the same company. */
export const COMPANY_CURRENCY:Record<string,string>={"TOP ROCK GLOBAL":"INR"};
export const defaultCurrencyFor=(company:string,currencies:string[])=>{
  const key=Object.keys(COMPANY_CURRENCY).find(c=>squash(c)===squash(company));
  const want=key?COMPANY_CURRENCY[key]:"";
  return want&&currencies.includes(want)?want:""};
/** The managers named for a company's requests (emails, lower case); empty = anyone in Management. */
export const approversOf=(setting:ManagementSetting,company:string)=>{
  const key=Object.keys(setting.approvers||{}).find(c=>squash(c)===squash(company));
  return key?(setting.approvers?.[key]||[]).map(e=>e.toLowerCase()):[]};
export const needsManagementApproval=(company:string,setting:ManagementSetting={enabled:true,companies:MANAGEMENT_FIRST_COMPANIES})=>
  setting.enabled&&setting.companies.some(c=>squash(c)===squash(company));

/* Finished, as the requestor counts it: nothing further is expected of anyone. A rejected
   request is finished too - it is closed, and what follows it is a new request. */
export const isFinished=(status:string)=>
  ["Payment Released","Expenses Booked","Reconciliation","Audit Closed","Rejected"].includes(status);

/* The priority a department head may give a request. Optional, and no part of the flow:
   it is a label accounts, audit and finance can read, and it moves nothing. "Delivered" tells
   them the goods or work have reached site. It can be given from the moment a request is past
   management approval (or was never subject to it) until the request is closed - released or rejected. */
export const DEPT_PRIORITIES=["Critical","High","Medium","Delivered"] as const;
export const DEPT_PRIORITY_ROLES=["Department Head","Administrator"];
const PRIORITY_CLOSED=["Management Approval","Rejected","Payment Released","Expenses Booked","Reconciliation","Audit Closed"];
export const priorityOpen=(status:string)=>!PRIORITY_CLOSED.includes(status);

/* Paying a request in parts. What has been paid against a request so far: all of it once it
   is released or booked (requests released in one go before part payments existed carry no
   paid amount), otherwise the total of the part payments recorded on it. */
export const RELEASED="Payment Released";
type PaidFacts={status:string;amount:number|string;paidAmount?:number|string|null};
const cents=(n:number)=>Math.round(n*100)/100;
export const paidOf=(p:PaidFacts)=>PAID_STAGES.includes(p.status)?cents(Number(p.amount)||0)
  :cents(Math.min(Number(p.paidAmount)||0,Number(p.amount)||0));
/* Still to pay. Nothing once released, booked or rejected. */
export const remainingOf=(p:PaidFacts)=>PAID_STAGES.includes(p.status)||p.status==="Rejected"?0
  :cents(Math.max(0,(Number(p.amount)||0)-(Number(p.paidAmount)||0)));
/* Paid in part and still waiting for the rest. */
export const isPartPaid=(p:PaidFacts)=>!PAID_STAGES.includes(p.status)&&(Number(p.paidAmount)||0)>0;
/* One payment made against a request, as the screens get it. */
export type PartPayment={id:number;amount:number;paidOn:string;utrNumber:string;note:string;createdBy:string;createdAt:string};
