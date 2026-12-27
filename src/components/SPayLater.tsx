import React, { useState, useMemo, useEffect, useRef } from "react";
import {
  Users,
  Search,
  Plus,
  Edit,
  Trash2,
  Calendar,
  DollarSign,
  Phone,
  MessageSquare,
  FileText,
  CheckCircle,
  AlertTriangle,
  X,
  CreditCard,
  ArrowRight,
  Printer,
  ChevronRight,
  ChevronLeft,
  Share,
  TrendingUp,
  Download
} from "lucide-react";
import { Customer, Purchase, Payment, SystemSettings } from "../types";
import { confirmDialog, notify } from "../dialogs";
import MonthPicker from "./MonthPicker";
import { purchaseSchedule, paidMap, owedAmount, monthStatement, addMonthsISO, OLD_PAID, monthKey, monthLabel, shiftMonth, todayStr, ScheduleRow } from "../schedule";

// "<prefix>-<ms>" -> ms (0 if the id isn't in that shape).
const idTime = (id: string) => Number(id.split("-")[1]) || 0;

const toLocalDateStr = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// Half-month cycle: bought 1st-15th -> due end of that month;
// bought 16th-end -> due the 15th of next month.
export const defaultDueDate = (today = new Date(), dueDay = 15) => {
  const y = today.getFullYear(), m = today.getMonth();
  const day = Math.min(Math.max(1, dueDay || 15), 28);
  // On or before the due day -> this month's due day; after it -> next month's.
  return toLocalDateStr(today.getDate() <= day ? new Date(y, m, day) : new Date(y, m + 1, day));
};

// Shift a YYYY-MM-DD due date by k months; an end-of-month date stays end-of-month.
export const addDueMonths = (dateStr: string, k: number) => {
  const [y, m, d] = dateStr.split("-").map(Number); // m is 1-based
  const lastOfTarget = new Date(y, m + k, 0).getDate();
  const isEndOfMonth = d === new Date(y, m, 0).getDate();
  return toLocalDateStr(new Date(y, m - 1 + k, isEndOfMonth ? lastOfTarget : Math.min(d, lastOfTarget)));
};

const parseLocalDate = (dateStr: string) => {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d);
};

const shortDate = (dateStr: string) =>
  parseLocalDate(dateStr).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" });

// Urgency label for a purchase's due date; null when there's nothing left to collect.
const dueStatus = (dueDate: string, hasBalance: boolean): { text: string; cls: string } | null => {
  if (!dueDate) return null;
  if (!hasBalance) return { text: `Due ${shortDate(dueDate)}`, cls: "text-slate-500 dark:text-slate-400" };
  const today = new Date();
  const days = Math.round((parseLocalDate(dueDate).getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86400000);
  if (days < 0) return { text: `Overdue ${-days} day${days === -1 ? "" : "s"}`, cls: "text-red-600 dark:text-red-400 font-bold" };
  if (days === 0) return { text: "Due today", cls: "text-amber-600 dark:text-amber-400 font-bold" };
  if (days <= 7) return { text: `Due in ${days} day${days === 1 ? "" : "s"}`, cls: "text-amber-600 dark:text-amber-400 font-semibold" };
  return { text: `Due ${shortDate(dueDate)}`, cls: "text-slate-600 dark:text-slate-300" };
};

const CUSTOMER_PREVIEW_COUNT = 10;

const monthsPaid = (p: Purchase) => Math.min(p.installmentMonths, p.installmentsPaid || 0);
const isInstallment = (p: Purchase) => p.installmentMonths > 1;
// Installments: the next unpaid month's due date ("" once every month is marked paid).
const nextDueDate = (p: Purchase) => {
  if (!isInstallment(p) || !p.dueDate) return p.dueDate;
  const paid = monthsPaid(p);
  return paid >= p.installmentMonths ? "" : addDueMonths(p.dueDate, paid);
};

interface SPayLaterProps {
  customers: Customer[];
  purchases: Purchase[];
  payments: Payment[];
  settings: SystemSettings;
  displayName: string;
  activeCycle: string;
  onAddCustomer: (c: Partial<Customer>) => Promise<any>;
  onEditCustomer: (id: string, c: Partial<Customer>) => Promise<any>;
  onDeleteCustomer: (id: string) => Promise<any>;
  onAddPurchase: (p: Partial<Purchase> & { monthsPaidBefore?: number }) => Promise<any>;
  onEditPurchase: (id: string, p: Partial<Purchase>) => Promise<any>;
  onDeletePurchase: (id: string) => Promise<any>;
  onAddPayment: (py: Partial<Payment>) => Promise<any>;
  onEditPayment: (id: string, py: Partial<Payment>) => Promise<any>;
  onDeletePayment: (id: string) => Promise<any>;
  onCompleteBillingCycle: () => Promise<any>;
  // Set when arriving here via global search - pre-selects the customer once.
  initialSelectedCustomerId?: string;
  onConsumeInitialSelection?: () => void;
}

export default function SPayLater({
  customers,
  purchases,
  payments,
  settings,
  displayName,
  activeCycle,
  onAddCustomer,
  onEditCustomer,
  onDeleteCustomer,
  onAddPurchase,
  onEditPurchase,
  onDeletePurchase,
  onAddPayment,
  onEditPayment,
  onDeletePayment,
  onCompleteBillingCycle,
  initialSelectedCustomerId,
  onConsumeInitialSelection
}: SPayLaterProps) {

  // Search & filter state
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("Active");
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [viewMonth, setViewMonth] = useState(() => monthKey(new Date()));
  const [scheduleFor, setScheduleFor] = useState<string | null>(null);
  const [oldMode, setOldMode] = useState(false);
  const closeSchedule = () => { setScheduleFor(null); setOldMode(false); };
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  // Tick shows instantly; the server catches up behind it.
  const [optimistic, setOptimistic] = useState<Record<string, boolean>>({});
  const shownPaid = (p: Purchase, row: ScheduleRow) => { const k = `${p.id}:${row.index}`; return k in optimistic ? optimistic[k] : row.paid; };
  const monthAutoPicked = useRef(false);
  const [showAllCustomers, setShowAllCustomers] = useState(false);
  const [installmentEdit, setInstallmentEdit] = useState<{ purchase: Purchase; paid: number; recordPayment: boolean; method: string } | null>(null);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(initialSelectedCustomerId ?? null);
  const customerDetailRef = useRef<HTMLDivElement>(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(Boolean(initialSelectedCustomerId));
  const selectCustomer = (id: string) => {
    setSelectedCustomerId(id);
    setMobileDetailOpen(true);
    if (window.innerWidth < 1024) requestAnimationFrame(() => customerDetailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  useEffect(() => {
    if (initialSelectedCustomerId) onConsumeInitialSelection?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Modals state
  const [customerModal, setCustomerModal] = useState<{ open: boolean; editId?: string; fullName: string; contactNumber: string; messengerLink: string; notes: string; carriedOverBalance: number }>({
    open: false,
    fullName: "",
    contactNumber: "",
    messengerLink: "",
    notes: "",
    carriedOverBalance: 0
  });

  const [purchaseModal, setPurchaseModal] = useState<{ open: boolean; editId?: string; itemName: string; description: string; quantity: number; originalCost: number; totalAmount: number; dueDate: string; installmentMonths: number; monthsPaidBefore: number; priceNote: string; remarks: string }>({
    open: false,
    itemName: "",
    description: "",
    quantity: 1,
    originalCost: 0,
    totalAmount: 0,
    dueDate: defaultDueDate(new Date(), Number(settings.defaultBillingDate)),
    installmentMonths: 1,
    monthsPaidBefore: 0,
    priceNote: "",
    remarks: ""
  });

  const [paymentModal, setPaymentModal] = useState<{ open: boolean; editId?: string; paymentDate: string; amountPaid: number; paymentMethod: string; notes: string }>({
    open: false,
    paymentDate: toLocalDateStr(new Date()),
    amountPaid: 0,
    paymentMethod: "GCash",
    notes: ""
  });

  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false);
  const [completeCycleConfirmOpen, setCompleteCycleConfirmOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  // Format currency helper
  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat("en-PH", {
      style: "currency",
      currency: settings.currency || "PHP",
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    }).format(amount);
  };

  // Filter customers to only active billing cycle
  const cycleCustomers = useMemo(() => {
    return customers.filter(c => c.billingCycle === activeCycle);
  }, [customers, activeCycle]);

  // Compute calculated balances per customer for the active cycle
  const computedCustomers = useMemo(() => {
    return cycleCustomers.map(customer => {
      const custPurchases = purchases.filter(p => p.customerId === customer.id && p.billingCycle === activeCycle);
      const custPayments = payments.filter(p => p.customerId === customer.id && p.billingCycle === activeCycle);

      const totalPurchases = custPurchases.reduce((sum, p) => sum + owedAmount(p), 0) + (customer.carriedOverBalance || 0);
      const totalPaid = custPayments.reduce((sum, p) => sum + p.amountPaid, 0);
      const remainingBalance = Math.max(0, totalPurchases - totalPaid);

      // Server ids are "<prefix>-<Date.now()>", so the newest purchase/payment id
      // tells us when this customer was last touched - no extra stored field needed.
      const lastActivity = Math.max(
        idTime(customer.id),
        ...custPurchases.map(p => idTime(p.id)),
        ...custPayments.map(p => idTime(p.id))
      );

      return {
        ...customer,
        totalPurchases,
        totalPaid,
        remainingBalance,
        lastActivity
      };
    }).sort((a, b) => b.lastActivity - a.lastActivity);
  }, [cycleCustomers, purchases, payments, activeCycle]);

  // Installment rows (one per month) for every purchase in the active cycle.
  const scheduleByPurchase = useMemo(() => {
    const map: Record<string, ScheduleRow[]> = {};
    purchases.forEach(p => { if (p.billingCycle === activeCycle) map[p.id] = purchaseSchedule(p); });
    return map;
  }, [purchases, activeCycle]);

  // Per customer: what falls due in the month being viewed.
  const monthCustomers = useMemo(() => {
    const today = todayStr();
    return computedCustomers.map(c => {
      const own = purchases.filter(p => p.customerId === c.id && p.billingCycle === activeCycle);
      const rows = own.flatMap(p => (scheduleByPurchase[p.id] || []).filter(r => monthKey(r.due) === viewMonth).map(r => ({ purchase: p, row: r })));
      // Same figure as the SOA. A previous balance stays due from the current month on, until paid.
      const carried = viewMonth >= monthKey(today) ? c.carriedOverBalance || 0 : 0;
      const monthUnpaid = monthStatement(own, payments.filter(py => py.customerId === c.id && py.billingCycle === activeCycle), carried, c.remainingBalance, viewMonth).monthDue;
      const monthTotal = rows.reduce((s, x) => s + x.row.amount, 0);
      const monthPaid = Math.max(rows.filter(x => x.row.paid).reduce((s, x) => s + x.row.amount, 0), Math.round((monthTotal - monthUnpaid) * 100) / 100);
      const overdue = monthUnpaid > 0 && rows.some(x => !x.row.paid && x.row.due < today);
      const monthStatus = monthUnpaid > 0 ? (overdue ? "Overdue" : "Active") : rows.length > 0 ? "Fully Paid" : "Nothing due";
      return { ...c, monthRows: rows, monthPaid, monthUnpaid, monthStatus, hasPurchases: own.length > 0 };
    }).filter(c => c.monthRows.length > 0 || c.monthUnpaid > 0 || !c.hasPurchases);
  }, [computedCustomers, purchases, payments, activeCycle, scheduleByPurchase, viewMonth]);

  // Open on this month; if everything this month is paid, jump to the next month that still has dues.
  useEffect(() => {
    if (monthAutoPicked.current || purchases.length === 0) return;
    monthAutoPicked.current = true;
    const current = monthKey(new Date());
    const unpaid = (Object.values(scheduleByPurchase) as ScheduleRow[][]).flat().filter(r => !r.paid);
    if (unpaid.some(r => monthKey(r.due) === current) || unpaid.some(r => monthKey(r.due) < current)) return;
    const later = unpaid.map(r => monthKey(r.due)).filter(k => k > current).sort()[0];
    if (later) setViewMonth(later);
  }, [scheduleByPurchase, purchases.length]);

  // Tick / untick one installment month. Ticking logs a payment; unticking removes the one it logged.
  const toggleInstallment = async (p: Purchase, row: ScheduleRow) => {
    const key = `${p.id}:${row.index}`;
    if (togglingKey) return;
    setTogglingKey(key);
    setOptimistic(o => ({ ...o, [key]: !row.paid }));
    try {
      const n = Math.max(1, p.installmentMonths || 1);
      const map = paidMap(p.paidMonths, Math.min(n, p.installmentsPaid || 0));
      if (row.paid) {
        const pid = map[row.index];
        if (pid && pid !== "legacy" && payments.some(py => py.id === pid)) await onDeletePayment(pid);
        delete map[row.index];
      } else {
        const pay = await onAddPayment({
          customerId: p.customerId,
          paymentDate: todayStr(),
          amountPaid: row.amount,
          paymentMethod: p.remarks || "Bank Transfer",
          notes: n > 1 ? `${p.itemName} · month ${row.index + 1} of ${n}` : p.itemName
        });
        map[row.index] = pay?.id || "legacy";
      }
      await onEditPurchase(p.id, { paidMonths: map, installmentsPaid: Object.keys(map).length });
    } catch {
      notify("Could not update this month. Check your connection and try again.", "error");
    } finally {
      setTogglingKey(null);
      setOptimistic(o => { const n = { ...o }; delete n[key]; return n; });
    }
  };

  // Mark a month as paid before it was tracked here: the balance goes down, no payment is logged.
  const markPaidBefore = async (p: Purchase, row: ScheduleRow) => {
    if (togglingKey) return;
    if (row.paymentId === OLD_PAID) return toggleInstallment(p, row);
    const logged = payments.find(py => py.id === row.paymentId);
    if (row.paid && !(await confirmDialog(
      logged
        ? `Change this month to "paid before"? The ${formatCurrency(logged.amountPaid)} payment logged for it will be removed.`
        : "Change this month to \"paid before\"? If its payment is already in Payment Logs, the balance will be reduced twice.",
      "Change", "Cancel"
    ))) return;
    const key = `${p.id}:${row.index}`;
    setTogglingKey(key);
    setOptimistic(o => ({ ...o, [key]: true }));
    try {
      const map = paidMap(p.paidMonths, Math.min(Math.max(1, p.installmentMonths || 1), p.installmentsPaid || 0));
      if (logged) await onDeletePayment(logged.id);
      map[row.index] = OLD_PAID;
      await onEditPurchase(p.id, { paidMonths: map, installmentsPaid: Object.keys(map).length });
    } catch {
      notify("Could not update this month. Check your connection and try again.", "error");
    } finally {
      setTogglingKey(null);
      setOptimistic(o => { const n = { ...o }; delete n[key]; return n; });
    }
  };

  // Apply search query and status filtering
  const filteredCustomers = useMemo(() => {
    return monthCustomers.filter(c => {
      const matchesSearch = c.fullName.toLowerCase().includes(searchQuery.toLowerCase()) || 
        c.contactNumber.includes(searchQuery) || 
        c.notes.toLowerCase().includes(searchQuery.toLowerCase());
      
      const matchesStatus = statusFilter === "All" || c.monthStatus === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [monthCustomers, searchQuery, statusFilter]);

  // Selected customer profile data
  const selectedCustomerInfo = useMemo(() => {
    if (!selectedCustomerId) return null;
    const baseInfo = computedCustomers.find(c => c.id === selectedCustomerId);
    if (!baseInfo) return null;

    const custPurchases = purchases.filter(p => p.customerId === selectedCustomerId && p.billingCycle === activeCycle);
    const custPayments = payments.filter(p => p.customerId === selectedCustomerId && p.billingCycle === activeCycle);

    return {
      ...baseInfo,
      purchases: custPurchases,
      payments: custPayments
    };
  }, [selectedCustomerId, computedCustomers, purchases, payments, activeCycle]);

  // SOA: only what falls due in the month being viewed.
  const statement = useMemo(() => selectedCustomerInfo && monthStatement(
    selectedCustomerInfo.purchases, selectedCustomerInfo.payments,
    selectedCustomerInfo.carriedOverBalance || 0, selectedCustomerInfo.remainingBalance, viewMonth
  ), [selectedCustomerInfo, viewMonth]);

  // Everyone's dues for the month being viewed (not affected by search or filter).
  const monthTotals = useMemo(() => {
    const paid = monthCustomers.reduce((s, c) => s + c.monthPaid, 0);
    const unpaid = monthCustomers.reduce((s, c) => s + c.monthUnpaid, 0);
    // Installments count only this month's share of the original price.
    const original = monthCustomers.flatMap(c => c.monthRows)
      .reduce((s, { purchase: p }) => s + (p.originalCost || p.totalAmount) / Math.max(1, p.installmentMonths || 1), 0);
    return { due: paid + unpaid, paid, unpaid, original };
  }, [monthCustomers]);

  // Total receivables summary for the list
  const activeTotals = useMemo(() => {
    const totalPurchases = computedCustomers.reduce((sum, c) => sum + c.totalPurchases, 0);
    const totalPaid = computedCustomers.reduce((sum, c) => sum + c.totalPaid, 0);
    const totalOutstanding = computedCustomers.reduce((sum, c) => sum + c.remainingBalance, 0);

    return { totalPurchases, totalPaid, totalOutstanding };
  }, [computedCustomers]);

  // Save actions for Customer
  const handleSaveCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerModal.fullName.trim()) return;
    setIsLoading(true);
    try {
      const payload = {
        fullName: customerModal.fullName,
        contactNumber: customerModal.contactNumber,
        messengerLink: customerModal.messengerLink,
        notes: customerModal.notes,
        carriedOverBalance: Number(customerModal.carriedOverBalance) || 0
      };

      if (customerModal.editId) {
        await onEditCustomer(customerModal.editId, payload);
      } else {
        await onAddCustomer(payload);
        setStatusFilter("All"); // a new customer has nothing due yet, so only "All" lists them
      }
      setCustomerModal({ open: false, fullName: "", contactNumber: "", messengerLink: "", notes: "", carriedOverBalance: 0 });
    } catch (err) {
      notify("Error saving customer", "error");
    } finally {
      setIsLoading(false);
    }
  };

  // Delete Customer
  const handleDeleteCustomerClick = async (id: string, name: string) => {
    if (await confirmDialog(`Are you sure you want to delete ${name}? This will clear all active purchases and payments for this customer.`)) {
      setIsLoading(true);
      try {
        await onDeleteCustomer(id);
        if (selectedCustomerId === id) setSelectedCustomerId(null);
      } catch (err) {
        notify("Error deleting customer", "error");
      } finally {
        setIsLoading(false);
      }
    }
  };

  const openEditPurchase = (p: Purchase) => setPurchaseModal({
    open: true, editId: p.id, itemName: p.itemName, description: p.description, quantity: p.quantity,
    originalCost: p.originalCost, totalAmount: p.totalAmount, dueDate: p.dueDate,
    installmentMonths: p.installmentMonths, monthsPaidBefore: 0, priceNote: p.priceNote || "", remarks: p.remarks
  });

  const openEditPayment = (py: Payment) => setPaymentModal({
    open: true, editId: py.id, paymentDate: py.paymentDate, amountPaid: py.amountPaid,
    paymentMethod: py.paymentMethod, notes: py.notes
  });

  // Mark how many installment months are paid; optionally log the catch-up payment
  // so the customer's balance matches (balances are always computed from payments).
  const handleSaveInstallments = async () => {
    if (!installmentEdit) return;
    const { purchase, paid, recordPayment, method } = installmentEdit;
    const before = monthsPaid(purchase);
    const newlyPaid = paid - before;
    const amount = Math.round((purchase.totalAmount / purchase.installmentMonths) * newlyPaid * 100) / 100;
    setIsLoading(true);
    try {
      await onEditPurchase(purchase.id, { installmentsPaid: paid });
      if (recordPayment && newlyPaid > 0) {
        try {
          await onAddPayment({
            customerId: purchase.customerId,
            paymentDate: toLocalDateStr(new Date()),
            amountPaid: amount,
            paymentMethod: method,
            notes: `${purchase.itemName}: month${newlyPaid > 1 ? "s" : ""} ${before + 1}${newlyPaid > 1 ? `-${paid}` : ""} of ${purchase.installmentMonths}`
          });
        } catch {
          notify(`Months updated, but the ${formatCurrency(amount)} payment was not recorded. Add it from Record Payment.`, "error");
          setInstallmentEdit(null);
          return;
        }
      }
      notify(`${purchase.itemName}: ${paid} of ${purchase.installmentMonths} months paid`, "success");
      setInstallmentEdit(null);
    } catch {
      notify("Could not update installment progress", "error");
    } finally {
      setIsLoading(false);
    }
  };

  // Save actions for Purchase
  const handleSavePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCustomerId || !purchaseModal.itemName.trim()) return;
    setIsLoading(true);
    try {
      const payload = {
        customerId: selectedCustomerId,
        itemName: purchaseModal.itemName,
        description: purchaseModal.description,
        quantity: purchaseModal.quantity,
        originalCost: purchaseModal.originalCost || purchaseModal.totalAmount,
        totalAmount: purchaseModal.totalAmount,
        // The form asks for the next due date; the stored one is month 1 of the schedule.
        dueDate: purchaseModal.monthsPaidBefore > 0 ? addMonthsISO(purchaseModal.dueDate, -purchaseModal.monthsPaidBefore) : purchaseModal.dueDate,
        installmentMonths: purchaseModal.installmentMonths,
        priceNote: purchaseModal.priceNote.trim(),
        remarks: purchaseModal.remarks
      };

      if (purchaseModal.editId) {
        await onEditPurchase(purchaseModal.editId, payload);
      } else {
        await onAddPurchase({ ...payload, monthsPaidBefore: purchaseModal.monthsPaidBefore });
        // Show the month that has to be paid next, so the new item is visible and unticked.
        if (purchaseModal.dueDate) setViewMonth(monthKey(purchaseModal.dueDate));
      }
      setPurchaseModal({ open: false, itemName: "", description: "", quantity: 1, originalCost: 0, totalAmount: 0, dueDate: defaultDueDate(new Date(), Number(settings.defaultBillingDate)), installmentMonths: 1, monthsPaidBefore: 0, priceNote: "", remarks: "Bank Transfer" });
    } catch (err) {
      notify("Error saving purchase", "error");
    } finally {
      setIsLoading(false);
    }
  };

  // Delete Purchase
  const handleDeletePurchaseClick = async (id: string) => {
    if (await confirmDialog("Are you sure you want to delete this purchase item?")) {
      setIsLoading(true);
      try {
        await onDeletePurchase(id);
      } catch (err) {
        notify("Error deleting purchase", "error");
      } finally {
        setIsLoading(false);
      }
    }
  };

  // Save actions for Payment
  const handleSavePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCustomerId || paymentModal.amountPaid <= 0) return;
    setIsLoading(true);
    try {
      const payload = {
        customerId: selectedCustomerId,
        paymentDate: paymentModal.paymentDate,
        amountPaid: paymentModal.amountPaid,
        paymentMethod: paymentModal.paymentMethod,
        notes: paymentModal.notes
      };

      if (paymentModal.editId) {
        await onEditPayment(paymentModal.editId, payload);
      } else {
        await onAddPayment(payload);
      }
      setPaymentModal({ open: false, paymentDate: toLocalDateStr(new Date()), amountPaid: 0, paymentMethod: "GCash", notes: "" });
    } catch (err) {
      notify("Error saving payment", "error");
    } finally {
      setIsLoading(false);
    }
  };

  // Delete Payment
  const handleDeletePaymentClick = async (id: string) => {
    if (await confirmDialog("Are you sure you want to remove this payment record?")) {
      setIsLoading(true);
      try {
        await onDeletePayment(id);
      } catch (err) {
        notify("Error removing payment", "error");
      } finally {
        setIsLoading(false);
      }
    }
  };

  // Complete billing cycle trigger
  const handleCompleteBillingCycleClick = async () => {
    setIsLoading(true);
    try {
      await onCompleteBillingCycle();
      setCompleteCycleConfirmOpen(false);
      setSelectedCustomerId(null);
    } catch (err) {
      notify("Error completing billing cycle", "error");
    } finally {
      setIsLoading(false);
    }
  };

  // Trigger Print of Invoice
  const handlePrint = () => {
    window.print();
  };

  // Render directly from invoice data rather than screenshotting a scrollable
  // modal. DOM capture can silently produce an all-white canvas in Safari,
  // Android browsers and when the user has enabled dark mode.
  const invoiceRef = useRef<HTMLDivElement>(null);
  const [isSavingImage, setIsSavingImage] = useState(false);
  const handleSaveAsImage = async (mode: "save" | "share" = "save") => {
    const invoice = selectedCustomerInfo;
    if (!invoice || !statement || isSavingImage) return;
    setIsSavingImage(true);
    try {
      const width = 960;
      const pad = 64;
      const usable = width - pad * 2;
      const measure = document.createElement("canvas").getContext("2d");
      if (!measure) throw new Error("Canvas is not supported by this browser.");

      // Build a display list first to ensure the PNG is exactly as tall as
      // the statement, regardless of how many purchased items it contains.
      type Draw = (ctx: CanvasRenderingContext2D) => void;
      const draws: Draw[] = [];
      let y = pad;
      const ink = "#111028";
      const muted = "#5d5775";
      const purple = "#5029ae";
      const line = "#dcd9e8";
      const currency = (amount: number) => formatCurrency(amount);
      const textLine = (value: string, x: number, baseline: number, font: string, color: string, align: CanvasTextAlign = "left") => {
        draws.push(ctx => {
          ctx.font = font;
          ctx.fillStyle = color;
          ctx.textAlign = align;
          ctx.fillText(value, x, baseline);
        });
      };
      const rule = (baseline: number) => draws.push(ctx => {
        ctx.strokeStyle = line;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(pad, baseline);
        ctx.lineTo(width - pad, baseline);
        ctx.stroke();
      });
      const wrap = (value: string, font: string, maxWidth: number): string[] => {
        measure.font = font;
        const output: string[] = [];
        for (const paragraph of String(value || "").split("\n")) {
          let row = "";
          for (const word of paragraph.split(/\s+/).filter(Boolean)) {
            const test = row ? row + " " + word : word;
            if (row && measure.measureText(test).width > maxWidth) {
              output.push(row);
              row = word;
            } else {
              row = test;
            }
          }
          output.push(row);
        }
        return output;
      };
      const section = (heading: string) => {
        y += 22;
        textLine(heading, pad, y, '700 22px "Spectral", serif', purple);
        y += 26;
        rule(y);
        y += 20;
      };

      textLine(invoice.fullName, pad, y + 38, '700 42px "Lora", serif', ink);
      y += 77;
      textLine("Generated " + new Date().toLocaleDateString("en-PH"), pad, y, '22px "Spectral", serif', muted);
      y += 30;
      rule(y);
      y += 48;

      const summaryTop = y;
      draws.push(ctx => {
        ctx.fillStyle = "#f5f4fb";
        ctx.fillRect(pad, summaryTop, usable, 116);
        ctx.strokeStyle = line;
        ctx.strokeRect(pad, summaryTop, usable, 116);
        ctx.beginPath();
        for (const x of [pad + usable / 3, pad + (usable * 2) / 3]) {
          ctx.moveTo(x, summaryTop + 14);
          ctx.lineTo(x, summaryTop + 102);
        }
        ctx.stroke();
      });
      ([["PAID", invoice.totalPaid, ink], ["BALANCE THIS MONTH", statement.monthDue, purple], ["UNPAID BALANCE", invoice.remainingBalance, ink]] as [string, number, string][])
        .forEach(([label, amount, color], i) => {
          const x = pad + (usable / 3) * i + 20;
          textLine(label, x, y + 34, '700 18px "Spectral", serif', muted);
          textLine(currency(amount), x, y + 82, '700 32px "Lora", serif', color);
        });
      y += 140;

      section("To pay for " + monthLabel(viewMonth));
      const items = statement.items;
      if (items.length === 0) {
        textLine("Nothing to pay this month.", pad, y + 26, '23px "Spectral", serif', muted);
        y += 56;
      }
      for (const item of items) {
        const rows = wrap(item.title, '700 24px "Spectral", serif', usable - 255);
        for (const [index, row] of rows.entries()) {
          textLine(row, pad, y + 28 + index * 33, '700 24px "Spectral", serif', ink);
        }
        textLine(currency(item.amount), width - pad, y + 29, '700 24px "Spectral", serif', ink, "right");
        y += rows.length * 33 + 4;
        if (item.detail) {
          textLine(item.detail, pad, y + 15, '20px "Spectral", serif', muted);
          y += 29;
        }
        rule(y + 10);
        y += 30;
      }
      y += 20;

      const canvas = document.createElement("canvas");
      const scale = Math.min(2, Math.max(1, 3200 / Math.max(y + pad, width)));
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round((y + pad) * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Unable to draw the statement.");
      ctx.scale(scale, scale);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, y + pad);
      draws.forEach(draw => draw(ctx));
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
      if (!blob || blob.size === 0) throw new Error("The statement PNG could not be generated.");

      const filename = "SOA-" + invoice.fullName.replace(/[^a-z0-9_-]+/gi, "-") + "-" + new Date().toISOString().slice(0, 10) + ".png";
      if (mode === "share") {
        const file = new File([blob], filename, { type: "image/png" });
        if (navigator.canShare?.({ files: [file] })) {
          try { await navigator.share({ files: [file], title: "SOA - " + invoice.fullName }); }
          catch (e: any) { if (e?.name !== "AbortError") throw e; }
          return;
        }
        notify("Sharing isn't supported on this device, so the image was saved instead.", "info");
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (error) {
      console.error("Statement image export failed:", error);
      notify("Could not create the SOA image. Please try again.", "error");
    } finally {
      setIsSavingImage(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Main Split Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        {/* Left Side: Customers list & tools */}
        <div className={`${mobileDetailOpen ? "hidden lg:block" : ""} lg:col-span-1 space-y-4`}>
          <div className="bg-white p-4 rounded-2xl border border-slate-100 shadow-sm space-y-3">
            {/* Action Bar */}
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-slate-800 text-sm">Customers ({filteredCustomers.length})</h3>
              <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSummaryOpen(true)}
                className="ios-btn-tinted px-3 h-9 text-[13px] font-semibold whitespace-nowrap"
              >
                Summary
              </button>
              <button
                onClick={() => setCustomerModal({ open: true, fullName: "", contactNumber: "", messengerLink: "", notes: "", carriedOverBalance: 0 })}
                className="ios-btn-filled w-9 h-9 inline-flex items-center justify-center"
                title="Add New Customer"
              >
                <Plus className="w-4 h-4" />
              </button>
              </div>
            </div>

            {/* Search Input */}
            <div className="relative">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="text"
                placeholder="Search name, contact, notes..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-4 py-1.5 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50"
              />
            </div>

            {/* Status Tabs Filters */}
            <div className="flex items-center justify-between">
              <button type="button" onClick={() => setViewMonth(shiftMonth(viewMonth, -1))} className="ios-icon-btn" aria-label="Previous month"><ChevronLeft className="w-5 h-5" /></button>
              <span className="text-[15px] font-semibold text-slate-900 dark:text-white">{monthLabel(viewMonth)}</span>
              <button type="button" onClick={() => setViewMonth(shiftMonth(viewMonth, 1))} className="ios-icon-btn" aria-label="Next month"><ChevronRight className="w-5 h-5" /></button>
            </div>

            <div className="ios-segmented">
              {["Active", "Overdue", "Fully Paid", "All"].map((status) => (
                <button
                  key={status}
                  onClick={() => setStatusFilter(status)}
                  className={statusFilter === status ? "on" : ""}
                >
                  {status}
                </button>
              ))}
            </div>

            {/* Customers list container */}
            <div className="grid grid-cols-2 lg:grid-cols-1 gap-2">
              {filteredCustomers.length === 0 ? (
                <div className="col-span-2 lg:col-span-1 text-center py-12 text-sm text-slate-400">
                  No record for this month
                </div>
              ) : (
                (showAllCustomers || searchQuery ? filteredCustomers : filteredCustomers.slice(0, CUSTOMER_PREVIEW_COUNT)).map((c) => (
                  <button
                    type="button"
                    key={c.id}
                    onClick={() => selectCustomer(c.id)}
                    className={`ios-cell text-left p-3 min-h-[68px] flex flex-col justify-between gap-1.5 ${selectedCustomerId === c.id ? "selected" : ""}`}
                  >
                    <span className="block text-[14px] font-semibold text-slate-900 dark:text-white truncate w-full">{c.fullName}</span>
                    <span className="flex items-baseline justify-between gap-2 w-full text-[13px] font-semibold tabular-nums">
                      <span className="ios-green">{formatCurrency(c.monthPaid)}</span>
                      <span className="ios-red">{formatCurrency(c.monthUnpaid)}</span>
                    </span>
                  </button>
                ))
              )}
            </div>
            {!searchQuery && filteredCustomers.length > CUSTOMER_PREVIEW_COUNT && (
              <button
                onClick={() => setShowAllCustomers(v => !v)}
                className="w-full py-2.5 text-sm font-semibold text-brand-600 dark:text-brand-300 border border-slate-200 dark:border-slate-700"
              >
                {showAllCustomers ? "Show recent only" : `Show all ${filteredCustomers.length} customers`}
              </button>
            )}
          </div>

        </div>

        {/* Right Side: Detailed Profile & Purchases / Payments lists */}
        <div className={`${mobileDetailOpen ? "" : "hidden lg:block"} lg:col-span-2 scroll-mt-20`} ref={customerDetailRef}>
          {mobileDetailOpen && <button type="button" onClick={() => setMobileDetailOpen(false)} className="lg:hidden mb-3 min-h-11 px-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-700 dark:text-white">← All customers</button>}
          {!selectedCustomerInfo ? (
            <div className="bg-white p-12 rounded-2xl border border-slate-100 shadow-sm text-center flex flex-col items-center justify-center min-h-[480px]">
              <div className="p-4 bg-slate-50 text-slate-400 rounded-2xl mb-4">
                <Users className="w-8 h-8" />
              </div>
              <h3 className="font-semibold text-slate-800 text-sm">No Customer Selected</h3>
              <p className="text-xs text-slate-400 mt-1 max-w-sm">
                Select a customer from the left sidebar panel to view their detailed purchase history, payment schedules, outstanding balances, or generate statements.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {/* Profile Card Summary Header */}
              <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm">
                <div className="flex items-start justify-between gap-3 border-b border-slate-50 pb-4">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h3 className="text-lg font-bold text-slate-900">{selectedCustomerInfo.fullName}</h3>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        selectedCustomerInfo.status === "Fully Paid"
                          ? "bg-emerald-100 text-emerald-800"
                          : selectedCustomerInfo.status === "Overdue"
                          ? "bg-red-100 text-red-800"
                          : "bg-orange-100 text-orange-800"
                      }`}>
                        {selectedCustomerInfo.status}
                      </span>
                    </div>
                    {/* Contacts row */}
                    <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-xs text-slate-500">
                      {selectedCustomerInfo.contactNumber && (
                        <span className="flex items-center gap-1.5">
                          <Phone className="w-3.5 h-3.5 text-slate-400" />
                          {selectedCustomerInfo.contactNumber}
                        </span>
                      )}
                      {selectedCustomerInfo.messengerLink && (
                        <a
                          href={selectedCustomerInfo.messengerLink}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center gap-1.5 text-brand-600 hover:underline"
                        >
                          <MessageSquare className="w-3.5 h-3.5 text-brand-400" />
                          Chat on Messenger
                        </a>
                      )}
                    </div>
                  </div>

                  <div className="flex gap-1.5 shrink-0">
                    <button
                      onClick={() => setInvoiceModalOpen(true)}
                      className="ios-icon-btn"
                      title="Invoice/SOA"
                      aria-label="Invoice/SOA"
                    >
                      <FileText className="w-[18px] h-[18px]" />
                    </button>
                    <button
                      onClick={() => setCustomerModal({
                        open: true,
                        editId: selectedCustomerInfo.id,
                        fullName: selectedCustomerInfo.fullName,
                        contactNumber: selectedCustomerInfo.contactNumber,
                        messengerLink: selectedCustomerInfo.messengerLink,
                        notes: selectedCustomerInfo.notes,
                        carriedOverBalance: selectedCustomerInfo.carriedOverBalance
                      })}
                      className="ios-icon-btn"
                      title="Edit Customer Profile"
                    >
                      <Edit className="w-[18px] h-[18px]" />
                    </button>
                    <button
                      onClick={() => handleDeleteCustomerClick(selectedCustomerInfo.id, selectedCustomerInfo.fullName)}
                      className="ios-icon-btn danger"
                      title="Delete Customer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Balance Split display cards */}
                <div className="grid grid-cols-3 gap-2 text-center mt-4">
                  <div className="p-3 bg-slate-50 rounded-xl">
                    <span className="block text-[10px] text-slate-400 uppercase tracking-wider font-semibold">Total Purchased</span>
                    <span className="block text-sm font-bold text-slate-800 mt-1">{formatCurrency(selectedCustomerInfo.totalPurchases)}</span>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-xl">
                    <span className="block text-[10px] text-slate-400 uppercase tracking-wider font-semibold">Total Paid</span>
                    <span className="block text-sm font-bold text-emerald-600 mt-1">{formatCurrency(selectedCustomerInfo.totalPaid)}</span>
                  </div>
                  <div className="p-3 bg-brand-50/50 rounded-xl">
                    <span className="block text-[10px] text-brand-700 uppercase tracking-wider font-semibold">Remaining Due</span>
                    <span className="block text-sm font-bold text-brand-600 mt-1">{formatCurrency(selectedCustomerInfo.remainingBalance)}</span>
                  </div>
                </div>

                {selectedCustomerInfo.notes && (
                  <div className="mt-4 p-3 bg-slate-50 rounded-xl border border-slate-100 text-xs text-slate-600">
                    <strong className="block text-slate-800 mb-1">Notes:</strong>
                    <p className="whitespace-pre-line">{selectedCustomerInfo.notes}</p>
                  </div>
                )}
              </div>

              {/* Purchase History Panel */}
              <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm space-y-4">
                <div className="flex items-center justify-between border-b border-slate-50 pb-2">
                  <h4 className="font-semibold text-sm text-slate-800">Transactions this month ({selectedCustomerInfo.purchases.length})</h4>
                  <button
                    onClick={() => setPurchaseModal({
                      open: true,
                      itemName: "",
                      description: "",
                      quantity: 1,
                      originalCost: 0,
                      totalAmount: 0,
                      dueDate: defaultDueDate(new Date(), Number(settings.defaultBillingDate)),
                      installmentMonths: 1,
                      monthsPaidBefore: 0,
                      priceNote: "",
                      remarks: "Bank Transfer"
                    })}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg transition"
                  >
                    <Plus className="w-3 h-3" /> Add Purchase
                  </button>
                </div>

                {/* Carried over balance block if any */}
                {selectedCustomerInfo.carriedOverBalance > 0 && (
                  <div className="p-3 bg-orange-50/50 rounded-xl border border-orange-100 text-xs text-orange-800 flex justify-between items-center">
                    <div>
                      <strong className="font-semibold">Carried Over Balance:</strong>
                      <span className="block text-[10px] text-orange-600">Outstanding balance from previous billing cycle.</span>
                    </div>
                    <span className="font-bold text-sm">{formatCurrency(selectedCustomerInfo.carriedOverBalance)}</span>
                  </div>
                )}

                {(() => {
                  const rows = monthCustomers.find(c => c.id === selectedCustomerInfo.id)?.monthRows || [];
                  if (rows.length === 0) return <div className="text-center py-6 text-sm text-slate-400">No record for this month</div>;
                  return (
                    <ul className="divide-y divide-slate-100 dark:divide-white/10">
                      {rows.map(({ purchase: p, row }) => {
                        const n = Math.max(1, p.installmentMonths || 1);
                        const overdue = !shownPaid(p, row) && row.due < todayStr();
                                                return (
                          <li key={`${p.id}-${row.index}`} className="py-3 flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => toggleInstallment(p, row)}
                              disabled={!!togglingKey}
                              aria-label={shownPaid(p, row) ? "Mark as unpaid" : "Mark as paid"}
                              className={`ios-check ${shownPaid(p, row) ? "on" : ""}`}
                            >
                              {shownPaid(p, row) && <CheckCircle className="w-[26px] h-[26px]" />}
                            </button>
                            <button type="button" onClick={() => setScheduleFor(p.id)} className="flex-1 min-w-0 text-left">
                              <span className="block text-[15px] font-semibold text-slate-900 dark:text-white truncate">{p.itemName}</span>
                              <span className={`block text-[13px] ${overdue ? "ios-red" : "text-slate-500 dark:text-slate-400"}`}>
                                {n > 1 ? `Month ${row.index + 1} of ${n} · ` : ""}{row.paymentId === OLD_PAID ? "Paid before" : `Due ${shortDate(row.due)}`}
                              </span>
                            </button>
                            <span className={`text-[15px] font-semibold tabular-nums ${shownPaid(p, row) ? "ios-green" : "text-slate-900 dark:text-white"}`}>{formatCurrency(row.amount)}</span>
                            <div className="flex gap-1 shrink-0">
                              <button onClick={() => openEditPurchase(p)} aria-label={`Edit ${p.itemName}`} className="ios-icon-btn plain"><Edit className="w-4 h-4" /></button>
                              <button onClick={() => handleDeletePurchaseClick(p.id)} aria-label={`Delete ${p.itemName}`} className="ios-icon-btn danger"><Trash2 className="w-4 h-4" /></button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  );
                })()}
              </div>

              {/* Payment History Panel */}
              <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm space-y-4">
                <div className="flex items-center justify-between border-b border-slate-50 pb-2">
                  <h4 className="font-semibold text-sm text-slate-800">Payment Logs ({selectedCustomerInfo.payments.length})</h4>
                </div>

                <div className="overflow-x-auto">
                  {selectedCustomerInfo.payments.length === 0 ? (
                    <div className="text-center py-6 text-xs text-slate-300">
                      No payments recorded yet.
                    </div>
                  ) : (
                    <>
                    <ul className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
                      {selectedCustomerInfo.payments.map((py) => (
                        <li key={py.id} className="py-3 flex items-center gap-3">
                          <div className="flex-1 min-w-0">
                            <div className="flex items-baseline justify-between gap-3">
                              <span className="font-bold text-base text-emerald-700 dark:text-emerald-400">{formatCurrency(py.amountPaid)}</span>
                              <span className="text-sm text-slate-600 dark:text-slate-300 shrink-0">{shortDate(py.paymentDate)}</span>
                            </div>
                            <p className="text-sm text-slate-500 dark:text-slate-400 truncate">{py.paymentMethod}{py.notes && ` · ${py.notes}`}</p>
                          </div>
                          <button onClick={() => openEditPayment(py)} aria-label="Edit payment" className="p-2 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                            <Edit className="w-4 h-4" />
                          </button>
                          <button onClick={() => handleDeletePaymentClick(py.id)} aria-label="Delete payment" className="p-2 text-red-600 dark:text-red-400 border border-slate-200 dark:border-slate-700">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </li>
                      ))}
                    </ul>
                    <table className="hidden md:table w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-100 text-slate-400 font-medium">
                          <th className="pb-2">Payment Date</th>
                          <th className="pb-2">Method</th>
                          <th className="pb-2">Notes</th>
                          <th className="pb-2 text-right">Amount Paid</th>
                          <th className="pb-2 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-50">
                        {selectedCustomerInfo.payments.map((py) => (
                          <tr key={py.id} className="hover:bg-slate-50/30">
                            <td className="py-2.5 text-slate-800 font-semibold">{py.paymentDate}</td>
                            <td className="py-2.5">
                              <span className="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-700 font-medium text-[10px]">
                                {py.paymentMethod}
                              </span>
                            </td>
                            <td className="py-2.5 text-slate-500 max-w-xs truncate">{py.notes || "—"}</td>
                            <td className="py-2.5 text-right font-bold text-emerald-600">
                              {formatCurrency(py.amountPaid)}
                            </td>
                            <td className="py-2.5 text-right">
                              <div className="inline-flex gap-1.5">
                                <button
                                  onClick={() => openEditPayment(py)}
                                  aria-label="Edit payment"
                                  className="p-1 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded"
                                >
                                  <Edit className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  onClick={() => handleDeletePaymentClick(py.id)}
                                  aria-label="Delete payment"
                                  className="p-1 text-red-500 hover:text-red-700 hover:bg-red-50 rounded"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ==============================================
          MODALS & DIALOGS
          ============================================== */}

      {/* 1. Customer Add/Edit Modal */}
      {customerModal.open && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-xl animate-in fade-in zoom-in">
            <div className="p-5 border-b border-slate-100 flex items-center justify-between">
              <h4 className="font-bold text-slate-900">
                {customerModal.editId ? "Edit Customer Details" : "Add New Customer"}
              </h4>
              <button onClick={() => setCustomerModal({ ...customerModal, open: false })} className="p-1 hover:bg-slate-100 rounded-lg">
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleSaveCustomer} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Full Name *</label>
                <input
                  type="text"
                  required
                  value={customerModal.fullName}
                  onChange={(e) => setCustomerModal({ ...customerModal, fullName: e.target.value })}
                  placeholder="e.g. Juan dela Cruz"
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Contact Number</label>
                  <input
                    type="text"
                    value={customerModal.contactNumber}
                    onChange={(e) => setCustomerModal({ ...customerModal, contactNumber: e.target.value })}
                    placeholder="e.g. 09171234567"
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Carry-Over Balance</label>
                  <input
                    type="number"
                    value={customerModal.carriedOverBalance}
                    onChange={(e) => setCustomerModal({ ...customerModal, carriedOverBalance: Number(e.target.value) })}
                    placeholder="0"
                    disabled={!!customerModal.editId}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 disabled:opacity-50"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Facebook Messenger Link</label>
                <input
                  type="url"
                  value={customerModal.messengerLink}
                  onChange={(e) => setCustomerModal({ ...customerModal, messengerLink: e.target.value })}
                  placeholder="https://m.me/username"
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Profile Notes</label>
                <textarea
                  value={customerModal.notes}
                  onChange={(e) => setCustomerModal({ ...customerModal, notes: e.target.value })}
                  placeholder="Add details about billing, specific conditions..."
                  rows={3}
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCustomerModal({ ...customerModal, open: false })}
                  className="flex-1 py-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isLoading}
                  className="flex-1 py-2 text-xs font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-xl transition disabled:opacity-50"
                >
                  {isLoading ? "Saving..." : "Save Details"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {summaryOpen && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={() => setSummaryOpen(false)}>
          <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 w-full max-w-sm" onClick={(e) => e.stopPropagation()}>
            <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">Month Summary · {monthLabel(viewMonth)}</h4>
            <div className="space-y-2 text-xs pb-4 mb-4 border-b border-slate-100 dark:border-white/10">
              <div className="flex justify-between">
                <span className="text-slate-500">Original price:</span>
                <span className="font-semibold text-slate-900">{formatCurrency(monthTotals.original)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Due this month:</span>
                <span className="font-semibold text-slate-900">{formatCurrency(monthTotals.due)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Paid:</span>
                <span className="font-semibold text-emerald-600">{formatCurrency(monthTotals.paid)}</span>
              </div>
              <div className="flex justify-between font-bold">
                <span className="text-slate-700">Unpaid:</span>
                <span className="text-orange-600">{formatCurrency(monthTotals.unpaid)}</span>
              </div>
            </div>
            <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">Cycle Summary Metrics · {activeCycle}</h4>
            <div className="space-y-1.5 text-xs">
              <div className="flex justify-between text-slate-600">
                <span>Total Receivables:</span>
                <span className="font-semibold text-slate-900">{formatCurrency(activeTotals.totalPurchases)}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Total Collected:</span>
                <span className="font-semibold text-emerald-600">{formatCurrency(activeTotals.totalPaid)}</span>
              </div>
              <div className="h-px bg-slate-200 my-1.5" />
              <div className="flex justify-between text-sm font-bold text-slate-900">
                <span>Total Outstanding:</span>
                <span className="text-orange-600">{formatCurrency(activeTotals.totalOutstanding)}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 2. Purchase Add/Edit Modal */}
      {purchaseModal.open && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={async () => { if (await confirmDialog("Discard this purchase?", "Discard", "Continue")) setPurchaseModal({ ...purchaseModal, open: false }); }}>
          <div className="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-xl animate-in fade-in zoom-in" onClick={(e) => e.stopPropagation()}>
            <div className="p-5 border-b border-slate-100 flex items-center justify-between">
              <h4 className="font-bold text-slate-900">
                {purchaseModal.editId ? "Edit Purchase Record" : "Add Purchase Item"}
              </h4>
              <button onClick={() => setPurchaseModal({ ...purchaseModal, open: false })} className="p-1 hover:bg-slate-100 rounded-lg">
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleSavePurchase} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Item Name *</label>
                <input
                  type="text"
                  required
                  value={purchaseModal.itemName}
                  onChange={(e) => setPurchaseModal({ ...purchaseModal, itemName: e.target.value })}
                  placeholder="e.g. Air Fryer"
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50"
                />
              </div>

              <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Months to pay</label>
                  <MonthPicker value={purchaseModal.installmentMonths} onChange={(m) => setPurchaseModal({ ...purchaseModal, installmentMonths: m, monthsPaidBefore: Math.max(0, Math.min(purchaseModal.monthsPaidBefore, m - 1)) })} />
                  {purchaseModal.totalAmount > 0 && purchaseModal.installmentMonths > 1 && (
                    <div className="ios-cell p-3 mt-2 grid grid-cols-2 gap-2 text-center">
                      <div><span className="block text-[11px] text-slate-500 dark:text-slate-400">Monthly</span><span className="block text-[15px] font-semibold text-slate-900 dark:text-white">{formatCurrency(Math.round((purchaseModal.totalAmount / purchaseModal.installmentMonths) * 100) / 100)}</span></div>
                      <div><span className="block text-[11px] text-slate-500 dark:text-slate-400">Last due</span><span className="block text-[15px] font-semibold text-slate-900 dark:text-white">{purchaseModal.dueDate ? addDueMonths(purchaseModal.dueDate, purchaseModal.installmentMonths - 1 - purchaseModal.monthsPaidBefore) : "—"}</span></div>
                    </div>
                  )}
              </div>

              {!purchaseModal.editId && purchaseModal.installmentMonths > 1 && (
                <div>
                  <label htmlFor="months-paid-before" className="block text-xs font-semibold text-slate-600 mb-1">Months already paid before</label>
                  <select
                    id="months-paid-before"
                    value={purchaseModal.monthsPaidBefore}
                    onChange={(e) => setPurchaseModal({ ...purchaseModal, monthsPaidBefore: Number(e.target.value) })}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50"
                  >
                    {Array.from({ length: purchaseModal.installmentMonths }, (_, k) => (
                      <option key={k} value={k}>{k === 0 ? "None" : `${k} month${k > 1 ? "s" : ""}`}</option>
                    ))}
                  </select>
                  {purchaseModal.monthsPaidBefore > 0 && (
                    <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-1">Lowers the balance only. Not added to payments.</p>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 items-end">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Original Price (PHP)</label>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    value={purchaseModal.originalCost || ""}
                    inputMode="decimal"
                    placeholder="0.00"
                    onChange={(e) => setPurchaseModal({ ...purchaseModal, originalCost: Number(e.target.value) })}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Total Due Amount (PHP) *</label>
                  <input
                    type="number"
                    min={1}
                    step="any"
                    required
                    value={purchaseModal.totalAmount || ""}
                    inputMode="decimal"
                    placeholder="0.00"
                    onChange={(e) => setPurchaseModal({ ...purchaseModal, totalAmount: Number(e.target.value) })}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="price-note" className="block text-xs font-semibold text-slate-600 mb-1">Price Note</label>
                <input
                  id="price-note"
                  type="text"
                  value={purchaseModal.priceNote}
                  onChange={(e) => setPurchaseModal({ ...purchaseModal, priceNote: e.target.value })}
                  placeholder="Optional, not calculated"
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">{purchaseModal.monthsPaidBefore > 0 ? "Next Due Date" : purchaseModal.installmentMonths > 1 ? "First Due Date" : "Due Date"}</label>
                  <input
                    type="date"
                    required
                    value={purchaseModal.dueDate}
                    onChange={(e) => setPurchaseModal({ ...purchaseModal, dueDate: e.target.value })}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Remarks / Note</label>
                  <select
                    value={purchaseModal.remarks || "Bank Transfer"}
                    onChange={(e) => setPurchaseModal({ ...purchaseModal, remarks: e.target.value })}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50"
                  >
                    {!["Bank Transfer", "Cash", "Cash Advance", ""].includes(purchaseModal.remarks) && <option value={purchaseModal.remarks}>{purchaseModal.remarks}</option>}
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="Cash">Cash</option>
                    <option value="Cash Advance">Cash Advance</option>
                  </select>
                </div>
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="submit"
                  disabled={isLoading}
                  className="ios-btn-filled flex-1 h-12 text-[15px] font-semibold disabled:opacity-50"
                >
                  {isLoading ? "Saving..." : "Log Purchase"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Installment progress */}
      {scheduleFor && (() => {
        const p = purchases.find(x => x.id === scheduleFor);
        if (!p) return null;
        const rows = scheduleByPurchase[p.id] || purchaseSchedule(p);
        return (
          <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={closeSchedule}>
            <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-sm p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between">
                <h4 className="text-[17px] font-semibold text-slate-900 dark:text-white truncate">{p.itemName}</h4>
                <button type="button" onClick={closeSchedule} className="ios-icon-btn plain" aria-label="Close"><X className="w-5 h-5" /></button>
              </div>
              {p.priceNote && <p className="text-[13px] text-slate-500 dark:text-slate-400">{p.priceNote}</p>}
              <div className="ios-segmented" style={{ margin: 0 }}>
                <button type="button" className={oldMode ? "" : "on"} onClick={() => setOldMode(false)}>New payment</button>
                <button type="button" className={oldMode ? "on" : ""} onClick={() => setOldMode(true)}>Old payment</button>
              </div>
              {oldMode && <p className="text-[13px] text-slate-500 dark:text-slate-400">Tick months paid before. This lowers the balance and is not added to payments.</p>}
              <ul className="divide-y divide-slate-100 dark:divide-white/10 max-h-[60dvh] overflow-y-auto">
                {rows.map(row => (
                  <li key={row.index} className="py-2.5 flex items-center gap-3">
                    <button type="button" onClick={() => oldMode ? markPaidBefore(p, row) : toggleInstallment(p, row)} disabled={!!togglingKey} aria-label={shownPaid(p, row) ? "Mark as unpaid" : "Mark as paid"} className={`ios-check ${shownPaid(p, row) ? "on" : ""}`}>
                      {shownPaid(p, row) && <CheckCircle className="w-[26px] h-[26px]" />}
                    </button>
                    <span className="flex-1 text-[15px] text-slate-900 dark:text-white">{monthLabel(monthKey(row.due))}{row.paymentId === OLD_PAID && <span className="block text-[13px] text-slate-500 dark:text-slate-400">Paid before</span>}</span>
                    <span className={`text-[15px] font-semibold tabular-nums ${shownPaid(p, row) ? "ios-green" : row.due < todayStr() ? "ios-red" : "text-slate-900 dark:text-white"}`}>{formatCurrency(row.amount)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        );
      })()}

      {/* 3. Payment Add/Edit Modal */}
      {paymentModal.open && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-xl animate-in fade-in zoom-in">
            <div className="p-5 border-b border-slate-100 flex items-center justify-between">
              <h4 className="font-bold text-slate-900">
                {paymentModal.editId ? "Edit Payment Record" : "Record Customer Payment"}
              </h4>
              <button onClick={() => setPaymentModal({ ...paymentModal, open: false })} className="p-1 hover:bg-slate-100 rounded-lg">
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleSavePayment} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Amount Paid (PHP) *</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={paymentModal.amountPaid}
                  onChange={(e) => setPaymentModal({ ...paymentModal, amountPaid: Number(e.target.value) })}
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Payment Date</label>
                  <input
                    type="date"
                    required
                    value={paymentModal.paymentDate}
                    onChange={(e) => setPaymentModal({ ...paymentModal, paymentDate: e.target.value })}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">Payment Method</label>
                  <select
                    value={paymentModal.paymentMethod}
                    onChange={(e) => setPaymentModal({ ...paymentModal, paymentMethod: e.target.value })}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50"
                  >
                    <option value="GCash">GCash</option>
                    <option value="Cash">Cash</option>
                    <option value="Maya">Maya</option>
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Notes / Description</label>
                <input
                  type="text"
                  value={paymentModal.notes}
                  onChange={(e) => setPaymentModal({ ...paymentModal, notes: e.target.value })}
                  placeholder="e.g. GCash reference No, remarks..."
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPaymentModal({ ...paymentModal, open: false })}
                  className="flex-1 py-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isLoading}
                  className="flex-1 py-2 text-xs font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-xl transition disabled:opacity-50"
                >
                  {isLoading ? "Saving..." : "Log Payment"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 4. Complete Cycle Confirmation Drawer Dialog */}
      {completeCycleConfirmOpen && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-xl animate-in fade-in zoom-in p-5 space-y-4">
            <div className="text-center space-y-2">
              <div className="inline-flex p-3 bg-brand-50 text-brand-600 rounded-full mb-2">
                <CheckCircle className="w-8 h-8" />
              </div>
              <h3 className="text-base font-bold text-slate-900">Archive Billing Cycle?</h3>
              <p className="text-xs text-slate-500 max-w-xs mx-auto">
                Are you sure all customer payments for this billing cycle (<strong className="text-slate-800">{activeCycle}</strong>) have been completed and finalized?
              </p>
            </div>
            <div className="bg-slate-50 p-3 rounded-xl space-y-1.5 text-xs text-slate-600 border border-slate-100">
              <p>• Current active cycle month will be archived as <strong className="text-slate-800">Read-Only</strong>.</p>
              <p>• Unpaid customer outstanding balances will carry forward into the next billing cycle automatically.</p>
              <p>• Active workspace will reset with a clean history sheet for the new billing cycle.</p>
            </div>
            <div className="flex gap-2 pt-2">
              <button
                onClick={() => setCompleteCycleConfirmOpen(false)}
                className="flex-1 py-2.5 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl transition"
              >
                Cancel
              </button>
              <button
                onClick={handleCompleteBillingCycleClick}
                disabled={isLoading}
                className="flex-1 py-2.5 text-xs font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-xl shadow transition disabled:opacity-50"
              >
                {isLoading ? "Archiving..." : "Confirm Payment Complete"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Month archive remains available outside the simplified invoice. */}
      <div className="flex justify-end">
      </div>

      {/* 5. Invoices & Statements Generator Modal Overlay */}
      {invoiceModalOpen && selectedCustomerInfo && (
        <div
          onClick={() => setInvoiceModalOpen(false)}
          className="print-area fixed inset-0 bg-slate-950/60 backdrop-blur-xs z-50 flex justify-center items-center p-4 print:block print:bg-white print:p-0 print:absolute print:inset-0"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-xl w-full max-w-2xl flex flex-col max-h-[90vh] overflow-hidden shadow-2xl animate-in fade-in-50 zoom-in-95 print:block print:shadow-none print:rounded-none print:w-full print:max-h-none print:overflow-visible"
          >
            {/* Header: Hide when printing - actions (Print/Save as Image/Close) live in the footer below, not duplicated here */}
            <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 print:hidden shrink-0">
              <h4 className="font-semibold text-[17px] text-slate-900 dark:text-white">SOA</h4>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => handleSaveAsImage("share")} disabled={isSavingImage} aria-label="Share SOA" className="ios-icon-btn"><Share className="w-4 h-4" /></button>
                <button type="button" onClick={() => handleSaveAsImage("save")} disabled={isSavingImage} aria-label="Save as image" className="ios-icon-btn"><Download className="w-4 h-4" /></button>
                <button type="button" onClick={() => setInvoiceModalOpen(false)} aria-label="Close" className="ios-icon-btn"><X className="w-4 h-4" /></button>
              </div>
            </div>

            {/* Print Friendly Canvas Sheet - Scrollable area inside the modal */}
            <div ref={invoiceRef} data-statement-content className="soa-sheet p-5 md:p-7 space-y-5 overflow-y-auto flex-1 print:p-0 print:overflow-visible">
              <div className="soa-rule pb-4">
                <h2 className="text-xl font-bold">{selectedCustomerInfo.fullName}</h2>
                <p className="soa-muted text-[13px] mt-1">Generated {new Date().toLocaleDateString("en-PH")}</p>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="soa-box soa-paid flex flex-col justify-between">
                  <p className="text-[11px] font-semibold">PAID</p>
                  <p className="text-[15px] md:text-lg font-bold mt-1">{formatCurrency(selectedCustomerInfo.totalPaid)}</p>
                </div>
                <div className="soa-box flex flex-col justify-between">
                  <p className="text-[11px] font-semibold">BALANCE THIS MONTH</p>
                  <p className="text-[15px] md:text-lg font-bold mt-1">{formatCurrency(statement?.monthDue || 0)}</p>
                </div>
                <div className="soa-box flex flex-col justify-between">
                  <p className="soa-muted text-[11px] font-semibold">UNPAID BALANCE</p>
                  <p className="text-[15px] md:text-lg font-bold mt-1">{formatCurrency(selectedCustomerInfo.remainingBalance)}</p>
                </div>
              </div>
              <div className="space-y-1">
                <h3 className="soa-muted text-[12px] font-semibold uppercase tracking-wide">To pay for {monthLabel(viewMonth)}</h3>
                {statement?.items.map((item, i) => (
                  <div key={i} className="soa-rule flex items-center justify-between gap-3 py-2.5 text-[15px]">
                    <span>
                      <strong className="block">{item.title}</strong>
                      {item.detail && <span className="soa-muted text-[13px]">{item.detail}</span>}
                    </span>
                    <span className="font-semibold whitespace-nowrap">{formatCurrency(item.amount)}</span>
                  </div>
                ))}
                {!statement?.items.length && <p className="soa-muted text-[13px]">Nothing to pay this month.</p>}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
