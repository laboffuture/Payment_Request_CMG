/* Every role in the one application, in two families.

   Payment roles open the payment, audit and workforce screens. Material roles open the
   Material Management screens, whose rules are enforced by the Material API; each maps
   to that API's role code. One login may hold roles from both families - the same
   person then has both sets of features and switches between them in the header.

   Administrator belongs to both: it runs the payment side and is ADMIN on the material
   side, so one administrator manages the whole application. */
/* The payment side's QS. Saved under its own name, because "QS" is already the Material
   Quantity Surveyor's - one name would make them one role. Shown as "QS", and works exactly
   as a Requestor does: raises payment requests and follows its own. */
export const PAYMENT_QS="QS (Payment)";
export const PAYMENT_ROLES=["Requestor",PAYMENT_QS,"Department Head","Accountant","Auditor","Finance",
  "Management","Cost Control","Audit Head","Administrator"] as const;
/** A role that works as a Requestor: the Requestor itself, and the payment QS. */
export const actsAsRequestor=(r:string)=>r==="Requestor"||r===PAYMENT_QS;

export const MATERIAL_ROLES={
  "Site Engineer":"SITE",
  "Project Manager":"PM",
  "QS":"QS",
  "Quantity Verifier":"VIEW",
  "Procurement":"PROC",
  "Procurement Manager":"PROC_MGR",
  "Store":"STORE",
  "Operations":"OPS",
  "Management (Material)":"MGMT",
  "IT Manager":"IT",
  "Material Admin":"ADMIN",
  "Vendor":"VENDOR",
} as const;

export type MaterialRoleName=keyof typeof MATERIAL_ROLES;

/* The name a role is shown by, where it differs from the name it is saved under. The saved
   name stays as it is - logins, sessions and the Material API all hold "QS". */
const ROLE_LABELS:Record<string,string>={"QS":"Quantity Surveyor","QS (Payment)":"QS"};
export const roleLabel=(r:string)=>ROLE_LABELS[r]||r;
export type MaterialRoleCode=(typeof MATERIAL_ROLES)[MaterialRoleName];

export const MATERIAL_ROLE_NAMES=Object.keys(MATERIAL_ROLES) as MaterialRoleName[];

export const isPaymentRole=(r:string)=>(PAYMENT_ROLES as readonly string[]).includes(r);
export const isMaterialRole=(r:string):r is MaterialRoleName=>r in MATERIAL_ROLES;

/* The Material roles switched on: offered under Users & access, and opening their Material
   menus. All of them, since 6 Oct 2026 (Procurement and Procurement Manager were first). A
   role left out of this list is offered to nobody and opens nothing. */
export const ENABLED_MATERIAL_ROLES:MaterialRoleName[]=["Site Engineer","Project Manager","QS","Quantity Verifier","Procurement",
  "Procurement Manager","Store","Operations","Management (Material)","IT Manager","Material Admin","Vendor"];
export const isEnabledMaterialRole=(r:string)=>(ENABLED_MATERIAL_ROLES as string[]).includes(r);
/* A role that cannot be given to a login yet: a Material role not switched on. */
export const disabledRoles=(roles:string[]=[])=>roles.filter(r=>isMaterialRole(r)&&!isEnabledMaterialRole(r));

/* The material role a header role selection stands for, or null for a payment-only role. */
export const materialCodeFor=(role:string):MaterialRoleCode|null=>
  role==="Administrator"?"ADMIN":isMaterialRole(role)&&isEnabledMaterialRole(role)?MATERIAL_ROLES[role]:null;

export const hasPaymentAccess=(roles:string[]=[])=>roles.some(isPaymentRole);

/* Material scope held against the login: a Site Engineer's projects (empty = all) and a
   Vendor's supplier. */
export type MaterialScope={projectIds:string[];vendorId:string};
export const parseMaterialScope=(raw:unknown):MaterialScope=>{
  try{const v=typeof raw==="string"?JSON.parse(raw||"{}"):raw||{};
    return{projectIds:Array.isArray((v as any).projectIds)?(v as any).projectIds.map(String):[],
      vendorId:String((v as any).vendorId||"")}}
  catch{return{projectIds:[],vendorId:""}}};
