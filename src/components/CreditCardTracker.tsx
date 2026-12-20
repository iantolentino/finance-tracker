import React, { useState, useMemo } from "react";
import { Landmark, Plus, Trash2, Edit2, X, Search, Receipt, ChevronLeft, ChevronRight, CheckCircle, Calendar } from "lucide-react";
import { monthKey, monthLabel, shiftMonth } from "../schedule";
import { CreditCardEntry, SystemSettings } from "../types";
import { confirmDialog, notify } from "../dialogs";

interface CreditCardTrackerProps {
  entries: CreditCardEntry[];
  settings: SystemSettings;
  onAddEntry: (e: Partial<CreditCardEntry>) => Promise<any>;
  onEditEntry: (id: string, e: Partial<CreditCardEntry>) => Promise<any>;
  onDeleteEntry: (id: string) => Promise<any>;
  onUpdateSettings: (s: Partial<SystemSettings>) => Promise<any>;
}

const CATEGORIES = ["Groceries", "Dining", "Shopping", "Bills & Utilities", "Transportation", "Health", "Other"];

const emptyForm = {
  personName: "",
  itemName: "",
  category: CATEGORIES[0],
  amount: "",
  date: new Date().toISOString().split("T")[0],
  notes: ""
};

export default function CreditCardTracker({ entries, settings, onAddEntry, onEditEntry, onDeleteEntry, onUpdateSettings }: CreditCardTrackerProps) {
  const [modal, setModal] = useState<{ open: boolean; editId?: string } & typeof emptyForm>({ open: false, ...emptyForm });
  const [isSaving, setIsSaving] = useState(false);
  const [viewMonth, setViewMonth] = useState(() => monthKey(new Date()));
  const [person, setPerson] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<"Unpaid" | "Paid" | "All">("Unpaid");
  const [dueEdit, setDueEdit] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [optimistic, setOptimistic] = useState<Record<string, boolean>>({});

  // Each month's card due date can differ; stored per month in settings. Fallback: billing day of next month.
  const dueFor = (key: string) => settings.creditCardDueDates?.[key] || `${shiftMonth(key, 1)}-${String(Math.min(28, Number(settings.defaultBillingDate) || 15)).padStart(2, "0")}`;
  const saveDue = async () => {
    if (!dueEdit) return;
    try {
      await onUpdateSettings({ creditCardDueDates: { ...(settings.creditCardDueDates || {}), [viewMonth]: dueEdit } });
      setDueEdit(null);
    } catch (err: any) {
      notify(err.message || "Could not save the due date.", "error");
    }
  };

  const monthEntries = useMemo(() => entries.filter(e => monthKey(e.date) === viewMonth), [entries, viewMonth]);
  const people = useMemo(() => {
    const map: Record<string, { name: string; paid: number; unpaid: number }> = {};
    monthEntries.forEach(e => {
      const p = (map[e.personName] ||= { name: e.personName, paid: 0, unpaid: 0 });
      if (e.paid) p.paid += e.amount; else p.unpaid += e.amount;
    });
    return Object.values(map)
      .filter(p => statusFilter === "All" || (statusFilter === "Paid" ? p.unpaid === 0 : p.unpaid > 0))
      .sort((a, b) => b.unpaid - a.unpaid || a.name.localeCompare(b.name));
  }, [monthEntries, statusFilter]);
  const monthPaid = monthEntries.filter(e => e.paid).reduce((s, e) => s + e.amount, 0);
  const monthUnpaid = monthEntries.filter(e => !e.paid).reduce((s, e) => s + e.amount, 0);

  const togglePaid = async (entry: CreditCardEntry) => {
    if (busyId) return;
    setBusyId(entry.id);
    setOptimistic(o => ({ ...o, [entry.id]: !entry.paid }));
    try { await onEditEntry(entry.id, { paid: !entry.paid }); }
    catch (err: any) { notify(err.message || "Could not update this charge.", "error"); }
    finally { setBusyId(null); setOptimistic(o => { const n = { ...o }; delete n[entry.id]; return n; }); }
  };

  const formatCurrency = (amount: number) =>
    new Intl.NumberFormat("en-PH", { style: "currency", currency: settings.currency || "PHP" }).format(amount);

  const openAddModal = () => setModal({ open: true, ...emptyForm });
  const openEditModal = (entry: CreditCardEntry) => setModal({
    open: true,
    editId: entry.id,
    personName: entry.personName,
    itemName: entry.itemName,
    category: entry.category,
    amount: entry.amount.toString(),
    date: entry.date,
    notes: entry.notes
  });

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modal.personName.trim() || !modal.itemName.trim() || !modal.amount) return;
    setIsSaving(true);
    try {
      const payload = {
        personName: modal.personName,
        itemName: modal.itemName,
        category: modal.category,
        amount: Number(modal.amount) || 0,
        date: modal.date,
        notes: modal.notes
      };
      if (modal.editId) {
        await onEditEntry(modal.editId, payload);
      } else {
        await onAddEntry(payload);
      }
      setModal({ open: false, ...emptyForm });
    } catch (err: any) {
      notify(err.message || "Failed to save credit card charge.", "error");
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!await confirmDialog("Delete this credit card charge entry?")) return;
    try {
      await onDeleteEntry(id);
    } catch (err: any) {
      notify(err.message || "Failed to delete entry.", "error");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-[22px] sm:text-[28px] font-bold tracking-tight text-slate-900 dark:text-white truncate">Credit Card Tracker</h1>
        <button onClick={openAddModal} aria-label="Log Charge" className="ios-btn-filled h-9 whitespace-nowrap shrink-0"><Plus className="w-4 h-4 sm:mr-1" /><span className="hidden sm:inline">Log Charge</span></button>
      </div>

      <div className="flex items-center justify-between">
        <button type="button" onClick={() => { setViewMonth(shiftMonth(viewMonth, -1)); setPerson(null); }} className="ios-icon-btn" aria-label="Previous month"><ChevronLeft className="w-5 h-5" /></button>
        <span className="text-[15px] font-semibold text-slate-900 dark:text-white">{monthLabel(viewMonth)}</span>
        <button type="button" onClick={() => { setViewMonth(shiftMonth(viewMonth, 1)); setPerson(null); }} className="ios-icon-btn" aria-label="Next month"><ChevronRight className="w-5 h-5" /></button>
      </div>

      {/* This month's card due date (editable, differs every month) */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 flex items-center gap-3">
        <span className="ios-icon" style={{ background: "var(--ios-orange)" }}><Calendar className="w-4 h-4 text-white" /></span>
        <div className="flex-1 min-w-0">
          <span className="block text-[13px] text-slate-500 dark:text-slate-400">Payment due</span>
          {dueEdit !== null ? (
            <input type="date" value={dueEdit} onChange={(e) => setDueEdit(e.target.value)} className="text-[15px] p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-transparent" />
          ) : (
            <span className="block text-[17px] font-semibold text-slate-900 dark:text-white">{new Date(dueFor(viewMonth) + "T00:00:00").toLocaleDateString("en-PH", { month: "long", day: "numeric", year: "numeric" })}</span>
          )}
        </div>
        {dueEdit !== null ? (
          <div className="flex gap-2">
            <button type="button" onClick={() => setDueEdit(null)} className="ios-btn-tinted h-9">Cancel</button>
            <button type="button" onClick={saveDue} className="ios-btn-filled h-9">Save</button>
          </div>
        ) : (
          <button type="button" onClick={() => setDueEdit(dueFor(viewMonth))} className="ios-btn-tinted h-9">Edit</button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-4"><span className="block text-[13px] text-slate-500 dark:text-slate-400">Paid</span><span className="block text-[20px] font-bold ios-green">{formatCurrency(monthPaid)}</span></div>
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-4"><span className="block text-[13px] text-slate-500 dark:text-slate-400">Not paid</span><span className="block text-[20px] font-bold ios-red">{formatCurrency(monthUnpaid)}</span></div>
      </div>

      {person === null ? (
        <>
          <div className="ios-segmented">
            {(["Unpaid", "Paid", "All"] as const).map(f => (
              <button key={f} type="button" onClick={() => setStatusFilter(f)} className={statusFilter === f ? "on" : ""}>{f}</button>
            ))}
          </div>
          {people.length === 0 ? (
            <div className="text-center py-10 text-sm text-slate-400">No record for this month</div>
          ) : (
            <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
              {people.map(p => (
                <button key={p.name} type="button" onClick={() => setPerson(p.name)} className="ios-cell p-3 text-left">
                  <span className="block text-[15px] font-semibold text-slate-900 dark:text-white truncate">{p.name}</span>
                  <span className="mt-1 flex items-center justify-between text-[13px] font-semibold tabular-nums">
                    <span className="ios-green">{formatCurrency(p.paid)}</span>
                    <span className="ios-red">{formatCurrency(p.unpaid)}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <div className="bg-white dark:bg-slate-900 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <button type="button" onClick={() => setPerson(null)} className="flex items-center text-[15px]" style={{ color: "var(--ios-tint)" }}><ChevronLeft className="w-5 h-5" />All people</button>
            <span className="text-[17px] font-semibold text-slate-900 dark:text-white truncate">{person}</span>
          </div>
          <ul className="divide-y divide-slate-100 dark:divide-white/10">
            {monthEntries.filter(e => e.personName === person).sort((a, b) => b.date.localeCompare(a.date)).map(e0 => { const entry = e0.id in optimistic ? { ...e0, paid: optimistic[e0.id] } : e0; return (
              <li key={entry.id} className="py-3 flex items-center gap-3">
                <button type="button" onClick={() => togglePaid(e0)} disabled={!!busyId} aria-label={entry.paid ? "Mark as unpaid" : "Mark as paid"} className={`ios-check ${entry.paid ? "on" : ""}`}>
                  {entry.paid && <CheckCircle className="w-[26px] h-[26px]" />}
                </button>
                <div className="flex-1 min-w-0">
                  <span className="block text-[15px] font-semibold text-slate-900 dark:text-white truncate">{entry.itemName}</span>
                  <span className="block text-[13px] text-slate-500 dark:text-slate-400">{entry.category} · {entry.date}</span>
                </div>
                <span className={`text-[15px] font-semibold tabular-nums ${entry.paid ? "ios-green" : "text-slate-900 dark:text-white"}`}>{formatCurrency(entry.amount)}</span>
                <button onClick={() => openEditModal(entry)} aria-label="Edit" className="ios-icon-btn plain"><Edit2 className="w-4 h-4" /></button>
                <button onClick={() => handleDelete(entry.id)} aria-label="Delete" className="ios-icon-btn danger"><Trash2 className="w-4 h-4" /></button>
              </li>
            ); })}
          </ul>
        </div>
      )}

      {/* Add/Edit Modal */}
      {modal.open && (
        <div className="fixed inset-0 bg-slate-950/40 backdrop-blur-xs z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full sm:max-w-md bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 rounded-t-2xl sm:rounded-2xl shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="p-4 border-b border-slate-50 dark:border-slate-800 flex items-center justify-between">
              <h4 className="font-bold text-slate-950 dark:text-white text-xs">
                {modal.editId ? "Edit Credit Card Charge" : "Log New Credit Card Charge"}
              </h4>
              <button onClick={() => setModal({ open: false, ...emptyForm })} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSave} className="p-4 space-y-4">
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">Person / Customer</label>
                <input
                  type="text"
                  required
                  value={modal.personName}
                  onChange={(e) => setModal(m => ({ ...m, personName: e.target.value }))}
                  placeholder="Who is this charge for?"
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 dark:text-white focus:outline-none focus:ring-1 focus:ring-brand-500"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">Item Purchased</label>
                <input
                  type="text"
                  required
                  value={modal.itemName}
                  onChange={(e) => setModal(m => ({ ...m, itemName: e.target.value }))}
                  placeholder="What was bought?"
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 dark:text-white focus:outline-none focus:ring-1 focus:ring-brand-500"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">Category</label>
                  <select
                    value={modal.category}
                    onChange={(e) => setModal(m => ({ ...m, category: e.target.value }))}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 dark:text-white focus:outline-none"
                  >
                    {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">Amount ({settings.currency})</label>
                  <input
                    type="number"
                    required
                    min="0"
                    step="0.01"
                    value={modal.amount}
                    onChange={(e) => setModal(m => ({ ...m, amount: e.target.value }))}
                    placeholder="0.00"
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 dark:text-white focus:outline-none focus:ring-1 focus:ring-brand-500"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">Date</label>
                <input
                  type="date"
                  required
                  value={modal.date}
                  onChange={(e) => setModal(m => ({ ...m, date: e.target.value }))}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 dark:text-white focus:outline-none focus:ring-1 focus:ring-brand-500"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">Notes (optional)</label>
                <textarea
                  value={modal.notes}
                  onChange={(e) => setModal(m => ({ ...m, notes: e.target.value }))}
                  rows={2}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 dark:text-white focus:outline-none focus:ring-1 focus:ring-brand-500"
                />
              </div>
              <div className="pt-2 flex justify-end gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setModal({ open: false, ...emptyForm })}
                  className="px-4 py-2 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="px-4 py-2 bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-white font-bold rounded-xl shadow-sm transition"
                >
                  {isSaving ? "Saving..." : modal.editId ? "Save Changes" : "Log Charge"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
