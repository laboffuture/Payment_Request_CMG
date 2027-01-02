'use client';

import { useRef, useState } from 'react';
import { useRouter } from '@mm/lib/nav';
import { useQuery } from '@tanstack/react-query';
import {
  earliestRequiredDateFor,
  BOQ_ACCEPT,
  MAX_BOQ_BYTES,
  MAX_BOQ_FILES,
  MSG,
  REQUEST_TYPES,
  REQUEST_TYPE_LABELS,
  DELIVER_TO_LABELS,
  asksDeliverTo,
  TYPED_WORK_CATEGORY,
  takesTypedWork,
  isToolsProjectCode,
  type BoqFileDto,
  type ItemDto,
  type MrDetailDto,
  type RequestType,
  type StoreAvailableDto,
  type Unit,
} from '@cm/shared';
import { get, post, put, del, newIdempotencyKey, upload } from '@mm/lib/api';
import { Btn, Card, PageHeader, Stack, StickyActionBar, Tag } from '@mm/components/ui';
import { Modal } from '@mm/components/Modal';
import { useToast } from '@mm/components/Toast';
import { useAction } from '@mm/lib/hooks';
import { useReference } from '@mm/lib/reference';
import { UnitOptions } from '@mm/components/UnitOptions';
import { fmtDate, money, qty as fmtQty } from '@mm/lib/format';
import { useSession } from '@mm/lib/session';

/**
 * The material request form — mobile first, because site engineers fill it in
 * on a phone (§9).
 * Prototype origin: mrForm(), lineCard(), pickerHtml(), itemList(), A.saveMR.
 */

interface FormLine {
  id?: string;
  itemId: string | null;
  itemCode?: string;
  name: string;
  unit: string;
  category: string;
  newItemName: string;
  newUnit: Unit;
  newCategory: string;
  newSpec: string;
  qty: string;
  /** what is wanted, in the engineer's words — required to submit */
  description: string;
  /** free text: "2400 × 1200 × 12.5 mm", "M20", "6 m lengths" … */
  measurement: string;
  boqRef: string;
  remarks: string;
  rejected?: boolean;
  /** QS's open question about this item — answered by changing it and resubmitting */
  qsQuery?: string;
  /** sub-contract work: the rate per unit, as typed */
  rate: string;
}

/** A line starts with the item's own unit; the engineer may override it. */
const blankLine = (over: Partial<FormLine>): FormLine => ({
  itemId: null,
  name: '',
  unit: 'Nos',
  category: '',
  newItemName: '',
  newUnit: 'Nos',
  newCategory: '',
  newSpec: '',
  qty: '',
  description: '',
  measurement: '',
  boqRef: '',
  remarks: '',
  rate: '',
  ...over,
});

/* A line of work (sub-contract, services, software, certification), typed in rather than
   picked from the item master: heading, description, quantity, rate and per. It reaches QS
   as a new item to clear, under the request type's category. */
const workCategory = (type: RequestType | '') => TYPED_WORK_CATEGORY[type || 'MATERIAL'] ?? 'Sub-Contract';

/** What the main store can send, by item id - read once for the form. */
function useStoreAvailable(enabled: boolean): Map<string, StoreAvailableDto> {
  const q = useQuery({
    queryKey: ['store-stock', 'available'],
    queryFn: () => get<StoreAvailableDto[]>('/store-stock/available'),
    enabled,
    staleTime: 60_000,
  });
  return new Map((q.data ?? []).map((r) => [r.itemId, r]));
}
const blankWork = (type: RequestType | ''): FormLine =>
  blankLine({ newCategory: workCategory(type), newUnit: 'Nos' as Unit, unit: 'Nos' });

export function MrForm({ existing }: { existing?: MrDetailDto }) {
  const router = useRouter();
  const toast = useToast();
  const reference = useReference();
  // A Project Manager's own request skips the PM step and goes straight to QS.
  const { me } = useSession();
  const byPm = me.role === 'PM';
  // The material administrator correcting a submitted MR before QS verifies it: saved in
  // place, never submitted - the MR stays where it is in the flow.
  // QS may do the same at any stage.
  const adminEdit = (me.role === 'ADMIN' || me.role === 'QS') && !!existing && existing.status !== 'DRAFT';
  // A sent-back MR keeps the date it was first asked for: its 5 days count from its submission.
  const earliest = earliestRequiredDateFor(existing?.status === 'SENT_BACK' ? existing.submittedAt : null);

  // What the request is for - chosen first; the process is the same for each.
  const [requestType, setRequestType] = useState<RequestType | ''>(existing?.requestType ?? '');
  const [projectId, setProjectId] = useState(existing?.projectId ?? '');
  const [requiredDate, setRequiredDate] = useState(existing?.requiredDate ?? '');
  const [remarks, setRemarks] = useState(existing?.remarks ?? '');
  // Where the site engineer wants it: the site, or into the store. Asked of them alone.
  const [deliverTo, setDeliverTo] = useState<'' | 'SITE' | 'STORE'>(existing?.deliverTo ?? '');
  const [lines, setLines] = useState<FormLine[]>(
    existing?.lines.map((l) => ({
      id: l.id,
      itemId: l.itemId,
      itemCode: l.itemCode ?? undefined,
      name: l.name,
      unit: l.unit,
      category: l.category,
      newItemName: l.newItemName,
      newUnit: (l.newUnit || 'Nos') as Unit,
      newCategory: l.newCategory,
      newSpec: l.newSpec,
      qty: String(l.qty ?? ''),
      description: l.description ?? '',
      measurement: l.measurement ?? '',
      boqRef: l.boqRef,
      remarks: l.remarks,
      rejected: l.lineStatus === 'REJECTED',
      qsQuery: l.qsQuery ?? '',
      rate: l.rate ? String(l.rate) : '',
    })) ?? [],
  );
  const [pickerOpen, setPickerOpen] = useState(false);
  // Sub-contract, services, software and certification work is typed in, line by line;
  // every other request picks from the item master.
  const subContract = takesTypedWork(requestType);
  // Petty cash is bought at site and typed-in work is not stock: neither comes from the store.
  const storeMatters = !subContract && requestType !== 'PETTY_CASH';
  const inStore = useStoreAvailable(storeMatters);
  // Every request picks from the item master; a sub-contractor request may also type in a line
  // of work that is not in it.
  const addItem = () => setPickerOpen(true);
  const addWork = () => setLines((rows) => [...rows, blankWork(requestType)]);
  // Which line the picker is replacing (QS queried it), or null to add a new line.
  const [replaceAt, setReplaceAt] = useState<number | null>(null);
  // The bill of quantities is optional — the MR is raised with or without it.
  // `pending` are files chosen but not yet sent; `attached` are already stored.
  const [pending, setPending] = useState<File[]>([]);
  const [attached, setAttached] = useState<BoqFileDto[]>(existing?.boqFiles ?? []);

  const payload = (submit: boolean) => ({
    requestType: requestType || 'MATERIAL',
    projectId,
    requiredDate,
    remarks,
    deliverTo,
    submit,
    rv: existing?.rv,
    lines: lines
      .filter((l) => !l.rejected)
      .map((l) => ({
        id: l.id,
        itemId: l.itemId,
        newItemName: l.itemId ? '' : l.newItemName,
        newUnit: l.itemId ? undefined : l.newUnit,
        newCategory: l.itemId ? '' : l.newCategory,
        newSpec: l.itemId ? '' : l.newSpec,
        qty: Number(l.qty) || 0,
        description: l.description,
        measurement: l.measurement,
        unit: (l.itemId ? l.unit : l.newUnit) as Unit,
        boqRef: l.boqRef,
        remarks: l.remarks,
        rate: Number(l.rate) || 0,
      })),
  });

  const sendBoq = async (mrId: string) => {
    if (!pending.length) return;
    const body = new FormData();
    for (const file of pending) body.append('files', file);
    setAttached(await upload<BoqFileDto[]>(`/mrs/${mrId}/boq`, body));
    setPending([]);
  };

  const save = useAction(
    async (submit: boolean) => {
      const write = (body: unknown, id?: string) =>
        id
          ? put<{ id: string; no: string }>(`/mrs/${id}`, body)
          : post<{ id: string; no: string }>('/mrs', body, newIdempotencyKey());

      // A BOQ needs an MR to belong to, and the MR stops being editable the
      // moment it reaches the PM — so save it first, attach, then submit.
      if (pending.length && submit) {
        const draft = await write(payload(false), existing?.id);
        await sendBoq(draft.id);
        return write({ ...payload(true), rv: undefined }, draft.id);
      }

      const mr = await write(payload(submit), existing?.id);
      await sendBoq(mr.id);
      return mr;
    },
    {
      invalidate: [['mrs'], ['pool']],
      onDone: (mr) => {
        toast(
          adminEdit
            ? `${existing?.no} saved`
            : mr.no
              ? `${mr.no} sent to ${byPm ? 'QS' : 'the Project Manager'}`
              : 'Draft saved',
        );
        router.push(`/mrs/${mr.id}`);
      },
    },
  );

  const dropAttached = useAction(
    (fileId: string) =>
      del<BoqFileDto[]>(
        `/mrs/${existing!.id}/boq/${encodeURIComponent(fileId)}`,
      ),
    {
      success: 'File removed',
      invalidate: [['mr', existing?.id ?? '']],
      onDone: (files) => setAttached(files),
    },
  );

  /** Adds newly chosen files to the queue, rejecting the ones that cannot go. */
  const pickBoq = (chosen: FileList | null) => {
    if (!chosen?.length) return;

    const room = MAX_BOQ_FILES - attached.length - pending.length;
    if (room <= 0) return toast(MSG.boqTooMany(MAX_BOQ_FILES));

    const accepted: File[] = [];
    for (const file of Array.from(chosen)) {
      if (file.size > MAX_BOQ_BYTES) {
        toast(`${file.name}: ${MSG.boqTooLarge}`);
        continue;
      }
      // Choosing the same file twice is a slip, not an intention.
      const already = [...pending, ...accepted].some(
        (f) => f.name === file.name && f.size === file.size,
      );
      if (!already) accepted.push(file);
    }

    if (accepted.length > room) toast(MSG.boqTooMany(MAX_BOQ_FILES));
    setPending((rows) => [...rows, ...accepted.slice(0, room)]);
  };

  const dropPending = (index: number) =>
    setPending((rows) => rows.filter((_, i) => i !== index));

  const remove = useAction(() => del(`/mrs/${existing!.id}`), {
    success: 'Draft deleted',
    invalidate: [['mrs']],
    onDone: () => router.push('/mrs'),
  });

  const submit = (isSubmit: boolean) => {
    // Checked here for a fast answer; the API enforces the same rules (§8).
    if (!requestType) return toast('Choose the type of request first');
    if (!projectId) return toast(MSG.mrNoProject);
    if (isSubmit || adminEdit) {
      if (!requiredDate) return toast(MSG.mrNoDate);
      if (!adminEdit && requiredDate < earliest) {
        return toast(MSG.mrDateTooSoon(earliest));
      }
      const active = lines.filter((l) => !l.rejected);
      if (!active.length) return toast(MSG.mrNoLines);
      if (asksWhere && !deliverTo) return toast('Choose where it is to be delivered - site or store');
      if (active.some((l) => !(Number(l.qty) > 0))) return toast(MSG.mrQtyRequired);
      if (subContract && active.some((l) => !l.itemId && !l.newItemName.trim())) {
        return toast('Give every line of work a heading');
      }

      const undescribed = active.find((l) => !l.description.trim());
      if (undescribed) {
        return toast(
          MSG.mrDescriptionRequiredFor(
            undescribed.itemId ? undescribed.name : undescribed.newItemName,
          ),
        );
      }
      const noBoq = adminEdit ? undefined : active.find((l) => !l.boqRef.trim());
      if (noBoq) {
        return toast(MSG.mrBoqRefRequiredFor(noBoq.itemId ? noBoq.name : noBoq.newItemName));
      }
    }
    save.mutate(adminEdit ? false : isSubmit);
  };

  const setLine = (index: number, patch: Partial<FormLine>) =>
    setLines((rows) => rows.map((r, i) => (i === index ? { ...r, ...patch } : r)));

  const active = lines.filter((l) => !l.rejected);

  // One list ordered by code, the other by name, so each dropdown reads the
  // way the person scanning it expects.
  const byCode = [...reference.projects].sort((a, b) => a.code.localeCompare(b.code));
  const byName = [...reference.projects].sort((a, b) => a.name.localeCompare(b.name));
  const chosenProject = reference.projects.find((p) => p.id === projectId) ?? null;
  // Tools & Assets always goes to the tools project - chosen here, not picked.
  const toolsProject = reference.projects.find((p) => isToolsProjectCode(p.code)) ?? null;
  const toolsRequest = requestType === 'TOOLS';
  const asksWhere = (me.role === 'SITE' || (me.role === 'ADMIN' && !adminEdit)) && !!requestType && asksDeliverTo(requestType);
  const chooseType = (type: RequestType | '') => {
    setRequestType(type);
    // Typed-in work lines move to the new type's category (Sub-Contract, Services...).
    if (takesTypedWork(type)) {
      setLines((rows) =>
        rows.map((l) => (!l.itemId && !l.id && l.newCategory === workCategory(requestType) ? { ...l, newCategory: workCategory(type) } : l)),
      );
    }
    if (type === 'TOOLS') setProjectId(toolsProject?.id ?? '');
    else if (toolsProject && projectId === toolsProject.id) setProjectId('');
  };

  return (
    <div className="w-full">
      <PageHeader
        title={existing ? `Edit ${existing.no || 'draft'}` : 'New request'}
        subtitle={
          byPm
            ? 'One project and one required date per MR. You are the Project Manager, so on submit it goes straight to QS.'
            : 'One project and one required date per MR. On submit it goes to the Project Manager, and then to QS.'
        }
      />

      {existing?.status === 'SENT_BACK' && existing.lastComment ? (
        <div className="warn mb-3">
          <b>Sent back{existing.lastCommentRole ? ` by ${existing.lastCommentRole}` : ''}:</b>{' '}
          {existing.lastComment}
        </div>
      ) : null}

      <Card>
        <Stack>
          {/* The same project, chosen by whichever the engineer knows — the
              two lists are the same projects and stay in step. Code, name and
              date sit on one line on a wide screen. */}
          <div
            className={`grid gap-3 items-end ${
              asksWhere ? 'desk:grid-cols-[1fr_1fr_2fr_1fr_1fr]' : 'desk:grid-cols-[1fr_1fr_2fr_1fr]'
            }`}
          >
            <label className="field">
              Type of request *
              <select
                value={requestType}
                onChange={(e) => chooseType(e.target.value as RequestType | '')}
              >
                <option value="">Select type</option>
                {REQUEST_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {REQUEST_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              Project code *
              <select
                value={projectId}
                disabled={toolsRequest}
                onChange={(e) => setProjectId(e.target.value)}
              >
                <option value="">Select code</option>
                {byCode.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.code}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              Project name *
              <select
                value={projectId}
                disabled={toolsRequest}
                onChange={(e) => setProjectId(e.target.value)}
              >
                <option value="">Select name</option>
                {byName.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              Required date *
              <input
                type="date"
                min={earliest}
                value={requiredDate}
                onChange={(e) => setRequiredDate(e.target.value)}
              />
            </label>

            {asksWhere ? (
              <label className="field">
                Deliver to *
                <select
                  value={deliverTo}
                  onChange={(e) => setDeliverTo(e.target.value as '' | 'SITE' | 'STORE')}
                >
                  <option value="">Select</option>
                  <option value="SITE">{DELIVER_TO_LABELS.SITE}</option>
                  <option value="STORE">{DELIVER_TO_LABELS.STORE}</option>
                </select>
              </label>
            ) : null}
          </div>

          <div className="flex flex-wrap justify-between gap-x-6 gap-y-1 text-mut text-sm">
            <span>
              {chosenProject ? (
                <>
                  Raising for <b className="text-ink">{chosenProject.code}</b> ·{' '}
                  {chosenProject.name}
                </>
              ) : (
                'Choose the project by its code or its name.'
              )}
            </span>
            <span>
              The date applies to every item, from {fmtDate(earliest)}. Items
              needed on another date go in a separate MR.
            </span>
          </div>
        </Stack>
      </Card>

      <div className="flex items-center justify-between gap-3 flex-wrap mt-[22px] mb-3">
        <h2 className="!m-0">Items ({active.length})</h2>
        <div className="flex gap-2 flex-wrap">
          {subContract ? <Btn onClick={addWork}>+ Add work (not in item master)</Btn> : null}
          <Btn variant="primary" onClick={addItem}>
            + Add item
          </Btn>
        </div>
      </div>

      <div className="grid gap-3 items-start xl:grid-cols-2">
        {lines.map((line, index) =>
          line.rejected ? null : (
            <LineCard
              key={line.id ?? `new-${index}`}
              line={line}
              work={subContract && !line.itemId}
              priced={me.role !== 'SITE'}
              inStore={storeMatters && line.itemId ? inStore.get(line.itemId) : undefined}
              onChange={(patch) => setLine(index, patch)}
              onRemove={() => setLines((rows) => rows.filter((_, i) => i !== index))}
              onChangeItem={() => {
                setReplaceAt(index);
                setPickerOpen(true);
              }}
            />
          ),
        )}
        {!active.length ? (
          <div className="text-mut text-center rounded-card border border-dashed border-line bg-white py-6 xl:col-span-2">
            {subContract ? (
              <>No items yet — use <b>+ Add item</b> to pick from the item master, or <b>+ Add work</b> to type in work that is not in it.</>
            ) : (
              <>No items yet — use <b>+ Add item</b> to pick from the item master.</>
            )}
          </div>
        ) : null}
      </div>

      {active.length ? (
        <div className="flex gap-3 my-3">
          <Btn
            className="flex-1 border-[1.5px] border-ac text-ac"
            onClick={addItem}
          >
            + Add another item
          </Btn>
          {subContract ? (
            <Btn className="flex-1 border-[1.5px] border-ac text-ac" onClick={addWork}>
              + Add work (not in item master)
            </Btn>
          ) : null}
        </div>
      ) : (
        <div className="h-3" />
      )}

      {/* Remarks beside the BOQ on a wide screen. */}
      <div className="grid gap-3 items-stretch desk:grid-cols-2">
        <Card>
          <label className="field h-full">
            MR remarks
            <textarea
              rows={5}
              className="grow"
              placeholder="Anything the PM, QS or procurement should know about this request"
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
            />
          </label>
        </Card>

        {/* The bill of quantities stays the site engineer's to change. */}
        {adminEdit ? null : (
          <Card>
            <BoqUpload
              pending={pending}
              attached={attached}
              onPick={pickBoq}
              onDropPending={dropPending}
              onDropAttached={(fileId) => dropAttached.mutate(fileId)}
              busy={dropAttached.isPending}
            />
          </Card>
        )}
      </div>

      <StickyActionBar>
        <div>
          {existing?.status === 'DRAFT' ? (
            <Btn variant="danger" onClick={() => remove.mutate()}>
              Delete draft
            </Btn>
          ) : null}
        </div>
        {adminEdit ? (
          <div className="flex gap-[10px] items-center">
            <span className="text-mut text-sm">Saved in place — the MR stays where it is.</span>
            <Btn variant="primary" disabled={save.isPending} onClick={() => submit(false)}>
              {save.isPending ? 'Saving…' : 'Save changes'}
            </Btn>
          </div>
        ) : (
          <div className="flex gap-[10px]">
            <Btn disabled={save.isPending} onClick={() => submit(false)}>
              Save draft
            </Btn>
            <Btn variant="primary" disabled={save.isPending} onClick={() => submit(true)}>
              {byPm ? 'Submit to QS' : 'Submit to PM'}
            </Btn>
          </div>
        )}
      </StickyActionBar>

      {pickerOpen ? (
        <ItemPicker
          inStore={storeMatters ? inStore : null}
          usedItemIds={lines.filter((l) => l.itemId).map((l) => l.itemId!)}
          onClose={() => {
            setPickerOpen(false);
            setReplaceAt(null);
          }}
          onPick={(line) => {
            if (replaceAt !== null) {
              // Swap the item, keep what was written about it; the query is answered.
              setLines((rows) =>
                rows.map((r, i) =>
                  i === replaceAt
                    ? {
                        ...r,
                        itemId: line.itemId,
                        itemCode: line.itemCode,
                        name: line.name,
                        unit: line.unit,
                        category: line.category,
                        newItemName: '',
                        qsQuery: '',
                      }
                    : r,
                ),
              );
            } else {
              setLines((rows) => [...rows, line]);
            }
            setReplaceAt(null);
            setPickerOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * The bill-of-quantities upload.
 *
 * A bare <input type="file"> is close to invisible and takes one file at a
 * time, so this is a drop area with a button people can actually see, a list of
 * everything chosen, and a Remove on each row — files waiting to be sent and
 * files already stored alike.
 */
function BoqUpload({
  pending,
  attached,
  onPick,
  onDropPending,
  onDropAttached,
  busy,
}: {
  pending: File[];
  attached: BoqFileDto[];
  onPick: (files: FileList | null) => void;
  onDropPending: (index: number) => void;
  onDropAttached: (fileId: string) => void;
  busy: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  const count = pending.length + attached.length;
  const full = count >= MAX_BOQ_FILES;

  const choose = () => input.current?.click();

  return (
    <div className="field">
      <span className="flex items-center gap-2 flex-wrap">
        Bill of quantities (optional)
        {count ? <Tag label={`${count} FILE${count > 1 ? 'S' : ''}`} tone="ac" /> : null}
      </span>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!full) setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          if (!full) onPick(e.dataTransfer.files);
        }}
        className={`flex flex-col items-center gap-2 text-center rounded-card border-[1.5px] border-dashed px-4 py-6 ${
          over ? 'border-ac bg-[#F2F6FC]' : 'border-line bg-grys'
        } ${full ? 'opacity-60' : ''}`}
      >
        <Btn variant="primary" disabled={full} onClick={choose}>
          Choose files
        </Btn>
        <span className="text-mut text-sm">
          {full
            ? `That is the limit of ${MAX_BOQ_FILES} files`
            : 'or drag them here — you can pick several at once'}
        </span>
        <span className="text-mut text-xs">
          PDF, photo or spreadsheet · up to 5 MB each · up to {MAX_BOQ_FILES} files
        </span>

        <input
          ref={input}
          type="file"
          multiple
          className="hidden"
          accept={BOQ_ACCEPT}
          onChange={(e) => {
            onPick(e.target.files);
            // Let the same file be picked again after it is removed.
            e.target.value = '';
          }}
        />
      </div>

      {count ? (
        <div className="flex flex-col border border-line rounded-xl overflow-hidden mt-2">
          {attached.map((file) => (
            <BoqRow
              key={file.id}
              name={file.name}
              size={file.size}
              href={file.url}
              note="attached"
              busy={busy}
              onRemove={() => onDropAttached(file.id)}
            />
          ))}
          {pending.map((file, index) => (
            <BoqRow
              key={`${file.name}-${file.size}-${index}`}
              name={file.name}
              size={file.size}
              note="will be attached when you save"
              onRemove={() => onDropPending(index)}
            />
          ))}
        </div>
      ) : null}

      <span className="text-mut text-sm">
        The MR can be raised without a BOQ. Once submitted, the PM and QS see
        whatever you attach here.
      </span>
    </div>
  );
}

/** One file in the list, with the Remove that was missing before. */
function BoqRow({
  name,
  size,
  href,
  note,
  busy,
  onRemove,
}: {
  name: string;
  size: number;
  href?: string;
  note: string;
  busy?: boolean;
  onRemove: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-[14px] py-[10px] border-b border-line2 last:border-b-0 bg-white">
      <span className="min-w-0">
        {href ? (
          <a href={href} target="_blank" rel="noreferrer" className="font-semibold">
            {name}
          </a>
        ) : (
          <span className="font-semibold break-all">{name}</span>
        )}
        <div className="text-mut text-xs">
          {fileSize(size)} · {note}
        </div>
      </span>
      <Btn small variant="danger" disabled={busy} onClick={onRemove}>
        Remove
      </Btn>
    </div>
  );
}

const fileSize = (bytes: number): string =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** Prototype: lineCard(l, i) — a card per line, not a table row. */
function LineCard({
  line,
  work = false,
  onChange,
  onRemove,
  onChangeItem,
  priced = true,
  inStore,
}: {
  line: FormLine;
  /** what the main store can send of this item, when it has any */
  inStore?: StoreAvailableDto;
  /** a line of sub-contract work: heading, description, quantity, rate, per and amount */
  work?: boolean;
  /** show the work line's rate and amount - not to site engineers; procurement and the rest see them */
  priced?: boolean;
  onChange: (patch: Partial<FormLine>) => void;
  onRemove: () => void;
  /** pick a different item for this line, keeping the quantity and description */
  onChangeItem: () => void;
}) {
  const isNew = !line.itemId;
  if (work) return <WorkCard line={line} priced={priced} onChange={onChange} onRemove={onRemove} />;

  return (
    <div
      className={`bg-white border rounded-card p-[14px] flex flex-col gap-[10px] ${
        isNew ? 'border-[1.5px] border-dashed border-[#C98A3E]' : 'border-line'
      }`}
    >
      <div className="flex justify-between items-start gap-3 flex-wrap">
        <div>
          <div className="font-semibold">{isNew ? line.newItemName : line.name}</div>
          <div className="text-mut font-mono text-xs">
            {line.itemCode ? `${line.itemCode} · ${line.category} · ` : ''}
            Unit: {isNew ? line.newUnit : line.unit}
            {isNew && line.newCategory ? ` · ${line.newCategory}` : ''}
          </div>
        </div>
        <div className="flex items-center gap-[10px]">
          {isNew ? <Tag label="NEW" tone="amb" /> : <Tag label="MASTER" tone="ac" />}
          <Btn small variant="danger" onClick={onRemove}>
            Remove
          </Btn>
        </div>
      </div>

      {line.qsQuery ? (
        <div className="errb flex items-start justify-between gap-3 flex-wrap">
          <span>
            <b>QS query:</b> {line.qsQuery}
            <span className="block text-xs opacity-80">
              Change the item (or its quantity / description) and resubmit the MR.
            </span>
          </span>
          <Btn small onClick={onChangeItem}>
            Change item
          </Btn>
        </div>
      ) : null}

      {/* Compulsory, and first — it is what everyone downstream reads. */}
      <label className="field">
        <span className="flex items-center gap-2">
          Description *
          {line.description.trim() ? null : (
            <Tag label="REQUIRED TO SUBMIT" tone="amb" />
          )}
        </span>
        <textarea
          rows={2}
          placeholder="What exactly is needed — grade, finish, make, where it goes"
          className={line.description.trim() ? '' : 'border-[#C98A3E]'}
          value={line.description}
          onChange={(e) => onChange({ description: e.target.value })}
        />
      </label>

      <div className="flex flex-wrap gap-[10px]">
        <label className="field basis-[130px] grow-0">
          Qty *
          <input
            type="number"
            min={0}
            step="any"
            inputMode="decimal"
            className="w-24 font-semibold"
            value={line.qty}
            onChange={(e) => onChange({ qty: e.target.value })}
          />
        </label>
        <label className="field basis-[110px] grow-0">
          Unit *
          <select
            value={isNew ? line.newUnit : line.unit}
            onChange={(e) =>
              onChange(
                isNew
                  ? { newUnit: e.target.value as Unit, unit: e.target.value }
                  : { unit: e.target.value },
              )
            }
          >
            <UnitOptions current={isNew ? line.newUnit : line.unit} />
          </select>
        </label>
        <label className="field flex-1 min-w-[180px]">
          Measurement
          <input
            maxLength={120}
            placeholder="2400 × 1200 × 12.5 mm"
            value={line.measurement}
            onChange={(e) => onChange({ measurement: e.target.value })}
          />
        </label>
        <label className="field basis-[110px] grow-0">
          B.O.Q Ref *
          <input
            maxLength={30}
            value={line.boqRef}
            onChange={(e) => onChange({ boqRef: e.target.value })}
          />
        </label>
        <label className="field flex-1 min-w-[180px]">
          Remarks
          <input
            maxLength={250}
            placeholder="Area, drawing ref, spec"
            value={line.remarks}
            onChange={(e) => onChange({ remarks: e.target.value })}
          />
        </label>
      </div>

      {inStore && inStore.available > 0 ? (
        <div className="rounded-lg border border-[#9fd3b8] bg-[#eefaf3] px-3 py-2 text-sm">
          <b>In the main store: {fmtQty(inStore.available)} {inStore.unit}</b> available.{' '}
          {Number(line.qty) > inStore.available
            ? `QS can send ${fmtQty(inStore.available)} from the store; the rest is bought.`
            : 'QS can send all of it from the store.'}
        </div>
      ) : null}

      {isNew ? (
        <div className="warn">Not in item master — QS approves or maps it.</div>
      ) : null}
    </div>
  );
}

/**
 * Prototype: pickerHtml() — choose the item from the master.
 *
 * Site engineers pick from the list only. Typing in a "new item" used to be offered too,
 * and it filled the master with duplicates of items that were already there under a
 * slightly different name; a missing item is now added to the master by QS instead.
 */
function ItemPicker({
  inStore,
  usedItemIds,
  onClose,
  onPick,
}: {
  /** what the main store holds, by item; null when this request cannot draw on it */
  inStore: Map<string, StoreAvailableDto> | null;
  usedItemIds: string[];
  onClose: () => void;
  onPick: (line: FormLine) => void;
}) {
  const reference = useReference();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  // Show only what the main store has, to ask for it from there.
  const [storeOnly, setStoreOnly] = useState(false);
  const stocked = [...(inStore?.values() ?? [])].filter((r) => r.available > 0);

  const params = new URLSearchParams({ limit: '50' });
  if (search) params.set('q', search);
  if (category) params.set('category', category);

  const items = useQuery({
    queryKey: ['items', search, category],
    queryFn: () => get<ItemDto[]>(`/items?${params}`),
    enabled: !storeOnly,
  });

  // In-store list: every word typed must be in the code or name.
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const storeRows: ItemDto[] = stocked
    .filter((r) => !category || r.category === category)
    .filter((r) => words.every((w) => `${r.code} ${r.name}`.toLowerCase().includes(w)))
    .map((r) => ({
      id: r.itemId,
      code: r.code,
      name: r.name,
      unit: r.unit,
      category: r.category,
      subCategory: r.subCategory,
      brand: '',
      packing: '',
    }) as ItemDto);
  const shown = storeOnly ? storeRows : (items.data ?? []);
  const loading = !storeOnly && items.isLoading;

  return (
    <Modal title="Add item" onClose={onClose}>
      <div className="flex gap-[10px] flex-wrap">
        <select
          aria-label="Category"
          className="basis-[150px]"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          <option value="">All categories</option>
          {reference.categories.map((c) => (
            <option key={c.id}>{c.name}</option>
          ))}
        </select>
        <input
          className="flex-1"
          placeholder="Search code or name"
          autoComplete="off"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {inStore ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={storeOnly}
            onChange={(e) => setStoreOnly(e.target.checked)}
          />
          Show only what is in the main store ({stocked.length} item{stocked.length === 1 ? '' : 's'})
        </label>
      ) : null}

      <div className="flex flex-col border border-line rounded-xl overflow-hidden max-h-[340px] overflow-y-auto">
        {shown.map((item) => {
          // An item can be added again — the same glass in another size is another line.
          const used = usedItemIds.filter((id) => id === item.id).length;
          const store = inStore?.get(item.id);
          return (
            <button
              key={item.id}
              onClick={() =>
                onPick(
                  blankLine({
                    itemId: item.id,
                    itemCode: item.code,
                    name: item.name,
                    unit: item.unit,
                    category: item.category,
                  }),
                )
              }
              className="flex justify-between gap-2 min-h-[56px] px-[14px] py-2 border-b border-line2 bg-white text-left disabled:opacity-45"
            >
              <span>
                <span className="font-semibold">{item.name}</span>
                <br />
                <span className="text-mut font-mono text-xs">
                  {item.code} · {item.unit}
                  {item.brand ? ` · ${item.brand}` : ''}
                  {item.packing ? ` · ${item.packing}` : ''}
                  {used
                    ? ` · on this MR ${used === 1 ? 'once' : `${used} times`} — pick again for another measurement`
                    : ''}
                </span>
              </span>
              <span className="text-mut text-right">
                {store && store.available > 0 ? (
                  <span className="block mb-1">
                    <Tag label={`IN STORE: ${fmtQty(store.available)}`} tone="grn" />
                  </span>
                ) : null}
                {item.category}
                {item.subCategory ? ` / ${item.subCategory}` : ''}
              </span>
            </button>
          );
        })}
        {loading ? <div className="p-[14px] text-mut">Loading…</div> : null}
        {!loading && !shown.length ? (
          <div className="p-[14px] text-mut">
            {storeOnly ? 'Nothing in the main store matches' : 'No match'}
          </div>
        ) : null}
      </div>

      <div className="warn">
        Can&apos;t find it? Try another word or the item code. If it is really not in the list,
        ask QS to add it to the item master — then pick it here.
      </div>
    </Modal>
  );
}

/** One line of sub-contract work. The amount is quantity × rate, worked out as you type. */
function WorkCard({
  line,
  priced,
  onChange,
  onRemove,
}: {
  line: FormLine;
  priced: boolean;
  onChange: (patch: Partial<FormLine>) => void;
  onRemove: () => void;
}) {
  const amount = (Number(line.qty) || 0) * (Number(line.rate) || 0);
  return (
    <div className="bg-white border border-line rounded-card p-[14px] flex flex-col gap-[10px]">
      <div className="flex justify-between items-center gap-3">
        <Tag label={line.newCategory && line.newCategory !== 'Sub-Contract' ? `${line.newCategory.toUpperCase()} WORK` : 'SUB-CONTRACT WORK'} tone="ac" />
        <Btn small variant="danger" onClick={onRemove}>
          Remove
        </Btn>
      </div>

      {line.qsQuery ? (
        <div className="errb">
          <b>QS query:</b> {line.qsQuery}
          <span className="block text-xs opacity-80">Change this line and resubmit the MR.</span>
        </div>
      ) : null}

      <label className="field">
        Heading *
        <input
          maxLength={160}
          placeholder="e.g. False ceiling work"
          value={line.newItemName}
          onChange={(e) => onChange({ newItemName: e.target.value })}
        />
      </label>
      <label className="field">
        <span className="flex items-center gap-2">
          Description *
          {line.description.trim() ? null : <Tag label="REQUIRED TO SUBMIT" tone="amb" />}
        </span>
        <textarea
          rows={2}
          placeholder="Scope of the work - material, finish, where it goes"
          className={line.description.trim() ? '' : 'border-[#C98A3E]'}
          value={line.description}
          onChange={(e) => onChange({ description: e.target.value })}
        />
      </label>
      <div className="flex flex-wrap gap-[10px]">
        <label className="field basis-[120px] grow-0">
          Quantity *
          <input
            type="number"
            min={0}
            step="any"
            inputMode="decimal"
            className="w-24 font-semibold"
            value={line.qty}
            onChange={(e) => onChange({ qty: e.target.value })}
          />
        </label>
        {priced ? (
        <label className="field basis-[140px] grow-0">
          Rate
          <input
            type="number"
            min={0}
            step="any"
            inputMode="decimal"
            value={line.rate}
            onChange={(e) => onChange({ rate: e.target.value })}
          />
        </label>
        ) : null}
        <label className="field basis-[120px] grow-0">
          Per *
          <select
            value={line.newUnit}
            onChange={(e) => onChange({ newUnit: e.target.value as Unit, unit: e.target.value })}
          >
            <UnitOptions current={line.newUnit} />
          </select>
        </label>
        <label className="field basis-[110px] grow-0">
          B.O.Q Ref *
          <input
            maxLength={30}
            value={line.boqRef}
            onChange={(e) => onChange({ boqRef: e.target.value })}
          />
        </label>
        {priced ? (
        <label className="field basis-[160px] grow">
          Amount
          <input readOnly tabIndex={-1} className="font-semibold" value={amount ? money(amount) : '—'} />
        </label>
        ) : null}
      </div>
    </div>
  );
}
