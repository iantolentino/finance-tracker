// Installment schedules shared by SPayLater and Lending (presentation + payment ticking).
import type { Purchase, Payment, Loan } from "./types";

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthKey = (d: string | Date) => typeof d === "string" ? d.slice(0, 7) : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
export const monthLabel = (key: string) => { const [y, m] = key.split("-").map(Number); return `${MONTHS[m - 1]} ${y}`; };
export const shiftMonth = (key: string, k: number) => { const [y, m] = key.split("-").map(Number); return monthKey(new Date(y, m - 1 + k, 1)); };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const todayStr = () => ymd(new Date());

// Same day next month(s); clamps to the month's last day.
export const addMonthsISO = (iso: string, n: number) => {
  const [y, m, d] = iso.split("-").map(Number);
  const last = new Date(y, m - 1 + n + 1, 0).getDate();
  return ymd(new Date(y, m - 1 + n, Math.min(d, last)));
};
const r2 = (n: number) => Math.round(n * 100) / 100;

export interface ScheduleRow { index: number; due: string; amount: number; paid: boolean; paymentId?: string }

// Which installment indexes are paid. Older records only stored a count (installmentsPaid).
export const paidMap = (paidMonths: Record<string, string> | undefined, legacyCount: number): Record<string, string> => {
  if (paidMonths) return { ...paidMonths };
  const map: Record<string, string> = {};
  for (let i = 0; i < legacyCount; i++) map[i] = "legacy";
  return map;
};

export const purchaseSchedule = (p: Purchase): ScheduleRow[] => {
  const n = Math.max(1, p.installmentMonths || 1);
  const map = paidMap(p.paidMonths, Math.min(n, p.installmentsPaid || 0));
  const base = r2(p.totalAmount / n);
  const start = p.dueDate || p.purchaseDate;
  return Array.from({ length: n }, (_, i) => ({
    index: i,
    due: addMonthsISO(start, i),
    amount: i === n - 1 ? r2(p.totalAmount - base * (n - 1)) : base,
    paid: i in map,
    paymentId: map[i],
  }));
};

// Marks a month the customer paid before it was tracked here. It lowers what is owed
// but is not a payment, so it never shows up in collections or payment logs.
export const OLD_PAID = "old";
// What the customer owes for a purchase before payments: the total minus months paid before.
export const owedAmount = (p: Purchase) =>
  r2(p.totalAmount - purchaseSchedule(p).filter(r => r.paymentId === OLD_PAID).reduce((s, r) => s + r.amount, 0));
export const unpaidRows = (p: Purchase) => purchaseSchedule(p).filter(r => !r.paid && r.due);

export interface StatementItem { title: string; detail: string; amount: number }
export interface Statement { items: StatementItem[]; monthDue: number }
// What one customer has to pay for one month, never more than the whole unpaid balance.
export const monthStatement = (purchases: Purchase[], payments: Payment[], carriedOver: number, remaining: number, month: string): Statement => {
  const items: Statement["items"] = purchases.flatMap(p => {
    const rows = purchaseSchedule(p);
    return rows.filter(r => !r.paid && monthKey(r.due) === month)
      .map(r => ({ title: p.itemName, detail: rows.length > 1 ? `Month ${r.index + 1} of ${rows.length}` : "", amount: r.amount }));
  });
  // Payments not tied to a ticked month go to the previous balance first.
  const linked = new Set(purchases.flatMap(p => Object.values(p.paidMonths || {})));
  const unlinked = payments.filter(py => !linked.has(py.id)).reduce((s, py) => s + py.amountPaid, 0);
  const previous = r2(Math.max(0, carriedOver - unlinked));
  if (previous > 0) items.push({ title: "Previous balance", detail: "", amount: previous });
  const sum = r2(items.reduce((s, i) => s + i.amount, 0));
  const monthDue = r2(Math.min(sum, remaining));
  if (monthDue < sum) items.push({ title: "Payments already received", detail: "", amount: r2(monthDue - sum) });
  return { items, monthDue };
};

// Lending-solver math: monthly rate (%), flat or reducing balance.
export const solveLoan = (principal: number, months: number, monthlyRatePct: number, method: "flat" | "reducing") => {
  const rate = monthlyRatePct / 100;
  const rows: { payment: number; interest: number; principal: number }[] = [];
  let rem = principal;
  if (method === "flat") {
    const totalInt = r2(principal * rate * months);
    const basePay = r2((principal + totalInt) / months);
    const baseInt = r2(totalInt / months);
    let intLeft = totalInt;
    for (let i = 1; i <= months; i++) {
      const interest = i === months ? r2(intLeft) : baseInt;
      const prin = i === months ? r2(rem) : r2(basePay - interest);
      intLeft = r2(intLeft - interest); rem = Math.max(0, r2(rem - prin));
      rows.push({ payment: r2(prin + interest), interest, principal: prin });
    }
  } else {
    const pay = rate === 0 ? r2(principal / months) : r2(principal * rate / (1 - Math.pow(1 + rate, -months)));
    for (let i = 1; i <= months; i++) {
      const interest = r2(rem * rate);
      const prin = i === months ? r2(rem) : r2(pay - interest);
      rem = Math.max(0, r2(rem - prin));
      rows.push({ payment: r2(prin + interest), interest, principal: prin });
    }
  }
  const totalInterest = r2(rows.reduce((s, r) => s + r.interest, 0));
  return { rows, totalInterest, totalDue: r2(principal + totalInterest) };
};

export const loanSchedule = (l: Loan, totalDue: number): ScheduleRow[] => {
  const map = paidMap(l.paidMonths, 0);
  if (l.termMonths && l.termMonths > 0) {
    const { rows } = solveLoan(l.principalAmount, l.termMonths, l.monthlyRate || 0, l.method || "flat");
    return rows.map((r, i) => ({ index: i, due: addMonthsISO(l.loanDate, i + 1), amount: r.payment, paid: i in map, paymentId: map[i] }));
  }
  // Older single-due loans: one row for the whole balance.
  return [{ index: 0, due: l.dueDate || l.loanDate, amount: totalDue, paid: 0 in map, paymentId: map[0] }];
};

export interface StatementMonth { title: string; amount: number; status: "Paid" | "Partly paid" | "Unpaid" }

// What a borrower has to pay now: every unpaid month up to `month`, or the next one if none is due yet.
export const loanStatement = (l: Loan, remaining: number, month: string) => {
  const all = loanSchedule(l, remaining);
  // Single-due loans have no months to list.
  const listMonths = (statusOf: (r: ScheduleRow) => StatementMonth["status"]): StatementMonth[] =>
    all.length > 1 ? all.map(r => ({ title: monthLabel(monthKey(r.due)), amount: r.amount, status: statusOf(r) })) : [];
  if (remaining <= 0) return { items: [] as StatementItem[], months: listMonths(() => "Paid"), due: 0, month, isNext: false };
  // Payments not tied to a ticked month pay the oldest unpaid months first.
  // Single-due loans use the remaining balance, which already has them deducted.
  const linked = new Set(Object.values(l.paidMonths || {}));
  let extra = l.termMonths ? l.payments.filter(p => !linked.has(p.id)).reduce((s, p) => s + p.amountPaid, 0) : 0;
  const open = all.filter(r => !r.paid || !l.termMonths).map(r => {
    const used = Math.min(extra, r.amount);
    extra = r2(extra - used);
    return { ...r, amount: r2(r.amount - used) };
  }).filter(r => r.amount > 0);
  const dueNow = open.filter(r => monthKey(r.due) <= month);
  const isNext = dueNow.length === 0;
  const rows = isNext ? open.slice(0, 1) : dueNow;
  const items = rows.map(r => ({
    title: monthLabel(monthKey(r.due)),
    detail: `${all.length > 1 ? `Month ${r.index + 1} of ${all.length} · ` : ""}Due ${r.due}`,
    amount: r.amount
  }));
  return {
    items,
    months: listMonths(r => {
      const left = open.find(o => o.index === r.index);
      return !left ? "Paid" : left.amount < r.amount ? "Partly paid" : "Unpaid";
    }),
    due: r2(Math.min(remaining, items.reduce((s, i) => s + i.amount, 0))),
    month: isNext && rows[0] ? monthKey(rows[0].due) : month,
    isNext
  };
};
