import React, { useState, useMemo, useEffect, useRef } from "react";
import {
  DollarSign,
  Search,
  Plus,
  Edit,
  Trash2,
  Calendar,
  Users,
  Phone,
  MapPin,
  FileText,
  CheckCircle,
  AlertTriangle,
  X,
  TrendingUp,
  Printer,
  ChevronRight,
  Calculator,
  Download
} from "lucide-react";
import html2canvas from "html2canvas-pro";
import { Loan, LoanPayment, SystemSettings } from "../types";
import { confirmDialog, notify } from "../dialogs";
import { solveLoan, loanSchedule, paidMap, addMonthsISO, todayStr, ScheduleRow } from "../schedule";

interface LendingProps {
  loans: Loan[];
  settings: SystemSettings;
  displayName: string;
  onAddLoan: (l: Partial<Loan>) => Promise<any>;
  onEditLoan: (id: string, l: Partial<Loan>) => Promise<any>;
  onDeleteLoan: (id: string) => Promise<any>;
  onAddLoanPayment: (loanId: string, pay: { paymentDate: string; amountPaid: number; paymentMethod: string; notes?: string }) => Promise<any>;
  onEditLoanPayment: (loanId: string, paymentId: string, pay: { paymentDate?: string; amountPaid?: number; paymentMethod?: string; notes?: string }) => Promise<any>;
  onDeleteLoanPayment: (loanId: string, paymentId: string) => Promise<any>;
  // Set when arriving here via global search - pre-selects the loan once.
  initialSelectedLoanId?: string;
  onConsumeInitialSelection?: () => void;
}

export default function Lending({
  loans,
  settings,
  displayName,
  onAddLoan,
  onEditLoan,
  onDeleteLoan,
  onAddLoanPayment,
  onEditLoanPayment,
  onDeleteLoanPayment,
  initialSelectedLoanId,
  onConsumeInitialSelection
}: LendingProps) {

  // States
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("Active");
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const [optimistic, setOptimistic] = useState<Record<string, boolean>>({});
  const [selectedLoanId, setSelectedLoanId] = useState<string | null>(initialSelectedLoanId ?? null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(Boolean(initialSelectedLoanId));
  const selectLoan = (id: string) => { setSelectedLoanId(id); setMobileDetailOpen(true); };

  useEffect(() => {
    if (initialSelectedLoanId) onConsumeInitialSelection?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Modals state
  const [loanModal, setLoanModal] = useState<{ open: boolean; editId?: string; borrowerName: string; contactNumber: string; address: string; principalAmount: number; loanDate: string; dueDate: string; paymentSchedule: string; interestType: "Fixed Amount" | "Percentage"; interestValue: number; notes: string; useTerms?: boolean; termMonths?: number; monthlyRate?: number; method?: "flat" | "reducing" }>({
    open: false,
    borrowerName: "",
    contactNumber: "",
    address: "",
    principalAmount: 0,
    loanDate: new Date().toISOString().split("T")[0],
    dueDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().split("T")[0], // default 30 days
    paymentSchedule: "On Due Date",
    interestType: "Percentage",
    interestValue: 10,
    notes: ""
  });

  const [paymentModal, setPaymentModal] = useState<{ open: boolean; editId?: string; paymentDate: string; amountPaid: number; paymentMethod: string; notes: string }>({
    open: false,
    paymentDate: new Date().toISOString().split("T")[0],
    amountPaid: 0,
    paymentMethod: "Cash",
    notes: ""
  });

  const [receiptModalOpen, setReceiptModalOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  // Currency formatter
  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat("en-PH", {
      style: "currency",
      currency: settings.currency || "PHP",
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    }).format(amount);
  };

  // Helper to calculate complete loan parameters dynamically
  const computedLoans = useMemo(() => {
    return loans.map(loan => {
      const principal = loan.principalAmount;
      const interestValue = loan.interestValue;
      
      const interestAmount = loan.interestType === "Percentage"
        ? (principal * (interestValue / 100))
        : interestValue;

      const totalDue = principal + interestAmount;
      const totalPaid = loan.payments.reduce((sum, p) => sum + p.amountPaid, 0);
      const remainingBalance = Math.max(0, totalDue - totalPaid);

      return {
        ...loan,
        interestAmount,
        totalDue,
        totalPaid,
        remainingBalance
      };
    });
  }, [loans]);

  // Filters
  const filteredLoans = useMemo(() => {
    return computedLoans.filter(l => {
      const matchesSearch = l.borrowerName.toLowerCase().includes(searchQuery.toLowerCase()) || 
        l.contactNumber.includes(searchQuery) ||
        l.address.toLowerCase().includes(searchQuery.toLowerCase()) ||
        l.notes.toLowerCase().includes(searchQuery.toLowerCase());
      
      const matchesStatus = statusFilter === "All" || l.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [computedLoans, searchQuery, statusFilter]);

  // Selected Loan Profile
  const selectedLoanInfo = useMemo(() => {
    if (!selectedLoanId) return null;
    return computedLoans.find(l => l.id === selectedLoanId) || null;
  }, [selectedLoanId, computedLoans]);

  // Save the loan statement as a PNG image (for sending via Messenger/Viber
  // etc.). Captures the full scrollHeight of the statement, not just what's
  // currently visible.
  const receiptRef = useRef<HTMLDivElement>(null);
  const [isSavingImage, setIsSavingImage] = useState(false);
  const handleSaveAsImage = async () => {
    if (!receiptRef.current) return;
    setIsSavingImage(true);

    // A printed statement should always look the same (black text on white)
    // regardless of whether the app is currently in dark mode. Toggling
    // .dark off the live <html> (same code path the working theme switch
    // already uses) rather than only inside html2canvas's cloned document
    // avoids a class-recalculation race that can otherwise leave the
    // capture blank.
    const wasDark = document.documentElement.classList.contains("dark");
    if (wasDark) document.documentElement.classList.remove("dark");

    try {
      await document.fonts.ready;
      await new Promise(requestAnimationFrame);

      const node = receiptRef.current;
      const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
      const isMobile = isIOS || /Android/.test(navigator.userAgent);
      const canvas = await html2canvas(node, {
        // iOS Safari specifically has a tighter canvas memory ceiling than
        // desktop or Android Chrome - only cap resolution there, not on
        // Android (which doesn't have this limit and was getting an
        // unnecessarily blurry capture from being lumped in as "mobile").
        scale: isIOS ? 1 : 2,
        backgroundColor: "#ffffff",
        useCORS: true,
        imageTimeout: 0,
        height: node.scrollHeight,
        windowHeight: node.scrollHeight
      });

      const filename = `Loan-Statement-${(selectedLoanInfo?.borrowerName || "statement").replace(/\s+/g, "-")}-${new Date().toISOString().split("T")[0]}.png`;
      const blob: Blob | null = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("Canvas produced no image data");

      // The blank-on-iOS failure doesn't throw - it "succeeds" with an
      // empty image - so a normal try/catch gives no signal. Only the
      // canvas dimensions are a reliable "did this actually fail" check;
      // file size is NOT (a sparse statement with no payments logged is
      // legitimately a small, mostly-white PNG - a byte-size threshold here
      // was flagging real, correct output as broken).
      console.log("Save as Image diagnostics:", { canvasWidth: canvas.width, canvasHeight: canvas.height, blobSize: blob.size, nodeScrollHeight: node.scrollHeight, isMobile });
      if (canvas.width === 0 || canvas.height === 0) {
        notify(`Image came out empty (canvas ${canvas.width}x${canvas.height}). Please screenshot this message and send it - it'll help pin down the exact cause.`, "error");
        return;
      }

      const file = new File([blob], filename, { type: "image/png" });

      // Desktop browsers (Windows Edge/Chrome included) also implement
      // navigator.share for files - but on desktop that opens the OS share
      // flyout instead of just saving, which isn't what "Save as Image"
      // should do there. Only use the share sheet on actual mobile devices;
      // desktop always gets a normal file download to Downloads.
      if (isMobile && typeof navigator.share === "function" && typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: filename });
      } else {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.download = filename;
        link.href = url;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      }
    } catch (err: any) {
      if (err?.name === "AbortError") return; // user cancelled the share sheet
      console.error("Save as Image failed:", err);
      notify("Failed to generate image. Please try Print instead.", "error");
    } finally {
      if (wasDark) document.documentElement.classList.add("dark");
      setIsSavingImage(false);
    }
  };

  // Metric summaries for the Lending Dashboard Sidebar
  const lendingTotals = useMemo(() => {
    const totalPrincipalGranted = computedLoans.reduce((sum, l) => sum + l.principalAmount, 0);
    const totalInterestGained = computedLoans.reduce((sum, l) => sum + l.interestAmount, 0);
    const totalCollected = computedLoans.reduce((sum, l) => sum + l.totalPaid, 0);
    const totalOutstanding = computedLoans.reduce((sum, l) => sum + l.remainingBalance, 0);

    return { totalPrincipalGranted, totalInterestGained, totalCollected, totalOutstanding };
  }, [computedLoans]);

  // Tick / untick a loan month: ticking logs a repayment, unticking removes it.
  const toggleLoanMonth = async (loan: Loan, row: ScheduleRow) => {
    if (togglingKey) return;
    const key = `${loan.id}:${row.index}`;
    setTogglingKey(key);
    setOptimistic(o => ({ ...o, [key]: !row.paid }));
    try {
      const map = paidMap(loan.paidMonths, 0);
      if (row.paid) {
        const pid = map[row.index];
        if (pid && pid !== "legacy" && loan.payments.some(p => p.id === pid)) await onDeleteLoanPayment(loan.id, pid);
        delete map[row.index];
      } else {
        const updated = await onAddLoanPayment(loan.id, {
          paymentDate: todayStr(),
          amountPaid: row.amount,
          paymentMethod: "Cash",
          notes: loan.termMonths ? `Month ${row.index + 1} of ${loan.termMonths}` : ""
        });
        const last = updated?.payments?.[updated.payments.length - 1];
        map[row.index] = last?.id || "legacy";
      }
      await onEditLoan(loan.id, { paidMonths: map });
    } catch {
      notify("Could not update this month. Check your connection and try again.", "error");
    } finally {
      setTogglingKey(null);
      setOptimistic(o => { const n = { ...o }; delete n[key]; return n; });
    }
  };

  // Save Loan
  const handleSaveLoan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loanModal.borrowerName.trim() || loanModal.principalAmount <= 0) return;
    setIsLoading(true);
    try {
      const terms = loanModal.useTerms && loanModal.termMonths
        ? solveLoan(Number(loanModal.principalAmount), loanModal.termMonths, Number(loanModal.monthlyRate) || 0, loanModal.method || "flat")
        : null;
      const payload: Partial<Loan> = {
        borrowerName: loanModal.borrowerName,
        contactNumber: loanModal.contactNumber,
        address: loanModal.address,
        principalAmount: Number(loanModal.principalAmount),
        loanDate: loanModal.loanDate,
        dueDate: loanModal.dueDate,
        paymentSchedule: loanModal.paymentSchedule,
        interestType: loanModal.interestType,
        interestValue: Number(loanModal.interestValue),
        notes: loanModal.notes,
        status: "Active" as const,
        ...(terms ? {
          interestType: "Fixed Amount" as const,
          interestValue: terms.totalInterest,
          paymentSchedule: "Monthly",
          dueDate: addMonthsISO(loanModal.loanDate, loanModal.termMonths!),
          termMonths: loanModal.termMonths,
          monthlyRate: Number(loanModal.monthlyRate) || 0,
          method: loanModal.method || "flat"
        } : {})
      };

      if (loanModal.editId) {
        await onEditLoan(loanModal.editId, payload);
      } else {
        await onAddLoan(payload);
      }
      setLoanModal({ open: false, borrowerName: "", contactNumber: "", address: "", principalAmount: 0, loanDate: new Date().toISOString().split("T")[0], dueDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().split("T")[0], paymentSchedule: "On Due Date", interestType: "Percentage", interestValue: 10, notes: "" });
    } catch (err) {
      notify("Error saving loan record", "error");
    } finally {
      setIsLoading(false);
    }
  };

  // Delete Loan
  const handleDeleteLoanClick = async (id: string, borrower: string) => {
    if (await confirmDialog(`Are you sure you want to delete the loan record of ${borrower}? This action is permanent and cannot be undone.`)) {
      setIsLoading(true);
      try {
        await onDeleteLoan(id);
        if (selectedLoanId === id) setSelectedLoanId(null);
      } catch (err) {
        notify("Error deleting loan record", "error");
      } finally {
        setIsLoading(false);
      }
    }
  };

  // Save Loan Payment
  const handleSavePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLoanId || paymentModal.amountPaid <= 0) return;
    setIsLoading(true);
    try {
      const payload = {
        paymentDate: paymentModal.paymentDate,
        amountPaid: paymentModal.amountPaid,
        paymentMethod: paymentModal.paymentMethod,
        notes: paymentModal.notes
      };

      if (paymentModal.editId) {
        await onEditLoanPayment(selectedLoanId, paymentModal.editId, payload);
      } else {
        await onAddLoanPayment(selectedLoanId, payload);
      }
      setPaymentModal({ open: false, paymentDate: new Date().toISOString().split("T")[0], amountPaid: 0, paymentMethod: "Cash", notes: "" });
    } catch (err) {
      notify("Error logging loan payment", "error");
    } finally {
      setIsLoading(false);
    }
  };

  // Delete Loan Payment
  const handleDeletePaymentClick = async (payId: string) => {
    if (await confirmDialog("Are you sure you want to remove this loan payment record?")) {
      setIsLoading(true);
      try {
        await onDeleteLoanPayment(selectedLoanId!, payId);
      } catch (err) {
        notify("Error deleting payment record", "error");
      } finally {
        setIsLoading(false);
      }
    }
  };

  return (
    <div className="space-y-6">
      {/* Split layout */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        {/* Left Side: Borrowers List */}
        <div className={`${mobileDetailOpen ? "hidden lg:block" : ""} lg:col-span-1 space-y-4`}>
          <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-100 dark:border-slate-800 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-slate-800 dark:text-slate-200 text-sm whitespace-nowrap">Active Loans ({filteredLoans.length})</h3>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setSummaryOpen(true)} className="ios-btn-tinted px-3 h-9 text-[13px] font-semibold whitespace-nowrap">Summary</button>
                <button
                  onClick={() => setLoanModal({ open: true, borrowerName: "", contactNumber: "", address: "", principalAmount: 0, loanDate: todayStr(), dueDate: todayStr(), paymentSchedule: "Monthly", interestType: "Fixed Amount", interestValue: 0, notes: "", useTerms: true, termMonths: 3, monthlyRate: 5, method: "flat" })}
                  className="ios-btn-filled h-9 px-3 inline-flex items-center gap-1 text-[13px] font-semibold whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  Add New Loan
                </button>
              </div>
            </div>

            {/* Filter Tabs */}
            <div className="ios-segmented">
              {["Active", "Overdue", "Completed", "All"].map((status) => (
                <button
                  key={status}
                  onClick={() => setStatusFilter(status)}
                  className={statusFilter === status ? "on" : ""}
                >
                  {status}
                </button>
              ))}
            </div>

            {/* List container */}
            <div className="grid grid-cols-2 lg:grid-cols-1 gap-2">
              {filteredLoans.length === 0 ? (
                <div className="col-span-2 lg:col-span-1 text-center py-12 text-sm text-slate-400">
                  No lending records found.
                </div>
              ) : (
                filteredLoans.map((l) => (
                  <button
                    type="button"
                    key={l.id}
                    onClick={() => selectLoan(l.id)}
                    className={`ios-cell text-left p-3 min-h-[68px] flex flex-col justify-between gap-1.5 ${selectedLoanId === l.id ? "selected" : ""}`}
                  >
                    <span className="block text-[14px] font-semibold text-slate-900 dark:text-white truncate w-full">{l.borrowerName}</span>
                    <span className="flex items-baseline justify-between gap-2 w-full text-[13px] font-semibold tabular-nums">
                      <span className="ios-green">{formatCurrency(l.totalPaid)}</span>
                      <span className="ios-red">{formatCurrency(l.remainingBalance)}</span>
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>

        </div>

        {/* Right Side: Loan Details / Borrower Profile */}
        <div className={`${mobileDetailOpen ? "" : "hidden lg:block"} lg:col-span-2`}>
          {mobileDetailOpen && <button type="button" onClick={() => setMobileDetailOpen(false)} className="lg:hidden mb-3 min-h-11 px-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-sm font-semibold text-slate-700 dark:text-white">← All borrowers</button>}
          {!selectedLoanInfo ? (
            <div className="bg-white dark:bg-slate-900 p-12 rounded-2xl border border-slate-100 dark:border-slate-800 shadow-sm text-center flex flex-col items-center justify-center min-h-[480px]">
              <div className="p-4 bg-slate-50 dark:bg-slate-800/50 text-slate-400 dark:text-slate-500 rounded-2xl mb-4">
                <Users className="w-8 h-8" />
              </div>
              <h3 className="font-semibold text-slate-800 dark:text-slate-200 text-sm">No Borrower Record Selected</h3>
              <p className="text-xs text-slate-400 dark:text-slate-500 mt-1 max-w-sm">
                Select an active borrower from the list panel to log loan repayments, manage interest configurations, check due schedules, or export agreements.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              {/* Profile Card Header */}
              <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-100 dark:border-slate-800 shadow-sm">
                <div className="flex items-start justify-between gap-3 border-b border-slate-50 dark:border-slate-800/50 pb-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-lg font-bold text-slate-900 dark:text-white">{selectedLoanInfo.borrowerName}</h3>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        selectedLoanInfo.status === "Completed"
                          ? "bg-emerald-100 text-emerald-800"
                          : selectedLoanInfo.status === "Overdue"
                          ? "bg-red-100 dark:bg-red-900/30 text-red-800"
                          : "bg-brand-100 text-brand-800"
                      }`}>
                        {selectedLoanInfo.status}
                      </span>
                    </div>
                    {/* Contacts & Address */}
                    <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-xs text-slate-500 dark:text-slate-400">
                      {selectedLoanInfo.contactNumber && (
                        <span className="flex items-center gap-1.5">
                          <Phone className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
                          {selectedLoanInfo.contactNumber}
                        </span>
                      )}
                      {selectedLoanInfo.address && (
                        <span className="flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
                          {selectedLoanInfo.address}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex gap-1.5 shrink-0">
                    <button onClick={() => setReceiptModalOpen(true)} className="ios-icon-btn" title="Loan Agreement / SOA" aria-label="Loan Agreement / SOA">
                      <FileText className="w-[18px] h-[18px]" />
                    </button>
                    <button
                      onClick={() => setLoanModal({
                        open: true,
                        editId: selectedLoanInfo.id,
                        borrowerName: selectedLoanInfo.borrowerName,
                        contactNumber: selectedLoanInfo.contactNumber,
                        address: selectedLoanInfo.address,
                        principalAmount: selectedLoanInfo.principalAmount,
                        loanDate: selectedLoanInfo.loanDate,
                        dueDate: selectedLoanInfo.dueDate,
                        paymentSchedule: selectedLoanInfo.paymentSchedule,
                        interestType: selectedLoanInfo.interestType,
                        useTerms: !!selectedLoanInfo.termMonths,
                        termMonths: selectedLoanInfo.termMonths,
                        monthlyRate: selectedLoanInfo.monthlyRate,
                        method: selectedLoanInfo.method,
                        interestValue: selectedLoanInfo.interestValue,
                        notes: selectedLoanInfo.notes
                      })}
                      className="ios-icon-btn"
                      title="Edit Loan"
                    >
                      <Edit className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => handleDeleteLoanClick(selectedLoanInfo.id, selectedLoanInfo.borrowerName)}
                      className="ios-icon-btn danger"
                      title="Delete Loan"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Grid stats details */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center mt-4">
                  <div className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl">
                    <span className="block text-[10px] text-slate-400 dark:text-slate-500 uppercase tracking-wider font-semibold">Principal Cash</span>
                    <span className="block text-sm font-bold text-slate-800 dark:text-slate-200 mt-1">{formatCurrency(selectedLoanInfo.principalAmount)}</span>
                  </div>
                  <div className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl">
                    <span className="block text-[10px] text-slate-400 dark:text-slate-500 uppercase tracking-wider font-semibold">Interest Gain</span>
                    <span className="block text-sm font-bold text-brand-600 mt-1">+{formatCurrency(selectedLoanInfo.interestAmount)}</span>
                  </div>
                  <div className="p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl">
                    <span className="block text-[10px] text-slate-400 dark:text-slate-500 uppercase tracking-wider font-semibold">Total Paid</span>
                    <span className="block text-sm font-bold text-emerald-600 mt-1">{formatCurrency(selectedLoanInfo.totalPaid)}</span>
                  </div>
                  <div className="p-3 bg-brand-50 dark:bg-brand-900/30 rounded-xl">
                    <span className="block text-[10px] text-brand-700 uppercase tracking-wider font-semibold">Total Balance Due</span>
                    <span className="block text-sm font-bold text-brand-600 mt-1">{formatCurrency(selectedLoanInfo.remainingBalance)}</span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs text-slate-500 dark:text-slate-400 mt-4 border-t border-slate-50 dark:border-slate-800/50 pt-4">
                  <div>
                    <strong>Date Granted:</strong> <span className="text-slate-800 dark:text-slate-200">{selectedLoanInfo.loanDate}</span>
                  </div>
                  <div>
                    <strong>Due Schedule:</strong> <span className="text-slate-800 dark:text-slate-200">{selectedLoanInfo.dueDate || "N/A"}</span>
                  </div>
                  <div>
                    <strong>Repayment Plan:</strong> <span className="text-slate-800 dark:text-slate-200">{selectedLoanInfo.paymentSchedule}</span>
                  </div>
                </div>

                {selectedLoanInfo.notes && (
                  <div className="mt-4 p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-100 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400">
                    <strong className="block text-slate-800 dark:text-slate-200 mb-1">Loan Conditions & Notes:</strong>
                    <p className="whitespace-pre-line">{selectedLoanInfo.notes}</p>
                  </div>
                )}
              </div>

              {/* Monthly schedule: tick a month when it's paid */}
              {(() => {
                const loan = selectedLoanInfo;
                const legacyAmount = loan.termMonths ? 0 : (paidMap(loan.paidMonths, 0)[0] ? loan.totalDue : loan.remainingBalance);
                const rows = loanSchedule(loan, legacyAmount);
                return (
                  <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-100 dark:border-slate-800 shadow-sm space-y-2">
                    <ul className="divide-y divide-slate-100 dark:divide-white/10">
                      {rows.map(r => {
                        const k = `${loan.id}:${r.index}`;
                        const row = k in optimistic ? { ...r, paid: optimistic[k] } : r;
                        const overdue = !row.paid && row.due < todayStr();
                        return (
                          <li key={row.index} className="py-2.5 flex items-center gap-3">
                            <button type="button" onClick={() => toggleLoanMonth(loan, r)} disabled={!!togglingKey} aria-label={row.paid ? "Mark as unpaid" : "Mark as paid"} className={`ios-check ${row.paid ? "on" : ""}`}>
                              {row.paid && <CheckCircle className="w-[26px] h-[26px]" />}
                            </button>
                            <span className="flex-1 min-w-0">
                              <span className="block text-[15px] font-medium text-slate-900 dark:text-white">{new Date(row.due + "T00:00:00").toLocaleDateString("en-PH", { month: "long", year: "numeric" })}</span>
                              <span className={`block text-[13px] ${overdue ? "ios-red" : "text-slate-500 dark:text-slate-400"}`}>Due {row.due}</span>
                            </span>
                            <span className={`text-[15px] font-semibold tabular-nums ${row.paid ? "ios-green" : overdue ? "ios-red" : "text-slate-900 dark:text-white"}`}>{formatCurrency(row.amount)}</span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })()}

              {/* Repayments log */}
              <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-100 dark:border-slate-800 shadow-sm space-y-4">
                <div className="flex items-center justify-between border-b border-slate-50 dark:border-slate-800/50 pb-2">
                  <h4 className="font-semibold text-sm text-slate-800 dark:text-slate-200">Payment Logs ({selectedLoanInfo.payments.length})</h4>
                </div>

                <div className="overflow-x-auto">
                  {selectedLoanInfo.payments.length === 0 ? (
                    <div className="text-center py-6 text-xs text-slate-300 dark:text-slate-600">
                      No payments logged yet for this loan.
                    </div>
                  ) : (
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-100 dark:border-slate-800 text-slate-400 dark:text-slate-500 font-medium">
                          <th className="pb-2">Payment Date</th>
                          <th className="pb-2">Method</th>
                          <th className="pb-2">Remarks / Notes</th>
                          <th className="pb-2 text-right">Amount Paid</th>
                          <th className="pb-2 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-50">
                        {selectedLoanInfo.payments.map((py) => (
                          <tr key={py.id} className="hover:bg-slate-50/30">
                            <td className="py-2.5 text-slate-800 dark:text-slate-200 font-semibold">{py.paymentDate}</td>
                            <td className="py-2.5">
                              <span className="px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium text-[10px]">
                                {py.paymentMethod}
                              </span>
                            </td>
                            <td className="py-2.5 text-slate-500 dark:text-slate-400 max-w-xs truncate">{py.notes || "—"}</td>
                            <td className="py-2.5 text-right font-bold text-emerald-600">
                              {formatCurrency(py.amountPaid)}
                            </td>
                            <td className="py-2.5 text-right">
                              <div className="inline-flex gap-1.5">
                                <button
                                  onClick={() => setPaymentModal({
                                    open: true,
                                    editId: py.id,
                                    paymentDate: py.paymentDate,
                                    amountPaid: py.amountPaid,
                                    paymentMethod: py.paymentMethod,
                                    notes: py.notes
                                  })}
                                  className="p-1 text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded"
                                >
                                  <Edit className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  onClick={() => handleDeletePaymentClick(py.id)}
                                  className="p-1 text-red-500 hover:text-red-700 dark:text-red-400 hover:bg-red-50 rounded"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ==============================================
          MODALS & OVERLAYS
          ============================================== */}

      {/* 1. Loan Add/Edit Modal */}
      {loanModal.open && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={async () => { if (await confirmDialog("Discard this loan?", "Discard", "Continue")) setLoanModal({ ...loanModal, open: false }); }}>
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-md max-h-[90dvh] overflow-y-auto shadow-xl animate-in fade-in zoom-in" onClick={(e) => e.stopPropagation()}>
            <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <h4 className="font-bold text-slate-900 dark:text-white">
                {loanModal.editId ? "Modify Cash Loan Details" : "Record New Cash Loan"}
              </h4>
              <button onClick={() => setLoanModal({ ...loanModal, open: false })} className="p-1 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg">
                <X className="w-5 h-5 text-slate-400 dark:text-slate-500" />
              </button>
            </div>
            <form onSubmit={handleSaveLoan} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Borrower Full Name *</label>
                <input
                  type="text"
                  required
                  value={loanModal.borrowerName}
                  onChange={(e) => setLoanModal({ ...loanModal, borrowerName: e.target.value })}
                  placeholder="e.g. Maria Clara"
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 dark:bg-slate-800/50"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Contact Number</label>
                  <input
                    type="text"
                    value={loanModal.contactNumber}
                    onChange={(e) => setLoanModal({ ...loanModal, contactNumber: e.target.value })}
                    placeholder="09187654321"
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 dark:bg-slate-800/50"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Address / Location</label>
                  <input
                    type="text"
                    value={loanModal.address}
                    onChange={(e) => setLoanModal({ ...loanModal, address: e.target.value })}
                    placeholder="e.g. Manila"
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 dark:bg-slate-800/50"
                  />
                </div>
              </div>

              {loanModal.useTerms ? (() => {
                const months = loanModal.termMonths || 0;
                const calc = loanModal.principalAmount > 0 && months > 0 ? solveLoan(Number(loanModal.principalAmount), months, Number(loanModal.monthlyRate) || 0, loanModal.method || "flat") : null;
                return (
                  <>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Principal Amount (PHP) *</label>
                      <input type="number" min={1} step="any" required inputMode="decimal" placeholder="0.00" value={loanModal.principalAmount || ""} onChange={(e) => setLoanModal({ ...loanModal, principalAmount: Number(e.target.value) })} className="w-full text-xs p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 dark:bg-slate-800/50" />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Months</label>
                      <div className="ios-segmented">
                        {[1, 2, 3, 6, 12].map(m => (
                          <button key={m} type="button" onClick={() => setLoanModal({ ...loanModal, termMonths: m })} className={months === m ? "on" : ""}>{m}</button>
                        ))}
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Interest % / month</label>
                        <input type="number" min={0} step="any" required inputMode="decimal" value={loanModal.monthlyRate ?? ""} onChange={(e) => setLoanModal({ ...loanModal, monthlyRate: e.target.value === "" ? undefined : Number(e.target.value) })} className="w-full text-xs p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 dark:bg-slate-800/50" />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Loan Date</label>
                        <input type="date" required value={loanModal.loanDate} onChange={(e) => setLoanModal({ ...loanModal, loanDate: e.target.value })} className="w-full text-xs p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 dark:bg-slate-800/50" />
                      </div>
                    </div>
                    <div className="ios-segmented">
                      <button type="button" onClick={() => setLoanModal({ ...loanModal, method: "flat" })} className={(loanModal.method || "flat") === "flat" ? "on" : ""}>Flat rate</button>
                      <button type="button" onClick={() => setLoanModal({ ...loanModal, method: "reducing" })} className={loanModal.method === "reducing" ? "on" : ""}>Reducing balance</button>
                    </div>
                    {calc && (
                      <div className="ios-cell p-3 grid grid-cols-3 gap-2 text-center">
                        <div><span className="block text-[11px] text-slate-500 dark:text-slate-400">Monthly</span><span className="block text-[15px] font-semibold text-slate-900 dark:text-white">{formatCurrency(calc.rows[0].payment)}</span></div>
                        <div><span className="block text-[11px] text-slate-500 dark:text-slate-400">Interest</span><span className="block text-[15px] font-semibold text-slate-900 dark:text-white">{formatCurrency(calc.totalInterest)}</span></div>
                        <div><span className="block text-[11px] text-slate-500 dark:text-slate-400">Total Due</span><span className="block text-[15px] font-semibold text-slate-900 dark:text-white">{formatCurrency(calc.totalDue)}</span></div>
                      </div>
                    )}
                  </>
                );
              })() : (
                <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Principal Amount (PHP) *</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={loanModal.principalAmount}
                    onChange={(e) => setLoanModal({ ...loanModal, principalAmount: Number(e.target.value) })}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 dark:bg-slate-800/50"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Repayment Plan</label>
                  <select
                    value={loanModal.paymentSchedule}
                    onChange={(e) => setLoanModal({ ...loanModal, paymentSchedule: e.target.value })}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 dark:bg-slate-800/50"
                  >
                    <option value="On Due Date">Single Payment on Due</option>
                    <option value="Weekly">Weekly Installments</option>
                    <option value="Monthly">Monthly Installments</option>
                    <option value="Semi-monthly">Semi-Monthly (15th/30th)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Interest Calculation Type</label>
                  <select
                    value={loanModal.interestType}
                    onChange={(e) => setLoanModal({ ...loanModal, interestType: e.target.value as any })}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 dark:bg-slate-800/50"
                  >
                    <option value="Percentage">Percentage Rate (%)</option>
                    <option value="Fixed Amount">Fixed PHP Surcharge</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Rate / Value</label>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    inputMode="decimal"
                    required
                    value={loanModal.interestValue}
                    onChange={(e) => setLoanModal({ ...loanModal, interestValue: Number(e.target.value) })}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 dark:bg-slate-800/50"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Loan Date</label>
                  <input
                    type="date"
                    required
                    value={loanModal.loanDate}
                    onChange={(e) => setLoanModal({ ...loanModal, loanDate: e.target.value })}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 dark:bg-slate-800/50"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Due Date</label>
                  <input
                    type="date"
                    required
                    value={loanModal.dueDate}
                    onChange={(e) => setLoanModal({ ...loanModal, dueDate: e.target.value })}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 dark:bg-slate-800/50"
                  />
                </div>
              </div>

                </>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Loan Agreement / Notes</label>
                <textarea
                  value={loanModal.notes}
                  onChange={(e) => setLoanModal({ ...loanModal, notes: e.target.value })}
                  placeholder="Record terms, bank reference IDs, special conditions..."
                  rows={2}
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 dark:bg-slate-800/50"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="submit"
                  disabled={isLoading}
                  className="flex-1 py-2 text-xs font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-xl transition disabled:opacity-50"
                >
                  {isLoading ? "Saving..." : "Save Loan"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 2. Repayment Record Modal */}
      {paymentModal.open && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-md overflow-hidden shadow-xl animate-in fade-in zoom-in">
            <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <h4 className="font-bold text-slate-900 dark:text-white">
                {paymentModal.editId ? "Modify Loan Repayment" : "Log Cash Loan Repayment"}
              </h4>
              <button onClick={() => setPaymentModal({ ...paymentModal, open: false })} className="p-1 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg">
                <X className="w-5 h-5 text-slate-400 dark:text-slate-500" />
              </button>
            </div>
            <form onSubmit={handleSavePayment} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Repayment Amount (PHP) *</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={paymentModal.amountPaid}
                  onChange={(e) => setPaymentModal({ ...paymentModal, amountPaid: Number(e.target.value) })}
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 dark:bg-slate-800/50"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Repayment Date</label>
                  <input
                    type="date"
                    required
                    value={paymentModal.paymentDate}
                    onChange={(e) => setPaymentModal({ ...paymentModal, paymentDate: e.target.value })}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 dark:bg-slate-800/50"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Payment Method</label>
                  <select
                    value={paymentModal.paymentMethod}
                    onChange={(e) => setPaymentModal({ ...paymentModal, paymentMethod: e.target.value })}
                    className="w-full text-xs p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 dark:bg-slate-800/50"
                  >
                    <option value="Cash">Cash</option>
                    <option value="GCash">GCash</option>
                    <option value="Maya">Maya</option>
                    <option value="Bank Transfer">Bank Transfer</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Repayment Remarks</label>
                <input
                  type="text"
                  value={paymentModal.notes}
                  onChange={(e) => setPaymentModal({ ...paymentModal, notes: e.target.value })}
                  placeholder="e.g. Receipt No, installment count, note..."
                  className="w-full text-xs p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 focus:outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50/50 dark:bg-slate-800/50"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPaymentModal({ ...paymentModal, open: false })}
                  className="flex-1 py-2 text-xs font-semibold text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 rounded-xl transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isLoading}
                  className="flex-1 py-2 text-xs font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-xl transition disabled:opacity-50"
                >
                  {isLoading ? "Saving..." : "Log Repayment"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 3. Receipt & Agreement Statement Overlay */}
      {receiptModalOpen && selectedLoanInfo && (
        <div className="print-area fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4 overflow-y-auto print:block print:bg-white print:p-0 print:absolute print:inset-0">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-2xl overflow-hidden shadow-2xl animate-in fade-in zoom-in print:block print:shadow-none print:rounded-none print:w-full print:overflow-visible">
            {/* Header control bar */}
            <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between print:hidden">
              <h4 className="font-bold text-slate-900 dark:text-white flex items-center gap-2 text-sm">
                <Printer className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                Loan Agreement & Statement Of Account
              </h4>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => window.print()}
                  className="inline-flex items-center justify-center px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-xl transition"
                >
                  <Printer className="w-3.5 h-3.5 mr-1" />
                  Print Statement
                </button>
                <button
                  onClick={handleSaveAsImage}
                  disabled={isSavingImage}
                  className="inline-flex items-center justify-center px-3 py-1.5 text-xs font-semibold text-white bg-brand-600 hover:bg-brand-700 disabled:opacity-50 rounded-xl transition"
                >
                  <Download className="w-3.5 h-3.5 mr-1" />
                  {isSavingImage ? "Saving..." : "Save as Image"}
                </button>
                <button
                  onClick={() => setReceiptModalOpen(false)}
                  className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg"
                >
                  <X className="w-4 h-4 text-slate-400 dark:text-slate-500" />
                </button>
              </div>
            </div>

            {/* Statement of Loan Sheet */}
            <div ref={receiptRef} className="p-8 space-y-6 text-slate-800 dark:text-slate-200 bg-white dark:bg-slate-900 print:p-0">
              <div className="flex justify-between items-start border-b border-slate-100 dark:border-slate-800 pb-4">
                <div>
                  <h1 className="text-lg font-extrabold text-brand-600 uppercase tracking-tight">
                    {settings.personalBusinessName || "Personal Finance System"}
                  </h1>
                  <span className="text-[10px] text-slate-400 dark:text-slate-500 font-medium block mt-0.5">Cash Lending Ledger & Agreement</span>
                </div>
                <div className="text-right">
                  <span className="text-xs font-bold text-slate-900 dark:text-white uppercase block">Statement of Loan Account</span>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-0.5">Agreement Reference: {selectedLoanInfo.id.substring(5, 12).toUpperCase()}</span>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 block">Date: {new Date().toLocaleDateString()}</span>
                </div>
              </div>

              {/* Parties info */}
              <div className="grid grid-cols-2 gap-4 text-xs">
                <div className="space-y-1 p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-100 dark:border-slate-800 print:bg-white print:border-none print:p-0 print:break-inside-avoid">
                  <span className="text-[9px] uppercase font-bold text-slate-400 dark:text-slate-500 block">Lender:</span>
                  <h3 className="font-bold text-slate-900 dark:text-white">{displayName}</h3>
                </div>
                <div className="space-y-1 p-3 bg-slate-50 dark:bg-slate-800/50 rounded-xl border border-slate-100 dark:border-slate-800 print:bg-white print:border-none print:p-0 print:break-inside-avoid">
                  <span className="text-[9px] uppercase font-bold text-slate-400 dark:text-slate-500 block">Borrower / Payee:</span>
                  <h3 className="font-bold text-slate-900 dark:text-white">{selectedLoanInfo.borrowerName}</h3>
                  {selectedLoanInfo.contactNumber && <p className="text-slate-500 dark:text-slate-400">Phone: {selectedLoanInfo.contactNumber}</p>}
                  {selectedLoanInfo.address && <p className="text-slate-500 dark:text-slate-400">Address: {selectedLoanInfo.address}</p>}
                </div>
              </div>

              {/* Loan parameters */}
              <div className="space-y-2">
                <h4 className="text-[10px] uppercase font-bold text-slate-400 dark:text-slate-500 tracking-wider">Lending Terms Sheet</h4>
                <div className="overflow-x-auto print:overflow-visible">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-700 text-slate-400 dark:text-slate-500 font-medium bg-slate-50/50 dark:bg-slate-800/50 print:bg-transparent">
                      <th className="py-2 px-1">Principal Amount</th>
                      <th className="py-2">Interest Agreement</th>
                      <th className="py-2">Repayment Schedule</th>
                      <th className="py-2 text-right px-1">Gross Due</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="print:break-inside-avoid">
                      <td className="py-3 px-1 text-slate-900 dark:text-white font-bold">{formatCurrency(selectedLoanInfo.principalAmount)}</td>
                      <td className="py-3 text-slate-600 dark:text-slate-400">
                        {selectedLoanInfo.interestType === "Percentage" 
                          ? `${selectedLoanInfo.interestValue}% Rate (+${formatCurrency(selectedLoanInfo.interestAmount)})`
                          : `Fixed PHP Surcharge (+${formatCurrency(selectedLoanInfo.interestAmount)})`}
                      </td>
                      <td className="py-3 text-slate-600 dark:text-slate-400">{selectedLoanInfo.paymentSchedule}</td>
                      <td className="py-3 text-right font-extrabold text-slate-950 dark:text-white px-1">{formatCurrency(selectedLoanInfo.totalDue)}</td>
                    </tr>
                  </tbody>
                </table>
                </div>
              </div>

              {/* Payment histories */}
              <div className="space-y-2">
                <h4 className="text-[10px] uppercase font-bold text-slate-400 dark:text-slate-500 tracking-wider">Repayment installment Ledgers</h4>
                {selectedLoanInfo.payments.length === 0 ? (
                  <p className="text-xs text-slate-400 dark:text-slate-500 italic">No repayments logged on this ledger.</p>
                ) : (
                  <div className="overflow-x-auto print:overflow-visible">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-700 text-slate-400 dark:text-slate-500 font-medium bg-slate-50/50 dark:bg-slate-800/50 print:bg-transparent">
                        <th className="py-1.5 px-1">Date Paid</th>
                        <th className="py-1.5">Method</th>
                        <th className="py-1.5">Remarks / References</th>
                        <th className="py-1.5 text-right px-1">Amount Paid</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {selectedLoanInfo.payments.map((py) => (
                        <tr key={py.id} className="print:break-inside-avoid">
                          <td className="py-2 px-1 text-slate-600 dark:text-slate-400">{py.paymentDate}</td>
                          <td className="py-2 text-slate-700 dark:text-slate-300">{py.paymentMethod}</td>
                          <td className="py-2 text-slate-400 dark:text-slate-500">{py.notes || "—"}</td>
                          <td className="py-2 text-right font-bold text-emerald-600 px-1">{formatCurrency(py.amountPaid)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                )}
              </div>

              {/* Layout Totals */}
              <div className="border-t border-slate-200 dark:border-slate-700 pt-4 flex flex-col items-end text-xs space-y-1.5 print:break-inside-avoid">
                <div className="flex justify-between w-64 text-slate-500 dark:text-slate-400">
                  <span>Gross Principal + Interest Due:</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-200">{formatCurrency(selectedLoanInfo.totalDue)}</span>
                </div>
                <div className="flex justify-between w-64 text-slate-500 dark:text-slate-400">
                  <span>Less Total Installments Collected:</span>
                  <span className="font-semibold text-emerald-600">-{formatCurrency(selectedLoanInfo.totalPaid)}</span>
                </div>
                <div className="h-px bg-slate-200 w-64 my-1" />
                <div className="flex justify-between w-64 text-sm font-extrabold text-slate-900 dark:text-white bg-brand-50/50 dark:bg-brand-950/20 p-2 rounded-lg print:bg-transparent print:p-0">
                  <span>Net Outstanding Balance:</span>
                  <span className="text-brand-600">{formatCurrency(selectedLoanInfo.remainingBalance)}</span>
                </div>
              </div>

              {/* Signatures */}
              <div className="grid grid-cols-2 gap-12 pt-12 text-center text-[10px] text-slate-400 dark:text-slate-500 print:break-inside-avoid">
                <div className="border-t border-dashed border-slate-200 dark:border-slate-700 pt-2">
                  {displayName} <br />
                  <span className="font-medium text-slate-300 dark:text-slate-600">Lender Signature / Date</span>
                </div>
                <div className="border-t border-dashed border-slate-200 dark:border-slate-700 pt-2">
                  {selectedLoanInfo.borrowerName} <br />
                  <span className="font-medium text-slate-300 dark:text-slate-600">Borrower Signature / Date</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
      {summaryOpen && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={() => setSummaryOpen(false)}>
          <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 w-full max-w-sm text-xs text-slate-600 dark:text-slate-400 space-y-2" onClick={(e) => e.stopPropagation()}>
            <h4 className="font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-2 text-[10px]">Lending Portfolio Metrics</h4>
            <div className="flex justify-between">
              <span>Total Principal Issued:</span>
              <span className="font-semibold text-slate-900 dark:text-white">{formatCurrency(lendingTotals.totalPrincipalGranted)}</span>
            </div>
            <div className="flex justify-between">
              <span>Computed Interest Revenue:</span>
              <span className="font-semibold text-brand-600">+{formatCurrency(lendingTotals.totalInterestGained)}</span>
            </div>
            <div className="flex justify-between">
              <span>Total Payments Collected:</span>
              <span className="font-semibold text-emerald-600">{formatCurrency(lendingTotals.totalCollected)}</span>
            </div>
            <div className="h-px bg-slate-200 my-1.5" />
            <div className="flex justify-between font-bold text-slate-950 dark:text-white text-sm">
              <span>Remaining Portfolio Due:</span>
              <span className="text-orange-600">{formatCurrency(lendingTotals.totalOutstanding)}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
