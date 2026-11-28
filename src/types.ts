export interface Customer {
  id: string;
  fullName: string;
  contactNumber: string;
  messengerLink: string;
  notes: string;
  status: "Active" | "Fully Paid" | "Overdue";
  carriedOverBalance: number;
  billingCycle: string;
  createdAt: string;
}

export interface Purchase {
  id: string;
  customerId: string;
  itemName: string;
  description: string;
  quantity: number;
  purchaseDate: string;
  originalCost: number;
  totalAmount: number;
  dueDate: string;
  installmentMonths: number;
  // Months marked paid in the UI (stored via the purchase update route; the balance itself comes from payments).
  installmentsPaid?: number;
  remarks: string;
  billingCycle: string;
}

export interface Payment {
  id: string;
  customerId: string;
  paymentDate: string;
  amountPaid: number;
  paymentMethod: string;
  notes: string;
  billingCycle: string;
}

export interface LoanPayment {
  id: string;
  paymentDate: string;
  amountPaid: number;
  paymentMethod: string;
  notes: string;
}

export interface Loan {
  id: string;
  borrowerName: string;
  contactNumber: string;
  address: string;
  principalAmount: number;
  loanDate: string;
  dueDate: string;
  paymentSchedule: string;
  interestType: "Fixed Amount" | "Percentage";
  interestValue: number;
  status: "Active" | "Completed" | "Overdue";
  notes: string;
  payments: LoanPayment[];
  createdAt: string;
}

export interface Archive {
  id: string;
  cycle: string;
  archivedAt: string;
  data: {
    customers: Customer[];
    purchases: Purchase[];
    payments: Payment[];
  };
}

export interface SystemSettings {
  currency: string;
  theme: "light" | "dark";
  personalBusinessName: string;
  defaultBillingDate: string;
  defaultDueDate: string;
  backupPreference: "manual" | "daily" | "disabled";
}

export interface ActivityLog {
  id: string;
  action: string;
  details: string;
  timestamp: string;
}

export interface BackupRecord {
  id: string;
  filename: string;
  type: "automatic" | "manual";
  createdAt: string;
  size: number;
}

export interface BudgetAllocation {
  id: string;
  category: string;
  allocatedAmount: number;
  spentAmount: number;
}

export interface BudgetExpense {
  id: string;
  allocationId: string;
  itemName: string;
  amount: number;
  date: string;
  notes: string;
}

// One payday: what was received for a pay period (cutoff), e.g. Nov 1-15.
export interface PayEntry {
  id: string;
  from: string; // YYYY-MM-DD
  to: string;   // YYYY-MM-DD
  amount: number;
}

export interface MonthlyBudget {
  id: string;
  month: string;
  salary: number;
  additionalIncome: number;
  payEntries?: PayEntry[]; // absent on months saved before pay entries existed
  allocations: BudgetAllocation[];
  expenses: BudgetExpense[];
  createdAt: string;
}

export interface CreditCardEntry {
  id: string;
  personName: string;
  itemName: string;
  category: string;
  amount: number;
  date: string;
  notes: string;
  createdAt: string;
}

