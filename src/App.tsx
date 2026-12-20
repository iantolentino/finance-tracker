import FloatingDock from "./components/FloatingDock";
import React, { useState, useEffect, Suspense } from "react";
import { motion, AnimatePresence, useAnimate } from "motion/react";
import {
  LayoutDashboard,
  CreditCard,
  Calculator,
  Archive,
  FileText,
  Settings as SettingsIcon,
  LogOut,
  Menu,
  X,
  TrendingUp,
  User,
  Lock,
  Eye,
  EyeOff,
  Building,
  ShieldAlert,
  Sun,
  Moon,
  Wallet,
  Plus,
  Search,
  Landmark
} from "lucide-react";

import { api, getAuthToken, setAuthToken, getDisplayName, setDisplayName } from "./api";
import { Customer, Purchase, Payment, Loan, SystemSettings, ActivityLog, BackupRecord, CreditCardEntry } from "./types";
import { confirmDialog, notify } from "./dialogs";

// Components
// Tab chunks are lazy, but preloaded right after login (see effect below):
// on mobile data, a tap that has to wait on a chunk download looked like the
// "first tap does nothing" bug.
const tabLoaders = {
  dashboard: () => import("./components/Dashboard"),
  spaylater: () => import("./components/SPayLater"),
  lending: () => import("./components/Lending"),
  budget: () => import("./components/BudgetTracker"),
  creditcard: () => import("./components/CreditCardTracker"),
  archives: () => import("./components/Archives"),
  reports: () => import("./components/Reports"),
  settings: () => import("./components/Settings"),
};
const Dashboard = React.lazy(tabLoaders.dashboard);
const SPayLater = React.lazy(tabLoaders.spaylater);
const Lending = React.lazy(tabLoaders.lending);
const BudgetTracker = React.lazy(tabLoaders.budget);
const CreditCardTracker = React.lazy(tabLoaders.creditcard);
const Archives = React.lazy(tabLoaders.archives);
const Reports = React.lazy(tabLoaders.reports);
const Settings = React.lazy(tabLoaders.settings);
const QuickLogModal = React.lazy(() => import("./components/QuickLogModal"));
const CreditCardQuickAddModal = React.lazy(() => import("./components/CreditCardQuickAddModal"));
const GlobalSearchModal = React.lazy(() => import("./components/GlobalSearchModal"));

export default function App() {
  // Authentication states
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [isVerifyingAuth, setIsVerifyingAuth] = useState<boolean>(true);
  // Remembered on this device so a phone login is just the password.
  const [loginUsername, setLoginUsername] = useState(() => { try { return localStorage.getItem("pfms-last-username") || ""; } catch { return ""; } });
  const [loginPassword, setLoginPassword] = useState("");
  const [showLoginPass, setShowLoginPass] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [hadRememberedUser] = useState(() => !!loginUsername);
  const [loggingIn, setLoggingIn] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  // Shake the form in place (no remount) so focus and the phone keyboard stay put.
  const [loginFormRef, animateLoginForm] = useAnimate();
  const [displayName, setDisplayNameState] = useState("");

  // System states
  const [currentTab, setCurrentTab] = useState<string>("dashboard");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [quickLogOpen, setQuickLogOpen] = useState(false);
  const [quickLogPreset, setQuickLogPreset] = useState<{ customerId?: string; loanId?: string } | null>(null);
  const [quickAddChoiceOpen, setQuickAddChoiceOpen] = useState(false);
  const [creditCardQuickAddOpen, setCreditCardQuickAddOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchNavTarget, setSearchNavTarget] = useState<{ type: "customer" | "loan"; id: string } | null>(null);

  // Database datasets state
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [loans, setLoans] = useState<Loan[]>([]);
  const [creditCardEntries, setCreditCardEntries] = useState<CreditCardEntry[]>([]);
  const [archives, setArchives] = useState<any[]>([]);
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [settings, setSettings] = useState<SystemSettings>({
    currency: "PHP",
    theme: "dark",
    personalBusinessName: "Personal Finance Management System",
    defaultBillingDate: "15",
    defaultDueDate: "30",
    backupPreference: "manual"
  });
  const [activeCycle, setActiveCycle] = useState<string>("July 2026");
  const [availableCycles, setAvailableCycles] = useState<string[]>(["July 2026"]);

  // Monthly Budget's own calendar month - deliberately independent of
  // activeCycle (SPayLater's billing cycle). Completing or resetting an
  // SPayLater cycle must never reset or reassign Budget data, so Budget is
  // keyed by the real calendar month instead of sharing SPayLater's cycle label.
  const currentMonthLabel = () => {
    const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    const now = new Date();
    return `${MONTH_NAMES[now.getMonth()]} ${now.getFullYear()}`;
  };
  const [budgetMonth, setBudgetMonth] = useState(currentMonthLabel);
  // The installed phone app is rarely closed, so re-check the month whenever it comes back to the foreground.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") setBudgetMonth(currentMonthLabel()); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  // Dynamic theme applier - also keeps the mobile browser/PWA status bar
  // color (theme-color meta tag) in sync, since it's otherwise static and
  // was hardcoded to dark navy, making the app look "stuck dark" at the
  // very top of the screen on mobile even after switching to light mode.
  useEffect(() => {
    if (settings.theme === "dark") {
      document.documentElement.classList.add("dark");
    } else {
      document.documentElement.classList.remove("dark");
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", settings.theme === "dark" ? "#111028" : "#f5f4fb");
  }, [settings.theme]);

  // Activity logs are an audit trail, not something that needs to stay live
  // after every click - fetch fresh only when the Settings tab (which
  // displays them) is actually opened, instead of after every mutation.
  useEffect(() => {
    if (currentTab === "settings" && isAuthenticated) {
      // These administrative lists are not required to draw the dashboard.
      void Promise.allSettled([refreshLogs(), refreshBackups()]);
    }
  }, [currentTab, isAuthenticated]);

  // Archive history can grow large. Do not download it for every login;
  // fetch it only when the user actually visits the Archives screen.
  useEffect(() => {
    if (!isAuthenticated || currentTab !== "settings") return;
    let cancelled = false;
    void api.getArchives()
      .then(items => { if (!cancelled) setArchives(items); })
      .catch(error => { if (!cancelled) console.error("Could not load archives:", error); });
    return () => { cancelled = true; };
  }, [currentTab, isAuthenticated]);

  // Global Session Check
  useEffect(() => {
    const checkAuth = async () => {
      const token = getAuthToken();
      if (!token) {
        setIsVerifyingAuth(false);
        return;
      }
      try {
        const verifyRes = await api.verify(token);
        if (verifyRes.valid) {
          setIsAuthenticated(true);
          setDisplayNameState(getDisplayName() || "");
          await loadAllData();
        } else {
          setAuthToken(null);
          setDisplayName(null);
        }
      } catch (err) {
        setAuthToken(null);
        setDisplayName(null);
      } finally {
        setIsVerifyingAuth(false);
      }
    };

    checkAuth();

    // Listen for auth expiration events from API layer
    const handleAuthExpired = () => {
      setIsAuthenticated(false);
      setDisplayNameState("");
      setCustomers([]);
      setPurchases([]);
      setPayments([]);
      setLoans([]);
      setArchives([]);
      setLogs([]);
      setBackups([]);
    };

    window.addEventListener("auth-expired", handleAuthExpired);
    return () => {
      window.removeEventListener("auth-expired", handleAuthExpired);
    };
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    Object.values(tabLoaders).forEach(load => load().catch(() => { /* retried on navigation */ }));
  }, [isAuthenticated]);

  // Fetch all database records
  const loadAllData = async () => {
    try {
      const [
        cyclesData,
        customersList,
        purchasesList,
        paymentsList,
        loansList,
        creditCardList,
        settingsData
      ] = await Promise.all([
        api.getBillingCycles(),
        api.getCustomers(),
        api.getPurchases(),
        api.getPayments(),
        api.getLoans(),
        api.getCreditCardEntries(),
        api.getSettings()
      ]);

      setActiveCycle(cyclesData.activeCycle);
      setAvailableCycles(cyclesData.cycles);
      setCustomers(customersList);
      setPurchases(purchasesList);
      setPayments(paymentsList);
      setLoans(loansList);
      setCreditCardEntries(creditCardList);
      setSettings({ ...settingsData, theme: (() => { try { return localStorage.getItem("pfms-theme") === "light" ? "light" : "dark"; } catch { return "dark"; } })() });
    } catch (err) {
      console.error("Failed to load records:", err);
    }
  };

  // Login handler
  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loggingIn) return;
    setLoginError("");
    setLoggingIn(true);
    try {
      const loginRes = await api.login(loginUsername, loginPassword);
      if (loginRes.success) {
        try { localStorage.setItem("pfms-last-username", loginUsername); } catch { /* storage may be disabled */ }
        setAuthToken(loginRes.token);
        setDisplayName(loginRes.displayName);
        setDisplayNameState(loginRes.displayName);
        setIsAuthenticated(true);
        await loadAllData();
        setLoginPassword("");
      }
    } catch (err: any) {
      setLoginError(err.message || "Invalid username or password!");
      setLoginPassword("");
      document.getElementById("login-password")?.focus();
      if (loginFormRef.current) animateLoginForm(loginFormRef.current, { x: [0, -8, 8, -5, 5, 0] }, { duration: 0.35 });
    } finally {
      setLoggingIn(false);
    }
  };

  // Logout handler
  const handleLogout = async () => {
    if (await confirmDialog("Are you sure you want to log out of the system?")) {
      setAuthToken(null);
      setDisplayName(null);
      setIsAuthenticated(false);
      setDisplayNameState("");
      setCurrentTab("dashboard");
    }
  };

  // ==========================================
  // CUSTOMERS OPERATIONS
  // ==========================================
  const handleAddCustomer = async (c: Partial<Customer>) => {
    const newCust = await api.createCustomer(c);
    setCustomers(prev => [...prev, newCust]);
    return newCust;
  };

  const handleEditCustomer = async (id: string, c: Partial<Customer>) => {
    const updatedCust = await api.updateCustomer(id, c);
    setCustomers(prev => prev.map(cust => cust.id === id ? updatedCust : cust));
    return updatedCust;
  };

  const handleDeleteCustomer = async (id: string) => {
    const res = await api.deleteCustomer(id);
    if (res.success) {
      setCustomers(prev => prev.filter(c => c.id !== id));
      setPurchases(prev => prev.filter(p => p.customerId !== id));
      setPayments(prev => prev.filter(p => p.customerId !== id));
    }
    return res;
  };

  // Merges a server-recalculated customer (returned alongside purchase/payment
  // writes) into local state, instead of refetching the entire customer list.
  const mergeUpdatedCustomer = (updatedCustomer: Customer | null) => {
    if (!updatedCustomer) return;
    setCustomers(prev => prev.map(c => c.id === updatedCustomer.id ? updatedCustomer : c));
  };

  // ==========================================
  // PURCHASES OPERATIONS
  // ==========================================
  const handleAddPurchase = async (p: Partial<Purchase>) => {
    const { purchase, updatedCustomer } = await api.createPurchase(p);
    setPurchases(prev => [...prev, purchase]);
    mergeUpdatedCustomer(updatedCustomer);
    return purchase;
  };

  const handleEditPurchase = async (id: string, p: Partial<Purchase>) => {
    const { purchase, updatedCustomer } = await api.updatePurchase(id, p);
    setPurchases(prev => prev.map(item => item.id === id ? purchase : item));
    mergeUpdatedCustomer(updatedCustomer);
    return purchase;
  };

  const handleDeletePurchase = async (id: string) => {
    const res = await api.deletePurchase(id);
    if (res.success) {
      setPurchases(prev => prev.filter(item => item.id !== id));
      mergeUpdatedCustomer(res.updatedCustomer);
    }
    return res;
  };

  // ==========================================
  // PAYMENTS OPERATIONS
  // ==========================================
  const handleAddPayment = async (pay: Partial<Payment>) => {
    const { payment, updatedCustomer } = await api.createPayment(pay);
    setPayments(prev => [...prev, payment]);
    mergeUpdatedCustomer(updatedCustomer);
    return payment;
  };

  const handleEditPayment = async (id: string, pay: Partial<Payment>) => {
    const { payment, updatedCustomer } = await api.updatePayment(id, pay);
    setPayments(prev => prev.map(p => p.id === id ? payment : p));
    mergeUpdatedCustomer(updatedCustomer);
    return payment;
  };

  const handleDeletePayment = async (id: string) => {
    const res = await api.deletePayment(id);
    if (res.success) {
      setPayments(prev => prev.filter(p => p.id !== id));
      mergeUpdatedCustomer(res.updatedCustomer);
    }
    return res;
  };

  // ==========================================
  // LENDING / CASH LOANS OPERATIONS
  // ==========================================
  const handleAddLoan = async (loan: Partial<Loan>) => {
    const newLoan = await api.createLoan(loan);
    setLoans(prev => [...prev, newLoan]);
    return newLoan;
  };

  const handleEditLoan = async (id: string, loan: Partial<Loan>) => {
    const updatedLoan = await api.updateLoan(id, loan);
    setLoans(prev => prev.map(l => l.id === id ? updatedLoan : l));
    return updatedLoan;
  };

  const handleDeleteLoan = async (id: string) => {
    const res = await api.deleteLoan(id);
    if (res.success) {
      setLoans(prev => prev.filter(l => l.id !== id));
    }
    return res;
  };

  // Loan Payments
  const handleAddLoanPayment = async (loanId: string, pay: any) => {
    const updatedLoan = await api.createLoanPayment(loanId, pay);
    setLoans(prev => prev.map(l => l.id === loanId ? updatedLoan : l));
    return updatedLoan;
  };

  const handleEditLoanPayment = async (loanId: string, paymentId: string, pay: any) => {
    const updatedLoan = await api.updateLoanPayment(loanId, paymentId, pay);
    setLoans(prev => prev.map(l => l.id === loanId ? updatedLoan : l));
    return updatedLoan;
  };

  const handleDeleteLoanPayment = async (loanId: string, paymentId: string) => {
    const updatedLoan = await api.deleteLoanPayment(loanId, paymentId);
    setLoans(prev => prev.map(l => l.id === loanId ? updatedLoan : l));
    return updatedLoan;
  };

  // ==========================================
  // CREDIT CARD OPERATIONS (a data type distinct from SPayLater/Lending/Budget)
  // ==========================================
  const handleAddCreditCardEntry = async (entry: Partial<CreditCardEntry>) => {
    const newEntry = await api.createCreditCardEntry(entry);
    setCreditCardEntries(prev => [...prev, newEntry]);
    return newEntry;
  };

  const handleEditCreditCardEntry = async (id: string, entry: Partial<CreditCardEntry>) => {
    const updatedEntry = await api.updateCreditCardEntry(id, entry);
    setCreditCardEntries(prev => prev.map(e => e.id === id ? updatedEntry : e));
    return updatedEntry;
  };

  const handleDeleteCreditCardEntry = async (id: string) => {
    const res = await api.deleteCreditCardEntry(id);
    if (res.success) {
      setCreditCardEntries(prev => prev.filter(e => e.id !== id));
    }
    return res;
  };

  // ==========================================
  // QUICK LOG (one entry point for any of the 3 places money gets logged)
  // ==========================================
  const handleQuickLogCustomerPayment = async (customerId: string, amount: number) => {
    return handleAddPayment({
      customerId,
      amountPaid: amount,
      paymentDate: new Date().toISOString().split("T")[0],
      paymentMethod: "Cash",
      notes: "Logged via Quick Log"
    });
  };

  const handleQuickLogLoanPayment = async (loanId: string, amount: number) => {
    return handleAddLoanPayment(loanId, {
      amountPaid: amount,
      paymentDate: new Date().toISOString().split("T")[0],
      paymentMethod: "Cash",
      notes: "Logged via Quick Log"
    });
  };

  const handleQuickLogBudgetExpense = async (allocationId: string, amount: number, itemName: string) => {
    return api.addBudgetExpense({
      month: budgetMonth,
      allocationId,
      itemName,
      amount,
      date: new Date().toISOString().split("T")[0],
      notes: "Logged via Quick Log"
    });
  };

  // Opens Quick Log pre-filled for a specific customer/loan - used by the
  // Dashboard's Needs Attention widget so acting on an overdue record is one tap.
  const openQuickLogFor = (preset: { customerId?: string; loanId?: string }) => {
    setQuickLogPreset(preset);
    setQuickLogOpen(true);
  };

  // Global search result -> switch tab and pre-select that record there.
  const handleSearchSelectCustomer = (customerId: string) => {
    setSearchNavTarget({ type: "customer", id: customerId });
    setCurrentTab("spaylater");
  };

  const handleSearchSelectLoan = (loanId: string) => {
    setSearchNavTarget({ type: "loan", id: loanId });
    setCurrentTab("lending");
  };

  // ==========================================
  // SETTINGS & REFRESHERS
  // ==========================================
  const handleUpdateSettings = async (updated: Partial<SystemSettings>) => {
    const res = await api.updateSettings(updated);
    if (res.success) {
      setSettings(res.settings);
    }
    return res;
  };

  // Optimistic: flips instantly instead of waiting on a network round trip,
  // and reverts with an actual error message if the save fails (the old
  // per-button onClick handlers had no error handling at all - a failed
  // request on a flaky mobile connection just silently did nothing).
  const handleToggleTheme = async () => {
    const nextTheme = settings.theme === "dark" ? "light" : "dark";
    setSettings(prev => ({ ...prev, theme: nextTheme }));
    try { localStorage.setItem("pfms-theme", nextTheme); } catch { /* Storage may be disabled. */ }
    try {
      await handleUpdateSettings({ theme: nextTheme });
    } catch (err: any) {
      setSettings(prev => ({ ...prev, theme: prev.theme === "dark" ? "light" : "dark" }));
      notify(err.message || "Failed to save theme preference - check your connection and try again.", "error");
    }
  };

  const handleChangePassword = async (oldPass: string, newPass: string) => {
    const res = await api.changePassword({ oldPassword: oldPass, newPassword: newPass });
    if (res.success) {
      setAuthToken(res.token);
    }
    return res;
  };

  const handleUpdateDisplayName = async (newDisplayName: string) => {
    const res = await api.updateDisplayName(newDisplayName);
    if (res.success) {
      setAuthToken(res.token);
      setDisplayName(res.displayName);
      setDisplayNameState(res.displayName);
    }
    return res;
  };

  const handleCompleteBillingCycle = async () => {
    const res = await api.completeBillingCycle();
    if (res.success) {
      // Narrower than a full loadAllData() reload - only these actually change
      // when a cycle completes. (Budgets are BudgetTracker's own state, kept
      // in sync there via its activeCycle-dependent fetch effect.)
      const [cyclesData, customersList, purchasesList, paymentsList, archivesList] = await Promise.all([
        api.getBillingCycles(),
        api.getCustomers(),
        api.getPurchases(),
        api.getPayments(),
        api.getArchives()
      ]);
      setActiveCycle(cyclesData.activeCycle);
      setAvailableCycles(cyclesData.cycles);
      setCustomers(customersList);
      setPurchases(purchasesList);
      setPayments(paymentsList);
      setArchives(archivesList);
    }
    return res;
  };

  const handleRestoreArchive = async (id: string) => {
    const res = await api.restoreArchive(id);
    if (res.success) {
      const [cyclesData, customersList, purchasesList, paymentsList, archivesList] = await Promise.all([
        api.getBillingCycles(),
        api.getCustomers(),
        api.getPurchases(),
        api.getPayments(),
        api.getArchives()
      ]);
      setActiveCycle(cyclesData.activeCycle);
      setAvailableCycles(cyclesData.cycles);
      setCustomers(customersList);
      setPurchases(purchasesList);
      setPayments(paymentsList);
      setArchives(archivesList);
    }
    return res;
  };

  const refreshBackups = async () => {
    const backupsList = await api.getBackups();
    setBackups(backupsList);
  };

  const refreshLogs = async () => {
    const logsList = await api.getLogs();
    setLogs(logsList);
  };

  // Verified loader spinner
  if (isVerifyingAuth) {
    return (
      <div className="flex h-dvh w-full flex-col items-center justify-center bg-slate-50 dark:bg-slate-950 gap-4">
        <div className="w-10 h-10 border-4 border-brand-600 border-t-transparent rounded-full animate-spin" />
        <span className="text-sm text-slate-600 dark:text-slate-300">Loading…</span>
      </div>
    );
  }

  // Master login flow
  if (!isAuthenticated) {
    const inputCls = "lg-input w-full pl-11 pr-4 h-[52px] text-base text-white placeholder:text-white/40 bg-transparent";
    return (
      <div className="lg-login flex min-h-dvh w-full items-center justify-center px-5 py-10">
        <motion.div
          initial={{ opacity: 0, y: 15 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full max-w-sm"
        >
          <div className="mb-10 space-y-1.5">
            <div className="lg-glass inline-flex items-center justify-center w-16 h-16 rounded-2xl mb-5">
              <Building className="relative z-10 w-7 h-7 text-white" />
            </div>
            <h2 className="text-[34px] leading-tight font-bold tracking-tight text-white">
              {hadRememberedUser ? "Welcome back" : "PFMS Workspace"}
            </h2>
            <p className="text-[17px] text-white/60">Sign in to your finance tracker</p>
          </div>

          <form ref={loginFormRef} onSubmit={handleLoginSubmit} className="lg-glass rounded-3xl p-[18px] space-y-4">
            <div className="relative z-10">
              <label htmlFor="login-username" className="block text-[13px] font-semibold text-white/70 mx-1 mb-1.5">
                Username
              </label>
              <div className="lg-field relative">
                <User className="absolute left-3.5 top-1/2 -translate-y-1/2 w-[18px] h-[18px] text-white/55 pointer-events-none" />
                <input
                  id="login-username"
                  type="text"
                  required
                  autoComplete="username"
                  autoCapitalize="none"
                  value={loginUsername}
                  onChange={(e) => { setLoginUsername(e.target.value); setLoginError(""); }}
                  placeholder="Your username"
                  className={inputCls}
                />
              </div>
            </div>

            <div className="relative z-10">
              <label htmlFor="login-password" className="block text-[13px] font-semibold text-white/70 mx-1 mb-1.5">
                Password
              </label>
              <div className="lg-field relative">
                <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-[18px] h-[18px] text-white/55 pointer-events-none" />
                <input
                  id="login-password"
                  type={showLoginPass ? "text" : "password"}
                  required
                  autoComplete="current-password"
                  value={loginPassword}
                  onChange={(e) => { setLoginPassword(e.target.value); setLoginError(""); }}
                  onKeyUp={(e) => setCapsLockOn(e.getModifierState("CapsLock"))}
                  autoFocus={!!loginUsername}
                  placeholder="Your password"
                  aria-invalid={!!loginError}
                  className={`${inputCls} pr-12`}
                />
                <button
                  type="button"
                  onClick={() => setShowLoginPass(!showLoginPass)}
                  aria-label={showLoginPass ? "Hide password" : "Show password"}
                  className="lg-eye absolute right-1 top-1/2 -translate-y-1/2 p-3 text-white/55 hover:text-white"
                >
                  {showLoginPass ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                </button>
              </div>
              {capsLockOn && <p className="mt-1.5 mx-1 text-sm text-amber-300">Caps Lock is on</p>}
            </div>

            {loginError && (
              <div role="alert" className="relative z-10 text-sm font-medium text-red-200 bg-red-500/15 px-3.5 py-3 rounded-2xl border border-red-400/30 flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                {loginError}
              </div>
            )}

            <button
              type="submit"
              disabled={loggingIn}
              className="lg-submit relative z-10 w-full h-[54px] mt-2 text-[17px] font-semibold rounded-full active:scale-[.98] disabled:opacity-70"
            >
              {loggingIn ? "Signing in..." : "Sign in"}
            </button>
          </form>
        </motion.div>
      </div>
    );
  }

  // Sidebar Layout definition
  const navItems = [
    { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
    { id: "spaylater", label: "SPayLater Tracker", icon: CreditCard },
    { id: "lending", label: "Lending Portfolio", icon: Calculator },
    { id: "creditcard", label: "Credit Card Tracker", icon: Landmark },
    { id: "budget", label: "Monthly Budget", icon: Wallet },
    { id: "settings", label: "System Settings", icon: SettingsIcon }
  ];

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col lg:flex-row relative">
      {/* Desktop Persistent Sidebar */}
      <aside className="app-sidebar flex-col w-[260px] text-slate-900 dark:text-white shrink-0 border-r border-slate-200 dark:border-slate-800 sticky top-0 h-dvh print:hidden">
        {/* Navigation links */}
        <nav className="flex-1 p-3 pt-6 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setCurrentTab(item.id);
                }}
                className={`ios-nav-item w-full flex items-center gap-3 px-3.5 py-2.5 text-[14px] font-medium transition-all duration-150 ${
                  currentTab === item.id
                    ? "active"
                    : "text-slate-700 dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/5"
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {item.label}
              </button>
            );
          })}
        </nav>

      </aside>

      {/* Mobile Drawer Sidebar */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <motion.aside
            initial={{ x: -260 }}
            animate={{ x: 0 }}
            exit={{ x: -260 }}
            transition={{ type: "tween", duration: 0.2 }}
            className="ios-drawer app-drawer fixed inset-y-0 left-0 w-[260px] text-slate-900 dark:text-white shrink-0 z-50 flex flex-col border-r border-slate-200 dark:border-slate-800 print:hidden h-full shadow-2xl"
          >
            {/* Navigation links */}
            <nav className="flex-1 p-3 pt-6 space-y-1 overflow-y-auto">
              {navItems.filter(item => !["dashboard", "spaylater", "lending"].includes(item.id)).map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      setCurrentTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`ios-nav-item w-full flex items-center gap-3 px-3.5 py-2.5 text-[14px] font-medium transition-all duration-150 ${
                  currentTab === item.id
                    ? "active"
                    : "text-slate-700 dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/5"
                }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    {item.label}
                  </button>
                );
              })}
            </nav>

          </motion.aside>
        )}
      </AnimatePresence>

      {/* Mobile Back-drop - Hide on print */}
      {mobileMenuOpen && (
        <div
          onClick={() => setMobileMenuOpen(false)}
          className="fixed inset-0 bg-black/40 z-[45] app-drawer print:hidden"
        />
      )}

      {/* Main Content canvas view container */}
      <main className="app-main flex-1 p-4 md:px-8 md:pt-8 lg:p-8 overflow-x-hidden min-h-0 print:p-0">
        <AnimatePresence mode="wait">
          <motion.div
            key={currentTab}
            // Fade only: any transform here (even an identity one left after a slide) makes this
            // div the containing block for the pages' position:fixed modals, so they open off-screen.
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="max-w-6xl mx-auto h-full"
          >
            {currentTab !== "settings" && (
              <div className="app-dock flex justify-end -mb-1">
                <button type="button" onClick={() => setCurrentTab("settings")} className="ios-icon-btn" aria-label="Settings" title="Settings">
                  <SettingsIcon className="w-[18px] h-[18px]" />
                </button>
              </div>
            )}
            <Suspense fallback={
              <div className="flex h-64 flex-col items-center justify-center gap-3">
                <div className="w-8 h-8 border-4 border-brand-600 border-t-transparent rounded-full animate-spin" />
              </div>
            }>
            {currentTab === "dashboard" && (
              <Dashboard
                customers={customers}
                purchases={purchases}
                payments={payments}
                loans={loans}
                logs={logs}
                settings={settings}
                activeCycle={activeCycle}
                onNavigate={setCurrentTab}
                onQuickLog={openQuickLogFor}
              />
            )}

            {currentTab === "spaylater" && (
              <SPayLater
                customers={customers}
                purchases={purchases}
                payments={payments}
                settings={settings}
                displayName={displayName}
                activeCycle={activeCycle}
                onAddCustomer={handleAddCustomer}
                onEditCustomer={handleEditCustomer}
                onDeleteCustomer={handleDeleteCustomer}
                onAddPurchase={handleAddPurchase}
                onEditPurchase={handleEditPurchase}
                onDeletePurchase={handleDeletePurchase}
                onAddPayment={handleAddPayment}
                onEditPayment={handleEditPayment}
                onDeletePayment={handleDeletePayment}
                onCompleteBillingCycle={handleCompleteBillingCycle}
                initialSelectedCustomerId={searchNavTarget?.type === "customer" ? searchNavTarget.id : undefined}
                onConsumeInitialSelection={() => setSearchNavTarget(null)}
              />
            )}

            {currentTab === "lending" && (
              <Lending
                loans={loans}
                settings={settings}
                displayName={displayName}
                onAddLoan={handleAddLoan}
                onEditLoan={handleEditLoan}
                onDeleteLoan={handleDeleteLoan}
                onAddLoanPayment={handleAddLoanPayment}
                onEditLoanPayment={handleEditLoanPayment}
                onDeleteLoanPayment={handleDeleteLoanPayment}
                initialSelectedLoanId={searchNavTarget?.type === "loan" ? searchNavTarget.id : undefined}
                onConsumeInitialSelection={() => setSearchNavTarget(null)}
              />
            )}

            {currentTab === "creditcard" && (
              <CreditCardTracker
                entries={creditCardEntries}
                settings={settings}
                onAddEntry={handleAddCreditCardEntry}
                onUpdateSettings={handleUpdateSettings}
                onEditEntry={handleEditCreditCardEntry}
                onDeleteEntry={handleDeleteCreditCardEntry}
              />
            )}

            {currentTab === "budget" && (
              <BudgetTracker
                settings={settings}
                budgetMonth={budgetMonth}
              />
            )}

            
            
            {currentTab === "settings" && (
              <Settings
                settings={settings}
                displayName={displayName}
                logs={logs}
                backups={backups}
                onUpdateSettings={handleUpdateSettings}
                onChangePassword={handleChangePassword}
                onUpdateDisplayName={handleUpdateDisplayName}
                onRefreshBackups={refreshBackups}
                onRefreshLogs={refreshLogs}
                onToggleTheme={handleToggleTheme}
                onLogout={handleLogout}
                archivesView={<Archives
                archives={archives}
                settings={settings}
                onRestoreArchive={handleRestoreArchive}
              />}
                reportsView={<Reports
                customers={customers}
                purchases={purchases}
                payments={payments}
                loans={loans}
                settings={settings}
                activeCycle={activeCycle}
              />}
              />
            )}
            </Suspense>
          </motion.div>
        </AnimatePresence>
      </main>

      {/* Quick Log FAB - desktop only; mobile gets the elevated center button in the bottom nav below */}
      <button
        type="button"
        onClick={() => setQuickAddChoiceOpen(true)}
        title="Log Money"
        className="hidden lg:flex fixed bottom-5 right-5 z-40 w-14 h-14 rounded-full bg-brand-600 hover:bg-brand-700 text-white shadow-lg shadow-brand-600/30 items-center justify-center transition print:hidden"
      >
        <Plus className="w-6 h-6" />
      </button>

      {/* Mobile Bottom Navigation - 1 tap to switch between the most-used
          tabs instead of hamburger-then-drawer, plus the Quick Log action
          front and center. "More" reuses the existing drawer for the rest.
          Hidden while the mobile drawer is open - otherwise this fixed bar
          visually overlaps the drawer's own bottom content (e.g. Logout). */}
      {!mobileMenuOpen && (
        <div className="app-dock">
          <FloatingDock currentTab={currentTab} onSelect={setCurrentTab} />
        </div>
      )}

      {/* Quick Add choice sheet - pick between logging a payment against an
          existing customer/loan/budget category, or a fresh Credit Card charge. */}
      {quickAddChoiceOpen && (
        <div
          onClick={() => setQuickAddChoiceOpen(false)}
          className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <motion.div
            role="dialog" aria-modal="true" aria-label="Quick actions"
            onClick={(e) => e.stopPropagation()}
            initial={{ opacity: 0, y: 40 }}
            animate={{ opacity: 1, y: 0 }}
            className="w-full sm:max-w-sm bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2 max-h-[85dvh] overflow-y-auto"
          >
            <div className="flex justify-between items-center px-1 pb-1"><h2 className="text-sm font-bold text-slate-900 dark:text-white">What would you like to add?</h2><button type="button" onClick={() => setQuickAddChoiceOpen(false)} aria-label="Close quick actions" className="min-h-11 min-w-11 flex items-center justify-center rounded-lg text-slate-600 dark:text-slate-300"><X className="w-5 h-5" /></button></div>
            <button
              onClick={() => { setQuickAddChoiceOpen(false); setQuickLogOpen(true); }}
              className="w-full min-h-12 flex items-center gap-3 px-4 py-3 rounded-xl text-left text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition"
            >
              <Wallet className="w-4 h-4 text-brand-600 dark:text-brand-400" />
              <span className="text-xs font-semibold">Log Payment (SPayLater, Loan, or Budget)</span>
            </button>
            <button
              onClick={() => { setQuickAddChoiceOpen(false); setCurrentTab("spaylater"); }}
              className="w-full min-h-12 flex items-center gap-3 px-4 py-3 rounded-xl text-left text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition"
            >
              <Plus className="w-5 h-5 text-brand-600 dark:text-brand-400" />
              <span className="text-sm font-semibold">Add Purchase <span className="block text-xs font-normal text-slate-500">Choose a customer in SPayLater</span></span>
            </button>
            <button
              onClick={() => { setQuickAddChoiceOpen(false); setCurrentTab("budget"); }}
              className="w-full min-h-12 flex items-center gap-3 px-4 py-3 rounded-xl text-left text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition"
            >
              <Wallet className="w-5 h-5 text-brand-600 dark:text-brand-400" />
              <span className="text-sm font-semibold">Log Expense <span className="block text-xs font-normal text-slate-500">Open monthly budget</span></span>
            </button>
            <button
              onClick={() => { setQuickAddChoiceOpen(false); setCreditCardQuickAddOpen(true); }}
              className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-left text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition"
            >
              <Landmark className="w-4 h-4 text-brand-600 dark:text-brand-400" />
              <span className="text-xs font-semibold">Credit Card Charge</span>
            </button>
            <button onClick={() => { setQuickAddChoiceOpen(false); setCurrentTab("lending"); }} className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-left text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition">
              <Landmark className="w-4 h-4 text-brand-600 dark:text-brand-400" />
              <span className="text-xs font-semibold">Grant Cash Loan</span>
            </button>
          </motion.div>
        </div>
      )}

      {creditCardQuickAddOpen && (
        <Suspense fallback={null}>
          <CreditCardQuickAddModal
            onClose={() => setCreditCardQuickAddOpen(false)}
            settings={settings}
            onAddEntry={handleAddCreditCardEntry}
          />
        </Suspense>
      )}

      {quickLogOpen && (
        <Suspense fallback={null}>
          <QuickLogModal
            onClose={() => { setQuickLogOpen(false); setQuickLogPreset(null); }}
            customers={customers}
            loans={loans}
            budgetMonth={budgetMonth}
            settings={settings}
            onLogCustomerPayment={handleQuickLogCustomerPayment}
            onLogLoanPayment={handleQuickLogLoanPayment}
            onLogBudgetExpense={handleQuickLogBudgetExpense}
            initialCustomerId={quickLogPreset?.customerId}
            initialLoanId={quickLogPreset?.loanId}
          />
        </Suspense>
      )}

      {searchOpen && (
        <Suspense fallback={null}>
          <GlobalSearchModal
            onClose={() => setSearchOpen(false)}
            customers={customers}
            loans={loans}
            onSelectCustomer={handleSearchSelectCustomer}
            onSelectLoan={handleSearchSelectLoan}
          />
        </Suspense>
      )}
    </div>
  );
}
