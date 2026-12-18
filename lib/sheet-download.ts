"use client";
import{makeZip}from"./zip";
import{sheetDateSerial,sheetDateText}from"./sheet-dates";

/* A table saved as Excel (.xlsx) or CSV, built in the browser: one sheet, a bold header
   row that stays in view, a filter on every column, numbers kept as numbers. An .xlsx is
   a zip of a few XML files, so the zip writer already here is all it needs. */

type Cell=string|number|null|undefined;

const esc=(v:string)=>v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,"")
  .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");

const colName=(n:number)=>{let s="";for(let i=n+1;i>0;i=Math.floor((i-1)/26))s=String.fromCharCode(65+((i-1)%26))+s;return s};

const cell=(ref:string,v:Cell,style=0)=>{
  const s=style?` s="${style}"`:"";
  if(typeof v==="number"&&Number.isFinite(v))return`<c r="${ref}"${s}><v>${v}</v></c>`;
  // a date is a real Excel date shown day-month-year (style 2, or 3 with the time)
  const date=style?null:sheetDateSerial(v);
  if(date)return`<c r="${ref}" s="${date.time?3:2}"><v>${date.serial}</v></c>`;
  const t=v==null?"":String(v);
  return t?`<c r="${ref}" t="inlineStr"${s}><is><t xml:space="preserve">${esc(t)}</t></is></c>`:""};

function save(blob:Blob,name:string){
  const a=document.createElement("a");
  a.href=URL.createObjectURL(blob);a.download=name;
  document.body.appendChild(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000)}

export function downloadXlsx(name:string,sheet:string,columns:string[],rows:Cell[][]){
  const widths=columns.map((c,i)=>Math.min(60,Math.max(8,c.length+2,...rows.slice(0,2000).map(r=>String(r[i]??"").length+2))));
  const last=`${colName(Math.max(0,columns.length-1))}${rows.length+1}`;
  const title=esc(sheet.replace(/[\\/?*[\]:]/g," ").slice(0,31)||"Sheet1");
  const sheetXml='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'+
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'+
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'+
    `<cols>${widths.map((w,i)=>`<col min="${i+1}" max="${i+1}" width="${w}" customWidth="1"/>`).join("")}</cols>`+
    `<sheetData><row r="1">${columns.map((c,i)=>cell(`${colName(i)}1`,c,1)).join("")}</row>`+
    rows.map((r,ri)=>`<row r="${ri+2}">${columns.map((_,i)=>cell(`${colName(i)}${ri+2}`,r[i])).join("")}</row>`).join("")+
    `</sheetData><autoFilter ref="A1:${last}"/></worksheet>`;
  const files:Record<string,string>={
    "[Content_Types].xml":'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    "_rels/.rels":'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    "xl/workbook.xml":'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'+
      `<sheets><sheet name="${title}" sheetId="1" r:id="rId1"/></sheets>`+
      `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${title.replace(/'/g,"''")}'!$A$1:$${colName(Math.max(0,columns.length-1))}$${rows.length+1}</definedName></definedNames></workbook>`,
    "xl/_rels/workbook.xml.rels":'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    "xl/styles.xml":'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="dd-mm-yyyy"/><numFmt numFmtId="165" formatCode="dd-mm-yyyy hh:mm"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF2F4F7"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    "xl/worksheets/sheet1.xml":sheetXml};
  const enc=new TextEncoder();
  const zip=makeZip(Object.entries(files).map(([n,d])=>({name:n,data:enc.encode(d)})));
  save(new Blob([zip],{type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}),name)}

export function downloadCsv(name:string,columns:string[],rows:Cell[][]){
  const q=(v:Cell)=>`"${String(sheetDateText(v)??v??"").replace(/"/g,'""')}"`;
  const text="﻿"+[columns,...rows].map(r=>r.map(q).join(",")).join("\r\n");
  save(new Blob([text],{type:"text/csv;charset=utf-8"}),name)}
