'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useRouter } from '@mm/lib/nav';
import { useQuery } from '@tanstack/react-query';
import {
  CURRENCIES,
  CURRENCY_LABELS,
  DEFAULT_CURRENCY,
  DEFAULT_PAYMENT_TERMS,
  MSG,
  PO_DIRECT_REASONS,
  PO_CHARGE_GST_PCT,
  DEFAULT_PO_GST_PCT,
  PO_DISCOUNT,
  PO_EXTRA_CHARGES,
  PO_ROUND_OFF,
  isUntaxedCharge,
  TAX_MODES,
  PO_PAYMENT_MODES,
  PO_PAYMENT_MODE_LABELS,
  type PoPaymentMode,
  TAX_MODE_LABELS,
  TAX_RATES,
  type Currency,
  MAX_PO_FILES_PER_KIND,
  PO_FILE_KINDS,
  type PoFileKind,
  type BoqFileDto,
  type PoDetailDto,
  type PoWorkLineInput,
  type PoRecommendationsDto,
  type PoolRowDto,
  type TaxMode,
  type VendorDto,
  type VendorSuggestionDto,
  deliveryAddressFor,
} from '@cm/shared';
import { del, get, newIdempotencyKey, post, put } from '@mm/lib/api';
import { Btn, Card, EmptyState, PageHeader, Stack, Stepper, StickyActionBar, Tag } from '@mm/components/ui';
import { useToast } from '@mm/components/Toast';
import { useAction } from '@mm/lib/hooks';
import { unitsOf, useReference } from '@mm/lib/reference';
import { addDays, fmtDate, money, qty } from '@mm/lib/format';
import { draftTotals, groupKeyOf, groupRows, usePoDraft, type PoDraftRow } from './draft';
import {
  PoDocument,
  SUB_ADVANCE_DAYS,
  SUB_ADVANCE_PCTS,
  subAdvanceDaysOf,
  subAdvanceOf,
  subAdvanceTerms,
} from './PoDocument';
import {
  KIND_TILE,
  PoFilePicker,
  acceptPoFiles,
  kindOf,
  tooManyOf,
  uploadPoFiles,
  type PendingPoFile,
} from './PoAttachments';

/**
 * The three-step purchase order wizard.
 * Prototype origin: VIEWS.poform, poStep1/2/3, A.poStep, A.savePO, poToForm().
 *
 * Step 1 picks MR items from the open pool, step 2 sets the vendor and one
 * rate per item, step 3 previews the printable PO before submitting.
 */
const STEPS = ['Pick MR items', 'Vendor & prices', 'Review & submit'] as const;

/** The wizard's header form. */
interface PoFormState {
  vendorId: string;
  currency: Currency;
  companyId: string;
  deliverTo: 'STORE' | 'SITE';
  deliveryDate: string;
  deliveryAddress: string;
  billingAddress: string;
  terms: string;
  notes: string;
  /** special remarks for this order (optional), printed on the PO */
  conditions: string;
  /** Credit or Bank, printed above the payment terms */
  paymentMode: PoPaymentMode | '';
  /** typed as text; a whole number of days, on a Credit PO */
  creditDays: string;
  /** a purchase order's advance: % of the order and within how many days; '' = none */
  advancePct: string;
  advanceDays: string;
  taxMode: TaxMode;
  reason: string;
  revisionReason: string;
  /** optional extra charges; the amount and its tax are kept as typed until saved */
  charges: ChargeDraft[];
}

export function PoWizard({
  existing,
  revise = false,
}: {
  existing?: PoDetailDto;
  revise?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const reference = useReference();
  const { rows, setRows, addRow, removeRow, patchRow, patchItem, clear } = usePoDraft();

  const [step, setStep] = useState(1);
  // Attachments: what the PO already carries, and what was chosen now and goes up on save.
  const [attached, setAttached] = useState<BoqFileDto[]>(existing?.files ?? []);
  const [pending, setPending] = useState<PendingPoFile[]>([]);
  const defaultCompany =
    reference.companies.find((c) => c.isDefault) ?? reference.companies[0];

  const [form, setForm] = useState<PoFormState>({
    vendorId: existing?.vendorId ?? '',
    currency: existing?.currency ?? DEFAULT_CURRENCY,
    companyId: existing?.companyId ?? defaultCompany?.id ?? '',
    deliverTo: existing?.deliverTo ?? ('STORE' as 'STORE' | 'SITE'),
    deliveryDate: existing?.deliveryDate || addDays(7),
    deliveryAddress: existing?.deliveryAddress ?? '',
    billingAddress: existing?.billingAddress ?? '',
    terms: existing?.terms || DEFAULT_PAYMENT_TERMS,
    notes: existing?.notes ?? '',
    conditions: existing?.conditions ?? '',
    paymentMode: existing?.paymentMode ?? '',
    creditDays: existing?.creditDays != null ? String(existing.creditDays) : '',
    advancePct: existing?.advancePct ? String(existing.advancePct) : '',
    advanceDays: existing?.advancePct && existing.advanceDays ? String(existing.advanceDays) : '',
    taxMode: (existing?.taxMode ?? defaultCompany?.taxMode ?? 'VAT') as TaxMode,
    reason: existing?.reason || PO_DIRECT_REASONS[0],
    revisionReason: '',
    charges: (existing?.charges ?? []).map((c) => ({
      type: c.type,
      // a discount is saved as a minus amount but typed as a plain figure
      amount: String(c.type === PO_DISCOUNT ? Math.abs(c.amount) : c.amount),
      tax: c.tax ? String(c.tax) : '',
    })),
  });

  // A sub-contractor PO (SUB-...) alone takes work lines procurement types in: no MR needed;
  // each is kept in the item master (Sub-Contract) when the PO is saved.
  const isSub = existing ? !!existing.isSubPo : rows.length > 0 && rows.every((r) => r.mrNo.startsWith('SUB-'));
  const [work, setWork] = useState<WorkDraft[]>(
    (existing?.lines ?? [])
      .filter((l) => l.work)
      .map((l) => ({
        name: l.itemName,
        description: l.description,
        unit: l.unit,
        qty: String(l.qty),
        rate: String(l.rate),
        gstPct: String(l.gstPct),
      })),
  );
  const workLines = isSub ? workLinesOf(work) : [];

  // Loading an existing PO replaces whatever the pool put in the draft.
  const savedRows = useQuery({
    queryKey: ['po-rows', existing?.id],
    queryFn: () => get<PoDraftRow[]>(`/pos/${existing!.id}/rows`),
    enabled: !!existing,
  });

  useEffect(() => {
    if (savedRows.data) {
      setRows(
        savedRows.data.map((r) => ({ ...r, openQty: r.openQty ?? r.qty + r.received })),
      );
    }
  }, [savedRows.data, setRows]);

  useEffect(() => {
    if (!form.companyId && defaultCompany) {
      setForm((f) => ({ ...f, companyId: defaultCompany.id }));
    }
  }, [defaultCompany, form.companyId]);

  // Extra charges: each amount and the tax entered on it, on top of the lines and their tax.
  const charges = chargesOf(form.charges);
  const chargesTotal = Math.round(charges.reduce((sum, c) => sum + c.amount + c.tax, 0) * 100) / 100;
  const lineTotals = addWorkTotals(draftTotals(rows, form.taxMode), workLines, form.taxMode);
  const totals = {
    ...lineTotals,
    chargesTotal,
    total: Math.round((lineTotals.total + chargesTotal) * 100) / 100,
  };
  const grouped = groupRows(rows);
  const currency = form.currency;

  const payload = (submit: boolean) => ({
    vendorId: form.vendorId,
    currency: form.currency,
    companyId: form.companyId,
    deliverTo: form.deliverTo,
    deliveryDate: form.deliveryDate,
    deliveryAddress: form.deliveryAddress,
    billingAddress: form.billingAddress,
    terms: form.terms,
    notes: form.notes,
    conditions: form.conditions,
    paymentMode: form.paymentMode,
    creditDays: creditDaysOf(form),
    ...advanceOf(form, isSub),
    taxMode: form.taxMode,
    reason: form.reason,
    charges,
    submit,
    rv: existing?.rv,
    ...(revise ? { revisionReason: form.revisionReason } : {}),
    workLines: workLines.map((w) => ({ ...w, gstPct: form.taxMode === 'NONE' ? 0 : w.gstPct })),
    rows: rows.map((r) => ({
      mrLineId: r.mrLineId,
      qty: r.qty,
      rate: r.rate,
      gstPct: form.taxMode === 'NONE' ? 0 : r.gstPct,
      description: r.description ?? '',
    })),
  });

  type Saved = { id: string; no: string; filesFailed?: string };
  const save = useAction(
    async (submit: boolean): Promise<Saved> => {
      const po: Saved =
        revise && existing
          ? await post<Saved>(`/pos/${existing.id}/revise`, payload(submit), newIdempotencyKey())
          : existing
            ? await put<Saved>(`/pos/${existing.id}`, payload(submit))
            : await post<Saved>('/pos', payload(submit), newIdempotencyKey());
      // The PO exists now, so the chosen files have somewhere to go. If they fail the PO is
      // still saved - it is said plainly, and they can be added from the PO page.
      if (pending.length) {
        try {
          for (const kind of PO_FILE_KINDS) {
            const mine = pending.filter((p) => p.kind === kind).map((p) => p.file);
            if (mine.length) await uploadPoFiles(po.id, mine, kind);
          }
        } catch (err) {
          po.filesFailed = err instanceof Error ? err.message : 'the files could not be uploaded';
        }
      }
      return po;
    },
    {
      invalidate: [['pos'], ['pool'], ['mrs'], ['po']],
      onDone: (po) => {
        clear();
        setPending([]);
        router.push(`/pos/${po.id}`);
      },
      success: (po) =>
        po.filesFailed
          ? `${po.no} saved, but the attachments were not added (${po.filesFailed}). Add them on the PO page.`
          : `${po.no} ${revise ? 'revision sent for approval' : 'saved'}`,
    },
  );

  const dropAttached = useAction(
    (fileId: string) =>
      del<BoqFileDto[]>(`/pos/${existing!.id}/files/${encodeURIComponent(fileId)}`),
    { success: 'File removed', onDone: setAttached, invalidate: [['po']] },
  );

  const pickFiles = (kind: PoFileKind, chosen: FileList | null) => {
    const minePending = pending.filter((p) => p.kind === kind).map((p) => p.file);
    const room = MAX_PO_FILES_PER_KIND - attached.filter((f) => kindOf(f) === kind).length - minePending.length;
    const accepted = acceptPoFiles(chosen, minePending, room, toast, tooManyOf(kind));
    if (accepted.length) setPending((list) => [...list, ...accepted.map((file) => ({ file, kind }))]);
  };

  const attachments = (
    <PoFilePicker
      poId={existing?.id}
      pending={pending}
      attached={attached}
      onPick={pickFiles}
      onDropPending={(index) => setPending((list) => list.filter((_, i) => i !== index))}
      onDropAttached={(fileId) => dropAttached.mutate(fileId)}
      busy={dropAttached.isPending}
      canDetach={existing?.canDetach ?? true}
    />
  );

  /** Prototype: A.poStep — each step validates before letting you move on. */
  const goToStep = (target: number) => {
    if (target > 1) {
      if (!rows.length) return toast(MSG.poNoLines);
      for (const row of rows) {
        if (row.qty <= 0) return toast(MSG.poQtyAboveZero(row.itemName));
        if (row.qty > row.openQty + 1e-9) {
          return toast(MSG.poOnlyOpenOnLine(row.itemName, qty(row.openQty)));
        }
        if (row.qty < row.received) {
          return toast(MSG.poBelowReceived(row.itemName, qty(row.received)));
        }
      }
    }
    if (target === 3) {
      if (!form.vendorId) return toast(MSG.poNoVendor);
      if (!form.companyId) return toast(MSG.poNoCompanyShort);
      const paymentProblem = paymentModeProblem(form);
      if (paymentProblem) return toast(paymentProblem);
      if (!isSub && form.advancePct && !form.advanceDays) {
        return toast('Choose within how many days the advance is paid');
      }
      for (const group of grouped) {
        if (!(group.rate > 0)) return toast(MSG.poRateRequired(group.itemName));
      }
      for (const charge of form.charges) {
        const amount = Number(charge.amount);
        if (!charge.amount.trim() || !Number.isFinite(amount) || amount === 0) {
          return toast(`Enter the amount for ${charge.type}, or remove it`);
        }
        if (amount < 0 && charge.type !== PO_ROUND_OFF && charge.type !== PO_DISCOUNT) {
          return toast(`${charge.type} must be above zero — only Round-off can be negative`);
        }
        const tax = Number(charge.tax || 0);
        if (!Number.isFinite(tax) || tax < 0) return toast(`The tax on ${charge.type} cannot be negative`);
      }
      if (isSub) {
        if (!subAdvanceOf(form.terms)) return toast('Choose the advance payment %');
        if (!subAdvanceDaysOf(form.terms)) return toast('Choose within how many days the advance is paid');
        for (const [i, w] of work.entries()) {
          const n = `Added line ${i + 1}`;
          if (!w.name.trim()) return toast(`${n}: give the item name`);
          if (!w.unit.trim()) return toast(`${n}: give the unit`);
          if (!(Number(w.qty) > 0)) return toast(`${n}: give the quantity`);
          if (!(Number(w.rate) > 0)) return toast(`${n}: give the rate`);
        }
      }
      const projects = new Set(rows.map((r) => r.projectCode));
      if (form.deliverTo === 'SITE' && projects.size > 1) {
        return toast(MSG.poDirectOneProjectShort);
      }
    }
    setStep(target);
    window.scrollTo(0, 0);
  };

  const submit = (isSubmit: boolean) => {
    if (!rows.length) return toast(MSG.poNoLines);
    if (!form.vendorId) return toast(MSG.poNoVendor);
    if (!form.companyId) return toast(MSG.poNoCompany);
    if (revise && !form.revisionReason.trim()) return toast(MSG.poRevisionReason);
    if (isSubmit && paymentModeProblem(form)) return toast(paymentModeProblem(form)!);
    if (isSubmit && !isSub && form.advancePct && !form.advanceDays) {
      return toast('Choose within how many days the advance is paid');
    }
    if (isSubmit && isSub && !subAdvanceOf(form.terms)) return toast('Choose the advance payment %');
    if (isSubmit && isSub && !subAdvanceDaysOf(form.terms)) {
      return toast('Choose within how many days the advance is paid');
    }
    save.mutate(isSubmit);
  };

  const mrCount = new Set(rows.map((r) => r.mrNo)).size;
  const projectCount = new Set(rows.map((r) => r.projectCode)).size;

  return (
    <>
      <PageHeader
        title={
          revise
            ? `Revise ${existing?.displayNo}`
            : existing
              ? `Edit ${existing.displayNo}`
              : 'Create purchase order'
        }
        subtitle={`${rows.length} line(s) · ${mrCount} MR(s) · ${projectCount} project(s)${
          form.vendorId
            ? ` · ${reference.vendors.find((v) => v.id === form.vendorId)?.name ?? ''}`
            : ''
        }`}
      />

      {existing?.status === 'REJECTED' && existing.lastComment ? (
        <div className="errb mb-3">
          <b>Rejected by Procurement Manager:</b> {existing.lastComment}
        </div>
      ) : null}

      {existing && !revise && ['PENDING_APPROVAL', 'QS_VALIDATION', 'IT_VALIDATION', 'MGMT_APPROVAL'].includes(existing.status) ? (
        <div className="warn mb-3">
          This sub-contractor PO is in approval. Submitting your changes sends it back to the{' '}
          <b>Procurement Manager</b>, and the approval starts again.
        </div>
      ) : null}

      <Stepper steps={STEPS} current={step} onStep={goToStep} />

      {step === 1 ? (
        <StepPickItems
          rows={rows}
          onAdd={addRow}
          onRemove={removeRow}
          onPatch={patchRow}
          onNext={() => goToStep(2)}
          onCancel={() => {
            clear();
            router.push(existing ? `/pos/${existing.id}` : '/pos');
          }}
          defaultTax={DEFAULT_PO_GST_PCT}
        />
      ) : null}

      {step === 2 ? (
        <StepVendorPrices
          form={form}
          setForm={setForm}
          grouped={grouped}
          rows={rows}
          onPatchItem={patchItem}
          onRemoveItem={(key) => {
            const left = rows.filter((r) => groupKeyOf(r) !== key);
            setRows(left);
            if (!left.length) setStep(1);
          }}
          totals={totals}
          currency={currency}
          locked={revise}
          workLines={isSub ? { work, setWork } : null}
          attachments={attachments}
          onBack={() => setStep(1)}
          onNext={() => goToStep(3)}
        />
      ) : null}

      {step === 3 ? (
        <StepReview
          form={form}
          setForm={setForm}
          existing={existing}
          revise={revise}
          rows={rows}
          workLines={workLines}
          totals={totals}
          currency={currency}
          busy={save.isPending}
          fileNames={[
            ...attached.map((f) => `${KIND_TILE[kindOf(f)].title}: ${f.name}`),
            ...pending.map((p) => `${KIND_TILE[p.kind].title}: ${p.file.name}`),
          ]}
          onBack={() => setStep(2)}
          onSave={submit}
        />
      ) : null}
    </>
  );
}

/** Prototype: poStep1(f, p) — what is on the PO, and the open pool below it. */
function StepPickItems({
  rows,
  onAdd,
  onRemove,
  onPatch,
  onNext,
  onCancel,
  defaultTax,
}: {
  rows: PoDraftRow[];
  onAdd: (row: PoDraftRow) => void;
  onRemove: (mrLineId: string) => void;
  onPatch: (mrLineId: string, patch: Partial<PoDraftRow>) => void;
  onNext: () => void;
  onCancel: () => void;
  defaultTax: number;
}) {
  const reference = useReference();
  const [projectId, setProjectId] = useState('');
  const [category, setCategory] = useState('');
  const [search, setSearch] = useState('');

  const params = new URLSearchParams();
  if (projectId) params.set('projectId', projectId);
  if (category) params.set('category', category);

  const pool = useQuery({
    queryKey: ['pool', projectId, category],
    queryFn: () => get<PoolRowDto[]>(`/pool?${params}`),
  });

  const taken = new Set(rows.map((r) => r.mrLineId));
  const available = (pool.data ?? [])
    .filter((r) => !taken.has(r.mrLineId))
    .filter(
      (r) =>
        !search ||
        `${r.itemName} ${r.mrNo}`.toLowerCase().includes(search.toLowerCase()),
    );

  const byMr = new Map<string, PoolRowDto[]>();
  for (const row of available) {
    byMr.set(row.mrNo, [...(byMr.get(row.mrNo) ?? []), row]);
  }

  const toDraft = (r: PoolRowDto): PoDraftRow => ({
    mrLineId: r.mrLineId,
    itemId: r.itemId,
    itemCode: r.itemCode,
    itemName: r.itemName,
    mrDescription: r.mrDescription,
    mrDeliverTo: r.mrDeliverTo,
    measurement: r.measurement,
    unit: r.unit,
    projectCode: r.projectCode,
    mrNo: r.mrNo,
    qty: r.openQty,
    rate: r.lastRate ?? 0,
    // every new line starts at 18%; procurement changes it per line or with Apply for all
    gstPct: defaultTax,
    received: 0,
    openQty: r.openQty,
  });

  return (
    <>
      <Card>
        <Stack>
          <div className="flex justify-between items-center gap-3 flex-wrap">
            <h2 className="m-0">On this PO ({rows.length})</h2>
          </div>

          {rows.length ? (
            <div className="overflow-x-auto">
              <table className="t">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Project · MR</th>
                    <th className="text-right">Open qty</th>
                    <th>PO qty</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.mrLineId}>
                      <td data-label="Item">
                        <b>{row.itemName}</b>
                        {row.mrDescription ? (
                          <div className="text-mut text-xs">{row.mrDescription}</div>
                        ) : null}
                      </td>
                      <td data-label="Project · MR">
                        {row.projectCode} ·{' '}
                        <span className="font-mono text-xs">{row.mrNo}</span>
                      </td>
                      <td data-label="Open qty" className="desk:text-right">
                        {qty(row.openQty)} {row.unit}
                        {row.received ? (
                          <div className="text-mut text-xs">received {qty(row.received)}</div>
                        ) : null}
                      </td>
                      <td data-label="PO qty">
                        <div className="flex gap-[6px] flex-nowrap justify-end desk:justify-start">
                          <input
                            type="number"
                            min={0}
                            step="any"
                            aria-label={`PO quantity for ${row.itemName}`}
                            className="w-24 font-semibold"
                            value={row.qty}
                            onChange={(e) =>
                              onPatch(row.mrLineId, { qty: Number(e.target.value) || 0 })
                            }
                          />
                          <Btn
                            small
                            onClick={() => onPatch(row.mrLineId, { qty: row.openQty })}
                          >
                            Full
                          </Btn>
                        </div>
                      </td>
                      <td data-label="">
                        <Btn
                          small
                          variant="danger"
                          disabled={!!row.received}
                          title={row.received ? 'Already received' : undefined}
                          onClick={() => onRemove(row.mrLineId)}
                        >
                          Remove
                        </Btn>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="text-mut text-sm">
              Nothing yet — add items from the open MRs below. You can change any
              quantity for a part order.
            </div>
          )}
        </Stack>
      </Card>

      <h2>Open MR items (approved by QS for purchase)</h2>

      <div className="flex flex-wrap gap-[10px] mb-[10px]">
        <select
          aria-label="Project"
          value={projectId}
          onChange={(e) => setProjectId(e.target.value)}
        >
          <option value="">All projects</option>
          {reference.projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code}
            </option>
          ))}
        </select>
        <select
          aria-label="Category"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          <option value="">All categories</option>
          {reference.categories.map((c) => (
            <option key={c.id}>{c.name}</option>
          ))}
        </select>
        <input
          className="flex-1 min-w-[180px]"
          placeholder="Search item or MR no."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {byMr.size ? (
        [...byMr.entries()].map(([mrNo, group]) => (
          <Card key={mrNo} className="mb-[10px]">
            <Stack>
              <div className="flex justify-between items-center gap-3 flex-wrap">
                <div>
                  <b className="font-mono">{mrNo}</b> · {group[0]!.projectCode}{' '}
                  <span className="text-mut">
                    · need by {fmtDate(group[0]!.requiredDate)}
                  </span>{' '}
                  {group[0]!.overdue ? <Tag label="OVERDUE" tone="red" /> : null}
                </div>
                <Btn
                  small
                  variant="primary"
                  onClick={() => group.forEach((r) => onAdd(toDraft(r)))}
                >
                  + Add all {group.length}
                </Btn>
              </div>

              {group.map((row) => (
                <div
                  key={row.mrLineId}
                  className="flex justify-between items-center gap-3 border-t border-line2 pt-2 flex-wrap"
                >
                  <div>
                    <b>{row.itemName}</b>{' '}
                    <span className="text-mut">{row.category}</span>
                    {row.mrDescription ? (
                      <div className="text-[13px]">{row.mrDescription}</div>
                    ) : null}
                    <div className="text-mut text-[13px]">
                      Open {qty(row.openQty)} {row.unit}
                      {row.lastRate ? ` · last rate ${money(row.lastRate)}` : ''}
                    </div>
                  </div>
                  <Btn small onClick={() => onAdd(toDraft(row))}>
                    + Add
                  </Btn>
                </div>
              ))}
            </Stack>
          </Card>
        ))
      ) : (
        <EmptyState
          text={
            (pool.data ?? []).length
              ? 'No open items match the filter.'
              : 'No open MR items — everything approved for PO is already on a PO or enquiry.'
          }
        />
      )}

      <StickyActionBar>
        <Btn onClick={onCancel}>Cancel</Btn>
        <div className="flex items-center gap-[10px]">
          <span className="text-mut text-sm">{rows.length} line(s)</span>
          <Btn variant="primary" disabled={!rows.length} onClick={onNext}>
            Next: vendor &amp; prices →
          </Btn>
        </div>
      </StickyActionBar>
    </>
  );
}

/** Prototype: poStep2(f, p) — vendor, company, delivery, and one rate per item. */
function StepVendorPrices({
  form,
  setForm,
  grouped,
  rows,
  onPatchItem,
  onRemoveItem,
  totals,
  currency,
  locked,
  workLines,
  attachments,
  onBack,
  onNext,
}: {
  form: PoFormState;
  setForm: (updater: (f: PoFormState) => PoFormState) => void;
  grouped: ReturnType<typeof groupRows>;
  rows: PoDraftRow[];
  /** key: groupKeyOf(row) - the item and its measurement */
  onPatchItem: (key: string, patch: Partial<PoDraftRow>) => void;
  /** takes every MR line of this item and measurement off the PO; they go back to the pool */
  onRemoveItem: (key: string) => void;
  totals: { subtotal: number; taxTotal: number; total: number; chargesTotal: number };
  currency: string;
  locked: boolean;
  /** a sub-contractor PO's added work lines, editable here; null on any other PO */
  workLines: { work: WorkDraft[]; setWork: (next: WorkDraft[]) => void } | null;
  /** the attachment box, placed after the prices and before moving on */
  attachments: ReactNode;
  onBack: () => void;
  onNext: () => void;
}) {
  const reference = useReference();
  // What the site engineers asked for on these MRs, one entry per MR.
  const asked = [...new Map(rows.filter((r) => r.mrDeliverTo).map((r) => [r.mrNo, r.mrDeliverTo!])).entries()];
  // The PO delivers where the MRs asked: direct to site only when every MR asked for site and
  // they are all for one project; otherwise to the main store. No MR answer: keep what is saved.
  const projectCount = new Set(rows.map((r) => r.projectCode)).size;
  const followMr: 'STORE' | 'SITE' | null = asked.length
    ? asked.every(([, to]) => to === 'SITE') && projectCount <= 1
      ? 'SITE'
      : 'STORE'
    : null;
  useEffect(() => {
    if (followMr && form.deliverTo !== followMr) setForm((f) => ({ ...f, deliverTo: followMr }));
  }, [followMr, form.deliverTo, setForm]);
  // The delivery address follows where the PO goes: the project's site address, or the main
  // store's. It is filled in while the box is empty or still holds the last address filled in;
  // an address procurement typed stays as typed.
  const projectCodes = [...new Set(rows.map((r) => r.projectCode))].join('|');
  const autoAddress = deliveryAddressFor(
    form.deliverTo,
    reference.projects.filter((p) => projectCodes.split('|').includes(p.code)),
    reference.companies.find((c) => c.id === form.companyId),
    reference.companies.find((c) => c.isDefault),
  );
  // Every address on file, for the delivery address list: the store address of each company
  // profile, then each project's site address.
  const addressChoices = [
    ...reference.companies
      .filter((c) => c.storeAddress?.trim())
      .map((c) => ({
        key: `co:${c.id}`,
        kind: 'store' as const,
        label: `${c.storeAddress.trim().split('\n')[0]} (${c.name})`,
        address: c.storeAddress.trim(),
      })),
    ...reference.projects
      .filter((p) => p.address?.trim())
      .map((p) => ({
        key: `pr:${p.id}`,
        kind: 'site' as const,
        label: `${p.code} - ${p.name}`,
        address: p.address.trim(),
      })),
  ];
  const lastAuto = useRef<string | null>(null);
  useEffect(() => {
    const previous = lastAuto.current;
    lastAuto.current = autoAddress;
    if (!autoAddress) return;
    setForm((f) =>
      (!f.deliveryAddress.trim() || f.deliveryAddress === previous) && f.deliveryAddress !== autoAddress
        ? { ...f, deliveryAddress: autoAddress }
        : f,
    );
  }, [autoAddress, setForm]);
  const [taxForAll, setTaxForAll] = useState(String(DEFAULT_PO_GST_PCT));

  return (
    <>
      <VendorSuggestions
        rows={rows}
        currency={currency}
        chosenVendorId={form.vendorId}
        locked={locked}
        onChoose={(vendorId) => setForm((f) => ({ ...f, vendorId }))}
      />

      <Card>
        <Stack>
          <div className="grid gap-3 desk:grid-cols-3">
            <VendorPicker
              vendors={reference.vendors}
              vendorId={form.vendorId}
              disabled={locked}
              onChange={(vendorId) => setForm((f) => ({ ...f, vendorId }))}
            />

            <label className="field">
              Company (billing entity) *
              <select
                value={form.companyId}
                onChange={(e) => setForm((f) => ({ ...f, companyId: e.target.value }))}
              >
                {reference.companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>

            <div className="field">
              Deliver to
              <b>{form.deliverTo === 'SITE' ? 'Site' : 'Store'}</b>
              {asked.length ? (
                <span className="text-mut text-xs">
                  As chosen on the MR: {asked.map(([mr, to]) => `${to === 'SITE' ? 'Site' : 'Store'} (${mr})`).join(', ')}
                </span>
              ) : null}
            </div>

            <label className="field">
              Delivery date
              <input
                type="date"
                value={form.deliveryDate}
                onChange={(e) => setForm((f) => ({ ...f, deliveryDate: e.target.value }))}
              />
            </label>

            {/* Pick any known address (the store, or a project's site) - or type one. */}
            <div className="field">
              <label htmlFor="po-delivery-pick">Delivery address</label>
              <select
                id="po-delivery-pick"
                value={addressChoices.find((c) => c.address === form.deliveryAddress.trim())?.key ?? ''}
                onChange={(e) => {
                  const choice = addressChoices.find((c) => c.key === e.target.value);
                  if (choice) setForm((f) => ({ ...f, deliveryAddress: choice.address }));
                }}
              >
                <option value="">
                  {form.deliveryAddress.trim() ? 'Typed address - or choose one…' : 'Choose an address…'}
                </option>
                {addressChoices.some((c) => c.kind === 'store') ? (
                  <optgroup label="Store">
                    {addressChoices
                      .filter((c) => c.kind === 'store')
                      .map((c) => (
                        <option key={c.key} value={c.key}>
                          {c.label}
                        </option>
                      ))}
                  </optgroup>
                ) : null}
                {addressChoices.some((c) => c.kind === 'site') ? (
                  <optgroup label="Sites">
                    {addressChoices
                      .filter((c) => c.kind === 'site')
                      .map((c) => (
                        <option key={c.key} value={c.key}>
                          {c.label}
                        </option>
                      ))}
                  </optgroup>
                ) : null}
              </select>
              <textarea
                rows={3}
                aria-label="Delivery address"
                placeholder={form.deliverTo === 'SITE' ? 'Site address' : 'Main store'}
                value={form.deliveryAddress}
                onChange={(e) => setForm((f) => ({ ...f, deliveryAddress: e.target.value }))}
              />
            </div>

            <label className="field">
              Billing address
              <textarea
                rows={2}
                placeholder={
                  reference.companies.find((c) => c.id === form.companyId)?.address ||
                  "The billing company's address"
                }
                value={form.billingAddress}
                onChange={(e) => setForm((f) => ({ ...f, billingAddress: e.target.value }))}
              />
            </label>

            {workLines ? (
              <>
                <label className="field">
                  Advance payment *
                  <select
                    value={subAdvanceOf(form.terms) ?? ''}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        terms: subAdvanceTerms(Number(e.target.value) || null, subAdvanceDaysOf(f.terms)),
                      }))
                    }
                  >
                    <option value="">Choose advance %</option>
                    {SUB_ADVANCE_PCTS.map((pct) => (
                      <option key={pct} value={pct}>
                        {pct}%
                      </option>
                    ))}
                  </select>
                  <span className="text-mut font-normal">
                    Printed as the advance upon confirmation of the order; progressive and final
                    10% payment terms print as standard.
                  </span>
                </label>
                <label className="field">
                  Advance paid within *
                  <select
                    value={subAdvanceDaysOf(form.terms) ?? ''}
                    disabled={!subAdvanceOf(form.terms)}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        terms: subAdvanceTerms(subAdvanceOf(f.terms), Number(e.target.value) || null),
                      }))
                    }
                  >
                    <option value="">Choose days</option>
                    {SUB_ADVANCE_DAYS.map((d) => (
                      <option key={d} value={d}>
                        {d} {d === 1 ? 'day' : 'days'}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : (
              <>
                <label className="field">
                  Advance payment
                  <select
                    value={form.advancePct}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        advancePct: e.target.value,
                        advanceDays: e.target.value ? f.advanceDays : '',
                      }))
                    }
                  >
                    <option value="">No advance</option>
                    {SUB_ADVANCE_PCTS.map((pct) => (
                      <option key={pct} value={pct}>
                        {pct}%
                      </option>
                    ))}
                  </select>
                  <span className="text-mut font-normal">
                    Printed as the advance upon confirmation of the order.
                  </span>
                </label>
                <label className="field">
                  Advance paid within{form.advancePct ? ' *' : ''}
                  <select
                    value={form.advanceDays}
                    disabled={!form.advancePct}
                    onChange={(e) => setForm((f) => ({ ...f, advanceDays: e.target.value }))}
                  >
                    <option value="">{form.advancePct ? 'Choose days' : 'Only with an advance'}</option>
                    {SUB_ADVANCE_DAYS.map((d) => (
                      <option key={d} value={d}>
                        {d} {d === 1 ? 'day' : 'days'}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Payment terms
                  <input
                    value={form.terms}
                    onChange={(e) => setForm((f) => ({ ...f, terms: e.target.value }))}
                  />
                </label>
              </>
            )}

            <label className="field">
              Mode of payment *
              <select
                value={form.paymentMode}
                onChange={(e) =>
                  setForm((f) => ({ ...f, paymentMode: e.target.value as PoPaymentMode | '' }))
                }
              >
                <option value="">Choose mode</option>
                {PO_PAYMENT_MODES.map((m) => (
                  <option key={m} value={m}>
                    {PO_PAYMENT_MODE_LABELS[m]}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              Credit days{form.paymentMode === 'CREDIT' ? ' *' : ''}
              {/* A plain text box, digits only: it types the same in every browser, with no
                  spinner arrows. */}
              <input
                type="text"
                inputMode="numeric"
                maxLength={3}
                autoComplete="off"
                placeholder={form.paymentMode === 'CREDIT' ? 'Type days, e.g. 30' : 'Only for Credit'}
                disabled={form.paymentMode !== 'CREDIT'}
                value={form.paymentMode === 'CREDIT' ? form.creditDays : ''}
                onChange={(e) => {
                  const digits = e.target.value.replace(/\D/g, '').slice(0, 3);
                  setForm((f) => ({ ...f, creditDays: digits }));
                }}
              />
            </label>

            <label className="field">
              Tax type
              <select
                value={form.taxMode}
                onChange={(e) =>
                  setForm((f) => ({ ...f, taxMode: e.target.value as TaxMode }))
                }
              >
                {TAX_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {TAX_MODE_LABELS[mode]}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              Currency *
              <select
                value={form.currency}
                onChange={(e) =>
                  setForm((f) => ({ ...f, currency: e.target.value as Currency }))
                }
              >
                {CURRENCIES.map((code) => (
                  <option key={code} value={code}>
                    {CURRENCY_LABELS[code]}
                  </option>
                ))}
              </select>
            </label>
            {/* Free text, printed on the PO under "Special remarks". Optional. */}
            <label className="field desk:col-span-3">
              Special remarks
              <textarea
                rows={4}
                maxLength={8000}
                placeholder="Special remarks for this order — printed on the PO"
                value={form.conditions}
                onChange={(e) => setForm((f) => ({ ...f, conditions: e.target.value }))}
              />
              <span className="text-mut font-normal">
                Optional.
              </span>
            </label>
          </div>

        </Stack>
      </Card>

      <div className="flex justify-between items-center gap-3 flex-wrap my-[18px]">
        <h2 className="m-0">Prices — one rate per item</h2>
        <div className="flex items-center gap-[10px] flex-wrap">
          <Btn
            small
            onClick={() => {
              // Prototype: "Use last rates" fills from the item master.
              for (const group of grouped) {
                const row = rows.find((r) => groupKeyOf(r) === group.key);
                if (row) onPatchItem(group.key, { rate: row.rate });
              }
            }}
          >
            Use last rates
          </Btn>
          {form.taxMode === 'NONE' ? null : (
            <>
              <label className="inline-flex items-center gap-[6px]">
                Tax % for all
                <input
                  type="number"
                  min={0}
                  step="any"
                  list="tax-rates"
                  className="w-[70px]"
                  value={taxForAll}
                  onChange={(e) => setTaxForAll(e.target.value)}
                />
              </label>
              <Btn
                small
                onClick={() =>
                  // every line of the PO, each keyed as the table keys it (item, size, unit, description)
                  grouped.forEach((g) =>
                    onPatchItem(g.key, { gstPct: Number(taxForAll) || 0 }),
                  )
                }
              >
                Apply
              </Btn>
            </>
          )}
        </div>
      </div>

      <datalist id="tax-rates">
        {TAX_RATES.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>

      <div className="overflow-x-auto">
        <table className="t">
          <thead>
            <tr>
              <th>Item</th>
              <th className="text-right">Total qty</th>
              <th>Rate *</th>
              <th>Tax %</th>
              <th className="text-right">Amount incl. tax</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {grouped.map((group) => {
              const amount = group.qty * group.rate;
              const tax = form.taxMode === 'NONE' ? 0 : (amount * group.gstPct) / 100;
              return (
                <tr key={group.key}>
                  <td data-label="Item" className="min-w-[280px]">
                    <b>{group.itemName}</b>
                    {group.measurement ? (
                      <div className="text-xs font-semibold">Size: {group.measurement}</div>
                    ) : null}
                    <div className="text-mut text-xs">{group.projects.join(', ')}</div>
                    {group.mrDescriptions.length ? (
                      <div className="text-xs mt-1">
                        <span className="text-mut">Site engineer wrote: </span>
                        {group.mrDescriptions.join(' · ')}
                      </div>
                    ) : null}
                    <textarea
                      rows={2}
                      maxLength={400}
                      className="w-full mt-2 text-sm"
                      aria-label={`Description on the PO for ${group.itemName}`}
                      placeholder="Description on the PO (make, size, specification…) — the item name prints if left empty"
                      value={group.description}
                      onChange={(e) => onPatchItem(group.key, { description: e.target.value })}
                    />
                  </td>
                  <td data-label="Total qty" className="desk:text-right">
                    {qty(group.qty)} {group.unit}
                  </td>
                  <td data-label="Rate">
                    <input
                      type="number"
                      min={0}
                      step="any"
                      inputMode="decimal"
                      aria-label={`Rate for ${group.itemName}`}
                      className="w-24 font-semibold"
                      value={group.rate}
                      onChange={(e) =>
                        onPatchItem(group.key, { rate: Number(e.target.value) || 0 })
                      }
                    />
                  </td>
                  <td data-label="Tax %">
                    <input
                      type="number"
                      min={0}
                      step="any"
                      list="tax-rates"
                      aria-label={`Tax percent for ${group.itemName}`}
                      className="w-20"
                      disabled={form.taxMode === 'NONE'}
                      value={group.gstPct}
                      onChange={(e) =>
                        onPatchItem(group.key, { gstPct: Number(e.target.value) || 0 })
                      }
                    />
                  </td>
                  <td data-label="Amount" className="desk:text-right">
                    {money(amount + tax)}
                  </td>
                  <td data-label="">
                    {(() => {
                      const received = rows.some((r) => groupKeyOf(r) === group.key && r.received);
                      return (
                        <Btn
                          small
                          variant="danger"
                          disabled={received}
                          title={received ? 'Already received' : 'Take this item off the PO'}
                          onClick={() => onRemoveItem(group.key)}
                        >
                          Remove
                        </Btn>
                      );
                    })()}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {workLines ? (
        <WorkLines
          work={workLines.work}
          onChange={workLines.setWork}
          taxMode={form.taxMode}
          currency={currency}
        />
      ) : null}

      <ExtraCharges
        charges={form.charges}
        currency={currency}
        taxMode={form.taxMode}
        onChange={(next) => setForm((f) => ({ ...f, charges: next }))}
      />

      {/* The totals as a small ledger: labels down the left, figures in one column on the
          right, and the total set off underneath. */}
      <Card className="mt-[10px]">
        <dl className="po-totals">
          <div>
            <dt>Subtotal</dt>
            <dd>{money(totals.subtotal)}</dd>
          </div>
          {form.taxMode === 'CGST_SGST' ? (
            <>
              <div>
                <dt>CGST</dt>
                <dd>{money(totals.taxTotal / 2)}</dd>
              </div>
              <div>
                <dt>SGST</dt>
                <dd>{money(totals.taxTotal / 2)}</dd>
              </div>
            </>
          ) : (
            <div>
              <dt>{form.taxMode === 'NONE' ? 'Tax' : TAX_MODE_LABELS[form.taxMode]}</dt>
              <dd>{money(totals.taxTotal)}</dd>
            </div>
          )}
          {totals.chargesTotal ? (
            <div>
              <dt>Extra charges (with their tax)</dt>
              <dd>{money(totals.chargesTotal)}</dd>
            </div>
          ) : null}
          <div className="total">
            <dt>Total</dt>
            <dd>
              <small>{currency}</small> {money(totals.total)}
            </dd>
          </div>
        </dl>
      </Card>

      {attachments}

      <StickyActionBar>
        <Btn onClick={onBack}>← Back</Btn>
        <Btn variant="primary" onClick={onNext}>
          Next: review →
        </Btn>
      </StickyActionBar>
    </>
  );
}

/** Prototype: poStep3(f, p) — the reason, the notes and the full PO preview. */
function StepReview({
  form,
  setForm,
  existing,
  revise,
  rows,
  workLines,
  totals,
  currency,
  busy,
  fileNames,
  onBack,
  onSave,
}: {
  form: PoFormState;
  setForm: (updater: (f: PoFormState) => PoFormState) => void;
  existing?: PoDetailDto;
  revise: boolean;
  rows: PoDraftRow[];
  workLines: PoWorkLineInput[];
  totals: { subtotal: number; taxTotal: number; total: number; chargesTotal: number };
  currency: string;
  busy: boolean;
  /** names of what is, or will be, attached - shown so it is checked before submitting */
  fileNames: string[];
  onBack: () => void;
  onSave: (submit: boolean) => void;
}) {
  const reference = useReference();
  const company = reference.companies.find((c) => c.id === form.companyId) ?? null;
  const vendor = reference.vendors.find((v) => v.id === form.vendorId) ?? null;

  return (
    <>
      <Card className="mb-[14px]">
        <Stack>
          {!existing?.rfqId ? (
            <label className="field">
              Why this vendor without an enquiry?
              <select
                value={form.reason}
                onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
              >
                {PO_DIRECT_REASONS.map((reason) => (
                  <option key={reason}>{reason}</option>
                ))}
              </select>
            </label>
          ) : null}

          <label className="field">
            Notes printed on the PO
            <textarea
              rows={2}
              value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
            />
          </label>

          {revise ? (
            <label className="field">
              Reason for revision *
              <input
                placeholder="e.g. rate negotiated, qty changed"
                value={form.revisionReason}
                onChange={(e) => setForm((f) => ({ ...f, revisionReason: e.target.value }))}
              />
            </label>
          ) : null}

          <div className="text-mut text-sm">
            On submit the PO goes to the <b>Procurement Manager</b> for approval. The
            vendor sees it only after approval.
          </div>
        </Stack>
      </Card>

      <PoDocument
        preview={{
          displayNo: existing ? existing.displayNo : 'PO-(new)',
          status: existing && !revise ? existing.status : 'DRAFT',
          company,
          vendor,
          deliverTo: form.deliverTo,
          deliveryDate: form.deliveryDate,
          deliveryAddress: form.deliveryAddress,
          billingAddress: form.billingAddress,
          terms: form.terms,
          notes: form.notes,
          conditions: form.conditions,
          paymentMode: form.paymentMode,
          creditDays: creditDaysOf(form),
          ...advanceOf(form, false), // the print leaves it out on a subcontractor order
          taxMode: form.taxMode,
          currency,
          projectCodes: [...new Set(rows.map((r) => r.projectCode))],
          rfqNo: existing?.rfqNo ?? null,
          createdByName: existing?.createdByName ?? '',
          checkedByName: null,
          verifiedByName: null,
          approvedByName: null,
          lines: groupRows(rows).map((g) => ({
            id: g.key,
            itemId: g.itemId,
            itemCode: g.itemCode,
            itemName: g.itemName,
            description: g.description,
            measurement: g.measurement,
            mrNos: g.mrNos,
            unit: g.unit,
            qty: g.qty,
            rate: g.rate,
            gstPct: form.taxMode === 'NONE' ? 0 : g.gstPct,
          })).concat(
            workLines.map((w, i) => ({
              id: `work-${i}`,
              itemId: '',
              itemCode: '',
              itemName: w.name,
              description: w.description,
              measurement: '',
              mrNos: [],
              unit: w.unit,
              qty: w.qty,
              rate: w.rate,
              gstPct: form.taxMode === 'NONE' ? 0 : w.gstPct,
              work: true,
            })),
          ),
          totals,
          charges: chargesOf(form.charges),
        }}
      />

      <Card>
        <b>Attachments</b>{' '}
        {fileNames.length ? (
          <>
            <span className="text-mut text-sm">
              — {fileNames.length} file{fileNames.length > 1 ? 's' : ''} go with this PO
            </span>
            <ul className="m-0 mt-2 pl-5 text-sm">
              {fileNames.map((name, i) => (
                <li key={`${name}-${i}`} className="break-all">
                  {name}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <span className="text-mut text-sm">
            — none. Go back a step to add a quotation or other papers, or carry on without.
          </span>
        )}
      </Card>

      <StickyActionBar>
        <Btn onClick={onBack}>← Back</Btn>
        <div className="flex gap-[10px]">
          {revise ? null : (
            <Btn disabled={busy} onClick={() => onSave(false)}>
              Save draft
            </Btn>
          )}
          <Btn variant="primary" disabled={busy} onClick={() => onSave(true)}>
            {revise ? 'Submit revision for approval' : 'Submit for approval'}
          </Btn>
        </div>
      </StickyActionBar>
    </>
  );
}


/** A work line as typed on a sub-contractor PO; the figures stay text until saved. */
type WorkDraft = { name: string; description: string; unit: string; qty: string; rate: string; gstPct: string };
const blankWork = (): WorkDraft => ({
  name: '',
  description: '',
  unit: 'Nos',
  qty: '',
  rate: '',
  gstPct: String(DEFAULT_PO_GST_PCT),
});

/** The work lines as the API takes them: each figure a number, the text trimmed. */
const workLinesOf = (drafts: WorkDraft[]): PoWorkLineInput[] =>
  drafts.map((w) => ({
    name: w.name.trim(),
    description: w.description.trim(),
    unit: w.unit.trim(),
    qty: Number(w.qty) || 0,
    rate: Number(w.rate) || 0,
    gstPct: Number(w.gstPct) || 0,
  }));

/** The MR lines' totals with the work lines added in. */
function addWorkTotals<T extends { subtotal: number; taxTotal: number; total: number }>(
  base: T,
  work: PoWorkLineInput[],
  taxMode: TaxMode,
): T {
  let subtotal = base.subtotal;
  let taxTotal = base.taxTotal;
  for (const w of work) {
    const amount = w.qty * w.rate;
    subtotal += amount;
    if (taxMode !== 'NONE') taxTotal += (amount * w.gstPct) / 100;
  }
  const r = (v: number) => Math.round(v * 100) / 100;
  return { ...base, subtotal: r(subtotal), taxTotal: r(taxTotal), total: r(subtotal + taxTotal) };
}

/**
 * A sub-contractor PO's added line items: procurement types the item name (and any details),
 * its unit, quantity, rate and tax. Saving the PO keeps each name in the item master under
 * Sub-Contract - a name already there is used as it is. They print and are approved with the
 * PO; they are not received by GRN.
 */
function WorkLines({
  work,
  onChange,
  taxMode,
  currency,
}: {
  work: WorkDraft[];
  onChange: (next: WorkDraft[]) => void;
  taxMode: TaxMode;
  currency: string;
}) {
  const patch = (i: number, p: Partial<WorkDraft>) => onChange(work.map((w, j) => (j === i ? { ...w, ...p } : w)));
  const units = unitsOf(useReference());
  return (
    <Card className="mt-[10px]">
      <div className="flex justify-between items-center gap-3 flex-wrap mb-2">
        <div>
          <b>Added line items</b>{' '}
          <span className="text-mut text-sm">
            — sub-contractor PO only: items not on an MR. Each new item name is saved in the item
            master (Sub-Contract) with the PO. Approved and printed with the PO; not received
            through a GRN.
          </span>
        </div>
        <Btn small onClick={() => onChange([...work, blankWork()])}>
          + Add line item
        </Btn>
      </div>
      {work.length ? (
        <div className="overflow-x-auto">
          <table className="t">
            <thead>
              <tr>
                <th>Item name *</th>
                <th>Unit *</th>
                <th>Qty *</th>
                <th>Rate *</th>
                <th>Tax %</th>
                <th className="text-right">Amount incl. tax ({currency})</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {work.map((w, i) => {
                const amount = (Number(w.qty) || 0) * (Number(w.rate) || 0);
                const tax = taxMode === 'NONE' ? 0 : (amount * (Number(w.gstPct) || 0)) / 100;
                return (
                  <tr key={i}>
                    <td data-label="Item name" className="min-w-[260px]">
                      <input
                        className="w-full text-sm font-semibold"
                        maxLength={160}
                        aria-label={`Added line ${i + 1}: item name`}
                        placeholder="e.g. False ceiling work - kitchen"
                        value={w.name}
                        onChange={(e) => patch(i, { name: e.target.value })}
                      />
                      <textarea
                        rows={2}
                        maxLength={2000}
                        className="w-full text-sm mt-1"
                        aria-label={`Added line ${i + 1}: details`}
                        placeholder="Details for this PO (optional)"
                        value={w.description}
                        onChange={(e) => patch(i, { description: e.target.value })}
                      />
                    </td>
                    <td data-label="Unit">
                      <select
                        className="w-24"
                        aria-label={`Added line ${i + 1}: unit`}
                        value={w.unit}
                        onChange={(e) => patch(i, { unit: e.target.value })}
                      >
                        {units.some((u) => u.name === w.unit) ? null : <option value={w.unit}>{w.unit}</option>}
                        {units.map((u) => (
                          <option key={u.name} value={u.name}>
                            {u.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td data-label="Qty">
                      <input
                        type="number"
                        min={0}
                        step="any"
                        inputMode="decimal"
                        className="w-20"
                        aria-label={`Added line ${i + 1}: quantity`}
                        value={w.qty}
                        onChange={(e) => patch(i, { qty: e.target.value })}
                      />
                    </td>
                    <td data-label="Rate">
                      <input
                        type="number"
                        min={0}
                        step="any"
                        inputMode="decimal"
                        className="w-24 font-semibold"
                        aria-label={`Added line ${i + 1}: rate`}
                        value={w.rate}
                        onChange={(e) => patch(i, { rate: e.target.value })}
                      />
                    </td>
                    <td data-label="Tax %">
                      <input
                        type="number"
                        min={0}
                        step="any"
                        list="tax-rates"
                        className="w-20"
                        disabled={taxMode === 'NONE'}
                        aria-label={`Added line ${i + 1}: tax percent`}
                        value={w.gstPct}
                        onChange={(e) => patch(i, { gstPct: e.target.value })}
                      />
                    </td>
                    <td data-label="Amount" className="desk:text-right">
                      {money(amount + tax)}
                    </td>
                    <td data-label="">
                      <Btn small variant="danger" onClick={() => onChange(work.filter((_, j) => j !== i))}>
                        Remove
                      </Btn>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="text-mut text-sm">No added line items - the PO carries the MR lines above.</div>
      )}
    </Card>
  );
}

/** An extra charge as typed: its amount and the tax on it ('' = none). */
type ChargeDraft = { type: string; amount: string; tax: string };

/**
 * The charges worth saving - an amount given - as numbers. Round-off and Discount carry no
 * tax, and a discount goes in as a minus amount so every total takes it off.
 */
const chargesOf = (drafts: ChargeDraft[]) =>
  drafts
    .map((c) => ({
      type: c.type,
      amount: c.type === PO_DISCOUNT ? -Math.abs(Number(c.amount)) : Number(c.amount),
      tax: isUntaxedCharge(c.type) ? 0 : Math.max(0, Number(c.tax) || 0),
    }))
    .filter((c) => Number.isFinite(c.amount) && c.amount !== 0);

/** The GST on a charge's amount at PO_CHARGE_GST_PCT, as typed into the tax box ('' = none). */
const chargeGst = (type: string, amount: string, taxMode: TaxMode): string => {
  const value = Number(amount);
  if (isUntaxedCharge(type) || taxMode === 'NONE' || !amount.trim() || !Number.isFinite(value) || value <= 0) return '';
  return String(Math.round(value * PO_CHARGE_GST_PCT) / 100);
};

/**
 * Optional extra charges on the PO - transport, cutting, round-off and the like. Pick one
 * from the list, give it an amount, and it is added to the total and printed on the PO.
 * Each kind can be added once. Nothing here is required: most POs have none.
 * Typing the amount fills its GST at 18%; the tax box stays editable for a vendor who bills otherwise.
 */
function ExtraCharges({
  charges,
  currency,
  taxMode,
  onChange,
}: {
  charges: ChargeDraft[];
  currency: string;
  taxMode: TaxMode;
  onChange: (next: ChargeDraft[]) => void;
}) {
  const left = PO_EXTRA_CHARGES.filter((type) => !charges.some((c) => c.type === type));
  const sum = chargesOf(charges).reduce((total, c) => total + c.amount + c.tax, 0);
  const set = (index: number, patch: Partial<ChargeDraft>) =>
    onChange(charges.map((c, i) => (i === index ? { ...c, ...patch } : c)));

  return (
    <Card className="mt-[10px]">
      <div className="flex items-center gap-2 flex-wrap mb-2">
        <h2 style={{ margin: 0 }}>Extra charges</h2>
        <span className="text-mut text-sm">optional</span>
        {charges.length ? <Tag label={`${charges.length} ADDED`} tone="ac" /> : null}
      </div>
      <p className="text-mut text-sm mt-0 mb-3">
        Add a charge only if the vendor bills it on this order. Enter its amount and GST at{' '}
        {PO_CHARGE_GST_PCT}% is filled in for you (change or clear it if the vendor bills
        otherwise); both are added to the PO total and printed on the PO. A Discount is typed
        as a plain amount and taken off the total, with no GST. Round-off can be a
        minus figure and has no tax.
      </p>

      {charges.length ? (
        <div className="flex flex-col gap-2 mb-3">
          {charges.map((charge, index) => (
            <div
              key={charge.type}
              className="grid items-center gap-2"
              style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(100px,160px) minmax(100px,160px) auto' }}
            >
              <span className="font-semibold">{charge.type}</span>
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                min={charge.type === PO_ROUND_OFF ? undefined : 0}
                aria-label={`${charge.type} amount in ${currency}`}
                placeholder={charge.type === PO_DISCOUNT ? `Discount (${currency})` : `Amount (${currency})`}
                title="Amount"
                className="text-right"
                value={charge.amount}
                onChange={(e) =>
                  set(index, { amount: e.target.value, tax: chargeGst(charge.type, e.target.value, taxMode) })
                }
              />
              {isUntaxedCharge(charge.type) ? (
                <span className="text-mut text-xs">
                  {charge.type === PO_DISCOUNT ? 'taken off the total · no GST' : 'no tax'}
                </span>
              ) : (
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min={0}
                  aria-label={`Tax on ${charge.type} in ${currency}`}
                  placeholder={`GST ${PO_CHARGE_GST_PCT}% (${currency})`}
                  title={`GST - filled in at ${PO_CHARGE_GST_PCT}% of the amount`}
                  className="text-right"
                  value={charge.tax}
                  onChange={(e) => set(index, { tax: e.target.value })}
                />
              )}
              <Btn small variant="danger" onClick={() => onChange(charges.filter((_, i) => i !== index))}>
                Remove
              </Btn>
            </div>
          ))}
          <div className="text-right text-sm text-mut">
            Extra charges total{' '}
            <b className="text-ink">
              {currency} {money(Math.round(sum * 100) / 100)}
            </b>
          </div>
        </div>
      ) : null}

      {left.length ? (
        <select
          aria-label="Add an extra charge"
          value=""
          onChange={(e) => {
            if (e.target.value) onChange([...charges, { type: e.target.value, amount: '', tax: '' }]);
          }}
          style={{ maxWidth: 280 }}
        >
          <option value="">+ Add a charge…</option>
          {left.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
      ) : null}
    </Card>
  );
}

const VENDOR_SUGGESTION_LIMIT = 40;

/**
 * The vendor box: type any part of the name or vendor number and pick from the
 * suggestions underneath. A purchase order needs a vendor from the master, so
 * typing alone does not choose one — picking a suggestion does.
 */
function VendorPicker({
  vendors,
  vendorId,
  disabled,
  onChange,
}: {
  vendors: VendorDto[];
  vendorId: string;
  disabled: boolean;
  onChange: (vendorId: string) => void;
}) {
  const chosenName = vendors.find((v) => v.id === vendorId)?.name ?? '';
  const [text, setText] = useState(chosenName);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  // A vendor chosen elsewhere (a suggestion card, a reopened draft) shows here too.
  useEffect(() => {
    if (vendorId) setText(chosenName);
  }, [vendorId, chosenName]);

  const matches = useMemo(() => {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    // With a vendor chosen the box holds its full name; show the whole list then.
    const all = !words.length || (!!vendorId && text === chosenName);
    if (all) return vendors;
    // Names that begin with what was typed come first, then a word that begins
    // with it, then a match anywhere.
    const typed = words.join(' ');
    const rank = (v: VendorDto) => {
      const name = v.name.toLowerCase();
      if (name.startsWith(typed)) return 0;
      return name.split(/\s+/).some((part) => part.startsWith(words[0]!)) ? 1 : 2;
    };
    return vendors
      .filter((v) => {
        const hay = `${v.name} ${v.code}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .map((v) => ({ v, r: rank(v) }))
      .sort((a, b) => a.r - b.r || a.v.name.localeCompare(b.v.name))
      .map((x) => x.v);
  }, [vendors, text, vendorId, chosenName]);
  const shown = matches.slice(0, VENDOR_SUGGESTION_LIMIT);

  const pick = (v: VendorDto) => {
    onChange(v.id);
    setText(v.name);
    setOpen(false);
  };

  return (
    <div className="field" style={{ position: 'relative' }}>
      <label htmlFor="po-vendor">
        Vendor * <span className="text-mut font-normal">— type to search</span>
      </label>
      <input
        id="po-vendor"
        role="combobox"
        aria-expanded={open}
        aria-controls="po-vendor-list"
        aria-autocomplete="list"
        disabled={disabled}
        placeholder="Search vendor name"
        autoComplete="off"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          setActive(0);
          if (vendorId) onChange('');
        }}
        onFocus={(e) => {
          setOpen(true);
          e.target.select();
        }}
        onBlur={() => {
          setOpen(false);
          // Typing a full name exactly is as good as picking it.
          const typed = text.trim().toLowerCase();
          const exact = typed ? vendors.filter((v) => v.name.trim().toLowerCase() === typed) : [];
          if (!vendorId && exact.length === 1) pick(exact[0]!);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setOpen(true);
            const step = e.key === 'ArrowDown' ? 1 : -1;
            setActive((a) => Math.max(0, Math.min(shown.length - 1, a + step)));
          } else if (e.key === 'Enter' && open && shown[active]) {
            e.preventDefault();
            pick(shown[active]!);
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
      />
      {open && !disabled && (
        <div
          id="po-vendor-list"
          role="listbox"
          style={{
            position: 'absolute',
            top: '100%',
            left: 0,
            right: 0,
            zIndex: 30,
            marginTop: 4,
            maxHeight: 260,
            overflowY: 'auto',
            background: '#fff',
            border: '1px solid var(--mm-line)',
            borderRadius: 8,
            boxShadow: '0 8px 24px rgba(16,24,40,.14)',
          }}
        >
          {shown.map((v, i) => (
            <div
              key={v.id}
              role="option"
              aria-selected={i === active}
              ref={i === active ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
              // mousedown, not click: the box must not lose focus before the pick lands.
              onMouseDown={(e) => {
                e.preventDefault();
                pick(v);
              }}
              onMouseEnter={() => setActive(i)}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: 10,
                padding: '8px 10px',
                cursor: 'pointer',
                fontSize: 12,
                fontWeight: 400,
                color: 'var(--mm-ink)',
                background: i === active ? '#eef2f8' : undefined,
              }}
            >
              <span>{v.name}</span>
              <span className="text-mut" style={{ whiteSpace: 'nowrap' }}>{v.code}</span>
            </div>
          ))}
          {!shown.length && (
            <div style={{ padding: '10px', fontSize: 11.5, fontWeight: 400 }}>
              No vendor matches “{text.trim()}”.
            </div>
          )}
          {matches.length > shown.length && (
            <div style={{ padding: '8px 10px', fontSize: 11, fontWeight: 400 }}>
              Showing {shown.length} of {matches.length} — keep typing to narrow it down.
            </div>
          )}
        </div>
      )}
      {!open && !vendorId && text.trim() && (
        <span className="text-red font-normal">Pick a vendor from the suggestions.</span>
      )}
    </div>
  );
}

/**
 * Two suggested vendors for the items in this order — the cheapest and the
 * quickest — worked out from rates those vendors have quoted or charged before
 * and from how long their past orders actually took to arrive.
 *
 * They are a shortcut, not a decision: the buyer can take one, or ignore both
 * and pick a vendor in the box underneath.
 */
function VendorSuggestions({
  rows,
  currency,
  chosenVendorId,
  locked,
  onChoose,
}: {
  rows: PoDraftRow[];
  currency: string;
  chosenVendorId: string;
  locked: boolean;
  onChoose: (vendorId: string) => void;
}) {
  // One request per distinct set of items and quantities.
  const body = {
    rows: rows
      .filter((r) => r.itemId && Number(r.qty) > 0)
      .map((r) => ({ itemId: r.itemId, qty: Number(r.qty) })),
  };

  const suggestions = useQuery({
    queryKey: ['po-recommendations', JSON.stringify(body.rows)],
    queryFn: () => post<PoRecommendationsDto>('/pos/recommendations', body),
    enabled: body.rows.length > 0 && !locked,
  });

  if (locked || !body.rows.length) return null;

  if (suggestions.isLoading) {
    return (
      <Card className="mb-3">
        <span className="text-mut">Looking at what these vendors have charged…</span>
      </Card>
    );
  }

  const data = suggestions.data;
  const byMoney = data?.byMoney ?? null;
  const byTime = data?.byTime ?? null;

  if (!byMoney && !byTime) {
    return (
      <Card className="mb-3">
        <span className="text-mut">{MSG.poNoRecommendation}</span>
      </Card>
    );
  }

  // When one vendor is both cheapest and quickest, say so once.
  const same = byMoney && byTime && byMoney.vendorId === byTime.vendorId;

  return (
    <>
      <h2 className="mt-0">Suggested vendors</h2>
      <div className="text-mut text-sm mb-2">
        From rates these vendors have quoted or charged for these items, and how
        long their past orders took to arrive. Take one, or choose your own below.
      </div>

      <div className="grid gap-3 desk:grid-cols-2 mb-4">
        {same ? (
          <SuggestionCard
            title="Best on price and time"
            tone="grn"
            suggestion={byMoney!}
            currency={currency}
            chosen={chosenVendorId === byMoney!.vendorId}
            onChoose={onChoose}
          />
        ) : (
          <>
            {byMoney ? (
              <SuggestionCard
                title="Best on price"
                tone="ac"
                suggestion={byMoney}
                currency={currency}
                chosen={chosenVendorId === byMoney.vendorId}
                onChoose={onChoose}
              />
            ) : null}
            {byTime ? (
              <SuggestionCard
                title="Fastest delivery"
                tone="amb"
                suggestion={byTime}
                currency={currency}
                chosen={chosenVendorId === byTime.vendorId}
                onChoose={onChoose}
              />
            ) : null}
          </>
        )}
      </div>
    </>
  );
}

function SuggestionCard({
  title,
  tone,
  suggestion,
  currency,
  chosen,
  onChoose,
}: {
  title: string;
  tone: 'ac' | 'amb' | 'grn';
  suggestion: VendorSuggestionDto;
  currency: string;
  chosen: boolean;
  onChoose: (vendorId: string) => void;
}) {
  const days = suggestion.measuredDays ?? suggestion.leadDays;

  return (
    <div
      className={`card flex flex-col gap-3 ${
        chosen ? 'border-[1.5px] border-ac bg-[#F2F6FC]' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <Tag label={title.toUpperCase()} tone={tone} />
        {chosen ? <Tag label="CHOSEN" tone="grn" /> : null}
      </div>

      <div>
        <b className="text-lg">{suggestion.vendorName}</b>
        <div className="text-mut text-sm">{suggestion.reason}</div>
      </div>

      <div className="flex gap-6 flex-wrap text-sm">
        <span>
          <span className="text-mut">At past rates</span>
          <div className="font-semibold">
            {money(suggestion.estimatedTotal)} {currency}
          </div>
        </span>
        <span>
          <span className="text-mut">Delivery</span>
          <div className="font-semibold">
            {days === null ? 'not known yet' : `${days} day(s)`}
          </div>
        </span>
        <span>
          <span className="text-mut">Items priced</span>
          <div className="font-semibold">
            {suggestion.itemsPriced} of {suggestion.itemsTotal}
          </div>
        </span>
      </div>

      <Btn
        variant={chosen ? undefined : 'primary'}
        disabled={chosen}
        onClick={() => onChoose(suggestion.vendorId)}
      >
        {chosen ? 'Using this vendor' : `Use ${suggestion.vendorName}`}
      </Btn>
    </div>
  );
}

/** The credit days to save: a whole number on a Credit PO, otherwise none. */
function creditDaysOf(form: Pick<PoFormState, 'paymentMode' | 'creditDays'>): number | null {
  if (form.paymentMode !== 'CREDIT' || !form.creditDays.trim()) return null;
  const n = Number(form.creditDays);
  return Number.isInteger(n) ? n : null;
}

/** The advance to save: on a purchase order only (a subcontractor order keeps it in its terms). */
function advanceOf(
  form: Pick<PoFormState, 'advancePct' | 'advanceDays'>,
  isSub: boolean,
): { advancePct: number | null; advanceDays: number | null } {
  const pct = isSub ? 0 : Number(form.advancePct) || 0;
  return { advancePct: pct || null, advanceDays: pct ? Number(form.advanceDays) || null : null };
}

/** What is missing in the mode of payment, or null when it is complete. */
function paymentModeProblem(form: Pick<PoFormState, 'paymentMode' | 'creditDays'>): string | null {
  if (!form.paymentMode) return 'Choose the mode of payment — Credit or Bank';
  if (form.paymentMode === 'CREDIT') {
    const n = Number(form.creditDays);
    if (!form.creditDays.trim() || !Number.isInteger(n) || n < 0 || n > 365) {
      return 'Enter the credit days — a whole number from 0 to 365';
    }
  }
  return null;
}
