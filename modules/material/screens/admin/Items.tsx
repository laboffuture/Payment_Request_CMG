'use client';

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import type { CategoryDto, ItemDto, UnitDto } from '@cm/shared';
import { del, get, newIdempotencyKey, post, put } from '@mm/lib/api';
import { Modal } from '@mm/components/Modal';
import { useAction } from '@mm/lib/hooks';
import { DataTable, type Column } from '@mm/components/DataTable';
import { Btn, PageHeader } from '@mm/components/ui';
import { subCategoriesOf, unitsOf, useReference, type Reference } from '@mm/lib/reference';
import { useToast } from '@mm/components/Toast';
import { money } from '@mm/lib/format';
import { useRemembered } from '@/lib/remembered';

/**
 * Prototype: VIEWS.items, A.addMaster.
 * New items approved by QS land here; bulk loading is the import page.
 */
interface ItemsResponse {
  items: ItemDto[];
  pendingNewItems: number;
}

const ITEM_KEYS = [['admin', 'items'], ['inventory'], ['items']];

/**
 * A dropdown that can grow: its last option opens a small box to add the value that is
 * missing. What is added joins the shared list (for everybody) and is chosen here.
 */
function AddableSelect({
  label,
  value,
  options,
  onChange,
  addText,
  placeholder,
  onAdd,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  /** the option that opens the add box; empty hides it */
  addText: string;
  placeholder: string;
  /** stores the new value and resolves to it as the list spells it */
  onAdd: (name: string) => Promise<string>;
}) {
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const add = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const stored = await onAdd(name.trim());
      onChange(stored);
      toast(`${label} "${stored}" added`);
      setAdding(false);
      setName('');
    } catch (err) {
      toast(err instanceof Error ? err.message : `Could not add the ${label.toLowerCase()}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="field">
      <span>{label}</span>
      <select
        aria-label={label}
        value={adding ? '__add__' : value}
        onChange={(e) => {
          if (e.target.value === '__add__') {
            setAdding(true);
          } else {
            setAdding(false);
            onChange(e.target.value);
          }
        }}
      >
        {options.map((o) => (
          <option key={o.value || '-'} value={o.value}>
            {o.label}
          </option>
        ))}
        {addText ? <option value="__add__">{addText}</option> : null}
      </select>
      {adding ? (
        <div className="flex gap-2 mt-2">
          <input
            autoFocus
            className="flex-1 min-w-0"
            maxLength={label === 'Unit' ? 20 : 80}
            placeholder={placeholder}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void add();
              }
              if (e.key === 'Escape') setAdding(false);
            }}
          />
          <Btn small variant="primary" disabled={busy || !name.trim()} onClick={() => void add()}>
            {busy ? 'Adding…' : 'Add'}
          </Btn>
          <Btn
            small
            onClick={() => {
              setAdding(false);
              setName('');
            }}
          >
            Cancel
          </Btn>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The one form for an item: adds a new one, or corrects an existing one. On an existing
 * item the code is shown but not changed: documents know the item by it.
 */
function ItemForm({
  item,
  startCategory,
  reference,
  onClose,
}: {
  item: ItemDto | null;
  /** a new item starts in the category the list is filtered to */
  startCategory: string;
  reference: Reference;
  onClose: () => void;
}) {
  const [form, setForm] = useState({
    name: item?.name ?? '',
    unit: item?.unit ?? 'Nos',
    category: item?.category ?? (startCategory || reference.categories[0]?.name || ''),
    subCategory: item?.subCategory ?? '',
    brand: item?.brand ?? '',
    packing: item?.packing ?? '',
    hsn: item?.hsn ?? '',
    gstRate: item?.gstRate == null ? '' : String(item.gstRate),
    lastRate: item?.lastRate ? String(item.lastRate) : '',
  });
  // One key for the life of the form, so a double click cannot add the item twice.
  const [idempotencyKey] = useState(newIdempotencyKey);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  // An item may carry a category or sub-category that is no longer in the list; keep it selectable.
  const categories = [
    ...new Set([...(item ? [item.category] : []), ...reference.categories.map((c) => c.name)]),
  ];
  const subCategories = [
    ...new Set([
      ...(item && form.category === item.category && item.subCategory ? [item.subCategory] : []),
      ...subCategoriesOf(reference, form.category),
    ]),
  ];

  // QS can add the unit, category or sub-category the item needs when the list lacks it.
  const queryClient = useQueryClient();
  const refreshReference = () => queryClient.invalidateQueries({ queryKey: ['reference'] });
  const units = unitsOf(reference);
  const unitOptions = [
    ...(units.some((u) => u.name === form.unit) ? [] : [{ value: form.unit, label: form.unit }]),
    ...units.map((u) => ({ value: u.name, label: u.label })),
  ];
  const addUnit = async (name: string) => {
    const list = await post<UnitDto[]>('/admin/item-units', { name });
    await refreshReference();
    return list.find((u) => u.name.toLowerCase() === name.toLowerCase())?.name ?? name;
  };
  const addCategory = async (name: string, parentName = '') => {
    const parentId = parentName
      ? (reference.categories.find((c) => c.name === parentName)?.id ?? '')
      : '';
    if (parentName && !parentId) throw new Error('Choose the main category first');
    const tree = await post<CategoryDto[]>('/admin/item-categories', { name, parentId });
    await refreshReference();
    const pool = parentName
      ? (tree.find((c) => c.id === parentId)?.children ?? [])
      : tree.filter((c) => !c.parentId);
    return pool.find((c) => c.name.toLowerCase() === name.toLowerCase())?.name ?? name;
  };

  const save = useAction(
    () => {
      const body = {
        name: form.name,
        unit: form.unit,
        category: form.category,
        subCategory: form.subCategory,
        spec: item?.spec ?? '',
        brand: form.brand,
        packing: form.packing,
        hsn: form.hsn,
        gstRate: form.gstRate === '' ? null : Number(form.gstRate),
        ...(form.lastRate === '' ? {} : { lastRate: Number(form.lastRate) }),
      };
      return item
        ? put<ItemDto>(`/admin/items/${item.id}`, body)
        : post<ItemDto>('/admin/items', body, idempotencyKey);
    },
    {
      success: (i) => `${i.code} ${item ? 'saved' : 'added'}`,
      invalidate: ITEM_KEYS,
      onDone: onClose,
    },
  );

  return (
    <Modal
      title={item ? `Edit ${item.code}` : 'Add item'}
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn
            variant="primary"
            disabled={save.isPending || !form.name.trim() || !form.category}
            onClick={() => save.mutate(undefined)}
          >
            {save.isPending ? 'Saving…' : item ? 'Save' : 'Add item'}
          </Btn>
        </>
      }
    >
      {/* Its own grid: the application's global .grid rule makes uneven 2fr/1fr columns. */}
      <div
        style={{
          display: 'grid',
          gap: 12,
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
        }}
      >
        <label className="field" style={{ gridColumn: '1 / -1' }}>
          Item name *
          <input value={form.name} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <AddableSelect
          label="Unit"
          value={form.unit}
          options={unitOptions}
          onChange={(unit) => set({ unit })}
          addText="+ Add new unit…"
          placeholder="e.g. Mtr, Drum, Tube"
          onAdd={addUnit}
        />
        <AddableSelect
          label="Category"
          value={form.category}
          options={categories.map((c) => ({ value: c, label: c }))}
          onChange={(category) => set({ category, subCategory: '' })}
          addText="+ Add new category…"
          placeholder="New category name"
          onAdd={(name) => addCategory(name)}
        />
        <AddableSelect
          label="Sub-category"
          value={form.subCategory}
          options={[
            { value: '', label: '—' },
            ...subCategories.map((sub) => ({ value: sub, label: sub })),
          ]}
          onChange={(subCategory) => set({ subCategory })}
          addText={form.category ? `+ Add sub-category under ${form.category}…` : ''}
          placeholder="New sub-category name"
          onAdd={(name) => addCategory(name, form.category)}
        />
        <label className="field">
          Brand
          <input value={form.brand} onChange={(e) => set({ brand: e.target.value })} />
        </label>
        <label className="field">
          Packing
          <input value={form.packing} onChange={(e) => set({ packing: e.target.value })} />
        </label>
        <label className="field">
          HSN
          <input value={form.hsn} onChange={(e) => set({ hsn: e.target.value })} />
        </label>
        <label className="field">
          GST %
          <input
            type="number"
            min={0}
            max={100}
            step="any"
            value={form.gstRate}
            onChange={(e) => set({ gstRate: e.target.value })}
          />
        </label>
        <label className="field">
          Last rate
          <input
            type="number"
            min={0}
            step="any"
            value={form.lastRate}
            onChange={(e) => set({ lastRate: e.target.value })}
          />
        </label>
      </div>
    </Modal>
  );
}

/** Asks before removing an item. The server refuses one that a document already uses. */
function DeleteItem({ item, onClose }: { item: ItemDto; onClose: () => void }) {
  const remove = useAction(() => del<{ code: string }>(`/admin/items/${item.id}`), {
    success: (r) => `${r.code} deleted`,
    invalidate: ITEM_KEYS,
    onDone: onClose,
  });

  return (
    <Modal
      title={`Delete ${item.code}?`}
      onClose={onClose}
      footer={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn variant="primary" disabled={remove.isPending} onClick={() => remove.mutate(undefined)}>
            {remove.isPending ? 'Deleting…' : 'Delete item'}
          </Btn>
        </>
      }
    >
      <p>
        <b>{item.name}</b> is removed from the item master and from the list site engineers
        pick from. This cannot be undone.
      </p>
      <p className="text-mut text-sm">
        An item already used on an MR, an enquiry, a PO or in stock cannot be deleted — edit
        it instead.
      </p>
    </Modal>
  );
}

/**
 * Saves the items as a CSV file that opens in Excel. It takes the rows as they are on
 * screen, so the search and category filter apply. The BOM keeps symbols such as ° and
 * ₹ readable in Excel; a cell starting with = + - @ gets a leading ' so Excel does not
 * run it as a formula.
 */
function downloadItems(items: ItemDto[], category: string) {
  const cell = (v: unknown) => {
    let t = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
    return `"${t.replace(/"/g, '""')}"`;
  };
  const head = ['Code', 'Item', 'Unit', 'Category', 'Sub-category', 'Specification', 'Brand',
    'Packing', 'HSN', 'GST %', 'Last rate', 'Last vendor', 'Active'];
  const lines = [head.map(cell).join(',')];
  for (const i of items) {
    lines.push(
      [i.code, i.name, i.unit, i.category, i.subCategory, i.spec, i.brand, i.packing, i.hsn,
        i.gstRate ?? '', i.lastRate ?? '', i.lastVendorName ?? '', i.active ? 'Yes' : 'No']
        .map(cell)
        .join(','),
    );
  }
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const slug = category ? `-${category.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}` : '';
  a.href = url;
  a.download = `item-master${slug}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function ItemsPage() {
  const reference = useReference();
  const [category, setCategory] = useRemembered('mm.items.category', '');
  const [search, setSearch] = useRemembered('mm.items.search', '');
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ItemDto | null>(null);
  const [deleting, setDeleting] = useState<ItemDto | null>(null);

  const data = useQuery({
    queryKey: ['admin', 'items', category],
    queryFn: () =>
      get<ItemsResponse>(`/admin/items${category ? `?category=${encodeURIComponent(category)}` : ''}`),
  });

  // Every word typed must appear somewhere in the item: "cement 53" finds "OPC 53 Grade Cement".
  const shown = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    const items = data.data?.items ?? [];
    if (!words.length) return items;
    return items.filter((i) => {
      const text = [i.code, i.name, i.brand, i.packing, i.category, i.subCategory, i.hsn]
        .join(' ')
        .toLowerCase();
      return words.every((w) => text.includes(w));
    });
  }, [data.data, search]);

  const columns: Column<ItemDto>[] = [
    { key: 'code', header: 'Code', render: (i) => <span className="font-mono">{i.code}</span> },
    {
      key: 'name',
      header: 'Item',
      render: (i) => (
        <>
          <b>{i.name}</b>
          {i.brand || i.packing ? (
            <div className="text-mut text-xs">{[i.brand, i.packing].filter(Boolean).join(' · ')}</div>
          ) : null}
        </>
      ),
    },
    { key: 'unit', header: 'Unit', render: (i) => i.unit },
    { key: 'category', header: 'Category', render: (i) => i.category },
    { key: 'sub', header: 'Sub-category', render: (i) => i.subCategory || '—' },
    { key: 'hsn', header: 'HSN', render: (i) => <span className="font-mono">{i.hsn || '—'}</span> },
    {
      key: 'gst',
      header: 'GST %',
      align: 'right',
      render: (i) => (i.gstRate == null ? '—' : `${i.gstRate}%`),
    },
    {
      key: 'lastRate',
      header: 'Last rate',
      align: 'right',
      render: (i) => (i.lastRate ? money(i.lastRate) : '—'),
    },
    { key: 'lastVendor', header: 'Last vendor', render: (i) => i.lastVendorName ?? '—' },
    {
      key: 'actions',
      header: 'Actions',
      render: (i) => (
        <span className="inline-flex gap-2 whitespace-nowrap">
          <Btn onClick={() => setEditing(i)}>Edit</Btn>
          <Btn onClick={() => setDeleting(i)}>
            <span className="text-[#b42318]">Delete</span>
          </Btn>
        </span>
      ),
    },
  ];

  return (
    <>
      {/* The title, search, category and Add item stay in view while the list scrolls. */}
      <div className="mm-sticky-head">
        <PageHeader
          title="Item master"
          subtitle="New items approved by QS land here. Bulk load with Import inventory."
          actions={
            <>
              <input
                type="search"
                aria-label="Search items"
                placeholder="Search item name or code"
                className="min-w-[220px]"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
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
              <Btn
                title="Download the items shown to open in Excel"
                disabled={!shown.length}
                onClick={() => downloadItems(shown, category)}
              >
                <Download size={14} aria-hidden /> Excel (CSV)
              </Btn>
              <Btn variant="primary" onClick={() => setAdding(true)}>
                Add item
              </Btn>
            </>
          }
        />
      </div>

      {data.data?.pendingNewItems ? (
        <div className="warn mb-3">
          {data.data.pendingNewItems} new item request(s) waiting for QS.
        </div>
      ) : null}

      {data.isLoading ? (
        <div className="text-mut">Loading…</div>
      ) : (
        <>
          {search.trim() ? (
            <div className="text-mut text-xs mb-2">
              {shown.length} of {data.data?.items.length ?? 0} items match
            </div>
          ) : null}
          <DataTable
            columns={columns}
            rows={shown}
            rowKey={(i) => i.id}
            emptyText={
              search.trim()
                ? 'No item matches that search.'
                : 'No items yet — use Add item or Import inventory.'
            }
          />
        </>
      )}

      {adding ? (
        <ItemForm
          item={null}
          startCategory={category}
          reference={reference}
          onClose={() => setAdding(false)}
        />
      ) : null}
      {editing ? (
        <ItemForm
          item={editing}
          startCategory=""
          reference={reference}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {deleting ? <DeleteItem item={deleting} onClose={() => setDeleting(null)} /> : null}
    </>
  );
}
