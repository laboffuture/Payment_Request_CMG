'use client';

import {
  BRAND_LOGO_URL,
  PO_ST,
  TAX_MODE_LABELS,
  PO_PAYMENT_MODE_LABELS,
  type PoPaymentMode,
  chipFor,
  type CompanyDto,
  type DeliverTo,
  type PoLineDto,
  type PoStatus,
  type TaxMode,
  type VendorDto,
} from '@cm/shared';
import { Fragment, type CSSProperties } from 'react';
import { fmtDate, money, qty } from '@mm/lib/format';
import { useReference } from '@mm/lib/reference';

/**
 * The printable purchase order.
 * Prototype origin: poDoc(p, ov) — the same markup serves the wizard's step-3
 * preview and the saved PO, so what the buyer reviews is what prints.
 *
 * The worker renders an equivalent document for the vendor's email attachment
 * (apps/worker/src/pdf/poDocument.ts); both read the same stored figures.
 */
/** A PO line as printed: the MR(s) it was bought for ride along with it. */
export type PoDocumentLine = PoLineDto & { mrNos?: string[] };

export interface PoDocumentData {
  displayNo: string;
  status: PoStatus;
  company: CompanyDto | null;
  vendor: VendorDto | null;
  deliverTo: DeliverTo;
  deliveryDate: string;
  /** empty = "Main store" / the site */
  deliveryAddress?: string;
  /** empty = the billing company's own address */
  billingAddress?: string;
  terms: string;
  notes: string;
  /** special remarks written for this order (optional) */
  conditions?: string;
  /** Credit or Bank; empty on a PO saved before it was asked, and then not printed */
  paymentMode?: PoPaymentMode | '';
  creditDays?: number | null;
  /** a purchase order's advance, as % of the order; null or absent = none */
  advancePct?: number | null;
  advanceDays?: number | null;
  taxMode: TaxMode;
  currency: string;
  projectCodes: string[];
  rfqNo: string | null;
  /** Procurement */
  createdByName: string;
  /** Procurement Manager */
  checkedByName?: string | null;
  /** QS */
  verifiedByName?: string | null;
  /** Management */
  approvedByName: string | null;
  date?: string;
  lines: PoDocumentLine[];
  totals: { subtotal: number; taxTotal: number; total: number };
  /** optional extra charges, printed between the tax and the total; already inside totals.total */
  charges?: { type: string; amount: number; tax?: number }[];
}

/*
 * The document's own layout rules. They are plain class names on purpose: the
 * application's global stylesheet has a bare `.grid` rule (two uneven columns)
 * that would otherwise override utility classes here.
 */
const DOC_CSS = `
.po-doc-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;border-bottom:2px solid currentColor;padding-bottom:12px}
.po-doc-co{display:flex;align-items:flex-start;gap:12px}
.po-doc-stack{display:flex;flex-direction:column;gap:4px;font-size:13px}
.po-doc-title{display:flex;flex-direction:column;gap:4px;align-items:flex-end;text-align:right;font-size:13px}
.po-doc-info{display:grid;grid-template-columns:1fr 1fr;gap:12px 32px;align-items:start;margin:16px 0;font-size:13px}
.po-doc-rows{display:grid;grid-template-columns:120px 12px 1fr;row-gap:4px;align-content:start}
.po-doc-rows>span:nth-child(3n){white-space:pre-line;overflow-wrap:anywhere}
.po-doc-table{width:100%;min-width:0!important}
.po-doc-sign{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;margin-top:40px;font-size:13px}
.po-doc-sign>div{display:flex;flex-direction:column;gap:4px;text-align:center}
.po-doc-sign>div>em{font-style:normal;font-size:12px;line-height:1.3}
.po-doc-sign>div>span{border-top:1px solid currentColor;margin-top:24px;padding-top:4px;min-height:22px}
@media screen and (max-width:700px){.po-doc-info{grid-template-columns:1fr}.po-doc-sign{grid-template-columns:1fr 1fr}}
/* printed, the whole order (rows, totals, terms, signatures) fits one A4 sheet. No page margin, so the
   browser has nowhere to print its own header and footer (the page title, URL and date); the 10mm border
   is the order's own padding instead */
@page{size:A4;margin:0}
@media print{
.po-doc{padding:10mm!important}
.po-doc-head{padding-bottom:6px}
.po-doc-head img{max-height:44px}
.po-doc-stack,.po-doc-title{font-size:10.5px;gap:1px}
.po-doc-stack>b{font-size:13px}
.po-doc-title>b{font-size:15px}
.po-doc-info{margin:8px 0;gap:4px 24px;font-size:10.5px;line-height:1.3}
.po-doc-rows{grid-template-columns:96px 10px 1fr;row-gap:1px}
.po-doc-table{font-size:10px}
.po-doc-table th,.po-doc-table td{padding:3px 5px!important;line-height:1.25}
.po-doc-table small{font-size:9px!important}
.po-doc>p,.po-doc>div.mt-3{font-size:10.5px!important;margin-top:6px!important}
.po-doc-sign{margin-top:14px;font-size:10.5px;gap:10px;break-inside:avoid}
.po-doc-sign>div{gap:1px}
.po-doc-sign>div>em{font-size:9.5px}
.po-doc-sign>div>span{margin-top:22px;min-height:0}
}
`;

const COLUMNS = ['S.No', 'Item Name', 'MR No.', 'UOM', 'Qty', 'Rate', 'Amount'];
const NUMERIC = new Set(['Qty', 'Rate', 'Amount']);

/** The advance procurement can pick on a PO (subcontractor or purchase): 10% to 100%. */
export const SUB_ADVANCE_PCTS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

/** Within how many days the advance is paid. */
export const SUB_ADVANCE_DAYS = [1, 2, 3, 5, 7, 10, 15, 21, 30];

/**
 * A subcontractor order keeps its advance in the PO's payment terms as
 * "Advance 30% within 7 days" ("Advance 30%" before the days were asked).
 * Anything else (an order made before the choice existed) has nothing picked: null.
 */
const parseAdvance = (terms: string | undefined) =>
  /^Advance (\d+)%(?: within (\d+) days?)?$/.exec((terms ?? '').trim());
export const subAdvanceOf = (terms: string | undefined): number | null => {
  const m = parseAdvance(terms);
  return m && SUB_ADVANCE_PCTS.includes(Number(m[1])) ? Number(m[1]) : null;
};
export const subAdvanceDaysOf = (terms: string | undefined): number | null => {
  const m = parseAdvance(terms);
  return m?.[2] && SUB_ADVANCE_DAYS.includes(Number(m[2])) ? Number(m[2]) : null;
};
export const subAdvanceTerms = (pct: number | null, days: number | null) =>
  pct ? `Advance ${pct}%${days ? ` within ${days} day${days === 1 ? '' : 's'}` : ''}` : '';

/** The payment and terms block: a fixed label column, values lined up beside it. */
const TERMS_GRID: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '150px 1fr',
  columnGap: 12,
  rowGap: 4,
  margin: 0,
};
const TERMS_LABEL: CSSProperties = { fontWeight: 700, margin: 0 };
const TERMS_VALUE: CSSProperties = { margin: 0, lineHeight: 1.45 };

/** "30% upon confirmation of the order (within 7 days)." */
const advanceText = (advance: number | null, days: number | null) =>
  `${advance ? `${advance}%` : '10%–50%'} upon confirmation of the order` +
  (days ? ` (within ${days} day${days === 1 ? '' : 's'})` : '') +
  '.';

/**
 * A subcontractor order prints these payment terms, in place of the PO's own payment terms.
 * With the whole amount paid in advance nothing is left to pay later, so only the advance prints.
 */
const subPaymentTerms = (advance: number | null, days: number | null): [string, string][] => [
  ['Advance Payment', advanceText(advance, days)],
  ...(advance === 100 ? [] : SUB_LATER_TERMS),
];
const SUB_LATER_TERMS: [string, string][] = [
  [
    'Progressive Payment',
    'Based on actual work progress, subject to measurement sheet verification and mutual approval by the Project Manager and Vendor.',
  ],
  [
    'Final Payment',
    'Balance 10% upon completion of work and submission of the Handing Over Certificate duly signed by the Project Manager.',
  ],
];

export function PoDocument({ preview }: { preview: PoDocumentData }) {
  const { company, vendor, lines, totals, taxMode, currency, projectCodes } = preview;
  // The project(s) this order is for, by number and by name. One PO can serve several.
  const reference = useReference();
  const projectNames = projectCodes
    .map((code) => reference.projects.find((p) => p.code === code)?.name ?? '')
    .filter(Boolean);
  const charges = (preview.charges ?? []).filter((c) => c.amount);
  // An order placed only against sub-contractor requests (SUB-...) is a subcontractor order.
  const mrNos = lines.flatMap((l) => l.mrNos ?? []);
  const sub = mrNos.length > 0 && mrNos.every((no) => no.startsWith('SUB-'));
  const displayNo = sub && preview.displayNo === 'PO-(new)' ? 'SUB-(new)' : preview.displayNo;

  const split = taxMode === 'CGST_SGST';
  const span = COLUMNS.length - 1;

  // One tax row per distinct rate, as the prototype prints it (§7).
  const byRate = new Map<number, number>();
  for (const line of lines) {
    if (taxMode === 'NONE' || !line.gstPct) continue;
    const amount = line.qty * line.rate;
    byRate.set(
      line.gstPct,
      Math.round(((byRate.get(line.gstPct) ?? 0) + (amount * line.gstPct) / 100) * 100) /
        100,
    );
  }

  const deliveryAddress =
    preview.deliveryAddress ||
    (preview.deliverTo === 'SITE' ? `Site — ${projectCodes.join(', ')}` : 'Main store');
  const billingAddress =
    preview.billingAddress ||
    [company?.legalName || company?.name, company?.address].filter(Boolean).join('\n');
  const approved =
    preview.status === 'REJECTED' ? null : preview.approvedByName;

  return (
    <div className="po-doc bg-white border border-line rounded-card p-7 max-w-[900px] print:border-0 print:p-0">
      <style>{DOC_CSS}</style>
      <div className="po-doc-head">
        <div className="po-doc-co">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={company?.logoUrl || BRAND_LOGO_URL}
            alt="Chandramari Group"
            className="max-h-16 max-w-[200px] object-contain"
          />
          <div className="po-doc-stack">
            <b className="text-lg">{company?.legalName || company?.name}</b>
            <span className="whitespace-pre-line">{company?.address}</span>
            {company?.taxNo ? (
              <span>
                {company.taxLabel}: {company.taxNo}
              </span>
            ) : null}
            {company?.phone || company?.email ? (
              <span>{[company?.phone, company?.email].filter(Boolean).join(' · ')}</span>
            ) : null}
          </div>
        </div>

        <div className="po-doc-title">
          <b className="text-xl">{sub ? 'SUBCONTRACTOR ORDER' : 'PURCHASE ORDER'}</b>
          <span>Status: {chipFor(PO_ST, preview.status).label}</span>
        </div>
      </div>

      {/* Vendor on the left, the order on the right — label : value, colons aligned. */}
      <div className="po-doc-info">
        <InfoRows
          rows={[
            ['Vendor No', vendor?.code],
            ['Vendor Name', vendor?.name],
            ['Country', vendor?.country],
            ['Number', vendor?.phone],
            ['Email', vendor?.email],
            ['GST No', vendor?.taxNo],
          ]}
        />
        <InfoRows
          rows={[
            ['Order No', <span key="no" className="font-mono">{displayNo}</span>],
            [sub ? 'Order Date' : 'PO Date', fmtDate(preview.date ?? new Date().toISOString())],
            ['Project No', projectCodes.join(', ')],
            ['Project Name', projectNames.join(', ')],
            ['Delivery Address', deliveryAddress],
            ['Billing Address', billingAddress],
            ['Delivery Date', fmtDate(preview.deliveryDate)],
          ]}
        />
      </div>

      <table className="po-doc-table w-full border-collapse text-xs">
        <thead>
          <tr>
            {COLUMNS.map((h) => (
              <th
                key={h}
                className={`border border-[#D5D1C8] px-2 py-[6px] bg-bg ${
                  h === 'S.No' ? 'text-center w-[44px]' : NUMERIC.has(h) ? 'text-right' : 'text-left'
                }`}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {lines.map((line, index) => (
            <tr key={line.id}>
              <Cell center>{index + 1}</Cell>
              {/* The item by name, with what was asked for in small print underneath. The
                  description is left out when it only repeats the name. */}
              <Cell>
                <b className="block font-semibold">{line.itemName}</b>
                {line.measurement ? (
                  <small className="block text-[11px] font-semibold mt-[2px]">Size: {line.measurement}</small>
                ) : null}
                {line.description && line.description.trim() !== (line.itemName || '').trim() ? (
                  <small className="block whitespace-pre-line text-[11px] leading-[1.35] mt-[2px] opacity-80">
                    {line.description}
                  </small>
                ) : null}
              </Cell>
              <Cell>
                <span className="font-mono">{(line.mrNos ?? []).join(', ')}</span>
              </Cell>
              <Cell>{line.unit}</Cell>
              <Cell right>{qty(line.qty)}</Cell>
              <Cell right>{money(line.rate)}</Cell>
              <Cell right>{money(line.qty * line.rate)}</Cell>
            </tr>
          ))}

          <tr>
            <Cell colSpan={span} right>
              Subtotal
            </Cell>
            <Cell right>{money(totals.subtotal)}</Cell>
          </tr>

          {[...byRate.entries()]
            .sort((a, b) => a[0] - b[0])
            .flatMap(([rate, tax]) =>
              split
                ? [
                    <tr key={`c${rate}`}>
                      <Cell colSpan={span} right>
                        CGST {rate / 2}%
                      </Cell>
                      <Cell right>{money(tax / 2)}</Cell>
                    </tr>,
                    <tr key={`s${rate}`}>
                      <Cell colSpan={span} right>
                        SGST {rate / 2}%
                      </Cell>
                      <Cell right>{money(tax / 2)}</Cell>
                    </tr>,
                  ]
                : [
                    <tr key={`t${rate}`}>
                      <Cell colSpan={span} right>
                        {taxMode === 'IGST' ? 'IGST' : taxMode === 'VAT' ? 'VAT' : 'Tax'}{' '}
                        {rate}%
                      </Cell>
                      <Cell right>{money(tax)}</Cell>
                    </tr>,
                  ],
            )}

          {charges.flatMap((charge) => [
            <tr key={charge.type}>
              <Cell colSpan={span} right>
                {charge.type}
              </Cell>
              <Cell right>{money(charge.amount)}</Cell>
            </tr>,
            ...(charge.tax
              ? [
                  <tr key={`${charge.type}-tax`}>
                    <Cell colSpan={span} right>
                      Tax on {charge.type}
                    </Cell>
                    <Cell right>{money(charge.tax)}</Cell>
                  </tr>,
                ]
              : []),
          ])}

          <tr>
            <Cell colSpan={span} right>
              <b>Total {currency}</b>
            </Cell>
            <Cell right>
              <b>{money(totals.total)}</b>
            </Cell>
          </tr>
        </tbody>
      </table>

      {/* Payment and terms: labels in one column, values lined up beside them. */}
      <div className="mt-4 text-[13px]" style={{ breakInside: 'avoid' }}>
        <dl style={TERMS_GRID}>
          {preview.paymentMode ? (
            <>
              <dt style={TERMS_LABEL}>Mode of Payment</dt>
              <dd style={TERMS_VALUE}>{PO_PAYMENT_MODE_LABELS[preview.paymentMode]}</dd>
              {preview.paymentMode === 'CREDIT' ? (
                <>
                  <dt style={TERMS_LABEL}>Credit days</dt>
                  <dd style={TERMS_VALUE}>
                    {preview.creditDays != null
                      ? `${preview.creditDays} ${preview.creditDays === 1 ? 'day' : 'days'}`
                      : '—'}
                  </dd>
                </>
              ) : null}
            </>
          ) : null}
          {!sub && preview.advancePct ? (
            <>
              <dt style={TERMS_LABEL}>Advance Payment</dt>
              <dd style={TERMS_VALUE}>
                {advanceText(preview.advancePct, preview.advanceDays ?? null)}
              </dd>
            </>
          ) : null}
          {sub ? null : (
            <>
              <dt style={TERMS_LABEL}>Payment terms</dt>
              <dd style={TERMS_VALUE}>{preview.terms || '—'}</dd>
            </>
          )}
          <dt style={TERMS_LABEL}>Tax</dt>
          <dd style={TERMS_VALUE}>{TAX_MODE_LABELS[taxMode]}</dd>
          {preview.rfqNo ? (
            <>
              <dt style={TERMS_LABEL}>Enquiry</dt>
              <dd style={TERMS_VALUE}>{preview.rfqNo}</dd>
            </>
          ) : null}
        </dl>

        {sub ? (
          <div className="mt-3 pt-2" style={{ borderTop: '1px solid #d0d5dd' }}>
            <b className="block mb-1">Terms &amp; Conditions</b>
            <dl style={TERMS_GRID}>
              {subPaymentTerms(subAdvanceOf(preview.terms), subAdvanceDaysOf(preview.terms)).map(
                ([head, text]) => (
                  <Fragment key={head}>
                    <dt style={TERMS_LABEL}>{head}</dt>
                    <dd style={TERMS_VALUE}>{text}</dd>
                  </Fragment>
                ),
              )}
            </dl>
            {/* the company's standard PO terms follow under the same heading */}
            {company?.poTerms ? (
              <p className="whitespace-pre-line text-xs mt-2">{company.poTerms}</p>
            ) : null}
          </div>
        ) : null}
      </div>

      {!sub && company?.poTerms ? (
        <p className="whitespace-pre-line text-xs mt-3">
          <b>Terms and conditions</b>
          {'\n'}
          {company.poTerms}
        </p>
      ) : null}

      {/* the order's own special remarks, when any were written */}
      {preview.conditions?.trim() ? (
        <p className="whitespace-pre-line text-xs mt-3">
          <b>Special remarks</b>
          {'\n'}
          {preview.conditions}
        </p>
      ) : null}

      {/* The PO's notes are internal: they are shown on the PO page, never printed or sent. */}

      {/* Sign-off: who prepared, checked, verified and approved this PO, by name. */}
      <div className="po-doc-sign">
        {(
          [
            ['Prepared by', 'Procurement Associate', preview.createdByName],
            ['Checked by', 'Procurement Manager', preview.checkedByName],
            ['Verified by', 'Quantity Survey', preview.verifiedByName],
            ['Approved by', 'Executive Director', approved],
          ] as const
        ).map(([label, designation, name]) => (
          <div key={label}>
            <b>{label}</b>
            {/* Every column keeps this line, filled or not, so the signature lines stay level. */}
            <em>{designation || '\u00a0'}</em>
            <span>{name || '\u00a0'}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Label : value rows; the fixed label column keeps every colon in one line. */
function InfoRows({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <div className="po-doc-rows">
      {rows.map(([label, value]) => (
        <Fragment key={label}>
          <b>{label}</b>
          <span>:</span>
          <span>{value || '—'}</span>
        </Fragment>
      ))}
    </div>
  );
}

const Cell = ({
  children,
  right,
  center,
  colSpan,
}: {
  children?: React.ReactNode;
  right?: boolean;
  center?: boolean;
  colSpan?: number;
}) => (
  <td
    colSpan={colSpan}
    className={`border border-[#D5D1C8] px-2 py-[6px] ${
      center ? 'text-center' : right ? 'text-right' : 'text-left'
    }`}
  >
    {children}
  </td>
);
