import "dotenv/config";
import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import seedData from "../spaylater_import.json" with { type: "json" };
import {
  readDb, writeDb, writeDbBatch, listBackups, readBackup, writeBackup, deleteBackup,
  runWithAccount, findAccountByUsername, findAccountById, updateAccountPassword, updateAccountDisplayName
} from "./postgresStore.js";
import { owedAmount, unpaidRows, OLD_PAID } from "../src/schedule.js";

export const app = express();

function requireSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("Missing required environment variable: SESSION_SECRET");
  return secret;
}

// ==========================================
// DEFAULTS (used when a data file doesn't exist yet in the GitHub repo)
// ==========================================

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];

function currentCycleLabel(): string {
  const now = new Date();
  return `${MONTH_NAMES[now.getMonth()]} ${now.getFullYear()}`;
}

function defaultBillingCycles() {
  const label = currentCycleLabel();
  return { activeCycle: label, cycles: [label] };
}

const DEFAULT_SETTINGS = {
  currency: "PHP",
  theme: "light",
  personalBusinessName: "Personal Finance Management System",
  defaultBillingDate: "15",
  defaultDueDate: "30",
  backupPreference: "manual"
};

function defaultActivityLogs() {
  return [
    {
      id: "log-init",
      action: "System Initialized",
      details: "Personal Finance Management System successfully started.",
      timestamp: new Date().toISOString()
    }
  ];
}

// ==========================================
// HELPERS
// ==========================================

// Parses a numeric field on update, keeping the existing value only when the
// field is genuinely absent - unlike `parseFloat(x) || existing`, this lets
// a value be edited down to 0 instead of silently reverting.
const numOrExisting = (value: any, existing: number): number => {
  if (value === undefined) return existing;
  const n = parseFloat(value);
  return Number.isNaN(n) ? existing : n;
};

// Wraps an async route handler so thrown errors / rejected promises reach
// Express's error middleware instead of crashing the function or hanging.
const h = (fn: express.RequestHandler): express.RequestHandler => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

const addLog = async (action: string, details: string) => {
  const logs = await readDb("activity_logs.json", defaultActivityLogs());
  const newLog = {
    id: "log-" + Date.now() + "-" + Math.random().toString(36).substr(2, 4),
    action,
    details,
    timestamp: new Date().toISOString()
  };
  logs.unshift(newLog);
  await writeDb("activity_logs.json", logs.slice(0, 100));
};

// Create a bundled system backup
const createSystemBackup = async (isAuto = false) => {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const prefix = isAuto ? "auto_" : "manual_";
  const dateString = new Date().toISOString().split("T")[0];
  const filename = `${prefix}${dateString}_${timestamp.substring(11, 19).replace(/-/g, "")}.json`;

  const [settings, billingCycles, customers, purchases, payments, loans, budgets, creditCardEntries, archives, activityLogs] =
    await Promise.all([
      readDb("settings.json", DEFAULT_SETTINGS),
      readDb("billing_cycles.json", defaultBillingCycles()),
      readDb("customers.json", []),
      readDb("purchases.json", []),
      readDb("payments.json", []),
      readDb("loans.json", []),
      readDb("budgets.json", []),
      readDb("credit_card_entries.json", []),
      readDb("archives.json", []),
      readDb("activity_logs.json", defaultActivityLogs())
    ]);

  const backupData = {
    timestamp: new Date().toISOString(),
    type: isAuto ? "automatic" : "manual",
    settings,
    billingCycles,
    customers,
    purchases,
    payments,
    loans,
    budgets,
    creditCardEntries,
    archives,
    activityLogs
  };

  await writeBackup(filename, backupData, isAuto ? "automatic" : "manual");
  console.log(`Backup created: ${filename}`);
};

// Auto backup helper: once per day, if settings.backupPreference !== "disabled".
// Runs on login only (not on every write) to keep the daily-backup feature
// from adding extra latency to every single write request.
const checkAndTriggerAutoBackup = async () => {
  const settings = await readDb("settings.json", DEFAULT_SETTINGS);
  if (settings.backupPreference === "disabled") return;

  const autoBackups = (await listBackups()).filter(b => b.type === "automatic");

  let runBackup = false;
  if (autoBackups.length === 0) {
    runBackup = true;
  } else {
    // listBackups() returns newest first
    const latestDate = new Date(autoBackups[0].createdAt);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    latestDate.setHours(0, 0, 0, 0);

    if (today.getTime() > latestDate.getTime()) {
      runBackup = true;
    }
  }

  if (runBackup) {
    await createSystemBackup(true);
  }
};

// Middleware
app.use(express.json());

// Session token verification middleware. Decodes the JWT, then runs the rest
// of the request inside an AsyncLocalStorage account context so every
// readDb/writeDb call below is implicitly scoped to this account - route
// handlers never need to pass an accountId around explicitly.
const verifyToken: express.RequestHandler = (req, res, next) => {
  let token: string | undefined;

  const authHeader = req.headers.authorization;
  if (authHeader) {
    token = authHeader.split(" ")[1];
  } else if (req.query.token) {
    token = req.query.token as string;
  }

  if (!token) {
    res.status(401).json({ error: "No authorization token provided" });
    return;
  }

  let payload: { accountId: string; displayName: string };
  try {
    payload = jwt.verify(token, requireSessionSecret()) as any;
  } catch {
    res.status(403).json({ error: "Invalid or expired session token" });
    return;
  }

  runWithAccount(payload.accountId, async () => {
    (req as any).accountId = payload.accountId;
    (req as any).displayName = payload.displayName;
    next();
  }).catch(next);
};

// ==========================================
// API ENDPOINTS
// ==========================================

// 1. AUTHENTICATION API
app.post("/api/auth/login", h(async (req, res) => {
  const { username, password } = req.body;
  const account = username ? await findAccountByUsername(username) : null;
  const valid = account && password && await bcrypt.compare(password, account.passwordHash);

  if (!valid || !account) {
    if (account) {
      await runWithAccount(account.id, () => addLog("Failed Login", "An unauthorized login attempt was blocked."));
    }
    return res.status(401).json({ error: "Invalid username or password" });
  }

  const token = jwt.sign({ accountId: account.id, displayName: account.displayName }, requireSessionSecret(), { expiresIn: "90d" });

  await runWithAccount(account.id, async () => {
    await addLog("User Login", `${account.displayName} logged into the system.`);
    // Awaited (not fire-and-forget): on serverless, work left running after the
    // response is sent isn't guaranteed to finish. Never fail the login on backup issues.
    await checkAndTriggerAutoBackup().catch(err => console.error("Auto-backup check failed:", err));
  });

  res.json({ success: true, token, displayName: account.displayName });
}));

app.post("/api/auth/verify", h(async (req, res) => {
  const { token } = req.body;
  try {
    jwt.verify(token, requireSessionSecret());
    res.json({ valid: true });
  } catch {
    res.json({ valid: false });
  }
}));

app.post("/api/auth/change-password", verifyToken, h(async (req, res) => {
  const { oldPassword, newPassword } = req.body;
  const accountId = (req as any).accountId as string;
  const account = await findAccountById(accountId);

  if (!account || !(await bcrypt.compare(oldPassword, account.passwordHash))) {
    return res.status(400).json({ error: "Incorrect current password" });
  }

  const newHash = await bcrypt.hash(newPassword, 10);
  await updateAccountPassword(accountId, newHash);
  await addLog("Password Changed", "Password was successfully updated.");

  const token = jwt.sign({ accountId, displayName: account.displayName }, requireSessionSecret(), { expiresIn: "90d" });
  res.json({ success: true, token });
}));

app.put("/api/auth/display-name", verifyToken, h(async (req, res) => {
  const { displayName } = req.body;
  const accountId = (req as any).accountId as string;

  if (!displayName || !displayName.trim()) {
    return res.status(400).json({ error: "Display name cannot be empty." });
  }

  const account = await findAccountById(accountId);
  if (!account) {
    return res.status(404).json({ error: "Account not found." });
  }

  const trimmedName = displayName.trim();
  await updateAccountDisplayName(accountId, trimmedName);
  await addLog("Profile Updated", `Display name changed to "${trimmedName}".`);

  // Re-sign the token since displayName is embedded in it.
  const token = jwt.sign({ accountId, displayName: trimmedName }, requireSessionSecret(), { expiresIn: "90d" });
  res.json({ success: true, token, displayName: trimmedName });
}));

// 2. SETTINGS API
app.get("/api/settings", verifyToken, h(async (req, res) => {
  res.json(await readDb("settings.json", DEFAULT_SETTINGS));
}));

app.put("/api/settings", verifyToken, h(async (req, res) => {
  const updatedSettings = req.body;
  const currentSettings = await readDb("settings.json", DEFAULT_SETTINGS);
  const finalSettings = { ...currentSettings, ...updatedSettings };

  await writeDb("settings.json", finalSettings);
  await addLog("Settings Updated", "System configurations have been updated.");
  res.json({ success: true, settings: finalSettings });
}));

// 3. BILLING CYCLES API
app.get("/api/billing-cycles", verifyToken, h(async (req, res) => {
  res.json(await readDb("billing_cycles.json", defaultBillingCycles()));
}));

// Complete Payment & Archive current cycle
app.post("/api/billing-cycles/complete", verifyToken, h(async (req, res) => {
  const billingCycleData = await readDb("billing_cycles.json", defaultBillingCycles());
  const activeCycle = billingCycleData.activeCycle;

  const [customers, purchases, payments, archives] = await Promise.all([
    readDb("customers.json", []),
    readDb("purchases.json", []),
    readDb("payments.json", []),
    readDb("archives.json", [])
  ]);

  const newArchive = {
    id: "arch-" + Date.now(),
    cycle: activeCycle,
    archivedAt: new Date().toISOString(),
    data: {
      customers: customers.filter((c: any) => c.billingCycle === activeCycle),
      purchases: purchases.filter((p: any) => p.billingCycle === activeCycle),
      payments: payments.filter((py: any) => py.billingCycle === activeCycle)
    }
  };

  archives.push(newArchive);
  await writeDb("archives.json", archives);

  const parts = activeCycle.split(" ");
  let monthIndex = MONTH_NAMES.indexOf(parts[0]);
  let year = parseInt(parts[1], 10);

  monthIndex++;
  if (monthIndex > 11) {
    monthIndex = 0;
    year++;
  }
  const nextCycle = `${MONTH_NAMES[monthIndex]} ${year}`;

  const activeCustomers = customers.map((c: any) => {
    const customerPurchases = purchases.filter((p: any) => p.customerId === c.id && p.billingCycle === activeCycle);
    const customerPayments = payments.filter((p: any) => p.customerId === c.id && p.billingCycle === activeCycle);

    const totalPurchases = customerPurchases.reduce((sum: number, p: any) => sum + owedAmount(p), 0);
    const totalPayments = customerPayments.reduce((sum: number, p: any) => sum + p.amountPaid, 0);
    const remainingBalance = totalPurchases - totalPayments;

    return {
      ...c,
      billingCycle: nextCycle,
      status: remainingBalance > 0 ? "Active" : "Fully Paid",
      carriedOverBalance: remainingBalance,
      notes: remainingBalance > 0
        ? `${c.notes || ""}\n[Carried over ${remainingBalance} PHP from ${activeCycle}]`.trim()
        : c.notes
    };
  });

  const remainingPurchases = purchases.filter((p: any) => p.billingCycle !== activeCycle);
  const remainingPayments = payments.filter((p: any) => p.billingCycle !== activeCycle);

  billingCycleData.activeCycle = nextCycle;
  if (!billingCycleData.cycles.includes(nextCycle)) {
    billingCycleData.cycles.push(nextCycle);
  }

  // Monthly Budget is intentionally NOT touched here - it's keyed by its own
  // calendar month (see budgetMonth on the frontend), never by SPayLater's
  // billing cycle, so completing/archiving an SPayLater cycle can never
  // reset, mutate, or otherwise affect Budget data.
  await writeDbBatch([
    ["customers.json", activeCustomers],
    ["purchases.json", remainingPurchases],
    ["payments.json", remainingPayments],
    ["billing_cycles.json", billingCycleData]
  ]);

  await addLog("Billing Cycle Completed", `Archived cycle ${activeCycle}. Shifted active workspace to ${nextCycle}.`);
  res.json({ success: true, nextCycle });
}));

// 4. CUSTOMERS API
app.get("/api/customers", verifyToken, h(async (req, res) => {
  res.json(await readDb("customers.json", []));
}));

app.post("/api/customers", verifyToken, h(async (req, res) => {
  const [customers, billingCycleData] = await Promise.all([
    readDb("customers.json", []),
    readDb("billing_cycles.json", defaultBillingCycles())
  ]);

  const newCustomer = {
    id: "cust-" + Date.now(),
    fullName: req.body.fullName,
    contactNumber: req.body.contactNumber || "",
    messengerLink: req.body.messengerLink || "",
    notes: req.body.notes || "",
    status: req.body.status || "Active",
    carriedOverBalance: req.body.carriedOverBalance || 0,
    billingCycle: billingCycleData.activeCycle,
    createdAt: new Date().toISOString()
  };

  customers.push(newCustomer);
  await writeDb("customers.json", customers);

  await addLog("Customer Added", `Added new customer: ${newCustomer.fullName}`);
  res.json(newCustomer);
}));

app.put("/api/customers/:id", verifyToken, h(async (req, res) => {
  const customers = await readDb("customers.json", []);
  const index = customers.findIndex((c: any) => c.id === req.params.id);

  if (index === -1) {
    return res.status(404).json({ error: "Customer not found" });
  }

  customers[index] = {
    ...customers[index],
    ...req.body
  };

  await writeDb("customers.json", customers);
  await addLog("Customer Updated", `Updated customer profile: ${customers[index].fullName}`);
  res.json(customers[index]);
}));

app.delete("/api/customers/:id", verifyToken, h(async (req, res) => {
  let customers = await readDb("customers.json", []);
  const customer = customers.find((c: any) => c.id === req.params.id);

  if (!customer) {
    return res.status(404).json({ error: "Customer not found" });
  }

  customers = customers.filter((c: any) => c.id !== req.params.id);

  let [purchases, payments] = await Promise.all([
    readDb("purchases.json", []),
    readDb("payments.json", [])
  ]);
  purchases = purchases.filter((p: any) => p.customerId !== req.params.id);
  payments = payments.filter((p: any) => p.customerId !== req.params.id);

  await writeDbBatch([
    ["customers.json", customers],
    ["purchases.json", purchases],
    ["payments.json", payments]
  ]);

  await addLog("Customer Deleted", `Removed customer: ${customer.fullName} and cleared active purchases/payments.`);
  res.json({ success: true });
}));

// 5. PURCHASES API
app.get("/api/purchases", verifyToken, h(async (req, res) => {
  res.json(await readDb("purchases.json", []));
}));

app.post("/api/purchases", verifyToken, h(async (req, res) => {
  const [purchases, billingCycleData] = await Promise.all([
    readDb("purchases.json", []),
    readDb("billing_cycles.json", defaultBillingCycles())
  ]);

  const months = parseInt(req.body.installmentMonths, 10) || 0;
  const paidBefore = Math.max(0, Math.min(months - 1, parseInt(req.body.monthsPaidBefore, 10) || 0));

  const newPurchase = {
    id: "purch-" + Date.now(),
    customerId: req.body.customerId,
    itemName: req.body.itemName,
    description: req.body.description || "",
    quantity: parseInt(req.body.quantity, 10) || 1,
    purchaseDate: req.body.purchaseDate || new Date().toISOString().split("T")[0],
    originalCost: parseFloat(req.body.originalCost) || 0,
    totalAmount: parseFloat(req.body.totalAmount) || 0,
    dueDate: req.body.dueDate || "",
    installmentMonths: months,
    ...(paidBefore > 0 && {
      installmentsPaid: paidBefore,
      paidMonths: Object.fromEntries(Array.from({ length: paidBefore }, (_, i) => [i, OLD_PAID]))
    }),
    priceNote: String(req.body.priceNote || ""),
    remarks: req.body.remarks || "",
    billingCycle: billingCycleData.activeCycle
  };

  purchases.push(newPurchase);
  await writeDb("purchases.json", purchases);

  const updatedCustomer = await updateCustomerStatus(newPurchase.customerId);

  await addLog("Purchase Added", `Added purchase: ${newPurchase.itemName} for amount ${newPurchase.totalAmount} PHP`);
  res.json({ purchase: newPurchase, updatedCustomer });
}));

app.put("/api/purchases/:id", verifyToken, h(async (req, res) => {
  const purchases = await readDb("purchases.json", []);
  const index = purchases.findIndex((p: any) => p.id === req.params.id);

  if (index === -1) {
    return res.status(404).json({ error: "Purchase not found" });
  }

  const customerId = purchases[index].customerId;
  purchases[index] = {
    ...purchases[index],
    ...req.body,
    originalCost: numOrExisting(req.body.originalCost, purchases[index].originalCost),
    totalAmount: numOrExisting(req.body.totalAmount, purchases[index].totalAmount),
    quantity: numOrExisting(req.body.quantity, purchases[index].quantity)
  };

  await writeDb("purchases.json", purchases);
  const updatedCustomer = await updateCustomerStatus(customerId);

  await addLog("Purchase Updated", `Updated purchase: ${purchases[index].itemName}`);
  res.json({ purchase: purchases[index], updatedCustomer });
}));

app.delete("/api/purchases/:id", verifyToken, h(async (req, res) => {
  let purchases = await readDb("purchases.json", []);
  const purchase = purchases.find((p: any) => p.id === req.params.id);

  if (!purchase) {
    return res.status(404).json({ error: "Purchase not found" });
  }

  purchases = purchases.filter((p: any) => p.id !== req.params.id);
  await writeDb("purchases.json", purchases);
  const updatedCustomer = await updateCustomerStatus(purchase.customerId);

  await addLog("Purchase Deleted", `Deleted purchase item: ${purchase.itemName}`);
  res.json({ success: true, updatedCustomer });
}));

// 6. PAYMENTS API
app.get("/api/payments", verifyToken, h(async (req, res) => {
  res.json(await readDb("payments.json", []));
}));

app.post("/api/payments", verifyToken, h(async (req, res) => {
  const [payments, billingCycleData] = await Promise.all([
    readDb("payments.json", []),
    readDb("billing_cycles.json", defaultBillingCycles())
  ]);

  const newPayment = {
    id: "pay-" + Date.now(),
    customerId: req.body.customerId,
    paymentDate: req.body.paymentDate || new Date().toISOString().split("T")[0],
    amountPaid: parseFloat(req.body.amountPaid) || 0,
    paymentMethod: req.body.paymentMethod || "GCash",
    notes: req.body.notes || "",
    billingCycle: billingCycleData.activeCycle
  };

  payments.push(newPayment);
  await writeDb("payments.json", payments);

  const updatedCustomer = await updateCustomerStatus(newPayment.customerId);

  await addLog("Payment Recorded", `Recorded payment: ${newPayment.amountPaid} PHP via ${newPayment.paymentMethod}`);
  res.json({ payment: newPayment, updatedCustomer });
}));

app.put("/api/payments/:id", verifyToken, h(async (req, res) => {
  const payments = await readDb("payments.json", []);
  const index = payments.findIndex((p: any) => p.id === req.params.id);

  if (index === -1) {
    return res.status(404).json({ error: "Payment not found" });
  }

  const customerId = payments[index].customerId;
  payments[index] = {
    ...payments[index],
    ...req.body,
    amountPaid: numOrExisting(req.body.amountPaid, payments[index].amountPaid)
  };

  await writeDb("payments.json", payments);
  const updatedCustomer = await updateCustomerStatus(customerId);

  await addLog("Payment Updated", `Updated payment record: ${payments[index].amountPaid} PHP`);
  res.json({ payment: payments[index], updatedCustomer });
}));

app.delete("/api/payments/:id", verifyToken, h(async (req, res) => {
  let payments = await readDb("payments.json", []);
  const payment = payments.find((p: any) => p.id === req.params.id);

  if (!payment) {
    return res.status(404).json({ error: "Payment not found" });
  }

  payments = payments.filter((p: any) => p.id !== req.params.id);
  await writeDb("payments.json", payments);
  const updatedCustomer = await updateCustomerStatus(payment.customerId);

  await addLog("Payment Deleted", `Removed payment record of ${payment.amountPaid} PHP`);
  res.json({ success: true, updatedCustomer });
}));

// Helper to auto update customer status. Returns the updated customer so
// callers can merge it into a response instead of the frontend having to
// refetch the entire customer list after every purchase/payment write.
const updateCustomerStatus = async (customerId: string): Promise<any> => {
  const [customers, purchases, payments] = await Promise.all([
    readDb("customers.json", []),
    readDb("purchases.json", []),
    readDb("payments.json", [])
  ]);

  const custIndex = customers.findIndex((c: any) => c.id === customerId);
  if (custIndex === -1) return null;

  const customer = customers[custIndex];
  const cycle = customer.billingCycle;

  const custPurchases = purchases.filter((p: any) => p.customerId === customerId && p.billingCycle === cycle);
  const custPayments = payments.filter((p: any) => p.customerId === customerId && p.billingCycle === cycle);

  const totalPurchases = custPurchases.reduce((sum: number, p: any) => sum + owedAmount(p), 0) + (customer.carriedOverBalance || 0);
  const totalPayments = custPayments.reduce((sum: number, p: any) => sum + p.amountPaid, 0);

  const remaining = totalPurchases - totalPayments;
  const today = new Date().toISOString().split("T")[0];

  if (remaining <= 0) {
    customers[custIndex].status = "Fully Paid";
  } else {
    const isOverdue = custPurchases.some((p: any) => p.dueDate && unpaidRows(p).some(r => r.due < today));
    customers[custIndex].status = isOverdue ? "Overdue" : "Active";
  }

  await writeDb("customers.json", customers);
  return customers[custIndex];
};

// 7. LENDING MANAGEMENT API
app.get("/api/loans", verifyToken, h(async (req, res) => {
  res.json(await readDb("loans.json", []));
}));

app.post("/api/loans", verifyToken, h(async (req, res) => {
  const loans = await readDb("loans.json", []);

  const newLoan = {
    id: "loan-" + Date.now(),
    borrowerName: req.body.borrowerName,
    contactNumber: req.body.contactNumber || "",
    address: req.body.address || "",
    principalAmount: parseFloat(req.body.principalAmount) || 0,
    loanDate: req.body.loanDate || new Date().toISOString().split("T")[0],
    dueDate: req.body.dueDate || "",
    paymentSchedule: req.body.paymentSchedule || "On Due Date",
    interestType: req.body.interestType || "Fixed Amount",
    interestValue: parseFloat(req.body.interestValue) || 0,
    status: req.body.status || "Active",
    notes: req.body.notes || "",
    ...(req.body.termMonths ? {
      termMonths: parseInt(req.body.termMonths, 10) || 0,
      monthlyRate: parseFloat(req.body.monthlyRate) || 0,
      method: req.body.method === "reducing" ? "reducing" : "flat",
      paidMonths: {}
    } : {}),
    payments: [],
    createdAt: new Date().toISOString()
  };

  loans.push(newLoan);
  await writeDb("loans.json", loans);

  await addLog("Loan Created", `Granted cash loan to: ${newLoan.borrowerName} for ${newLoan.principalAmount} PHP`);
  res.json(newLoan);
}));

app.put("/api/loans/:id", verifyToken, h(async (req, res) => {
  const loans = await readDb("loans.json", []);
  const index = loans.findIndex((l: any) => l.id === req.params.id);

  if (index === -1) {
    return res.status(404).json({ error: "Loan record not found" });
  }

  loans[index] = {
    ...loans[index],
    ...req.body,
    principalAmount: numOrExisting(req.body.principalAmount, loans[index].principalAmount),
    interestValue: numOrExisting(req.body.interestValue, loans[index].interestValue)
  };

  recalculateLoanStatus(loans[index]);

  await writeDb("loans.json", loans);
  await addLog("Loan Updated", `Updated loan details for: ${loans[index].borrowerName}`);
  res.json(loans[index]);
}));

app.delete("/api/loans/:id", verifyToken, h(async (req, res) => {
  let loans = await readDb("loans.json", []);
  const loan = loans.find((l: any) => l.id === req.params.id);

  if (!loan) {
    return res.status(404).json({ error: "Loan not found" });
  }

  loans = loans.filter((l: any) => l.id !== req.params.id);
  await writeDb("loans.json", loans);

  await addLog("Loan Deleted", `Removed loan profile of: ${loan.borrowerName}`);
  res.json({ success: true });
}));

// Loan payments routes
app.post("/api/loans/:id/payments", verifyToken, h(async (req, res) => {
  const loans = await readDb("loans.json", []);
  const index = loans.findIndex((l: any) => l.id === req.params.id);

  if (index === -1) {
    return res.status(404).json({ error: "Loan record not found" });
  }

  const newPayment = {
    id: "loan-pay-" + Date.now(),
    paymentDate: req.body.paymentDate || new Date().toISOString().split("T")[0],
    amountPaid: parseFloat(req.body.amountPaid) || 0,
    paymentMethod: req.body.paymentMethod || "Cash",
    notes: req.body.notes || ""
  };

  loans[index].payments.push(newPayment);
  recalculateLoanStatus(loans[index]);

  await writeDb("loans.json", loans);
  await addLog("Loan Payment Recorded", `Recorded payment of ${newPayment.amountPaid} PHP from ${loans[index].borrowerName}`);
  res.json(loans[index]);
}));

app.put("/api/loans/:loanId/payments/:paymentId", verifyToken, h(async (req, res) => {
  const loans = await readDb("loans.json", []);
  const lIndex = loans.findIndex((l: any) => l.id === req.params.loanId);

  if (lIndex === -1) {
    return res.status(404).json({ error: "Loan not found" });
  }

  const pIndex = loans[lIndex].payments.findIndex((p: any) => p.id === req.params.paymentId);
  if (pIndex === -1) {
    return res.status(404).json({ error: "Payment not found" });
  }

  loans[lIndex].payments[pIndex] = {
    ...loans[lIndex].payments[pIndex],
    ...req.body,
    amountPaid: numOrExisting(req.body.amountPaid, loans[lIndex].payments[pIndex].amountPaid)
  };

  recalculateLoanStatus(loans[lIndex]);
  await writeDb("loans.json", loans);
  await addLog("Loan Payment Updated", `Updated loan payment record for ${loans[lIndex].borrowerName}`);
  res.json(loans[lIndex]);
}));

app.delete("/api/loans/:loanId/payments/:paymentId", verifyToken, h(async (req, res) => {
  const loans = await readDb("loans.json", []);
  const lIndex = loans.findIndex((l: any) => l.id === req.params.loanId);

  if (lIndex === -1) {
    return res.status(404).json({ error: "Loan not found" });
  }

  loans[lIndex].payments = loans[lIndex].payments.filter((p: any) => p.id !== req.params.paymentId);
  recalculateLoanStatus(loans[lIndex]);
  await writeDb("loans.json", loans);
  await addLog("Loan Payment Deleted", `Deleted loan payment record for ${loans[lIndex].borrowerName}`);
  res.json(loans[lIndex]);
}));

// ==========================================
// 7.5. CREDIT CARD API
// ==========================================
// A distinct data type/module - stored in its own "credit_card_entries.json"
// key, never mixed with SPayLater, Lending, or Budget data. Each entry is a
// single charge made on the personal credit card, on behalf of a named
// person, categorized for tracking.

app.get("/api/credit-card", verifyToken, h(async (req, res) => {
  res.json(await readDb("credit_card_entries.json", []));
}));

app.post("/api/credit-card", verifyToken, h(async (req, res) => {
  const entries = await readDb("credit_card_entries.json", []);

  const newEntry = {
    id: "cc-" + Date.now(),
    personName: req.body.personName || "",
    itemName: req.body.itemName || "",
    category: req.body.category || "Other",
    amount: parseFloat(req.body.amount) || 0,
    date: req.body.date || new Date().toISOString().split("T")[0],
    notes: req.body.notes || "",
    createdAt: new Date().toISOString()
  };

  entries.push(newEntry);
  await writeDb("credit_card_entries.json", entries);

  await addLog("Credit Card Charge Logged", `Logged ${newEntry.amount} PHP charge for ${newEntry.personName || "unspecified"}: ${newEntry.itemName}`);
  res.json(newEntry);
}));

app.put("/api/credit-card/:id", verifyToken, h(async (req, res) => {
  const entries = await readDb("credit_card_entries.json", []);
  const index = entries.findIndex((e: any) => e.id === req.params.id);

  if (index === -1) {
    return res.status(404).json({ error: "Credit card entry not found" });
  }

  entries[index] = {
    ...entries[index],
    ...req.body,
    amount: numOrExisting(req.body.amount, entries[index].amount)
  };

  await writeDb("credit_card_entries.json", entries);
  await addLog("Credit Card Charge Updated", `Updated charge entry: ${entries[index].itemName}`);
  res.json(entries[index]);
}));

app.delete("/api/credit-card/:id", verifyToken, h(async (req, res) => {
  let entries = await readDb("credit_card_entries.json", []);
  const entry = entries.find((e: any) => e.id === req.params.id);

  if (!entry) {
    return res.status(404).json({ error: "Credit card entry not found" });
  }

  entries = entries.filter((e: any) => e.id !== req.params.id);
  await writeDb("credit_card_entries.json", entries);
  await addLog("Credit Card Charge Deleted", `Deleted charge entry: ${entry.itemName}`);
  res.json({ success: true });
}));

const recalculateLoanStatus = (loan: any) => {
  const principal = loan.principalAmount;
  const interestType = loan.interestType;
  const interestValue = loan.interestValue;

  const totalInterest = interestType === "Percentage"
    ? (principal * (interestValue / 100))
    : interestValue;

  const totalDue = principal + totalInterest;
  const totalPaid = loan.payments.reduce((sum: number, p: any) => sum + p.amountPaid, 0);
  const remaining = totalDue - totalPaid;

  if (remaining <= 0) {
    loan.status = "Completed";
  } else {
    const isOverdue = loan.dueDate && new Date(loan.dueDate).getTime() < Date.now();
    loan.status = isOverdue ? "Overdue" : "Active";
  }
};

// 8. ARCHIVES API
app.get("/api/archives", verifyToken, h(async (req, res) => {
  res.json(await readDb("archives.json", []));
}));

// Restore archive (Dangerous but highly requested)
app.post("/api/archives/:id/restore", verifyToken, h(async (req, res) => {
  const archives = await readDb("archives.json", []);
  const index = archives.findIndex((a: any) => a.id === req.params.id);

  if (index === -1) {
    return res.status(404).json({ error: "Archive not found" });
  }

  const archiveToRestore = archives[index];
  const billingCycleData = await readDb("billing_cycles.json", defaultBillingCycles());

  billingCycleData.activeCycle = archiveToRestore.cycle;

  const updatedArchives = archives.filter((a: any) => a.id !== req.params.id);

  await writeDbBatch([
    ["billing_cycles.json", billingCycleData],
    ["customers.json", archiveToRestore.data.customers],
    ["purchases.json", archiveToRestore.data.purchases],
    ["payments.json", archiveToRestore.data.payments],
    ["archives.json", updatedArchives]
  ]);

  await addLog("Archive Restored", `Restored archive of ${archiveToRestore.cycle} back to the active workspace.`);
  res.json({ success: true, restoredCycle: archiveToRestore.cycle });
}));

// ==========================================
// 8.5. BUDGETS API
// ==========================================

app.get("/api/budgets", verifyToken, h(async (req, res) => {
  res.json(await readDb("budgets.json", []));
}));

app.put("/api/budgets/current", verifyToken, h(async (req, res) => {
  const { month, salary, additionalIncome } = req.body;
  if (!month) {
    return res.status(400).json({ error: "Month parameter is required." });
  }

  const budgets = await readDb("budgets.json", []);
  let budget = budgets.find((b: any) => b.month === month);

  if (!budget) {
    budget = {
      id: "budget-" + Date.now(),
      month,
      salary: Number(salary) || 0,
      additionalIncome: Number(additionalIncome) || 0,
      allocations: [],
      expenses: [],
      createdAt: new Date().toISOString()
    };
    budgets.push(budget);
    await addLog("Budget Set", `Set up initial monthly budget for ${month}`);
  } else {
    budget.salary = Number(salary) || 0;
    budget.additionalIncome = Number(additionalIncome) || 0;
    await addLog("Budget Updated", `Updated monthly salary and income configuration for ${month}`);
  }

  await writeDb("budgets.json", budgets);
  res.json(budget);
}));

app.post("/api/budgets/allocations", verifyToken, h(async (req, res) => {
  const { month, category, allocatedAmount } = req.body;
  if (!month || !category) {
    return res.status(400).json({ error: "Month and category are required" });
  }

  const budgets = await readDb("budgets.json", []);
  let budget = budgets.find((b: any) => b.month === month);

  if (!budget) {
    budget = {
      id: "budget-" + Date.now(),
      month,
      salary: 0,
      additionalIncome: 0,
      allocations: [],
      expenses: [],
      createdAt: new Date().toISOString()
    };
    budgets.push(budget);
  }

  const newAllocation = {
    id: "alloc-" + Date.now() + "-" + Math.random().toString(36).substring(2, 6),
    category,
    allocatedAmount: Number(allocatedAmount) || 0,
    spentAmount: 0
  };

  budget.allocations.push(newAllocation);
  await addLog("Allocation Created", `Created budget allocation of ${allocatedAmount} for ${category} in ${month}`);

  await writeDb("budgets.json", budgets);
  res.json(budget);
}));

app.put("/api/budgets/allocations/:id", verifyToken, h(async (req, res) => {
  const { id } = req.params;
  const { month, category, allocatedAmount } = req.body;

  const budgets = await readDb("budgets.json", []);
  const budget = budgets.find((b: any) => b.month === month);

  if (!budget) {
    return res.status(404).json({ error: "Monthly budget not found" });
  }

  const allocation = budget.allocations.find((a: any) => a.id === id);
  if (!allocation) {
    return res.status(404).json({ error: "Allocation not found" });
  }

  if (category !== undefined) allocation.category = category;
  if (allocatedAmount !== undefined) allocation.allocatedAmount = Number(allocatedAmount) || 0;

  const spent = budget.expenses
    .filter((e: any) => e.allocationId === id)
    .reduce((sum: number, e: any) => sum + e.amount, 0);
  allocation.spentAmount = spent;

  await addLog("Allocation Updated", `Updated budget allocation ${allocation.category} in ${month}`);
  await writeDb("budgets.json", budgets);
  res.json(budget);
}));

app.delete("/api/budgets/allocations/:id", verifyToken, h(async (req, res) => {
  const { id } = req.params;
  const { month } = req.query;

  const budgets = await readDb("budgets.json", []);
  const budget = budgets.find((b: any) => b.month === month);

  if (!budget) {
    return res.status(404).json({ error: "Monthly budget not found" });
  }

  const allocIndex = budget.allocations.findIndex((a: any) => a.id === id);
  if (allocIndex === -1) {
    return res.status(404).json({ error: "Allocation not found" });
  }

  const deletedAlloc = budget.allocations[allocIndex];
  budget.allocations.splice(allocIndex, 1);
  budget.expenses = budget.expenses.filter((e: any) => e.allocationId !== id);

  await addLog("Allocation Deleted", `Deleted budget allocation ${deletedAlloc.category} in ${month}`);
  await writeDb("budgets.json", budgets);
  res.json(budget);
}));

app.post("/api/budgets/expenses", verifyToken, h(async (req, res) => {
  const { month, allocationId, itemName, amount, date, notes } = req.body;
  if (!month || !allocationId || !itemName || amount === undefined) {
    return res.status(400).json({ error: "Month, allocationId, itemName, and amount are required" });
  }

  const budgets = await readDb("budgets.json", []);
  const budget = budgets.find((b: any) => b.month === month);

  if (!budget) {
    return res.status(404).json({ error: "Monthly budget not found" });
  }

  const allocation = budget.allocations.find((a: any) => a.id === allocationId);
  if (!allocation) {
    return res.status(404).json({ error: "Allocation not found" });
  }

  const newExpense = {
    id: "exp-" + Date.now() + "-" + Math.random().toString(36).substring(2, 6),
    allocationId,
    itemName,
    amount: Number(amount) || 0,
    date: date || new Date().toISOString().split("T")[0],
    notes: notes || ""
  };

  budget.expenses.push(newExpense);

  const spent = budget.expenses
    .filter((e: any) => e.allocationId === allocationId)
    .reduce((sum: number, e: any) => sum + e.amount, 0);
  allocation.spentAmount = spent;

  await addLog("Expense Logged", `Logged spent amount ${amount} for ${itemName} under ${allocation.category} in ${month}`);
  await writeDb("budgets.json", budgets);
  res.json(budget);
}));

app.delete("/api/budgets/expenses/:id", verifyToken, h(async (req, res) => {
  const { id } = req.params;
  const { month } = req.query;

  const budgets = await readDb("budgets.json", []);
  const budget = budgets.find((b: any) => b.month === month);

  if (!budget) {
    return res.status(404).json({ error: "Monthly budget not found" });
  }

  const expIndex = budget.expenses.findIndex((e: any) => e.id === id);
  if (expIndex === -1) {
    return res.status(404).json({ error: "Expense not found" });
  }

  const deletedExpense = budget.expenses[expIndex];
  budget.expenses.splice(expIndex, 1);

  const allocation = budget.allocations.find((a: any) => a.id === deletedExpense.allocationId);
  if (allocation) {
    const spent = budget.expenses
      .filter((e: any) => e.allocationId === deletedExpense.allocationId)
      .reduce((sum: number, e: any) => sum + e.amount, 0);
    allocation.spentAmount = spent;
  }

  await addLog("Expense Deleted", `Deleted expense record ${deletedExpense.itemName} in ${month}`);
  await writeDb("budgets.json", budgets);
  res.json(budget);
}));

app.post("/api/budgets/reset", verifyToken, h(async (req, res) => {
  const { sourceMonth, targetMonth } = req.body;
  if (!sourceMonth || !targetMonth) {
    return res.status(400).json({ error: "Source month and target month are required." });
  }

  const budgets = await readDb("budgets.json", []);
  const sourceBudget = budgets.find((b: any) => b.month === sourceMonth);
  let targetBudget = budgets.find((b: any) => b.month === targetMonth);

  if (!sourceBudget) {
    return res.status(404).json({ error: "Source month budget configuration not found." });
  }

  const copiedAllocations = sourceBudget.allocations.map((a: any) => ({
    id: "alloc-" + Date.now() + "-" + Math.random().toString(36).substring(2, 6) + "-" + Math.random().toString(36).substring(2, 4),
    category: a.category,
    allocatedAmount: a.allocatedAmount,
    spentAmount: 0
  }));

  if (!targetBudget) {
    targetBudget = {
      id: "budget-" + Date.now(),
      month: targetMonth,
      salary: sourceBudget.salary,
      additionalIncome: sourceBudget.additionalIncome,
      allocations: copiedAllocations,
      expenses: [],
      createdAt: new Date().toISOString()
    };
    budgets.push(targetBudget);
  } else {
    targetBudget.salary = sourceBudget.salary;
    targetBudget.additionalIncome = sourceBudget.additionalIncome;
    targetBudget.allocations = copiedAllocations;
    targetBudget.expenses = [];
  }

  await addLog("Budget Rollover", `Rolled over budget layout from ${sourceMonth} to ${targetMonth}`);
  await writeDb("budgets.json", budgets);
  res.json(targetBudget);
}));

// 9. LOGS API
app.get("/api/logs", verifyToken, h(async (req, res) => {
  res.json(await readDb("activity_logs.json", defaultActivityLogs()));
}));

// 10. BACKUP API
app.get("/api/backups", verifyToken, h(async (req, res) => {
  const backups = await listBackups();
  // listBackups() already returns newest-first with real name/type/createdAt/size
  res.json(backups.map(b => ({ id: b.name, filename: b.name, ...b })));
}));

app.post("/api/backups", verifyToken, h(async (req, res) => {
  await createSystemBackup(false);
  await addLog("Backup Created", "Manual backup successfully generated.");
  res.json({ success: true });
}));

app.post("/api/backups/:id/restore", verifyToken, h(async (req, res) => {
  const backupFile = req.params.id;
  const data = await readBackup(backupFile);

  if (!data) {
    return res.status(404).json({ error: "Backup file not found" });
  }

  if (!data.settings || !data.customers || !data.purchases || !data.payments || !data.loans) {
    return res.status(400).json({ error: "Invalid backup file structure" });
  }

  await writeDbBatch([
    ["settings.json", data.settings],
    ["billing_cycles.json", data.billingCycles || defaultBillingCycles()],
    ["customers.json", data.customers],
    ["purchases.json", data.purchases],
    ["payments.json", data.payments],
    ["loans.json", data.loans],
    ["budgets.json", data.budgets || []],
    ["credit_card_entries.json", data.creditCardEntries || []],
    ["archives.json", data.archives || []],
    ["activity_logs.json", data.activityLogs || []]
  ]);

  await addLog("System Restored", `System restored successfully from backup file: ${backupFile}`);
  res.json({ success: true });
}));

app.delete("/api/backups/:id", verifyToken, h(async (req, res) => {
  await deleteBackup(req.params.id);
  await addLog("Backup Deleted", `Backup file deleted: ${req.params.id}`);
  res.json({ success: true });
}));

// Import complete backup from uploaded JSON string
app.post("/api/backups/import", verifyToken, h(async (req, res) => {
  const data = req.body;

  if (!data || typeof data !== "object") {
    return res.status(400).json({ error: "Invalid backup data structure received." });
  }

  if (!data.settings && !data.customers && !data.purchases) {
    return res.status(400).json({ error: "Invalid backup schema. File is not a recognized PFMS export JSON." });
  }

  await writeDbBatch([
    ["settings.json", data.settings || await readDb("settings.json", DEFAULT_SETTINGS)],
    ["billing_cycles.json", data.billingCycles || defaultBillingCycles()],
    ["customers.json", data.customers || []],
    ["purchases.json", data.purchases || []],
    ["payments.json", data.payments || []],
    ["loans.json", data.loans || []],
    ["budgets.json", data.budgets || []],
    ["credit_card_entries.json", data.creditCardEntries || []],
    ["archives.json", data.archives || []],
    ["activity_logs.json", data.activityLogs || []]
  ]);

  await addLog("Backup Imported", "A full external backup JSON was imported successfully.");
  res.json({ success: true });
}));

// Seed SPayLater sample summary data instantly
app.post("/api/backups/seed-spaylater", verifyToken, h(async (req, res) => {
  const data: any = seedData;

  await writeDbBatch([
    ["settings.json", data.settings],
    ["billing_cycles.json", data.billingCycles || defaultBillingCycles()],
    ["customers.json", data.customers],
    ["purchases.json", data.purchases],
    ["payments.json", data.payments],
    ["loans.json", data.loans],
    ["budgets.json", data.budgets || []],
    ["archives.json", data.archives || []],
    ["activity_logs.json", data.activityLogs || []]
  ]);

  await addLog("Database Seeded", "SpayLater tracker summary imported automatically via 1-click seeder.");
  res.json({ success: true });
}));

// Export complete system state as a direct download
app.get("/api/backups/export", verifyToken, h(async (req, res) => {
  const [settings, billingCycles, customers, purchases, payments, loans, budgets, creditCardEntries, archives, activityLogs] =
    await Promise.all([
      readDb("settings.json", DEFAULT_SETTINGS),
      readDb("billing_cycles.json", defaultBillingCycles()),
      readDb("customers.json", []),
      readDb("purchases.json", []),
      readDb("payments.json", []),
      readDb("loans.json", []),
      readDb("budgets.json", []),
      readDb("credit_card_entries.json", []),
      readDb("archives.json", []),
      readDb("activity_logs.json", defaultActivityLogs())
    ]);

  const backupData = {
    timestamp: new Date().toISOString(),
    type: "exported",
    settings,
    billingCycles,
    customers,
    purchases,
    payments,
    loans,
    budgets,
    creditCardEntries,
    archives,
    activityLogs
  };

  res.setHeader("Content-Type", "application/json");
  res.setHeader("Content-Disposition", `attachment; filename=pfms_export_${new Date().toISOString().split("T")[0]}.json`);
  res.send(JSON.stringify(backupData, null, 2));
}));

// Error-handling middleware: turns thrown/rejected errors from any handler
// above into a clean JSON 500 instead of an unhandled rejection or crash.
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error("API error:", err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: err?.message || "Internal server error" });
});
