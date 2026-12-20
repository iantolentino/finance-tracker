// Installment schedules shared by SPayLater and Lending (presentation + payment ticking).
import type { Purchase, Loan } from "./types";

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
