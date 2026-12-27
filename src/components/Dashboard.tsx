import React, { useState, useMemo } from "react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  LineChart,
  Line
} from "recharts";
import {
  Users,
  DollarSign,
  TrendingUp,
  Clock,
  AlertTriangle,
  ArrowRight,
  Activity,
  CheckCircle,
  Calendar,
  ChevronRight
} from "lucide-react";
import { Customer, Purchase, Payment, Loan, ActivityLog, SystemSettings } from "../types";
import { owedAmount, unpaidRows } from "../schedule";

interface DashboardProps {
  customers: Customer[];
  purchases: Purchase[];
  payments: Payment[];
  loans: Loan[];
  logs: ActivityLog[];
  settings: SystemSettings;
  activeCycle: string;
  onNavigate: (tab: string) => void;
  onQuickLog: (preset: { customerId?: string; loanId?: string }) => void;
}

export default function Dashboard({
  customers,
  purchases,
  payments,
  loans,
  logs,
  settings,
  activeCycle,
  onNavigate,
  onQuickLog
}: DashboardProps) {
  
  const [showMore, setShowMore] = useState(false);

  // Format currency helper
  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat("en-PH", {
      style: "currency",
      currency: settings.currency || "PHP",
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    }).format(amount);
  };

  // 1. Calculations for SPayLater
  const spayLaterMetrics = useMemo(() => {
    const activeCustomers = customers.filter(c => c.billingCycle === activeCycle);
    
    // Filter active purchases
    const activePurchases = purchases.filter(p => p.billingCycle === activeCycle);
    const activePayments = payments.filter(p => p.billingCycle === activeCycle);

    const totalPurchasesAmount = activePurchases.reduce((sum, p) => sum + owedAmount(p), 0);
    const totalCarriedOver = activeCustomers.reduce((sum, c) => sum + (c.carriedOverBalance || 0), 0);
    const totalReceivables = totalPurchasesAmount + totalCarriedOver;

    const totalPaymentsReceived = activePayments.reduce((sum, p) => sum + p.amountPaid, 0);
    const outstanding = Math.max(0, totalReceivables - totalPaymentsReceived);

    return {
      totalCustomers: activeCustomers.length,
      receivables: totalReceivables,
      paid: totalPaymentsReceived,
      outstanding
    };
  }, [customers, purchases, payments, activeCycle]);

  // 2. Calculations for Lending
  const lendingMetrics = useMemo(() => {
    let totalPrincipal = 0;
    let totalInterest = 0;
    let totalPaid = 0;
    let activeLoansCount = 0;

    loans.forEach(loan => {
      if (loan.status !== "Completed") {
        activeLoansCount++;
      }
      
      const principal = loan.principalAmount;
      const interest = loan.interestType === "Percentage" 
        ? (principal * (loan.interestValue / 100)) 
        : loan.interestValue;

      totalPrincipal += principal;
      totalInterest += interest;
      totalPaid += loan.payments.reduce((sum, p) => sum + p.amountPaid, 0);
    });

    const totalDue = totalPrincipal + totalInterest;
    const outstanding = Math.max(0, totalDue - totalPaid);

    return {
      activeLoansCount,
      totalDue,
      outstanding,
      paid: totalPaid,
      interestEarned: totalInterest
    };
  }, [loans]);

  // Combined metrics
  const totalOutstanding = spayLaterMetrics.outstanding + lendingMetrics.outstanding;
  const totalPaidCombined = spayLaterMetrics.paid + lendingMetrics.paid;
  const totalReceivablesCombined = spayLaterMetrics.receivables + lendingMetrics.totalDue;
  
  // Completion rate
  const completionRate = useMemo(() => {
    if (totalReceivablesCombined === 0) return 0;
    return Math.round((totalPaidCombined / totalReceivablesCombined) * 100);
  }, [totalPaidCombined, totalReceivablesCombined]);

  // Overdue calculation
  const overdueMetrics = useMemo(() => {
    const todayStr = new Date().toISOString().split("T")[0];
    let spayLaterOverdue = 0;
    let lendingOverdue = 0;

    purchases.forEach(p => {
      if (p.billingCycle === activeCycle && p.dueDate) {
        // Only the unpaid months that are already past due
        unpaidRows(p).forEach(r => { if (r.due < todayStr) spayLaterOverdue += r.amount; });
      }
    });

    loans.forEach(loan => {
      if (loan.status === "Overdue" || (loan.dueDate && loan.dueDate < todayStr && loan.status !== "Completed")) {
        const principal = loan.principalAmount;
        const interest = loan.interestType === "Percentage" ? (principal * (loan.interestValue / 100)) : loan.interestValue;
        const paid = loan.payments.reduce((sum, p) => sum + p.amountPaid, 0);
        lendingOverdue += Math.max(0, (principal + interest) - paid);
      }
    });

    return {
      total: spayLaterOverdue + lendingOverdue,
      spayLaterOverdue,
      lendingOverdue
    };
  }, [purchases, loans, activeCycle]);

  // "Needs Attention" - what to actually act on right now, sorted by
  // urgency, instead of having to hunt through separate tabs to notice it.
  interface AttentionItem {
    key: string;
    kind: "customer" | "loan";
    id: string;
    title: string;
    detail: string;
    urgencyRank: number; // 0 = most urgent
    amount: number;
  }

  const needsAttention = useMemo(() => {
    const items: AttentionItem[] = [];
    const now = Date.now();
    const threeDaysMs = 3 * 24 * 60 * 60 * 1000;

    const activeCustomers = customers.filter(c => c.billingCycle === activeCycle);
    activeCustomers.forEach(c => {
      const custPurchases = purchases.filter(p => p.customerId === c.id && p.billingCycle === activeCycle);
      const custPayments = payments.filter(p => p.customerId === c.id && p.billingCycle === activeCycle);
      const totalDue = custPurchases.reduce((sum, p) => sum + owedAmount(p), 0) + (c.carriedOverBalance || 0);
      const totalPaid = custPayments.reduce((sum, p) => sum + p.amountPaid, 0);
      const remaining = totalDue - totalPaid;
      if (remaining <= 0) return;

      const unpaidDues = custPurchases.filter(p => p.dueDate).flatMap(unpaidRows).map(r => r.due).sort();
      const overdueDue = unpaidDues.find(due => new Date(due).getTime() < now);
      if (overdueDue) {
        const daysOverdue = Math.max(1, Math.ceil((now - new Date(overdueDue).getTime()) / (24 * 60 * 60 * 1000)));
        items.push({
          key: `cust-overdue-${c.id}`, kind: "customer", id: c.id, title: c.fullName,
          detail: `${daysOverdue} day${daysOverdue === 1 ? "" : "s"} overdue`,
          urgencyRank: 0, amount: remaining
        });
        return;
      }

      const dueSoon = unpaidDues.find(due => {
        const dueTime = new Date(due).getTime();
        return dueTime >= now && dueTime - now <= threeDaysMs;
      });
      if (dueSoon) {
        const daysLeft = Math.max(0, Math.ceil((new Date(dueSoon).getTime() - now) / (24 * 60 * 60 * 1000)));
        items.push({
          key: `cust-soon-${c.id}`, kind: "customer", id: c.id, title: c.fullName,
          detail: daysLeft === 0 ? "Due today" : `Due in ${daysLeft} day${daysLeft === 1 ? "" : "s"}`,
          urgencyRank: 1, amount: remaining
        });
      }
    });

    loans.forEach(loan => {
      if (loan.status === "Completed") return;
      const totalInterest = loan.interestType === "Percentage" ? (loan.principalAmount * (loan.interestValue / 100)) : loan.interestValue;
      const totalPaid = loan.payments.reduce((sum, p) => sum + p.amountPaid, 0);
      const remaining = (loan.principalAmount + totalInterest) - totalPaid;
      if (remaining <= 0 || !loan.dueDate) return;

      const dueTime = new Date(loan.dueDate).getTime();
      if (dueTime < now) {
        const daysOverdue = Math.max(1, Math.ceil((now - dueTime) / (24 * 60 * 60 * 1000)));
        items.push({
          key: `loan-overdue-${loan.id}`, kind: "loan", id: loan.id, title: loan.borrowerName,
          detail: `${daysOverdue} day${daysOverdue === 1 ? "" : "s"} overdue`,
          urgencyRank: 0, amount: remaining
        });
      } else if (dueTime - now <= threeDaysMs) {
        const daysLeft = Math.max(0, Math.ceil((dueTime - now) / (24 * 60 * 60 * 1000)));
        items.push({
          key: `loan-soon-${loan.id}`, kind: "loan", id: loan.id, title: loan.borrowerName,
          detail: daysLeft === 0 ? "Due today" : `Due in ${daysLeft} day${daysLeft === 1 ? "" : "s"}`,
          urgencyRank: 1, amount: remaining
        });
      }
    });

    return items.sort((a, b) => a.urgencyRank - b.urgencyRank || b.amount - a.amount);
  }, [customers, purchases, payments, loans, activeCycle]);

  // Customer outstanding bar chart data
  const customerOutstandingData = useMemo(() => {
    const activeCustomers = customers.filter(c => c.billingCycle === activeCycle);
    const data = activeCustomers.map(c => {
      const custPurchases = purchases.filter(p => p.customerId === c.id && p.billingCycle === activeCycle);
      const custPayments = payments.filter(p => p.customerId === c.id && p.billingCycle === activeCycle);

      const totalBuy = custPurchases.reduce((sum, p) => sum + owedAmount(p), 0) + (c.carriedOverBalance || 0);
      const totalPay = custPayments.reduce((sum, p) => sum + p.amountPaid, 0);
      return {
        name: c.fullName,
        Outstanding: Math.max(0, totalBuy - totalPay),
        Paid: totalPay
      };
    });

    // Sort descending by outstanding and take top 6
    return data.sort((a, b) => b.Outstanding - a.Outstanding).slice(0, 6);
  }, [customers, purchases, payments, activeCycle]);

  // Pie chart data: Lending vs SPayLater
  const sourceComparisonData = [
    { name: "SPayLater Tracker", value: spayLaterMetrics.outstanding, color: "#a855f7" }, // Purple
    { name: "Lending Management", value: lendingMetrics.outstanding, color: "#38bdf8" }  // Cyan/Blue
  ];

  // Collection summary trend (Simulated based on actual entries by date)
  const collectionTrendData = useMemo(() => {
    const trendMap: { [key: string]: { date: string; SPayLater: number; Lending: number } } = {};
    
    // Default 5 recent days
    const last5Days = Array.from({ length: 5 }).map((_, i) => {
      const d = new Date();
      d.setDate(d.getDate() - i);
      return d.toISOString().split("T")[0];
    }).reverse();

    last5Days.forEach(day => {
      trendMap[day] = { date: day.substring(5), SPayLater: 0, Lending: 0 };
    });

    payments.forEach(p => {
      const day = p.paymentDate;
      if (trendMap[day]) {
        trendMap[day].SPayLater += p.amountPaid;
      }
    });

    loans.forEach(l => {
      l.payments.forEach(p => {
        const day = p.paymentDate;
        if (trendMap[day]) {
          trendMap[day].Lending += p.amountPaid;
        }
      });
    });

    return Object.values(trendMap);
  }, [payments, loans]);

  const activeCustomerCount = customers.filter(c => c.billingCycle === activeCycle).length;
  const activeLoanCount = loans.filter(l => l.status !== "Completed").length;
  const outstandingSplit = totalOutstanding > 0 ? Math.round((spayLaterMetrics.outstanding / totalOutstanding) * 100) : 0;
  const ringDeg = Math.min(100, completionRate) * 3.6;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-[32px] font-bold tracking-tight text-slate-900 dark:text-white leading-tight">Overview</h1>
        <p className="text-[15px] text-slate-500 dark:text-slate-400">{activeCycle}</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1.3fr_1fr] gap-5 items-start">
        {/* Bento tiles */}
        <div className="grid grid-cols-2 gap-2.5">
          <button type="button" onClick={() => onNavigate("spaylater")} className="bento-tile col-span-2 text-left">
            <span className="bento-label">Outstanding</span>
            <span className="bento-big">{formatCurrency(totalOutstanding)}</span>
            <span className="block h-1.5 rounded-full overflow-hidden mt-2" style={{ background: "var(--ios-fill)" }}>
              <span className="block h-full rounded-full" style={{ width: `${outstandingSplit}%`, background: "var(--ios-tint)" }} />
            </span>
            <span className="bento-note mt-1.5">SPayLater {formatCurrency(spayLaterMetrics.outstanding)} · Loans {formatCurrency(lendingMetrics.outstanding)}</span>
          </button>
          <div className="bento-tile">
            <span className="bento-label"><span className="ios-green">●</span> Collected</span>
            <span className="bento-ring" style={{ background: `conic-gradient(var(--ios-green) ${ringDeg}deg, var(--ios-fill) 0)` }}>
              <span>{completionRate}%</span>
            </span>
            <span className="text-[15px] font-bold text-slate-900 dark:text-white tabular-nums">{formatCurrency(totalPaidCombined)}</span>
          </div>
          <div className="bento-tile">
            <span className="bento-label"><span className="ios-red">●</span> Overdue</span>
            <span className="bento-big ios-red">{formatCurrency(overdueMetrics.total)}</span>
            <span className="bento-note">{needsAttention.filter(i => i.urgencyRank === 0).length} need collection</span>
          </div>
          <button type="button" onClick={() => onNavigate("spaylater")} className="bento-tile text-left">
            <span className="bento-label"><span style={{ color: "var(--ios-tint)" }}>●</span> SPayLater</span>
            <span className="bento-big">{activeCustomerCount}</span>
            <span className="bento-note">customers · {formatCurrency(spayLaterMetrics.paid)} paid</span>
          </button>
          <button type="button" onClick={() => onNavigate("lending")} className="bento-tile text-left">
            <span className="bento-label"><span style={{ color: "var(--ios-orange)" }}>●</span> Loans</span>
            <span className="bento-big">{activeLoanCount}</span>
            <span className="bento-note">active · {formatCurrency(lendingMetrics.paid)} paid</span>
          </button>
        </div>

        {/* Grouped lists */}
        <div>
          <p className="ios-group-title">Needs attention</p>
          <div className="ios-group">
            {needsAttention.length === 0 ? (
              <div className="ios-group-cell text-slate-500 dark:text-slate-400">All caught up</div>
            ) : needsAttention.slice(0, 5).map(item => (
              <button key={item.key} type="button" onClick={() => onNavigate(item.kind === "loan" ? "lending" : "spaylater")} className="ios-group-cell w-full text-left">
                <span className="flex-1 min-w-0">
                  <span className="block truncate text-slate-900 dark:text-white">{item.title}</span>
                  <span className={`block text-[12px] ${item.urgencyRank === 0 ? "ios-red" : "text-slate-500 dark:text-slate-400"}`}>{item.detail}</span>
                </span>
                <span className={`font-semibold tabular-nums ${item.urgencyRank === 0 ? "ios-red" : "text-slate-900 dark:text-white"}`}>{formatCurrency(item.amount)}</span>
                <ChevronRight className="w-4 h-4 text-slate-300 dark:text-slate-600" />
              </button>
            ))}
          </div>
          <p className="ios-group-title mt-5">More</p>
          <div className="ios-group">
            <button type="button" onClick={() => setShowMore(v => !v)} className="ios-group-cell w-full text-left">
              <span className="ios-icon" style={{ background: "#0a84ff" }}><TrendingUp className="w-4 h-4 text-white" /></span>
              <span className="flex-1 text-slate-900 dark:text-white">Charts & activity</span>
              <ChevronRight className={`w-4 h-4 text-slate-400 transition-transform ${showMore ? "rotate-90" : ""}`} />
            </button>
          </div>
        </div>
      </div>

      {showMore && (<>
      {/* Charts + activity: one grid that fills the rest of the screen on tablet/desktop */}
      <div className="grid grid-cols-1 gap-4 md:gap-3 md:grid-cols-2 lg:grid-cols-4 md:auto-rows-[320px]">
        {/* Chart 1: Customer Outstanding Balance Bar Chart */}
        <div className="bg-white dark:bg-slate-900 p-5 rounded-xl border border-slate-200/80 dark:border-slate-800/80 shadow-xs md:col-start-1 md:row-start-1 lg:col-span-2 md:flex md:flex-col md:min-h-0 md:p-4">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h4 className="font-semibold text-slate-800 dark:text-slate-200">Top Outstanding Balances</h4>
              <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">Top 6 customers with highest pending payments</p>
            </div>
          </div>
          <div className="h-52 sm:h-64 md:h-auto md:flex-1 md:min-h-0">
            {customerOutstandingData.length === 0 ? (
              <div className="h-full flex items-center justify-center text-slate-300 dark:text-slate-600 text-sm">
                No active outstanding customer records found.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={customerOutstandingData} margin={{ top: 10, right: 10, left: -10, bottom: 24 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255, 255, 255, 0.06)" />
                  <XAxis
                    dataKey="name"
                    tick={{ fontSize: 10, fill: "#94a3b8" }}
                    axisLine={false}
                    tickLine={false}
                    interval={0}
                    angle={-35}
                    textAnchor="end"
                    height={40}
                  />
                  <YAxis tick={{ fontSize: 11, fill: "#94a3b8" }} axisLine={false} tickLine={false} />
                  <Tooltip 
                    contentStyle={{ backgroundColor: "#0f172a", borderRadius: "12px", border: "1px solid rgba(255,255,255,0.08)", color: "#fff", fontSize: "12px" }}
                    itemStyle={{ color: "#fff" }}
                    labelClassName="text-slate-400 dark:text-slate-500 font-medium"
                  />
                  <Legend wrapperStyle={{ fontSize: "11px" }} />
                  <Bar dataKey="Outstanding" name="Outstanding Balance" fill="#a855f7" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="Paid" name="Paid Amount" fill="#10b981" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        {/* Chart 2: Lending vs SPayLater Receivables Allocation Pie Chart */}
        <div className="bg-white dark:bg-slate-900 p-5 rounded-xl border border-slate-200/80 dark:border-slate-800/80 shadow-xs md:col-start-1 md:row-start-2 lg:col-start-3 lg:row-start-1 lg:row-span-2 md:flex md:flex-col md:min-h-0 md:p-4">
          <h4 className="font-semibold text-slate-800 dark:text-slate-200 mb-1">Receivables Split</h4>
          <p className="text-xs text-slate-400 dark:text-slate-500 mb-4">Total active outstanding comparison</p>
          <div className="h-40 sm:h-48 relative md:h-auto md:flex-1 md:min-h-0 md:min-h-[140px]">
            {totalOutstanding === 0 ? (
              <div className="h-full flex items-center justify-center text-slate-300 dark:text-slate-600 text-sm">
                No outstanding balance.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={sourceComparisonData}
                    cx="50%"
                    cy="50%"
                    innerRadius={55}
                    outerRadius={75}
                    paddingAngle={4}
                    dataKey="value"
                  >
                    {sourceComparisonData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(value: number) => formatCurrency(value)} />
                </PieChart>
              </ResponsiveContainer>
            )}
            {totalOutstanding > 0 && (
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none mt-2">
                <span className="text-[10px] text-slate-400 dark:text-slate-500 uppercase tracking-widest">Total Active</span>
                <span className="text-base font-bold text-slate-800 dark:text-slate-200">{formatCurrency(totalOutstanding)}</span>
              </div>
            )}
          </div>
          <div className="space-y-2 mt-2">
            {sourceComparisonData.map((item, index) => (
              <div key={index} className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2 text-slate-600 dark:text-slate-400">
                  <div className="w-3 h-3 rounded" style={{ backgroundColor: item.color }} />
                  <span>{item.name}</span>
                </div>
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {formatCurrency(item.value)} ({totalOutstanding > 0 ? Math.round((item.value / totalOutstanding) * 100) : 0}%)
                </span>
              </div>
            ))}
          </div>
        </div>
        {/* Trend line */}
        <div className="bg-white dark:bg-slate-900 p-5 rounded-xl border border-slate-200/80 dark:border-slate-800/80 shadow-xs md:col-start-2 md:row-start-1 lg:col-start-1 lg:row-start-2 lg:col-span-2 md:flex md:flex-col md:min-h-0 md:p-4">
          <h4 className="font-semibold text-slate-800 dark:text-slate-200 mb-1">Collection Summary Trend</h4>
          <p className="text-xs text-slate-400 dark:text-slate-500 mb-4">Recent tracking of payment receipts</p>
          <div className="h-52 sm:h-60 md:h-auto md:flex-1 md:min-h-0">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={collectionTrendData} margin={{ top: 10, right: 10, left: -10, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255, 255, 255, 0.06)" />
                <XAxis dataKey="date" tick={{ fontSize: 11, fill: "#94a3b8" }} />
                <YAxis tick={{ fontSize: 11, fill: "#94a3b8" }} />
                <Tooltip formatter={(value: number) => formatCurrency(value)} />
                <Legend wrapperStyle={{ fontSize: "11px" }} />
                <Line type="monotone" dataKey="SPayLater" stroke="#a855f7" strokeWidth={2} dot={{ r: 4 }} activeDot={{ r: 6 }} />
                <Line type="monotone" dataKey="Lending" stroke="#38bdf8" strokeWidth={2} dot={{ r: 4 }} activeDot={{ r: 6 }} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Activity feed */}
        <div className="bg-white dark:bg-slate-900 p-5 rounded-xl border border-slate-200/80 dark:border-slate-800/80 shadow-xs flex flex-col md:col-start-2 md:row-start-2 lg:col-start-4 lg:row-start-1 lg:row-span-2 md:min-h-0 md:p-4">
      {needsAttention.length > 0 && (
            <div className="hidden md:block shrink-0 -mx-4 -mt-4 mb-3 overflow-hidden">
              <div className="flex items-center gap-2 px-5 py-3 border-b border-slate-100 dark:border-slate-800 bg-red-50/40 dark:bg-red-950/20">
                <AlertTriangle className="w-4 h-4 text-red-500" />
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">Needs Attention</h2>
                <span className="text-[10px] font-semibold text-red-600 bg-red-100 dark:bg-red-900/30 px-1.5 py-0.5 rounded-full ml-auto">
                  {needsAttention.length}
                </span>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {needsAttention.slice(0, 3).map(item => (
                  <div key={item.key} className="flex items-center justify-between gap-3 px-5 py-2.5">
                    <div className="min-w-0">
                      <span className="block text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">{item.title}</span>
                      <span className={`block text-[10px] font-medium ${item.urgencyRank === 0 ? "text-red-500" : "text-amber-600"}`}>
                        {item.detail} · {formatCurrency(item.amount)}
                      </span>
                    </div>

                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center gap-2 mb-4">
            <Activity className="w-4 h-4 text-brand-500" />
            <h4 className="font-semibold text-slate-800 dark:text-slate-200">Recent Activity Log</h4>
          </div>
          <div className="space-y-4 overflow-y-auto max-h-[240px] md:max-h-none md:min-h-0 pr-1 flex-1">
            {logs.length === 0 ? (
              <div className="text-center text-slate-300 dark:text-slate-600 text-xs py-8">
                No recent activity records.
              </div>
            ) : (
              logs.slice(0, 10).map((log) => (
                <div key={log.id} className="text-xs border-b border-slate-50 dark:border-slate-800/50 pb-2 last:border-b-0">
                  <div className="flex justify-between items-start gap-2">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">{log.action}</span>
                    <span className="text-[10px] text-slate-400 dark:text-slate-500 shrink-0">
                      {new Date(log.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </span>
                  </div>
                  <p className="text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">{log.details}</p>
                </div>
              ))
            )}
          </div>
          <div className="border-t border-slate-50 dark:border-slate-800/50 pt-3 mt-4 text-center">

          </div>
        </div>
      </div>
      </>)}
    </div>
  );
}
