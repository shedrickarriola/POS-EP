'use client';
import { useEffect, useState, useLayoutEffect } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { createClient } from '@supabase/supabase-js';
import * as XLSX from 'xlsx';
import { useCallback, useMemo, useRef } from 'react'; // used by InquiriesPane (bottom of file)
import { parseInvoiceText } from '@/app/actions/parseInvoice'; // same AI as New Order
import {
  Package,
  Activity,
  ArrowRight,
  MapPin,
  ClipboardList,
  Plus,
  LayoutGrid,
  LogOut,
  Terminal,
  Database,
  Tag,
  X,
  Search,
  CheckCircle2,
  AlertCircle,
  FileDown,
  FileUp,
  RefreshCw,
  History,
  User as UserIcon,
  Calendar,
  File,
  TrendingUp,
  Sun,
  Moon,
} from 'lucide-react';

// ==================== CHEQUE DATE GUARD ====================
// A cheque cannot be dated earlier than the order it pays for. Catches
// year typos (e.g. 2026-01-23 keyed in when the cheque says 2027-01-23).
// Both values are YYYY-MM-DD, so a plain string compare is a date compare.
// Returns an error message, or null when OK / nothing to compare.
const getChequeDateError = (
  chequeDate: string | null | undefined,
  orderDate: string | null | undefined
): string | null => {
  if (!chequeDate || !orderDate) return null;
  const orderDay = String(orderDate).slice(0, 10);
  if (chequeDate < orderDay) {
    return `Cheque date (${chequeDate}) is earlier than the order date (${orderDay}). Please check the year.`;
  }
  return null;
};

// ==================== THEME (LIGHT/DARK) ====================
// Scoped light-mode overrides for the dark-first Tailwind classes used
// throughout this file. Applied only when an ancestor has data-theme="light";
// data-theme="dark" (or no attribute) leaves the original styling untouched.
const THEME_OVERRIDES = `
  /* Suppresses all CSS transitions while the cached theme is being applied
     on mount, so the correction snaps instantly instead of visibly fading
     via transition-all / transition-colors. Unconditional (not scoped to
     light/dark) since it just needs to be active during the brief
     themeReady=false window regardless of which theme is being applied. */
  [data-theme-loading='true'],
  [data-theme-loading='true'] * { transition: none !important; }

  [data-theme='dark'] { color-scheme: dark; }
  [data-theme='light'] { color-scheme: light; }

  /* Page & panel backgrounds
     A flat 1:1 color inversion is what made this feel "just switched" —
     dark mode gets its depth from glow/borders on near-black, but light
     mode needs an actual page/card contrast gap plus soft shadows to read
     as "elevated" at all. So: page steps down to slate-100 (not slate-50,
     which was almost indistinguishable from white), cards stay white but
     now carry a real shadow, and nested surfaces move down a full step
     too so they don't collide with the new page tone.
     NOTE: bg-slate-950 also sits directly on the same element as data-theme
     (the 3 root wrapper divs), so it needs the same-element selector form
     (no space) in addition to the normal descendant form below. */
  [data-theme='light'] .bg-slate-950,
  [data-theme='light'].bg-slate-950 { background-color: #f1f5f9 !important; }
  [data-theme='light'] .bg-slate-900 {
    background-color: #ffffff !important;
    box-shadow: 0 1px 2px rgba(15,23,42,0.04), 0 4px 14px rgba(15,23,42,0.06) !important;
  }
  [data-theme='light'] .bg-slate-900\\/40 {
    background-color: rgba(255,255,255,0.85) !important;
    box-shadow: 0 1px 2px rgba(15,23,42,0.04), 0 4px 14px rgba(15,23,42,0.06) !important;
  }
  [data-theme='light'] .bg-slate-900\\/20 {
    background-color: rgba(255,255,255,0.65) !important;
    box-shadow: 0 1px 2px rgba(15,23,42,0.04), 0 4px 14px rgba(15,23,42,0.06) !important;
  }
  [data-theme='light'] .bg-red-500\\/5 {
    box-shadow: 0 1px 2px rgba(15,23,42,0.04), 0 4px 14px rgba(15,23,42,0.06) !important;
  }
  [data-theme='light'] .bg-slate-800 { background-color: #e2e8f0 !important; }
  [data-theme='light'] .bg-slate-700 { background-color: #cbd5e1 !important; }

  /* Hover / disabled surface states */
  [data-theme='light'] .hover\\:bg-slate-900:hover { background-color: #f1f5f9 !important; }
  [data-theme='light'] .hover\\:bg-slate-900\\/60:hover { background-color: rgba(203,213,225,0.75) !important; }
  [data-theme='light'] .hover\\:bg-slate-800:hover { background-color: #cbd5e1 !important; }
  [data-theme='light'] .hover\\:bg-slate-800\\/50:hover { background-color: rgba(203,213,225,0.7) !important; }
  [data-theme='light'] .hover\\:bg-slate-700:hover { background-color: #94a3b8 !important; }
  [data-theme='light'] .disabled\\:bg-slate-700:disabled { background-color: #e2e8f0 !important; }
  [data-theme='light'] .hover\\:bg-white\\/5:hover { background-color: rgba(15,23,42,0.05) !important; }

  /* Text */
  [data-theme='light'] .text-white { color: #0f172a !important; }
  [data-theme='light'] .text-slate-300 { color: #334155 !important; }
  [data-theme='light'] .text-slate-400 { color: #475569 !important; }
  [data-theme='light'] .text-slate-600 { color: #94a3b8 !important; }
  [data-theme='light'] .text-slate-700 { color: #cbd5e1 !important; }
  [data-theme='light'] .text-slate-200,
  [data-theme='light'].text-slate-200 { color: #1e293b !important; }
  [data-theme='light'] .hover\\:text-white:hover { color: #0f172a !important; }
  [data-theme='light'] .hover\\:text-slate-400:hover { color: #475569 !important; }

  /* Borders */
  [data-theme='light'] .border-white\\/5 { border-color: rgba(15,23,42,0.06) !important; }
  [data-theme='light'] .border-white\\/10 { border-color: rgba(15,23,42,0.08) !important; }
  [data-theme='light'] .border-white\\/20 { border-color: rgba(15,23,42,0.15) !important; }
  [data-theme='light'] .border-white\\/30 { border-color: rgba(15,23,42,0.2) !important; }
  [data-theme='light'] .hover\\:border-white\\/30:hover { border-color: rgba(15,23,42,0.2) !important; }
  [data-theme='light'] .divide-white\\/10 > :not([hidden]) ~ :not([hidden]) { border-color: rgba(15,23,42,0.08) !important; }

  /* Accent text: darken the bright dark-mode shades so they stay readable on light backgrounds */
  [data-theme='light'] .text-emerald-400 { color: #059669 !important; }
  [data-theme='light'] .text-emerald-300 { color: #047857 !important; }
  [data-theme='light'] .text-emerald-500 { color: #059669 !important; }
  [data-theme='light'].text-emerald-500 { color: #059669 !important; }
  [data-theme='light'] .text-amber-400 { color: #d97706 !important; }
  [data-theme='light'] .text-amber-300 { color: #b45309 !important; }
  [data-theme='light'] .text-red-400 { color: #dc2626 !important; }
  [data-theme='light'] .text-red-500 { color: #dc2626 !important; }
  [data-theme='light'] .text-purple-400 { color: #9333ea !important; }
  [data-theme='light'] .text-purple-300 { color: #7e22ce !important; }
  [data-theme='light'] .text-sky-400 { color: #0284c7 !important; }
  [data-theme='light'] .text-sky-300 { color: #0369a1 !important; }
  [data-theme='light'] .text-blue-400 { color: #2563eb !important; }
  [data-theme='light'] .text-blue-300 { color: #2563eb !important; }
  [data-theme='light'] .text-orange-400 { color: #ea580c !important; }
  [data-theme='light'] .text-cyan-400 { color: #0891b2 !important; }
  [data-theme='light'] .text-yellow-400 { color: #ca8a04 !important; }
`;

export default function StaffDashboard() {
  const router = useRouter();
  const [profile, setProfile] = useState<any>(null);
  const isAdmin =
    profile?.role === 'branch_admin' || profile?.role === 'org_manager';
  // Theme preference: mirrors profiles.theme. Defaults to 'dark' until the
  // profile loads, and stays 'dark' if the column is null/unset.
  const [theme, setTheme] = useState<'light' | 'dark'>('dark');
  // Apply a cached theme (if any) before the browser paints, so returning
  // visitors don't see a dark flash while the profile fetch is in flight.
  // useLayoutEffect (not useEffect) specifically so this runs before paint;
  // it only ever runs client-side, so it can't cause a hydration mismatch
  // the way reading localStorage directly in the useState initializer would.
  //
  // themeReady additionally suppresses CSS transitions (transition-all /
  // transition-colors, used throughout on buttons and table rows) for one
  // paint cycle. Without this, the correction above is instant in terms of
  // timing, but any element with a transition class still visually FADES
  // into the corrected color, which reads as a lingering flash even though
  // the underlying state change itself is instant.
  const [themeReady, setThemeReady] = useState(false);
  useLayoutEffect(() => {
    const cached = localStorage.getItem('staffhub_theme');
    if (cached === 'light' || cached === 'dark') {
      setTheme(cached);
    }
    const raf1 = requestAnimationFrame(() => {
      requestAnimationFrame(() => setThemeReady(true));
    });
    return () => cancelAnimationFrame(raf1);
  }, []);
  const [branches, setBranches] = useState<any[]>([]);
  const [selectedBranch, setSelectedBranch] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [sameDayPayments, setSameDayPayments] = useState<any[]>([]);
  const [logStatus, setLogStatus] = useState<string>('');
  const [selectedDay, setSelectedDay] = useState<any>(null);
  const [dayOrders, setDayOrders] = useState<any[]>([]); // Daily Sales Table
  const [dayPayments, setDayPayments] = useState<any[]>([]); // Remittances Table
  const [dayExpenses, setDayExpenses] = useState<any[]>([]); // Expenses Table
  // === NEW: Legacy / Standalone Payments (order_id = null) ===
  const [legacyPayments, setLegacyPayments] = useState<any[]>([]);
  // === NEW: Standalone / Legacy Payment Modal (for old POS) ===
  const [showAddStandalonePaymentModal, setShowAddStandalonePaymentModal] =
    useState(false);
  const [standalonePayment, setStandalonePayment] = useState({
    customer_name: '',
    amount: 0,
    payment_method: 'CASH' as 'CASH' | 'CHEQUE' | 'ONLINE',
    cheque_date: '',
    notes: '',
    pr_number: '',
  });
  const [last7DaysOrders, setLast7DaysOrders] = useState<any[]>([]); // ← NEW for calendar
  const [calendarWeekOffset, setCalendarWeekOffset] = useState(0); // 0 = current week, -1 = last week, etc.
  // === NEW: Print Options Modal ===
  const [showPrintOptionsModal, setShowPrintOptionsModal] = useState(false);
  const [pendingPrintOrder, setPendingPrintOrder] = useState<any>(null);
  // Office Workflow Filters
  const [prepFilter, setPrepFilter] = useState({
    date: '',
    client: '',
    agent: '',
  });
  const [deliveryFilter, setDeliveryFilter] = useState({
    date: '',
    client: '',
    agent: '',
  });
  const [collectionFilter, setCollectionFilter] = useState({
    date: '',
    client: '',
    agent: '',
  });
  // New: Overdue filter for Collections
  const [showOverdueCollection, setShowOverdueCollection] = useState(false);
  // Dropdown data for filters
  const [branchClients, setBranchClients] = useState<any[]>([]);
  const [branchAgents, setBranchAgents] = useState<any[]>([]);
  const [showDRModal, setShowDRModal] = useState(false);
  const [pendingDROrder, setPendingDROrder] = useState<any>(null);
  const [drNumberInput, setDrNumberInput] = useState('');
  const [dayTab, setDayTab] = useState<'overview' | 'sales-collection'>(
    'overview'
  );
  const [stats, setStats] = useState({
    poCount: 0,
    salesCount: 0,
    daily_generic_quota: 0,
    daily_total_quota: 0,
    weekly_quota: 0,
    monthly_quota: 0,
  });
  const [canReportingProceed, setCanReportingProceed] = useState(true);
  const [missingDate, setMissingDate] = useState<string | null>(null);
  const [branchModalOpen, setBranchModalOpen] = useState(false);

  // Daily Reports State
  const [dailyReports, setDailyReports] = useState<any[]>([]);
  const [canCreateNewSale, setCanCreateNewSale] = useState(false);
  const [blockingReason, setBlockingReason] = useState<string>('');
  const [missingDatesList, setMissingDatesList] = useState<string[]>([]);
  const [showReportModal, setShowReportModal] = useState(false);
  const [remittance, setRemittance] = useState({
    actual_cash: 0,
    expenses: 0,
    notes: '',
    report_date: new Date().toISOString().split('T')[0],
    generic_sales: 0,
    branded_sales: 0,
    total_sales: 0,
    discount_total: 0, // ← NEW
  });
  // === OFFICE USE - 3 TABLES ===
  const [pendingOrders, setPendingOrders] = useState<any[]>([]);
  const [deliveryOrders, setDeliveryOrders] = useState<any[]>([]);
  const [collectionOrders, setCollectionOrders] = useState<any[]>([]);
  // === DAILY RECEIVABLES (admin accounts + OFFICE branches only) ===
  const [dailyReceivables, setDailyReceivables] = useState<any[]>([]);
  const [dailyReceivablesLoading, setDailyReceivablesLoading] = useState(false);
  // 'main' = regular clients (counted in totals); 'others' = office accounts
  // CASH / ONLINE / CHEQUE buttons filter the Daily Receivables list; ALL = everything
  const [receivablesMethodFilter, setReceivablesMethodFilter] = useState<
    'ALL' | 'CASH' | 'ONLINE' | 'CHEQUE'
  >('ALL');
  const [receivablesView, setReceivablesView] = useState<'main' | 'others'>(
    'main'
  );
  // === UPCOMING RECEIVABLES (post-dated cheques, cheque_date > today) ===
  const [showUpcomingModal, setShowUpcomingModal] = useState(false);
  const [upcomingCheques, setUpcomingCheques] = useState<any[]>([]);
  const [upcomingLoading, setUpcomingLoading] = useState(false);
  const [checkingReceivableId, setCheckingReceivableId] = useState<
    string | null
  >(null);
  const [receivablesSort, setReceivablesSort] = useState<{
    key: string;
    dir: 'asc' | 'desc';
  }>({ key: 'client', dir: 'asc' });

  // === NEW: Collection Payment Modal ===
  const [showCollectionModal, setShowCollectionModal] = useState(false);
  const [selectedCollectionOrder, setSelectedCollectionOrder] =
    useState<any>(null);

  // === REVERSE PAYMENT STATES (Day-wide - for header REVERSE PAYMENT button) ===
  const [showDayReverseModal, setShowDayReverseModal] = useState(false);
  const [dayPaymentsList, setDayPaymentsList] = useState<any[]>([]);
  const [selectedDayPayment, setSelectedDayPayment] = useState<any>(null);
  const [isChangingPaymentMethod, setIsChangingPaymentMethod] = useState(false);
  const [pendingPaymentMethod, setPendingPaymentMethod] = useState<
    'CASH' | 'CHEQUE' | 'ONLINE' | null
  >(null);
  const [pendingChequeDate, setPendingChequeDate] = useState<string>('');
  const [pendingPaymentNotes, setPendingPaymentNotes] = useState<string>('');

  const [isSubmittingPayment, setIsSubmittingPayment] = useState(false);
  // === UPDATE CLIENTS MODAL ===
  const [showUpdateClientsModal, setShowUpdateClientsModal] = useState(false);
  const [clientsList, setClientsList] = useState<any[]>([]);
  const [editingClient, setEditingClient] = useState<any>(null);
  const [clientForm, setClientForm] = useState<any>({});
  const [isSavingClient, setIsSavingClient] = useState(false);
  const [clientsLoading, setClientsLoading] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState<number>(0);
  const [paymentMethodModal, setPaymentMethodModal] = useState<
    'CASH' | 'CHEQUE' | 'ONLINE'
  >('CASH');
  const [chequeDateModal, setChequeDateModal] = useState<string>('');
  const [collectionNotes, setCollectionNotes] = useState<string>('');
  const [prNumberInput, setPrNumberInput] = useState('');
  // === NEW: Top 100 Products side pane (visible on StaffHub for everyone) ===
  const [topProducts, setTopProducts] = useState<any[]>([]);
  const [topProductsLoading, setTopProductsLoading] = useState(false);
  const [topProductsUpdatedAt, setTopProductsUpdatedAt] = useState<string>('');
  const [topProductsSearch, setTopProductsSearch] = useState('');
  const [showTopProductsPane, setShowTopProductsPane] = useState(true);
  const [topProductsType, setTopProductsType] = useState<
    'ALL' | 'GENERIC' | 'BRANDED'
  >('ALL');
  const [topProductsNeedsActionOnly, setTopProductsNeedsActionOnly] =
    useState(false);
  const [topProductsSort, setTopProductsSort] = useState<{
    key: | 'rank'
      | 'item_name'
      | 'last_restock_date'
      | 'sold_weekly'
      | 'sold_monthly'
      | 'stock'
      | 'item_type';
    dir: 'asc' | 'desc';
  }>({ key: 'rank', dir: 'asc' });
  // === NEW: Add Expense Modal ===
  const [showAddExpenseModal, setShowAddExpenseModal] = useState(false);
  const [newExpenseName, setNewExpenseName] = useState('');
  const [newExpenseAmount, setNewExpenseAmount] = useState(0);
  // === CALENDAR DAY NOTES (admin-only, saved to daily_reports.notes) ===
  const [calendarNotes, setCalendarNotes] = useState<string>('');
  const [isSavingCalendarNotes, setIsSavingCalendarNotes] = useState(false);
  // === WEEKLY REPORT ===
  const [showWeeklyReportModal, setShowWeeklyReportModal] = useState(false);
  const [weeklyReportData, setWeeklyReportData] = useState<{
    days: Array<{
      dateStr: string;
      report: any;
      othersAmount: number;
      netTotal: number;
      cashCollected: number;
      chequeCollected: number;
    }>;
    totals: {
      gen: number;
      brd: number;
      disc: number;
      others: number;
      netTotal: number;
      cashCollected: number;
      chequeCollected: number;
      expenses: number;
      actualCash: number;
    };
  } | null>(null);
  const [weeklyReportLoading, setWeeklyReportLoading] = useState(false);
  const [toast, setToast] = useState<{
    show: boolean;
    msg: string;
    type: 'success' | 'error';
  }>({
    show: false,
    msg: '',
    type: 'success',
  });

  const [showAddModal, setShowAddModal] = useState(false);
  const [showPriceModal, setShowPriceModal] = useState(false);
  const [showResetAuth, setShowResetAuth] = useState(false);
  const [authDetails, setAuthDetails] = useState({ email: '', password: '' });
  const [isWiping, setIsWiping] = useState(false);
  const [newProduct, setNewProduct] = useState({
    name: '',
    cost: 0,
    selling: 0,
    type: '',
  });
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [selectedProduct, setSelectedProduct] = useState<any>(null);
  // Locate near line 339
  const [updatePrices, setUpdatePrices] = useState({
    cost: 0,
    selling: 0,
    type: '',
  });
  // ==================== WEEKLY DELIVERIES STATES ====================
  // ==================== MERGE PRODUCT STATES ====================
  // ==================== MERGE PRODUCT STATES ====================
  const [showMergeModal, setShowMergeModal] = useState(false);
  const [sourceProduct, setSourceProduct] = useState<any>(null);
  const [targetProduct, setTargetProduct] = useState<any>(null);
  const [mergeSearchTermSource, setMergeSearchTermSource] = useState('');
  const [mergeSearchTermTarget, setMergeSearchTermTarget] = useState('');
  const [mergeSearchResultsSource, setMergeSearchResultsSource] = useState<
    any[]
  >([]);
  const [mergeSearchResultsTarget, setMergeSearchResultsTarget] = useState<
    any[]
  >([]);
  const [isMerging, setIsMerging] = useState(false);
  // ============================================================
  // ============================================================
  // ==================== WEEKLY DELIVERIES STATES ====================
  const [showWeeklyModal, setShowWeeklyModal] = useState(false);
  const [currentWeekStart, setCurrentWeekStart] = useState('');
  const [weeklyTargets, setWeeklyTargets] = useState<{ [key: string]: number }>(
    {}
  );
  const [weeklyPOData, setWeeklyPOData] = useState<{ [key: string]: number }>(
    {}
  );
  const [weeklyBypasses, setWeeklyBypasses] = useState<{
    [key: string]: boolean;
  }>({}); // ← CHANGED: per branch
  // ============================================================
  // ============================================================
  // ==================== TRIGGER MONTHLY REPORT STATES ====================
  const [showTriggerReportModal, setShowTriggerReportModal] = useState(false);
  const [triggerReportMonth, setTriggerReportMonth] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });
  const [triggerReportLoading, setTriggerReportLoading] = useState(false);
  // ============================================================
  // ============================================================
  const calculateMarkup = (
    type: string | null | undefined,
    name: string | null | undefined,
    isOfficeUse?: boolean,
    genericMarkupOverride?: number | null,
    brandedMarkupOverride?: number | null
  ): number => {
    const upperType = (type ?? 'GENERIC').toUpperCase();
    const lowerName = (name ?? '').toLowerCase();

    // Rule 1: Generic - branch override wins if set, else Office 20% / Drugstore 50%
    if (upperType === 'GENERIC') {
      if (
        genericMarkupOverride !== null &&
        genericMarkupOverride !== undefined
      ) {
        return Number(genericMarkupOverride);
      }
      return isOfficeUse ? 20 : 50;
    }

    // Rule 2: Branded - branch override wins if set, else keyword-based logic
    if (upperType === 'BRANDED') {
      if (
        brandedMarkupOverride !== null &&
        brandedMarkupOverride !== undefined
      ) {
        return Number(brandedMarkupOverride);
      }

      if (isOfficeUse) {
        return 5;
      }

      const medicineKeywords = [
        'tab',
        'tablet',
        'cap',
        'capsule',
        'mg',
        'syr',
        'syrup',
        'suspension',
        'pills',
        'pill',
      ];

      const isMedicine = medicineKeywords.some((keyword) =>
        lowerName.includes(keyword)
      );

      return isMedicine ? 10 : 15;
    }

    // Fallback
    return 25;
  };
  const triggerToast = (msg: string, type: 'success' | 'error' = 'success') => {
    setToast({ show: true, msg, type });
    setTimeout(() => setToast((prev) => ({ ...prev, show: false })), 3000);
  };
  const getCurrentWeekStart = () => {
    const now = new Date();
    const day = now.getDay();
    const diff = now.getDate() - day;
    const sunday = new Date(now);
    sunday.setDate(diff);
    sunday.setHours(0, 0, 0, 0);
    return sunday.toISOString().split('T')[0];
  };

  // ==================== TRIGGER MONTHLY REPORT (office branches) ====================
  // Calls the new server-side proxy route (never touches CRON_SECRET from the browser).
  // That route re-verifies this user's role itself before it does anything.
  const handleTriggerMonthlyReport = async () => {
    setTriggerReportLoading(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData?.session?.access_token;
      if (!token) throw new Error('Not signed in');

      const res = await fetch('/api/trigger-monthly-report', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ month: triggerReportMonth }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'Failed to trigger report');

      triggerToast(`Monthly report triggered for ${triggerReportMonth}`, 'success');
      setShowTriggerReportModal(false);
    } catch (err: any) {
      triggerToast(err.message || 'Failed to trigger report', 'error');
    } finally {
      setTriggerReportLoading(false);
    }
  };

  const loadWeeklyData = async () => {
    const weekStart = getCurrentWeekStart();
    setCurrentWeekStart(weekStart);

    const { data: targets } = await supabase
      .from('weekly_delivery_targets')
      .select('*')
      .eq('week_start_date', weekStart);

    const targetMap: { [key: string]: number } = {};
    const bypassMap: { [key: string]: boolean } = {};

    (targets || []).forEach((t: any) => {
      targetMap[t.branch_id] = Number(t.expected_amount || 0);
      bypassMap[t.branch_id] = t.bypass_enabled === true;
    });

    setWeeklyTargets(targetMap);
    setWeeklyBypasses(bypassMap);

    // Weekly PO totals (using your correct columns)
    const endDate = new Date(
      new Date(weekStart).getTime() + 6 * 24 * 60 * 60 * 1000
    )
      .toISOString()
      .split('T')[0];

    const poMap: { [key: string]: number } = {};
    for (const branch of branches) {
      const { data: pos } = await supabase
        .from('purchase_orders')
        .select('total_amount')
        .eq('branch_id', branch.id)
        .gte('created_date_pht', weekStart)
        .lte('created_date_pht', endDate);

      const total = (pos || []).reduce(
        (sum: number, po: any) => sum + Number(po.total_amount || 0),
        0
      );
      poMap[branch.id] = total;
    }
    setWeeklyPOData(poMap);
  };

  const handleSaveWeeklyTargets = async () => {
    if (!currentWeekStart) return;

    const updates = branches.map((branch: any) => ({
      week_start_date: currentWeekStart,
      branch_id: branch.id,
      expected_amount: Number(weeklyTargets[branch.id] || 0),
      bypass_enabled: weeklyBypasses[branch.id] || false,
      created_by: profile?.id,
    }));

    const { error } = await supabase
      .from('weekly_delivery_targets')
      .upsert(updates, { onConflict: 'week_start_date,branch_id' });

    if (error) {
      triggerToast('Failed to save weekly targets', 'error');
    } else {
      triggerToast('Weekly targets + bypass settings saved!', 'success');
      setShowWeeklyModal(false);
    }
  };

  // === NEW: Handle Standalone / Legacy Payment (no order linked) ===
  const handleAddStandalonePayment = async () => {
    if (standalonePayment.amount <= 0) {
      triggerToast('Amount is required', 'error');
      return;
    }
    if (
      standalonePayment.payment_method === 'ONLINE' &&
      (!standalonePayment.notes || standalonePayment.notes.trim() === '')
    ) {
      triggerToast(
        'Reference number / Notes is REQUIRED for ONLINE payments',
        'error'
      );
      return;
    }

    try {
      const today = new Date().toISOString().split('T')[0];

      const { error } = await supabase.from('daily_payments').insert([
        {
          branch_id: selectedBranch.id,
          report_date: today,
          customer_name:
            standalonePayment.customer_name.trim() || 'LEGACY PAYMENT',
          amount: standalonePayment.amount,
          payment_method: standalonePayment.payment_method,
          cheque_date:
            standalonePayment.payment_method === 'CHEQUE'
              ? standalonePayment.cheque_date || null
              : null,
          notes: standalonePayment.notes || '',
          pr_number: standalonePayment.pr_number.trim() || null,
          order_id: null, // ← No order linked
          created_by: profile?.id || null,
        },
      ]);

      if (error) throw error;

      triggerToast('Standalone payment recorded successfully', 'success');

      // Reset and close
      setShowAddStandalonePaymentModal(false);
      setStandalonePayment({
        customer_name: '',
        amount: 0,
        payment_method: 'CASH',
        cheque_date: '',
        notes: '',
        pr_number: '',
      });

      // Refresh view
      if (selectedBranch?.is_office_use)
        await fetchOfficeOrders(selectedBranch.id);
    } catch (err: any) {
      triggerToast(`Failed to record payment: ${err.message}`, 'error');
    }
  };
  const handleSaveSingleRow = async (branchId: string) => {
    if (!currentWeekStart) return;

    const branch = branches.find((b) => b.id === branchId);
    if (!branch) return;

    const updateData = {
      week_start_date: currentWeekStart,
      branch_id: branchId,
      expected_amount: Number(weeklyTargets[branchId] || 0),
      bypass_enabled: weeklyBypasses[branchId] || false,
      created_by: profile?.id,
    };

    const { error } = await supabase
      .from('weekly_delivery_targets')
      .upsert(updateData, { onConflict: 'week_start_date,branch_id' });

    if (error) {
      triggerToast(`Failed to save ${branch.branch_name}`, 'error');
    } else {
      triggerToast(`${branch.branch_name} saved successfully`, 'success');
    }
  };
  const refreshInventoryState = () => {
    setSearchTerm('');
    setSearchResults([]);
    setSelectedProduct(null);
  };
  // Helper to get days in the current month
  const getDaysInCurrentMonth = () => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  };
  // Check if staff can create new sale (all prior days must have remittance)
  const checkNewSalePermission = async (branchId: string) => {
    const role = (profile?.role || '').toString().toLowerCase().trim();
    console.log(
      `🔍 checkNewSalePermission started for branch: ${branchId} | Role: ${role}`
    );

    try {
      setBlockingReason('Checking remittance and weekly delivery...');

      // 0. Test environment bypass - skip all New Sale gating for test branches
      const { data: branchEnvRow } = await supabase
        .from('branches')
        .select('test_env')
        .eq('id', branchId)
        .single();

      if (branchEnvRow?.test_env === true) {
        console.log('🧪 test_env branch - bypassing New Sale checks');
        setCanCreateNewSale(true);
        setBlockingReason('');
        setMissingDatesList([]);
        return true;
      }

      // 1. Remittance check
      const { data: firstOrder } = await supabase
        .from('orders')
        .select('created_date_pht')
        .eq('branch_id', branchId)
        .order('created_date_pht', { ascending: true })
        .limit(1)
        .single();

      console.log('📦 First order found:', firstOrder);

      // (remittance logic remains the same - I kept it short for now)
      let hasRemittanceIssue = false;
      const missingOrIncomplete: string[] = [];

      if (firstOrder?.created_date_pht) {
        // ... your existing remittance code ...
        // (I left it unchanged so you don't lose anything)
        const firstDate = firstOrder.created_date_pht;
        const yesterday = new Date();
        yesterday.setDate(yesterday.getDate() - 1);

        const datesToCheck: string[] = [];
        let current = new Date(firstDate);
        while (current <= yesterday) {
          datesToCheck.push(current.toISOString().split('T')[0]);
          current.setDate(current.getDate() + 1);
        }

        if (datesToCheck.length > 0) {
          const { data: reports } = await supabase
            .from('daily_reports')
            .select('report_date, actual_cash')
            .eq('branch_id', branchId)
            .in('report_date', datesToCheck);

          const reportMap = new Map(
            (reports || []).map((r: any) => [r.report_date, r])
          );

          for (const dateStr of datesToCheck) {
            const report = reportMap.get(dateStr);
            if (!report || Number(report.actual_cash || 0) <= 0) {
              missingOrIncomplete.push(dateStr);
            }
          }
          if (missingOrIncomplete.length > 0) hasRemittanceIssue = true;
        }
      }

      if (hasRemittanceIssue) {
        console.log('❌ Remittance failed');
        setCanCreateNewSale(false);
        setBlockingReason(
          `Incomplete remittance for ${missingOrIncomplete.length} day(s)`
        );
        setMissingDatesList(missingOrIncomplete.sort());
        return false;
      }

      // ==================== WEEKLY DELIVERY CHECK (THIS IS THE PART WE NEED TO DEBUG) ====================
      const weekStart = getCurrentWeekStart();
      console.log(`📅 Current week start: ${weekStart}`);

      const { data: targets } = await supabase
        .from('weekly_delivery_targets')
        .select('expected_amount, bypass_enabled')
        .eq('week_start_date', weekStart)
        .eq('branch_id', branchId);

      console.log('📊 weekly_delivery_targets result:', targets);

      const targetData = targets?.[0];
      console.log('📋 Target data for this branch:', targetData);

      if (targetData) {
        const expected = Number(targetData.expected_amount || 0);
        const bypassEnabled = targetData.bypass_enabled === true;

        console.log(
          `🎯 Expected: ₱${expected} | Bypass enabled: ${bypassEnabled}`
        );

        // Get current PO
        const endDate = new Date(
          new Date(weekStart).getTime() + 6 * 24 * 60 * 60 * 1000
        )
          .toISOString()
          .split('T')[0];

        const { data: pos } = await supabase
          .from('purchase_orders')
          .select('total_amount')
          .eq('branch_id', branchId)
          .gte('created_date_pht', weekStart)
          .lte('created_date_pht', endDate);

        const currentPO = (pos || []).reduce(
          (sum: number, po: any) => sum + Number(po.total_amount || 0),
          0
        );

        console.log(`💰 Current weekly PO: ₱${currentPO}`);

        const lowerBound = expected - 2500;
        const upperBound = expected + 2500;
        const isWithinRange =
          currentPO >= lowerBound && currentPO <= upperBound;

        console.log(
          `📏 Range check: ${lowerBound} — ${upperBound} | Within range? ${isWithinRange}`
        );

        if (!bypassEnabled && !isWithinRange) {
          console.log('❌ BLOCKING New Sale - outside range');
          setCanCreateNewSale(false);
          setBlockingReason(
            `EXPECTED WEEKLY PO: ₱${expected.toLocaleString()}. Input the Delivery to enable this button`
          );
          setMissingDatesList([]);
          return false;
        }
      } else {
        console.log(
          '⚠️ No target row found for this week/branch → allowing sale'
        );
      }

      // All checks passed
      console.log('✅ All checks passed → New Sale ENABLED');
      setCanCreateNewSale(true);
      setBlockingReason('');
      setMissingDatesList([]);
      return true;
    } catch (err) {
      console.error('Permission check failed:', err);
      setCanCreateNewSale(false);
      setBlockingReason('System error checking permissions');
      setMissingDatesList([]);
      return false;
    }
  };
  const updateQuotas = (branch: any) => {
    if (!branch) return;

    const dailyGen = parseFloat(branch.daily_generic_quota) || 0;
    const dailyTotal = parseFloat(branch.daily_total_quota) || 0;
    const daysInMonth = getDaysInCurrentMonth();

    setStats({
      ...stats,
      // We update the stats object with the calculated quotas
      daily_generic_quota: dailyGen,
      daily_total_quota: dailyTotal,
      weekly_quota: dailyTotal * 7,
      monthly_quota: dailyTotal * daysInMonth,
    });
  };

  const createSystemLog = async (
    type: 'LOGIN' | 'BRANCH_CHANGE',
    branchName: string
  ) => {
    if (!profile?.email) return;

    await supabase.from('system_logs').insert([
      {
        event_type: type,
        user_email: profile.email,
        branch_name: branchName,
        log_message:
          type === 'LOGIN'
            ? `User initiated session at ${branchName}`
            : `User switched active branch to ${branchName}`,
        created_at: new Date().toISOString(),
      },
    ]);
  };

  const logSystemActivity = async (
    type: 'LOGIN' | 'BRANCH_CHANGE',
    branchName: string | undefined,
    email: string | undefined,
    fullName: string | undefined // Add this parameter
  ) => {
    if (!email || !branchName) return;

    await supabase.from('system_logs').insert([
      {
        event_type: type,
        user_email: email,
        user_name: fullName || email.split('@')[0].toUpperCase(), // Fallback to email prefix if name is missing
        branch_name: branchName,
        log_message:
          type === 'LOGIN'
            ? `System session initiated by ${
                fullName || email
              } at ${branchName}`
            : `Branch changed to ${branchName} by ${fullName || email}`,
        created_at: new Date().toISOString(),
      },
    ]);
  };

  useEffect(() => {
    async function getInitialData() {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (!session) return router.push('/login');

        const { data: profileData } = await supabase
          .from('profiles')
          .select('*')
          .eq('id', session.user.id)
          .single();

        setProfile(profileData);

        if (profileData?.org_id) {
          // ==================== BRANCH FILTERING BY USAGE_TYPE ====================
          let branchQuery = supabase
            .from('branches')
            .select('*')
            .eq('org_id', profileData.org_id);

          const usageType = (profileData.usage_type || 'DRUGSTORE')
            .toUpperCase()
            .trim();

          if (usageType === 'DRUGSTORE') {
            branchQuery = branchQuery.eq('is_office_use', false);
          } else if (usageType === 'OFFICE') {
            branchQuery = branchQuery.eq('is_office_use', true);
          }
          // 'BOTH' shows all

          const { data: branchData } = await branchQuery;

          // ==================== SORT ALPHABETICALLY ====================
          const sortedBranches = (branchData || []).sort((a: any, b: any) =>
            a.branch_name.localeCompare(b.branch_name)
          );

          setBranches(sortedBranches);

          // ==================== RESTORE SAVED BRANCH ====================
          const savedBranch = localStorage.getItem('active_branch');
          if (savedBranch) {
            const parsedBranch = JSON.parse(savedBranch);

            const isBranchAllowed =
              usageType === 'BOTH' ||
              (usageType === 'DRUGSTORE' && !parsedBranch.is_office_use) ||
              (usageType === 'OFFICE' && parsedBranch.is_office_use);

            if (isBranchAllowed) {
              setSelectedBranch(parsedBranch);

              setCanCreateNewSale(false);
              setBlockingReason('Checking permissions...');

              await checkNewSalePermission(parsedBranch.id);

              if (profileData?.id) {
                await supabase
                  .from('profiles')
                  .update({ active_branch_id: parsedBranch.id })
                  .eq('id', profileData.id);
              }

              logSystemActivity(
                'LOGIN',
                parsedBranch.branch_name,
                session.user.email,
                profileData?.full_name
              );

              fetchStats(parsedBranch.id);
              updateQuotas(parsedBranch);
              fetchDailyReports(parsedBranch.id);
              if (parsedBranch.is_office_use)
                await fetchOfficeOrders(parsedBranch.id);
              syncDailyReportRealtime(parsedBranch.id);
            } else {
              localStorage.removeItem('active_branch');
            }
          }
        }
      } catch (err) {
        console.error(err);
      } finally {
        setLoading(false);
      }
    }
    getInitialData();
  }, [router]);

  // Load theme from the profile once it arrives. Anything other than the
  // literal string 'light' (including null/undefined) resolves to 'dark'.
  // Also refreshes the cache used by the layout effect above (and by other
  // pages, like NewOrder) so it stays correct across devices/sessions.
  useEffect(() => {
    if (profile) {
      const resolved = profile.theme === 'light' ? 'light' : 'dark';
      setTheme(resolved);
      localStorage.setItem('staffhub_theme', resolved);
    }
  }, [profile]);

  useEffect(() => {
    if (showPriceModal && selectedBranch && searchTerm.length > 1) {
      const delayDebounceFn = setTimeout(async () => {
        const { data } = await supabase
          .from('inventory')
          .select(`id, stock, item_name, price, buy_cost, item_type`)
          .eq('branch_id', selectedBranch.id)
          .ilike('item_name', `%${searchTerm}%`)
          .limit(5);
        setSearchResults(data || []);
      }, 300);
      return () => clearTimeout(delayDebounceFn);
    } else {
      setSearchResults([]);
    }
  }, [searchTerm, showPriceModal, selectedBranch]);

  useEffect(() => {
    if (selectedDay?.dateStr) {
      fetchDayDetails(selectedDay.dateStr);
    }
  }, [selectedDay]);

  useEffect(() => {
    if (selectedBranch?.is_office_use && selectedBranch?.id) {
      loadBranchClientsAndAgents(selectedBranch.id);
    }
  }, [selectedBranch]);

  // Daily Receivables: load once the admin profile + OFFICE branch are known
  useEffect(() => {
    if (isAdmin && selectedBranch?.is_office_use && selectedBranch?.id) {
      fetchDailyReceivables(selectedBranch.id);
    } else {
      setDailyReceivables([]);
    }
  }, [selectedBranch?.id, selectedBranch?.is_office_use, isAdmin]);

  // ==================== TOP 100 PRODUCTS SIDE PANE ====================
  // Loads on StaffHub open / branch change and refreshes every 5 minutes.
  // type = ALL → top 100 overall; GENERIC / BRANDED → top 100 of that type
  const loadTopProducts = async (
    branchId: string,
    type: 'ALL' | 'GENERIC' | 'BRANDED' = 'ALL'
  ) => {
    setTopProductsLoading(true);
    try {
      // Counters reset (weekly Mon 7AM PHT, monthly on the 1st), so we blend
      // them with the snapshots taken right before each reset:
      //   Month basis = last month (sold_monthly_snapshot) + this month so far
      //   Avg / week  = (last week snapshot + this week so far) spread over
      //                 (7 + days since the weekly reset), × 7
      const baseCols =
        'id, item_name, item_type, stock, sold_weekly, sold_monthly, sold_weekly_snapshot, last_restock_date';
      const buildQuery = (withMonthlySnapshot: boolean) => {
        let q = supabase
          .from('inventory')
          .select(
            withMonthlySnapshot ? `${baseCols}, sold_monthly_snapshot` : baseCols
          )
          .eq('branch_id', branchId);
        q = withMonthlySnapshot
          ? q.or('sold_monthly.gt.0,sold_monthly_snapshot.gt.0')
          : q.gt('sold_monthly', 0);
        if (type !== 'ALL') q = q.ilike('item_type', type);
        return q
          .order(withMonthlySnapshot ? 'sold_monthly_snapshot' : 'sold_monthly', {
            ascending: false,
            nullsFirst: false,
          })
          .limit(1000);
      };
      let { data, error } = await buildQuery(true);
      // Fallback if sold_monthly_snapshot column hasn't been added yet
      if (error && (error as any).code === '42703') {
        ({ data, error } = await buildQuery(false));
      }
      if (error) throw error;

      // Days since the weekly reset (pg_cron 0 23 * * 0 UTC = Mon 7:00 AM PHT)
      const now = new Date();
      const lastReset = new Date(
        Date.UTC(
          now.getUTCFullYear(),
          now.getUTCMonth(),
          now.getUTCDate(),
          23,
          0,
          0
        )
      );
      lastReset.setUTCDate(lastReset.getUTCDate() - lastReset.getUTCDay());
      if (lastReset > now) lastReset.setUTCDate(lastReset.getUTCDate() - 7);
      const daysIntoWeek = (now.getTime() - lastReset.getTime()) / 86400000;

      const ranked = ((data as any[]) || [])
        .map((p: any) => {
          const snapW = Number(p.sold_weekly_snapshot || 0);
          const curW = Number(p.sold_weekly || 0);
          const snapM = Number(p.sold_monthly_snapshot || 0);
          const curM = Number(p.sold_monthly || 0);
          return {
            ...p,
            _avgWeekly: ((snapW + curW) / (7 + daysIntoWeek)) * 7,
            _monthBasis: snapM + curM,
            _lastMonth: snapM,
          };
        })
        .filter((p: any) => p._monthBasis > 0)
        .sort(
          (a: any, b: any) =>
            b._monthBasis - a._monthBasis || b._avgWeekly - a._avgWeekly
        )
        .slice(0, 100);
      setTopProducts(ranked);
      setTopProductsUpdatedAt(
        new Date().toLocaleTimeString('en-PH', {
          hour: '2-digit',
          minute: '2-digit',
        })
      );
    } catch (err: any) {
      console.error('Top products load failed:', err);
      setTopProducts([]);
    } finally {
      setTopProductsLoading(false);
    }
  };

  useEffect(() => {
    if (!selectedBranch?.id) return;
    const branchId = selectedBranch.id;
    const type = topProductsType;
    loadTopProducts(branchId, type);
    const interval = setInterval(
      () => loadTopProducts(branchId, type),
      5 * 60 * 1000
    );
    return () => clearInterval(interval);
  }, [selectedBranch?.id, topProductsType]);

  // Remember whether the pane is collapsed (per device)
  useEffect(() => {
    try {
      const saved = localStorage.getItem('staffhub_top_pane');
      if (saved === 'hidden') setShowTopProductsPane(false);
    } catch {}
  }, []);
  // Click a header to sort; click again to flip direction.
  const sortTopProductsBy = (
    key: | 'rank'
      | 'item_name'
      | 'last_restock_date'
      | 'sold_weekly'
      | 'sold_monthly'
      | 'stock'
      | 'item_type'
  ) => {
    setTopProductsSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : {
            key,
            // Text/rank start A→Z / 1→100; numbers & dates start highest/newest first
            dir:
              key === 'rank' || key === 'item_name' || key === 'item_type'
                ? 'asc'
                : 'desc',
          }
    );
  };
  const topSortArrow = (key: string) =>
    topProductsSort.key === key
      ? topProductsSort.dir === 'asc'
        ? ' ▲'
        : ' ▼'
      : '';

  // Stock status for the Top 100 pane.
  // We order twice a week, so:
  //  OUT  = 0 stock
  //  LOW  = less than 1 week of sales left
  //  NEEDS ACTION = OUT/LOW and not restocked in 14+ days (or never)
  //                 → restock it, or look for an alternative
  const getTopProductStatus = (p: any) => {
    const stock = Number(p.stock || 0);
    const weekly = Number(p._avgWeekly ?? p.sold_weekly ?? 0);
    const isOut = stock <= 0;
    const isLow = !isOut && weekly > 0 && stock < weekly;
    const todayPHT = new Date().toLocaleDateString('en-CA', {
      timeZone: 'Asia/Manila',
    });
    const daysSinceRestock = p.last_restock_date
      ? Math.floor(
          (Date.parse(todayPHT) - Date.parse(p.last_restock_date)) / 86400000
        )
      : null;
    const staleRestock = daysSinceRestock === null || daysSinceRestock >= 14;
    const needsAction = (isOut || isLow) && staleRestock;
    return { stock, weekly, isOut, isLow, daysSinceRestock, needsAction };
  };

  const toggleTopProductsPane = () => {
    setShowTopProductsPane((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('staffhub_top_pane', next ? 'shown' : 'hidden');
      } catch {}
      return next;
    });
  };
  // Merge Product Search - Source
  // ==================== MERGE PRODUCT SEARCH - DEBUG VERSION ====================
  // Target Product Search
  // ==================== MERGE PRODUCT SEARCH (NOW FIXED) ====================
  // Target Search
  useEffect(() => {
    if (showMergeModal && selectedBranch && mergeSearchTermTarget.length > 1) {
      const delayDebounceFn = setTimeout(async () => {
        const { data } = await supabase
          .from('inventory')
          .select(
            `id, item_name, stock, price, buy_cost, item_type, sold_weekly, sold_monthly, sold_yearly`
          )
          .eq('branch_id', selectedBranch.id)
          .ilike('item_name', `%${mergeSearchTermTarget}%`)
          .limit(8);

        setMergeSearchResultsTarget(data || []);
      }, 250);
      return () => clearTimeout(delayDebounceFn);
    } else {
      setMergeSearchResultsTarget([]);
    }
  }, [mergeSearchTermTarget, showMergeModal, selectedBranch]);

  // Source Search
  useEffect(() => {
    if (showMergeModal && selectedBranch && mergeSearchTermSource.length > 1) {
      const delayDebounceFn = setTimeout(async () => {
        const { data } = await supabase
          .from('inventory')
          .select(
            `id, item_name, stock, price, buy_cost, item_type, sold_weekly, sold_monthly, sold_yearly`
          )
          .eq('branch_id', selectedBranch.id)
          .ilike('item_name', `%${mergeSearchTermSource}%`)
          .limit(8);

        setMergeSearchResultsSource(data || []);
      }, 250);
      return () => clearTimeout(delayDebounceFn);
    } else {
      setMergeSearchResultsSource([]);
    }
  }, [mergeSearchTermSource, showMergeModal, selectedBranch]);
  // =====================================================================

  // Clear when modal closes
  useEffect(() => {
    if (!showMergeModal) {
      setMergeSearchResultsSource([]);
      setMergeSearchResultsTarget([]);
    }
  }, [showMergeModal]);

  // Preload last 7 days orders + office account status for Calendar (safe version)
  useEffect(() => {
    if (!selectedBranch?.is_office_use || !selectedBranch?.id) return;

    const preloadCalendarData = async () => {
      const now = new Date();
      const sunday = new Date(now);
      sunday.setDate(now.getDate() - now.getDay() + calendarWeekOffset * 7);

      const dates = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(sunday);
        d.setDate(sunday.getDate() + i);
        return d.toISOString().split('T')[0];
      });

      // Get orders for last 7 days
      const { data: ordersData } = await supabase
        .from('orders')
        .select(
          `
            id,
            total_amount,
            client_name,
            created_date_pht
          `
        )
        .eq('branch_id', selectedBranch.id)
        .in('created_date_pht', dates);

      if (!ordersData || ordersData.length === 0) {
        setLast7DaysOrders([]);
        return;
      }

      // Get unique client_names
      const clientNames = [
        ...new Set(ordersData.map((o: any) => o.client_name).filter(Boolean)),
      ];

      // Lookup which clients are office accounts
      const { data: clientsData } = await supabase
        .from('clients')
        .select('client_name, is_office_account')
        .in('client_name', clientNames);

      const officeMap: Record<string, boolean> = {};
      (clientsData || []).forEach((c: any) => {
        officeMap[c.client_name] = c.is_office_account === true;
      });

      // Enrich orders with is_office_account
      const enriched = ordersData.map((order: any) => ({
        ...order,
        clients: { is_office_account: officeMap[order.client_name] || false },
      }));

      setLast7DaysOrders(enriched);
    };

    preloadCalendarData();
  }, [selectedBranch?.id, calendarWeekOffset]);
  // ============================================================================
  // ============================================================================
  // ============================================================================
  // =================================================================================================
  // =====================================================================

  async function fetchStats(branchId: string) {
    const [poRes, orderRes] = await Promise.all([
      supabase
        .from('purchase_orders')
        .select('id', { count: 'exact', head: true })
        .eq('branch_id', branchId),
      supabase
        .from('orders')
        .select('id', { count: 'exact', head: true })
        .eq('branch_id', branchId),
    ]);
    setStats({ poCount: poRes.count || 0, salesCount: orderRes.count || 0 });
  }
  // Update the logic near line 392
  const handleUpdatePrice = async () => {
    if (!selectedProduct) return;

    setLogStatus('PUSHING_CALIBRATION...');
    try {
      const finalType = updatePrices.type || selectedProduct.type;

      const { error } = await supabase
        .from('inventory')
        .update({
          price: updatePrices.selling,
          buy_cost: updatePrices.cost, // ← This is what we want to REMOVE
          item_type: finalType,
        })
        .eq('id', selectedProduct.id);

      if (error) throw error;

      triggerToast('Product Calibration Complete', 'success');

      setSelectedProduct(null);
      setUpdatePrices({ cost: 0, selling: 0, type: '' });
      setSearchTerm('');

      refreshInventoryState();
      setShowPriceModal(false);
    } catch (err: any) {
      triggerToast(err.message, 'error');
    }
  };

  const resetMergeState = () => {
    setSourceProduct(null);
    setTargetProduct(null);
    setMergeSearchTermSource('');
    setMergeSearchTermTarget('');
    setMergeSearchResultsSource([]);
    setMergeSearchResultsTarget([]);
    setIsMerging(false);
  };

  const handleMergeProducts = async () => {
    if (
      !sourceProduct ||
      !targetProduct ||
      sourceProduct.id === targetProduct.id ||
      !selectedBranch
    ) {
      triggerToast('Please select two different products', 'error');
      return;
    }

    const confirmMsg =
      `⚠️ MERGE ${sourceProduct.item_name} (stock: ${sourceProduct.stock}) INTO ${targetProduct.item_name}?\n\n` +
      `This will:\n` +
      `• Reassign ALL historical sales, POs, and adjustments\n` +
      `• Update item_name in purchase_order_items\n` +
      `• Combine stock + sold metrics\n` +
      `• Permanently delete the source product\n\nContinue?`;

    if (!window.confirm(confirmMsg)) return;

    setIsMerging(true);
    setLogStatus('MERGING_PRODUCTS...');

    try {
      // 1. Update dependent tables (including item_name in purchase_order_items)
      await supabase
        .from('order_items')
        .update({ product_id: targetProduct.id })
        .eq('product_id', sourceProduct.id);

      // ← UPDATED: Now also updates item_name
      await supabase
        .from('purchase_order_items')
        .update({
          inventory_id: targetProduct.id,
          item_name: targetProduct.item_name,
        })
        .eq('inventory_id', sourceProduct.id);

      await supabase
        .from('inventory_adjustments')
        .update({ inventory_id: targetProduct.id })
        .eq('inventory_id', sourceProduct.id);

      // 2. Combine stock & sold metrics into target
      const newStock =
        Number(targetProduct.stock || 0) + Number(sourceProduct.stock || 0);
      const newSoldWeekly =
        Number(targetProduct.sold_weekly || 0) +
        Number(sourceProduct.sold_weekly || 0);
      const newSoldMonthly =
        Number(targetProduct.sold_monthly || 0) +
        Number(sourceProduct.sold_monthly || 0);
      const newSoldYearly =
        Number(targetProduct.sold_yearly || 0) +
        Number(sourceProduct.sold_yearly || 0);

      const { error: updateError } = await supabase
        .from('inventory')
        .update({
          stock: newStock,
          sold_weekly: newSoldWeekly,
          sold_monthly: newSoldMonthly,
          sold_yearly: newSoldYearly,
          updated_at: new Date().toISOString(),
          updated_by: profile?.id,
        })
        .eq('id', targetProduct.id);

      if (updateError) throw updateError;

      // 3. Delete source product
      const { error: deleteError } = await supabase
        .from('inventory')
        .delete()
        .eq('id', sourceProduct.id);

      if (deleteError) throw deleteError;

      triggerToast(
        `✅ Successfully merged ${sourceProduct.item_name} into ${targetProduct.item_name}`,
        'success'
      );

      setShowMergeModal(false);
      resetMergeState();
      refreshInventoryState(); // refresh inventory views if open
    } catch (err: any) {
      console.error('Merge failed:', err);
      triggerToast(`Merge failed: ${err.message}`, 'error');
    } finally {
      setIsMerging(false);
      setLogStatus('SYSTEM_READY');
    }
  };

  async function fetchDailyReports(branchId: string) {
    setLogStatus('CHECKING_FOR_MISSING_DATA...');

    const { data: currentReports } = await supabase
      .from('daily_reports')
      .select('*')
      .eq('branch_id', branchId)
      .order('report_date', { ascending: false })
      .limit(31);

    const last7Days = [...Array(7)].map((_, i) => {
      const d = new Date();
      d.setDate(d.getDate() - i);
      return d.toISOString().split('T')[0];
    });

    setLogStatus(`HEALING_${last7Days.length}_DAYS...`);

    for (const dateStr of last7Days) {
      // Step 1: Get only orders for THIS branch + date
      const { data: ordersForDate } = await supabase
        .from('orders')
        .select('id')
        .eq('branch_id', branchId)
        .eq('created_date_pht', dateStr);

      const orderIds = (ordersForDate || []).map((o: any) => o.id);

      if (orderIds.length === 0) continue;

      // Step 2: Get order_items ONLY for this branch's orders
      const { data: orderItems } = await supabase
        .from('order_items')
        .select('type, subtotal, discount')
        .in('order_id', orderIds);

      let gen = 0;
      let brd = 0;
      let ttl = 0;
      let disc = 0;

      (orderItems || []).forEach((oi: any) => {
        const itemType = String(oi.type || '')
          .trim()
          .toLowerCase();
        const gross = Number(oi.subtotal || 0) + Number(oi.discount || 0);

        if (itemType === 'generic') gen += gross;
        else if (itemType === 'branded') brd += gross;

        ttl += gross;
        disc += Number(oi.discount || 0);
      });

      // Fetch existing row first so we NEVER overwrite the notes field
      const { data: existingRow } = await supabase
        .from('daily_reports')
        .select('notes')
        .eq('branch_id', branchId)
        .eq('report_date', dateStr)
        .single();

      await supabase.from('daily_reports').upsert(
        {
          branch_id: branchId,
          report_date: dateStr,
          generic_sales: gen,
          branded_sales: brd,
          total_sales: ttl,
          discount_total: disc,
          branch_name: selectedBranch?.branch_name,
          // Preserve whatever notes were already saved — never overwrite with null
          notes: existingRow?.notes ?? null,
        },
        { onConflict: 'branch_id,report_date' }
      );
    }

    const { data: finalData } = await supabase
      .from('daily_reports')
      .select('*')
      .eq('branch_id', branchId)
      .order('report_date', { ascending: false })
      .limit(31);

    setDailyReports(finalData || []);
    setLogStatus('SYSTEM_READY');
  }
  // Fetch data for the clicked day - SAFE + OFFICE ACCOUNT SUPPORT (using client_name)
  const fetchDayDetails = async (dateStr: string) => {
    if (!selectedBranch?.id) return;

    try {
      // 1. DAILY SALES TABLE - Orders created on this day (original query)
      const { data: ordersData } = await supabase
        .from('orders')
        .select(
          `
            id,
            order_number,
            client_name,
            dr_number,
            pr_number,
            total_amount,
            delivery_date,
            agent,
            created_date_pht
          `
        )
        .eq('branch_id', selectedBranch.id)
        .eq('created_date_pht', dateStr)
        .order('order_number', { ascending: true });

      // 2. ALL PAYMENTS made on this day
      const { data: paymentsData } = await supabase
        .from('daily_payments')
        .select(
          `
    id,
    customer_name,
    amount,
    payment_method,
    cheque_date,
    notes,
    order_id,
    pr_number,
    orders (
      order_number,
      dr_number,
      pr_number,
      client_name,      
      delivery_date,    
      created_date_pht,
      agent
    )
  `
        )
        .eq('branch_id', selectedBranch.id)
        .eq('report_date', dateStr)
        .order('created_at', { ascending: true });

      // === LEGACY / STANDALONE PAYMENTS (order_id IS NULL) ===
      const legacyPaymentsRaw =
        paymentsData?.filter((p: any) => !p.order_id || p.order_id === null) ||
        [];

      // Regular payments (exclude legacy)
      const sameDayPaymentsRaw =
        paymentsData?.filter((p: any) => {
          const orderDate = p.orders?.created_date_pht;
          return orderDate === dateStr && p.order_id;
        }) || [];

      const previousPaymentsRaw =
        paymentsData?.filter((p: any) => {
          const orderDate = p.orders?.created_date_pht;
          return orderDate && orderDate !== dateStr && p.order_id;
        }) || [];

      // 3. Collect all unique client_names for lookup
      const clientNames = new Set<string>();
      [
        ...(ordersData || []),
        ...sameDayPaymentsRaw,
        ...previousPaymentsRaw,
        ...legacyPaymentsRaw,
      ].forEach((item) => {
        const name =
          item.client_name || item.orders?.client_name || item.customer_name;
        if (name) clientNames.add(name);
      });

      // 4. Lookup which clients are office accounts
      let officeClients: Record<string, boolean> = {};
      if (clientNames.size > 0) {
        const { data: clientsData } = await supabase
          .from('clients')
          .select('client_name, is_office_account')
          .in('client_name', Array.from(clientNames));

        officeClients = (clientsData || []).reduce((acc: any, c: any) => {
          acc[c.client_name] = c.is_office_account === true;
          return acc;
        }, {});
      }

      // 5. Enrich orders
      const enrichedOrders = (ordersData || []).map((order: any) => ({
        ...order,
        clients: {
          is_office_account: officeClients[order.client_name] || false,
        },
      }));

      // 6. Enrich regular payments
      const enrichedSameDay = sameDayPaymentsRaw.map((p: any) => ({
        ...p,
        orders: p.orders
          ? {
              ...p.orders,
              clients: {
                is_office_account: officeClients[p.orders.client_name] || false,
              },
            }
          : null,
      }));

      const enrichedPrevious = previousPaymentsRaw.map((p: any) => ({
        ...p,
        orders: p.orders
          ? {
              ...p.orders,
              clients: {
                is_office_account: officeClients[p.orders.client_name] || false,
              },
            }
          : null,
      }));

      // === Enrich legacy payments ===
      const enrichedLegacy = legacyPaymentsRaw.map((p: any) => ({
        ...p,
        orders: null,
      }));

      // Final state updates
      setDayOrders(enrichedOrders);
      setSameDayPayments(enrichedSameDay);
      setDayPayments(enrichedPrevious);
      setLegacyPayments(enrichedLegacy); // ←←← IMPORTANT

      // 7. EXPENSES
      const { data: expensesData } = await supabase
        .from('daily_expenses')
        .select('*')
        .eq('branch_id', selectedBranch.id)
        .eq('report_date', dateStr)
        .order('created_at', { ascending: true });

      setDayExpenses(expensesData || []);
    } catch (err) {
      console.error('Failed to fetch day details:', err);
    }
  };
  // === FETCH WEEKLY REPORT DATA ===
  const fetchWeeklyReport = async () => {
    if (!selectedBranch?.id) return;
    setWeeklyReportLoading(true);

    try {
      const now = new Date();
      const sunday = new Date(now);
      sunday.setDate(now.getDate() - now.getDay() + calendarWeekOffset * 7);

      const dates = Array.from({ length: 7 }, (_, i) => {
        const d = new Date(sunday);
        d.setDate(sunday.getDate() + i);
        return d.toISOString().split('T')[0];
      });

      // Fetch daily_reports for all 7 days
      const { data: reportsData } = await supabase
        .from('daily_reports')
        .select('*')
        .eq('branch_id', selectedBranch.id)
        .in('report_date', dates);

      const reportMap: Record<string, any> = {};
      (reportsData || []).forEach((r: any) => {
        reportMap[r.report_date] = r;
      });

      // Fetch orders for the week (with agent for performance breakdown)
      const { data: ordersData } = await supabase
        .from('orders')
        .select(
          'id, total_amount, client_name, created_date_pht, agent, order_number, dr_number, pr_number'
        )
        .eq('branch_id', selectedBranch.id)
        .in('created_date_pht', dates);

      const clientNames = [
        ...new Set(
          (ordersData || []).map((o: any) => o.client_name).filter(Boolean)
        ),
      ];
      let officeMap: Record<string, boolean> = {};
      if (clientNames.length > 0) {
        const { data: clientsData } = await supabase
          .from('clients')
          .select('client_name, is_office_account')
          .in('client_name', clientNames);
        (clientsData || []).forEach((c: any) => {
          officeMap[c.client_name] = c.is_office_account === true;
        });
      }

      // Fetch payments for the week — full detail for agent/client/online breakdowns
      const { data: paymentsData } = await supabase
        .from('daily_payments')
        .select(
          `
          id, amount, payment_method, report_date, order_id,
          customer_name, pr_number, cheque_date, notes,
          orders (
            id, order_number, dr_number, pr_number,
            client_name, agent, delivery_date, created_date_pht
          )
        `
        )
        .eq('branch_id', selectedBranch.id)
        .in('report_date', dates);

      // Fetch expenses for the week
      const { data: expensesData } = await supabase
        .from('daily_expenses')
        .select('amount, report_date')
        .eq('branch_id', selectedBranch.id)
        .in('report_date', dates);

      const totalExpenses = (expensesData || []).reduce(
        (sum: number, e: any) => sum + Number(e.amount || 0),
        0
      );

      const isOfficePayment = (p: any) =>
        officeMap[(p.orders as any)?.client_name || p.customer_name || ''] ||
        false;
      const isOfficeOrder = (o: any) => officeMap[o.client_name] || false;

      // Build per-day data
      const days = dates.map((dateStr) => {
        const report = reportMap[dateStr] || null;

        const dayOthers = (ordersData || [])
          .filter(
            (o: any) => o.created_date_pht === dateStr && isOfficeOrder(o)
          )
          .reduce(
            (sum: number, o: any) => sum + Number(o.total_amount || 0),
            0
          );

        const gen = Number(report?.generic_sales || 0);
        const brd = Number(report?.branded_sales || 0);
        const disc = Number(report?.discount_total || 0);
        const netTotal = gen + brd - disc - dayOthers;

        const dayPaymentsArr = (paymentsData || []).filter(
          (p: any) => p.report_date === dateStr
        );

        const cashCollected = dayPaymentsArr
          .filter(
            (p: any) => p.payment_method === 'CASH' && !isOfficePayment(p)
          )
          .reduce((sum: number, p: any) => sum + Number(p.amount || 0), 0);

        const chequeCollected = dayPaymentsArr
          .filter(
            (p: any) => p.payment_method === 'CHEQUE' && !isOfficePayment(p)
          )
          .reduce((sum: number, p: any) => sum + Number(p.amount || 0), 0);

        const onlineCollected = dayPaymentsArr
          .filter(
            (p: any) => p.payment_method === 'ONLINE' && !isOfficePayment(p)
          )
          .reduce((sum: number, p: any) => sum + Number(p.amount || 0), 0);

        return {
          dateStr,
          report,
          othersAmount: dayOthers,
          netTotal,
          cashCollected,
          chequeCollected,
          onlineCollected,
        };
      });

      // Totals
      const totals = days.reduce(
        (acc, d) => ({
          gen: acc.gen + Number(d.report?.generic_sales || 0),
          brd: acc.brd + Number(d.report?.branded_sales || 0),
          disc: acc.disc + Number(d.report?.discount_total || 0),
          others: acc.others + d.othersAmount,
          netTotal: acc.netTotal + d.netTotal,
          cashCollected: acc.cashCollected + d.cashCollected,
          chequeCollected: acc.chequeCollected + d.chequeCollected,
          onlineCollected: acc.onlineCollected + (d as any).onlineCollected,
          expenses: totalExpenses,
          actualCash: acc.actualCash + d.cashCollected,
        }),
        {
          gen: 0,
          brd: 0,
          disc: 0,
          others: 0,
          netTotal: 0,
          cashCollected: 0,
          chequeCollected: 0,
          onlineCollected: 0,
          expenses: totalExpenses,
          actualCash: 0,
        }
      );
      totals.actualCash = totals.cashCollected - totalExpenses;

      // ── AGENT WEEKLY QUOTAS from profiles ──
      const { data: profilesData } = await supabase
        .from('profiles')
        .select('full_name, agent_weekly_quota')
        .not('agent_weekly_quota', 'is', null)
        .gt('agent_weekly_quota', 0);

      const quotaMap = new Map<string, number>();
      (profilesData || []).forEach((p: any) => {
        if (p.full_name)
          quotaMap.set(
            p.full_name.trim().toUpperCase(),
            Number(p.agent_weekly_quota || 0)
          );
      });

      console.log('=== QUOTA MAP KEYS ===', Array.from(quotaMap.entries()));

      // ── AGENT SALES PERFORMANCE (exclude office accounts) ──
      // Pre-seed with ALL agents who have a quota so they show even with zero sales this week
      const agentSalesMap = new Map<
        string,
        { total: number; displayName: string }
      >();
      (profilesData || []).forEach((p: any) => {
        if (p.full_name) {
          const displayName = p.full_name.trim();
          const key = displayName.toUpperCase();
          agentSalesMap.set(key, { total: 0, displayName });
        }
      });
      (ordersData || [])
        .filter((o: any) => !isOfficeOrder(o))
        .forEach((o: any) => {
          const displayName = (o.agent || 'MAIN OFFICE').trim();
          const key = displayName.toUpperCase();
          const existing = agentSalesMap.get(key);
          agentSalesMap.set(key, {
            total: (existing?.total || 0) + Number(o.total_amount || 0),
            displayName: existing?.displayName || displayName,
          });
        });

      console.log(
        '=== AGENT SALES MAP KEYS ===',
        Array.from(agentSalesMap.entries()).map(([k, v]) => ({
          key: k,
          displayName: v.displayName,
          total: v.total,
        }))
      );
      console.log('=== PROFILES RAW ===', profilesData);

      // ── AGENT COLLECTIONS PERFORMANCE (exclude office accounts) ──
      const agentCollMap = new Map<
        string,
        { cash: number; cheque: number; online: number }
      >();
      (paymentsData || [])
        .filter((p: any) => !isOfficePayment(p))
        .forEach((p: any) => {
          const agent =
            (p.orders as any)?.agent?.trim() ||
            (p.order_id ? 'MAIN OFFICE' : 'MAIN OFFICE');
          if (!agentCollMap.has(agent))
            agentCollMap.set(agent, { cash: 0, cheque: 0, online: 0 });
          const entry = agentCollMap.get(agent)!;
          const method = (p.payment_method || 'CASH').toUpperCase();
          const amt = Number(p.amount || 0);
          if (method === 'CASH') entry.cash += amt;
          else if (method === 'CHEQUE') entry.cheque += amt;
          else entry.online += amt;
        });

      // ── ONLINE PAYMENTS TABLE ──
      const onlinePayments = (paymentsData || [])
        .filter((p: any) => p.payment_method === 'ONLINE')
        .sort((a: any, b: any) => {
          const nameA = a.customer_name || (a.orders as any)?.client_name || '';
          const nameB = b.customer_name || (b.orders as any)?.client_name || '';
          return nameA.localeCompare(nameB);
        });

      // ── CLIENT TOTALS (sales + payments, exclude office accounts) ──
      const clientSalesMap = new Map<
        string,
        { total: number; agent: string }
      >();
      (ordersData || [])
        .filter((o: any) => !isOfficeOrder(o))
        .forEach((o: any) => {
          const client = o.client_name || 'WALK-IN';
          const existing = clientSalesMap.get(client);
          clientSalesMap.set(client, {
            total: (existing?.total || 0) + Number(o.total_amount || 0),
            agent: existing?.agent || o.agent || 'MAIN OFFICE',
          });
        });

      const clientPayMap = new Map<
        string,
        { cash: number; cheque: number; online: number }
      >();
      (paymentsData || [])
        .filter((p: any) => !isOfficePayment(p))
        .forEach((p: any) => {
          const client =
            (p.orders as any)?.client_name || p.customer_name || 'WALK-IN';
          if (!clientPayMap.has(client))
            clientPayMap.set(client, { cash: 0, cheque: 0, online: 0 });
          const entry = clientPayMap.get(client)!;
          const method = (p.payment_method || 'CASH').toUpperCase();
          const amt = Number(p.amount || 0);
          if (method === 'CASH') entry.cash += amt;
          else if (method === 'CHEQUE') entry.cheque += amt;
          else entry.online += amt;
        });

      // Merge client keys from both sales and payments, sort by total sales desc
      const allClientKeys = [
        ...new Set([...clientSalesMap.keys(), ...clientPayMap.keys()]),
      ];
      const clientRows = allClientKeys
        .map((client) => {
          const salesData = clientSalesMap.get(client);
          const sales = salesData?.total || 0;
          const agent = salesData?.agent || '—';
          const pay = clientPayMap.get(client) || {
            cash: 0,
            cheque: 0,
            online: 0,
          };
          return {
            client,
            agent,
            sales,
            cash: pay.cash,
            cheque: pay.cheque,
            online: pay.online,
            totalPaid: pay.cash + pay.cheque + pay.online,
          };
        })
        .sort((a, b) => b.sales - a.sales);

      setWeeklyReportData({
        days,
        totals,
        agentSales: Array.from(agentSalesMap.entries())
          .map(([key, v]) => ({
            agent: v.displayName,
            total: v.total,
            quota: quotaMap.get(key) || 0,
          }))
          .filter((r) => r.total > 0)
          .sort((a, b) => b.total - a.total),
        agentCollections: Array.from(agentCollMap.entries())
          .map(([agent, v]) => ({
            agent,
            ...v,
            total: v.cash + v.cheque + v.online,
          }))
          .sort((a, b) => b.total - a.total),
        onlinePayments,
        clientRows,
      } as any);
      setShowWeeklyReportModal(true);
    } catch (err) {
      console.error('Failed to fetch weekly report:', err);
      triggerToast('Failed to load weekly report', 'error');
    } finally {
      setWeeklyReportLoading(false);
    }
  };
  // === DAILY RECEIVABLES (admin accounts + OFFICE branches only) ===
  // CASH + ONLINE = payments recorded today.
  // CHEQUE = cheques whose CHEQUE DATE is today (whenever they were recorded),
  // since that is the day the cheque actually becomes receivable.
  // created_by may hold a profile id or an email — attach the person's name
  // as created_by_name (falls back to the raw value)
  const attachCreatorNames = async (rows: any[]) => {
    const creators = [
      ...new Set(rows.map((r: any) => r.created_by).filter(Boolean)),
    ].map(String);
    if (creators.length) {
      const nameMap: Record<string, string> = {};
      const ids = creators.filter((c) => /^[0-9a-f-]{36}$/i.test(c));
      const emails = creators.filter((c) => c.includes('@'));
      if (ids.length) {
        const { data: byId } = await supabase
          .from('profiles')
          .select('id, full_name, email')
          .in('id', ids);
        (byId || []).forEach((pr: any) => {
          nameMap[pr.id] = pr.full_name || pr.email;
        });
      }
      if (emails.length) {
        const { data: byEmail } = await supabase
          .from('profiles')
          .select('full_name, email')
          .in('email', emails);
        (byEmail || []).forEach((pr: any) => {
          nameMap[pr.email] = pr.full_name || pr.email;
        });
      }
      rows.forEach((r: any) => {
        r.created_by_name = nameMap[String(r.created_by)] || r.created_by;
      });
    }
  };

  // Flag payments whose client is an office account (clients.is_office_account)
  // — matched by order client_name, else customer_name (same as Weekly Report)
  const attachOfficeFlags = async (rows: any[]) => {
    const names = [
      ...new Set(
        rows
          .map((r: any) => r.orders?.client_name || r.customer_name)
          .filter(Boolean)
      ),
    ].map(String);
    const officeMap: Record<string, boolean> = {};
    if (names.length) {
      const { data: clientsData } = await supabase
        .from('clients')
        .select('client_name, is_office_account')
        .in('client_name', names);
      (clientsData || []).forEach((c: any) => {
        officeMap[c.client_name] = c.is_office_account === true;
      });
    }
    rows.forEach((r: any) => {
      r.is_office_account =
        officeMap[r.orders?.client_name || r.customer_name || ''] || false;
    });
  };

  // === UPCOMING RECEIVABLES: post-dated cheques (cheque date after today) ===
  const fetchUpcomingCheques = async (branchId: string) => {
    if (!branchId) return;
    const today = new Date().toISOString().split('T')[0];
    setUpcomingLoading(true);
    try {
      const { data, error } = await supabase
        .from('daily_payments')
        .select(
          `
          id, amount, payment_method, cheque_date, pr_number, customer_name,
          notes, created_at, report_date, created_by, order_id,
          orders ( order_number, client_name )
        `
        )
        .eq('branch_id', branchId)
        .eq('payment_method', 'CHEQUE')
        .gt('cheque_date', today)
        .order('cheque_date', { ascending: true })
        .order('created_at', { ascending: true });
      if (error) throw error;
      const rows: any[] = data || [];
      await attachCreatorNames(rows);
      setUpcomingCheques(rows);
    } catch (err: any) {
      console.error('Upcoming receivables error:', err);
      triggerToast(
        'Failed to load Upcoming Receivables: ' + err.message,
        'error'
      );
    } finally {
      setUpcomingLoading(false);
    }
  };

  const fetchDailyReceivables = async (branchId: string) => {
    if (!branchId) return;
    const today = new Date().toISOString().split('T')[0];
    const cols = `
      id, amount, payment_method, cheque_date, pr_number, customer_name,
      notes, created_at, report_date, created_by, order_id,
      checked_by, checked_at,
      orders ( order_number, client_name, total_amount, remaining_balance )
    `;
    setDailyReceivablesLoading(true);
    try {
      const [cashOnline, cheques] = await Promise.all([
        supabase
          .from('daily_payments')
          .select(cols)
          .eq('branch_id', branchId)
          .eq('report_date', today)
          .in('payment_method', ['CASH', 'ONLINE']),
        supabase
          .from('daily_payments')
          .select(cols)
          .eq('branch_id', branchId)
          .eq('payment_method', 'CHEQUE')
          .eq('cheque_date', today),
      ]);
      if (cashOnline.error) throw cashOnline.error;
      if (cheques.error) throw cheques.error;

      // Today's RETURNS (daily_returns) — shown inside the client's group so a
      // payment that had a return deducted makes sense. Not counted in totals.
      let returnRows: any[] = [];
      const { data: returnsData, error: returnsError } = await supabase
        .from('daily_returns')
        .select(
          'id, report_date, customer_name, order_id, order_number, amount, notes, created_at, created_by, checked_by, checked_at'
        )
        .eq('branch_id', branchId)
        .eq('report_date', today);
      if (returnsError) {
        console.warn('daily_returns load warning:', returnsError);
      } else if (returnsData && returnsData.length) {
        // Use the order's client_name when linked, so it groups with payments
        const orderIds = [
          ...new Set(returnsData.map((r: any) => r.order_id).filter(Boolean)),
        ];
        const orderMap: Record<string, any> = {};
        if (orderIds.length) {
          const { data: retOrders } = await supabase
            .from('orders')
            .select('id, order_number, client_name')
            .in('id', orderIds);
          (retOrders || []).forEach((o: any) => {
            orderMap[o.id] = o;
          });
        }
        returnRows = returnsData.map((r: any) => {
          const o = r.order_id ? orderMap[r.order_id] : null;
          return {
            ...r,
            _kind: 'RETURN',
            payment_method: 'RETURN',
            orders: {
              order_number: o?.order_number || r.order_number || null,
              client_name: o?.client_name || r.customer_name || null,
            },
          };
        });
      }

      const methodOrder: Record<string, number> = {
        CASH: 0,
        ONLINE: 1,
        CHEQUE: 2,
        RETURN: 3,
      };
      const rows = [
        ...(cashOnline.data || []),
        ...(cheques.data || []),
        ...returnRows,
      ].sort(
        (a: any, b: any) =>
          (methodOrder[a.payment_method] ?? 9) -
            (methodOrder[b.payment_method] ?? 9) ||
          String(a.created_at || '').localeCompare(String(b.created_at || ''))
      );

      await attachCreatorNames(rows);
      await attachOfficeFlags(rows);
      setDailyReceivables(rows);
    } catch (err: any) {
      console.error('Daily receivables error:', err);
      triggerToast('Failed to load Daily Receivables: ' + err.message, 'error');
    } finally {
      setDailyReceivablesLoading(false);
    }
  };

  // Mark a Daily Receivables entry as checked (same convention as
  // daily_reports: checked_by = checker's full name)
  const handleCheckReceivable = async (payment: any) => {
    if (!payment?.id || checkingReceivableId) return;
    const checker = profile?.full_name || profile?.email || 'Admin';
    const checkedAt = new Date().toISOString();
    setCheckingReceivableId(payment.id);
    try {
      const { error } = await supabase
        .from(payment._kind === 'RETURN' ? 'daily_returns' : 'daily_payments')
        .update({ checked_by: checker, checked_at: checkedAt })
        .eq('id', payment.id);
      if (error) throw error;
      setDailyReceivables((prev: any[]) =>
        prev.map((p: any) =>
          p.id === payment.id
            ? { ...p, checked_by: checker, checked_at: checkedAt }
            : p
        )
      );
      triggerToast(`✅ Checked by ${checker}`, 'success');
    } catch (err: any) {
      console.error('Check receivable error:', err);
      triggerToast('Failed to mark as checked: ' + err.message, 'error');
    } finally {
      setCheckingReceivableId(null);
    }
  };

  // Undo a check — only the person who checked it can undo it
  const handleUndoCheckReceivable = async (payment: any) => {
    if (!payment?.id || checkingReceivableId) return;
    const me = profile?.full_name || profile?.email || 'Admin';
    if (payment.checked_by !== me) {
      triggerToast(
        `Only ${payment.checked_by} can undo this check`,
        'error'
      );
      return;
    }
    if (!window.confirm('Undo your check on this payment?')) return;
    setCheckingReceivableId(payment.id);
    try {
      const { data: undone, error } = await supabase
        .from(payment._kind === 'RETURN' ? 'daily_returns' : 'daily_payments')
        .update({ checked_by: null, checked_at: null })
        .eq('id', payment.id)
        .eq('checked_by', me) // only clears it if it's still your check
        .select('id');
      if (error) throw error;
      if (!undone || undone.length === 0) {
        triggerToast('Nothing to undo — check was changed elsewhere', 'error');
        if (selectedBranch?.id) await fetchDailyReceivables(selectedBranch.id);
        return;
      }
      setDailyReceivables((prev: any[]) =>
        prev.map((p: any) =>
          p.id === payment.id
            ? { ...p, checked_by: null, checked_at: null }
            : p
        )
      );
      triggerToast('↩️ Check undone', 'success');
    } catch (err: any) {
      console.error('Undo check error:', err);
      triggerToast('Failed to undo check: ' + err.message, 'error');
    } finally {
      setCheckingReceivableId(null);
    }
  };

  // === OFFICE USE - FETCH 3 TABLES ===
  const fetchOfficeOrders = async (branchId: string) => {
    if (!branchId) return;

    // 1. PREPARATION
    const { data: pending } = await supabase
      .from('orders')
      .select(
        'id, order_number, created_date_pht, status, total_amount, agent, client_name, due_date'
      )
      .eq('branch_id', branchId)
      .eq('status', 'PENDING')
      .order('created_date_pht', { ascending: true });

    // 2. FOR DELIVERY
    const { data: delivery } = await supabase
      .from('orders')
      .select(
        'id, order_number, created_date_pht, status, total_amount, agent, client_name, due_date, delivery_date'
      )
      .eq('branch_id', branchId)
      .eq('status', 'FOR DELIVERY')
      .order('created_date_pht', { ascending: true });

    // 3. FOR COLLECTION
    const { data: collection } = await supabase
      .from('orders')
      .select(
        'id, order_number, created_date_pht, status, total_amount, agent, client_name, due_date, delivery_date, remaining_balance,notes, dr_number'
      )
      .eq('branch_id', branchId)
      .eq('status', 'FOR COLLECTION')
      .order('created_date_pht', { ascending: true });

    setPendingOrders(pending || []);
    setDeliveryOrders(delivery || []);
    setCollectionOrders(collection || []);

    // Keep Daily Receivables in step with every collect / reverse / change
    if (isAdmin) await fetchDailyReceivables(branchId);
  };

  // ==================== EXPORT FOR DELIVERY / FOR COLLECTION ====================
  // Uses the SAME filters as the on-screen lists so the file matches what you see.
  const getFilteredDeliveryOrders = () =>
    deliveryOrders.filter((order: any) => {
      const matchesDate =
        !deliveryFilter.date || order.created_date_pht === deliveryFilter.date;
      const matchesClient =
        !deliveryFilter.client ||
        (order.client_name || '').toLowerCase() ===
          deliveryFilter.client.toLowerCase();
      const matchesAgent =
        !deliveryFilter.agent ||
        (order.agent || 'MAIN OFFICE').toLowerCase() ===
          deliveryFilter.agent.toLowerCase();
      const hasAmount = Number(order.total_amount) !== 0;
      return matchesDate && matchesClient && matchesAgent && hasAmount;
    });

  const getFilteredCollectionOrders = () =>
    collectionOrders.filter((order: any) => {
      const today = new Date().toISOString().split('T')[0];
      const isOverdue =
        showOverdueCollection &&
        order.due_date &&
        order.due_date < today &&
        Number(order.remaining_balance || 0) > 0;
      if (showOverdueCollection && !isOverdue) return false;
      const matchesDate =
        !collectionFilter.date ||
        order.created_date_pht === collectionFilter.date;
      const matchesClient =
        !collectionFilter.client ||
        (order.client_name || '').toLowerCase() ===
          collectionFilter.client.toLowerCase();
      const matchesAgent =
        !collectionFilter.agent ||
        (order.agent || 'MAIN OFFICE').toLowerCase() ===
          collectionFilter.agent.toLowerCase();
      return matchesDate && matchesClient && matchesAgent;
    });

  const exportDeliveryOrders = () => {
    try {
      const rows = getFilteredDeliveryOrders();
      if (rows.length === 0) {
        triggerToast('No FOR DELIVERY orders to export', 'error');
        return;
      }
      const data: any[] = rows.map((o: any) => ({
        'Order Date': o.created_date_pht || '',
        'Order #': o.order_number || '',
        Client: o.client_name || '',
        Agent: o.agent || 'MAIN OFFICE',
        'Total Amount': Number(o.total_amount || 0),
        'Due Date': o.due_date || '',
        Status: o.status || '',
      }));
      data.push({
        'Order Date': '',
        'Order #': 'TOTAL',
        Client: `${rows.length} order(s)`,
        Agent: '',
        'Total Amount': rows.reduce(
          (s: number, o: any) => s + Number(o.total_amount || 0),
          0
        ),
        'Due Date': '',
        Status: '',
      });
      const ws = XLSX.utils.json_to_sheet(data);
      ws['!cols'] = [
        { wch: 12 },
        { wch: 18 },
        { wch: 32 },
        { wch: 20 },
        { wch: 14 },
        { wch: 12 },
        { wch: 14 },
      ];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'For Delivery');
      const stamp = new Date().toISOString().split('T')[0];
      XLSX.writeFile(
        wb,
        `${selectedBranch?.branch_name || 'Branch'}_For_Delivery_${stamp}.xlsx`
      );
      triggerToast(`Exported ${rows.length} FOR DELIVERY order(s)`, 'success');
    } catch (err: any) {
      console.error('Export delivery failed:', err);
      triggerToast('Export failed: ' + (err?.message || err), 'error');
    }
  };

  const exportCollectionOrders = () => {
    try {
      const rows = getFilteredCollectionOrders();
      if (rows.length === 0) {
        triggerToast('No FOR COLLECTION orders to export', 'error');
        return;
      }
      const today = new Date().toISOString().split('T')[0];
      const data: any[] = rows.map((o: any) => {
        const total = Number(o.total_amount || 0);
        const bal = Number(o.remaining_balance || 0);
        const pastDue = !!(o.due_date && o.due_date < today && bal > 0);
        return {
          'Order Date': o.created_date_pht || '',
          'Order #': o.order_number || '',
          'DR #': o.dr_number || '',
          Client: o.client_name || '',
          Agent: o.agent || 'MAIN OFFICE',
          'Delivery Date': o.delivery_date || '',
          'Due Date': o.due_date || '',
          'Total Amount': total,
          Paid: total - bal,
          'Remaining Balance': bal,
          'Past Due': pastDue ? 'YES' : '',
          Notes: o.notes || '',
        };
      });
      const sumTotal = rows.reduce(
        (s: number, o: any) => s + Number(o.total_amount || 0),
        0
      );
      const sumBal = rows.reduce(
        (s: number, o: any) => s + Number(o.remaining_balance || 0),
        0
      );
      data.push({
        'Order Date': '',
        'Order #': 'TOTAL',
        'DR #': '',
        Client: `${rows.length} order(s)`,
        Agent: '',
        'Delivery Date': '',
        'Due Date': '',
        'Total Amount': sumTotal,
        Paid: sumTotal - sumBal,
        'Remaining Balance': sumBal,
        'Past Due': '',
        Notes: '',
      });
      const ws = XLSX.utils.json_to_sheet(data);
      ws['!cols'] = [
        { wch: 12 },
        { wch: 18 },
        { wch: 12 },
        { wch: 32 },
        { wch: 20 },
        { wch: 13 },
        { wch: 12 },
        { wch: 14 },
        { wch: 14 },
        { wch: 16 },
        { wch: 9 },
        { wch: 50 },
      ];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'For Collection');
      XLSX.writeFile(
        wb,
        `${selectedBranch?.branch_name || 'Branch'}_For_Collection${
          showOverdueCollection ? '_PastDue' : ''
        }_${today}.xlsx`
      );
      triggerToast(
        `Exported ${rows.length} FOR COLLECTION order(s)`,
        'success'
      );
    } catch (err: any) {
      console.error('Export collection failed:', err);
      triggerToast('Export failed: ' + (err?.message || err), 'error');
    }
  };

  // Load Clients and Agents for dropdown filters (Office Use only)
  const loadBranchClientsAndAgents = async (branchId: string) => {
    if (!branchId) return;

    console.log('🔄 Loading clients & agents for branch:', branchId);

    // 1. Clients for this branch
    const { data: clientsData, error: clientError } = await supabase
      .from('clients')
      .select('id, client_name')
      .eq('branch_id', branchId)
      .order('client_name', { ascending: true });

    if (clientError) console.error('Clients load error:', clientError);
    setBranchClients(clientsData || []);
    console.log(`📋 Loaded ${clientsData?.length || 0} clients`);

    // 2. Agents from profiles table
    const { data: agentsData, error: agentError } = await supabase
      .from('profiles')
      .select('id, full_name, email')
      .eq('is_agent', true)
      .order('full_name', { ascending: true });

    if (agentError) console.error('Agents load error:', agentError);
    setBranchAgents(agentsData || []);
    console.log(`👤 Loaded ${agentsData?.length || 0} agents`);
  };
  // === MARK AS FOR COLLECTION (DELIVERED button) ===
  // === DELIVERED BUTTON - Set to FOR COLLECTION + update delivery_date ===
  // === DELIVERED BUTTON - Move to FOR COLLECTION + set remaining_balance correctly ===
  // === DELIVERED BUTTON → Opens DR# Modal ===
  // === DELIVERED BUTTON → Opens DR# Modal ===
  const markAsForCollection = async (orderId: string, orderNumber: string) => {
    // Just open the modal (no need to fetch here)
    setPendingDROrder({ id: orderId, order_number: orderNumber });
    setDrNumberInput('');
    setShowDRModal(true);
  };
  // === CONFIRM DR# AND MOVE TO FOR COLLECTION ===
  // === CONFIRM DR# AND MOVE TO FOR COLLECTION ===
  const handleConfirmDR = async () => {
    if (!pendingDROrder) return;

    try {
      const today = new Date().toISOString().split('T')[0];

      // Fetch total_amount so we can set correct remaining_balance
      const { data: order } = await supabase
        .from('orders')
        .select('total_amount')
        .eq('id', pendingDROrder.id)
        .single();

      const { error } = await supabase
        .from('orders')
        .update({
          status: 'FOR COLLECTION',
          delivery_date: today,
          dr_number: drNumberInput.trim() || null,
          remaining_balance: Number(order?.total_amount || 0), // ← Now correct
        })
        .eq('id', pendingDROrder.id);

      if (error) throw error;

      triggerToast(
        `Order ${pendingDROrder.order_number} moved to FOR COLLECTION (DR# ${
          drNumberInput || '—'
        })`,
        'success'
      );

      setShowDRModal(false);
      setPendingDROrder(null);
      setDrNumberInput('');

      await fetchOfficeOrders(selectedBranch.id);
    } catch (err: any) {
      triggerToast('Failed to update: ' + err.message, 'error');
    }
  };
  // === COLLECT PAYMENT MODAL HANDLER ===
  // === COLLECT PAYMENT MODAL HANDLER (saves to orders + daily_payments) ===
  // === COLLECT PAYMENT MODAL HANDLER - Saves PR# to both orders and daily_payments ===
  // === COLLECT PAYMENT MODAL HANDLER - ROBUST PR# APPENDING ===
  // === UPDATE CLIENTS HANDLERS ===
  const fetchClients = async () => {
    if (!selectedBranch?.id) return;
    setClientsLoading(true);
    const { data, error } = await supabase
      .from('clients')
      .select(
        'id, client_name, owner, birthday, allowed_terms, average_order, monthly_order, agent, phone, address, email, notes, is_office_account, pending_collection, total_orders'
      )
      .eq('branch_id', selectedBranch.id)
      .order('client_name', { ascending: true });
    if (!error) setClientsList(data || []);
    setClientsLoading(false);
  };

  const handleSaveClient = async () => {
    if (!editingClient) return;
    setIsSavingClient(true);
    try {
      const { error } = await supabase
        .from('clients')
        .update({
          client_name:
            clientForm.client_name?.trim() || editingClient.client_name,
          owner: clientForm.owner?.trim() || null,
          birthday: clientForm.birthday || null,
          allowed_terms: clientForm.allowed_terms?.trim() || null,
          average_order: Number(clientForm.average_order) || 0,
          monthly_order: Number(clientForm.monthly_order) || 0,
          agent: clientForm.agent?.trim() || null,
          phone: clientForm.phone?.trim() || null,
          address: clientForm.address?.trim() || null,
          email: clientForm.email?.trim() || null,
          notes: clientForm.notes?.trim() || null,
          is_office_account: clientForm.is_office_account === true,
          updated_at: new Date().toISOString(),
        })
        .eq('id', editingClient.id);
      if (error) throw error;
      triggerToast(
        `✅ ${clientForm.client_name} updated successfully`,
        'success'
      );
      setEditingClient(null);
      setClientForm({});
      await fetchClients();
    } catch (err: any) {
      triggerToast(`Failed to update client: ${err.message}`, 'error');
    } finally {
      setIsSavingClient(false);
    }
  };

  // === COLLECT PAYMENT MODAL HANDLER - NOW USING TOAST ===
  const handleCollectPayment = async () => {
    const remainingBalance = Number(
      selectedCollectionOrder?.remaining_balance || 0
    );
    if (!selectedCollectionOrder) return;
    if (paymentAmount <= 0 && remainingBalance > 0) return;

    // ←←← Guard: prevent double-submission if button is tapped twice
    if (isSubmittingPayment) return;

    // ←←← NEW: Require reference/notes for ONLINE payments
    if (
      paymentMethodModal === 'ONLINE' &&
      (!collectionNotes || collectionNotes.trim() === '')
    ) {
      triggerToast(
        'Reference number / Notes is REQUIRED for ONLINE payments',
        'error'
      );
      return;
    }

    // ←←← NEW: Cheque date cannot be earlier than the order creation date
    if (paymentMethodModal === 'CHEQUE') {
      if (!chequeDateModal) {
        triggerToast('Cheque date is REQUIRED for CHEQUE payments', 'error');
        return;
      }
      const chequeDateError = getChequeDateError(
        chequeDateModal,
        selectedCollectionOrder.created_date_pht
      );
      if (chequeDateError) {
        triggerToast(chequeDateError, 'error');
        return;
      }
    }

    setIsSubmittingPayment(true);

    try {
      const currentRemaining = Number(
        selectedCollectionOrder.remaining_balance || 0
      );
      const newRemaining = Math.max(0, currentRemaining - paymentAmount);
      const isFullyPaid = newRemaining <= 0;

      const today = new Date().toISOString().split('T')[0];

      const statusUpdate = isFullyPaid ? 'completed' : 'FOR COLLECTION';

      const paymentNote = `${paymentMethodModal} payment of P${paymentAmount} on ${new Date().toLocaleDateString(
        'en-US'
      )}${
        paymentMethodModal === 'CHEQUE'
          ? ` (Cheque Date: ${chequeDateModal})`
          : ''
      }. ${collectionNotes || ''}`;

      const existingNotes = selectedCollectionOrder.notes
        ? selectedCollectionOrder.notes.trim() + '\n\n'
        : '';
      const updatedNotes = existingNotes + paymentNote;

      // === ROBUST PR# APPENDING ===
      let finalPrNumber = prNumberInput.trim();

      if (finalPrNumber) {
        const { data: latestOrder } = await supabase
          .from('orders')
          .select('pr_number')
          .eq('id', selectedCollectionOrder.id)
          .single();

        const existingPr = latestOrder?.pr_number?.trim();

        if (existingPr) {
          if (!existingPr.includes(finalPrNumber)) {
            finalPrNumber = `${existingPr}, ${finalPrNumber}`;
          } else {
            finalPrNumber = existingPr;
          }
        }
      }

      // 1. Update orders table
      const { error: orderError } = await supabase
        .from('orders')
        .update({
          remaining_balance: newRemaining,
          status: statusUpdate,
          paid_date: isFullyPaid ? today : null,
          pr_number: finalPrNumber || null,
          notes: updatedNotes,
        })
        .eq('id', selectedCollectionOrder.id);

      if (orderError) throw orderError;

      // 2. Insert into daily_payments
      const { error: paymentError } = await supabase
        .from('daily_payments')
        .insert([
          {
            branch_id: selectedBranch.id,
            report_date: today,
            customer_name: selectedCollectionOrder.client_name || 'WALK-IN',
            amount: paymentAmount,
            payment_method: paymentMethodModal,
            cheque_date:
              paymentMethodModal === 'CHEQUE' ? chequeDateModal || null : null,
            notes: collectionNotes || '',
            order_id: selectedCollectionOrder.id,
            pr_number: prNumberInput.trim() || null,
            created_by: profile?.id || null,
          },
        ]);

      if (paymentError) console.warn('daily_payments warning:', paymentError);

      // ✅ SUCCESS TOAST
      triggerToast(
        isFullyPaid
          ? `✅ Full payment recorded. Order marked as COMPLETED.`
          : `✅ Payment recorded. New balance: ₱${newRemaining.toLocaleString()}`,
        'success'
      );

      setShowCollectionModal(false);

      // Reset form
      setPaymentAmount(0);
      setChequeDateModal('');
      setCollectionNotes('');
      setPrNumberInput('');

      await fetchOfficeOrders(selectedBranch.id);
    } catch (err: any) {
      triggerToast(`❌ Failed to record payment: ${err.message}`, 'error');
    } finally {
      setIsSubmittingPayment(false);
    }
  };

  // === GLOBAL DAY PAYMENTS REVERSE (All today's payments) ===
  const openDayPaymentsReverseModal = async () => {
    if (!selectedBranch?.id) return;

    const today = new Date().toISOString().split('T')[0];

    try {
      const { data: payments, error } = await supabase
        .from('daily_payments')
        .select(
          `
          id,
          amount,
          payment_method,
          cheque_date,
          pr_number,
          customer_name,
          notes,
          created_at,
          order_id,
          orders (
            order_number,
            client_name,
            status,
            remaining_balance,
            total_amount,
            created_date_pht
          )
        `
        )
        .eq('branch_id', selectedBranch.id)
        .eq('report_date', today)
        .order('created_at', { ascending: false });

      if (error) throw error;

      setDayPaymentsList(payments || []);
      setSelectedDayPayment(null);
      setIsChangingPaymentMethod(false);
      setPendingPaymentMethod(null);
      setPendingChequeDate('');
      setPendingPaymentNotes('');
      setShowDayReverseModal(true);
    } catch (err: any) {
      triggerToast("Failed to load today's payments: " + err.message, 'error');
    }
  };

  const handleReverseDayPayment = async () => {
    if (!selectedDayPayment) return;

    const payment = selectedDayPayment;
    const amount = Number(payment.amount || 0);

    let confirmMsg = `Reverse payment of ₱${amount.toLocaleString()}?\n\n`;
    confirmMsg += `Customer: ${
      payment.customer_name || payment.orders?.client_name || 'N/A'
    }\n`;
    confirmMsg += `Method: ${payment.payment_method}\n`;
    if (payment.pr_number) confirmMsg += `PR#: ${payment.pr_number}\n`;
    confirmMsg += `\nThis will delete the payment record`;

    if (payment.order_id) {
      confirmMsg += ` and restore the balance on Order ${
        payment.orders?.order_number || ''
      }`;
    }

    if (!window.confirm(confirmMsg)) return;

    try {
      // 1. Delete the payment
      const { error: deleteErr } = await supabase
        .from('daily_payments')
        .delete()
        .eq('id', payment.id);
      if (deleteErr) throw deleteErr;

      // 2. Restore order balance + status (if linked to an order)
      if (payment.order_id && payment.orders) {
        const currentBalance = Number(payment.orders.remaining_balance || 0);
        const originalTotal = Number(payment.orders.total_amount || 0);

        // Add back the reversed amount (never exceed original total)
        const newBalance = Math.min(currentBalance + amount, originalTotal);

        // Simple and correct status logic
        const finalStatus = newBalance <= 0 ? 'completed' : 'FOR COLLECTION';

        const updatePayload: any = {
          remaining_balance: newBalance,
          status: finalStatus,
        };

        // Clear paid_date if order is no longer fully paid
        if (
          finalStatus === 'FOR COLLECTION' &&
          payment.orders.status === 'completed'
        ) {
          updatePayload.paid_date = null;
        }

        await supabase
          .from('orders')
          .update(updatePayload)
          .eq('id', payment.order_id);
      }

      triggerToast(
        `✅ Payment of ₱${amount.toLocaleString()} reversed successfully`,
        'success'
      );

      setShowDayReverseModal(false);
      setDayPaymentsList([]);
      setSelectedDayPayment(null);

      // Refresh views
      if (selectedBranch?.is_office_use) {
        await fetchOfficeOrders(selectedBranch.id);
      }
      if (selectedDay?.dateStr) {
        await fetchDayDetails(selectedDay.dateStr);
      }
    } catch (err: any) {
      console.error('Reverse payment error:', err);
      triggerToast('Failed to reverse: ' + err.message, 'error');
    }
  };

  // === CHANGE PAYMENT METHOD (for a payment selected in the Reverse modal) ===
  const handleChangePaymentMethod = async () => {
    if (!selectedDayPayment || !pendingPaymentMethod) return;

    // Same rule as standalone + collection payments: ONLINE needs a reference
    if (
      pendingPaymentMethod === 'ONLINE' &&
      (!pendingPaymentNotes || pendingPaymentNotes.trim() === '')
    ) {
      triggerToast(
        'Reference number / Notes is REQUIRED for ONLINE payments',
        'error'
      );
      return;
    }

    const noChange =
      pendingPaymentMethod === selectedDayPayment.payment_method &&
      (pendingPaymentMethod !== 'CHEQUE' ||
        pendingChequeDate === (selectedDayPayment.cheque_date || '')) &&
      (pendingPaymentMethod !== 'ONLINE' ||
        pendingPaymentNotes === (selectedDayPayment.notes || ''));
    if (noChange) {
      setIsChangingPaymentMethod(false);
      return;
    }

    // Cheque date cannot be earlier than the linked order's creation date
    // (legacy payments with no order have nothing to compare against)
    if (pendingPaymentMethod === 'CHEQUE') {
      if (!pendingChequeDate) {
        triggerToast('Cheque date is REQUIRED for CHEQUE payments', 'error');
        return;
      }
      const chequeDateError = getChequeDateError(
        pendingChequeDate,
        selectedDayPayment.orders?.created_date_pht
      );
      if (chequeDateError) {
        triggerToast(chequeDateError, 'error');
        return;
      }
    }

    try {
      const updatePayload: any = { payment_method: pendingPaymentMethod };
      if (pendingPaymentMethod === 'CHEQUE') {
        updatePayload.cheque_date = pendingChequeDate || null;
      }
      if (pendingPaymentMethod === 'ONLINE') {
        updatePayload.notes = pendingPaymentNotes.trim();
      }

      const { error } = await supabase
        .from('daily_payments')
        .update(updatePayload)
        .eq('id', selectedDayPayment.id);
      if (error) throw error;

      // Reflect the change in the list + current selection immediately
      setDayPaymentsList((prev: any[]) =>
        prev.map((p: any) =>
          p.id === selectedDayPayment.id ? { ...p, ...updatePayload } : p
        )
      );
      setSelectedDayPayment((prev: any) =>
        prev ? { ...prev, ...updatePayload } : prev
      );
      setIsChangingPaymentMethod(false);

      triggerToast(
        `✅ Payment method changed to ${pendingPaymentMethod}`,
        'success'
      );

      // Refresh views that depend on payment_method (cash/cheque totals, etc.)
      if (selectedBranch?.is_office_use) {
        await fetchOfficeOrders(selectedBranch.id);
      }
      if (selectedDay?.dateStr) {
        await fetchDayDetails(selectedDay.dateStr);
      }
    } catch (err: any) {
      console.error('Change payment method error:', err);
      triggerToast('Failed to change payment method: ' + err.message, 'error');
    }
  };

  // === ADD EXPENSE HANDLER ===
  const handleAddExpense = async () => {
    if (!newExpenseName || newExpenseAmount <= 0 || !selectedDay?.dateStr)
      return;

    try {
      const { error } = await supabase.from('daily_expenses').insert([
        {
          branch_id: selectedBranch.id,
          report_date: selectedDay.dateStr,
          expense_name: newExpenseName,
          amount: newExpenseAmount,
        },
      ]);

      if (error) throw error;

      triggerToast('Expense added successfully', 'success');

      // Reset and close
      setNewExpenseName('');
      setNewExpenseAmount(0);
      setShowAddExpenseModal(false);

      // Refresh the expenses list
      await fetchDayDetails(selectedDay.dateStr);
    } catch (err: any) {
      alert('Failed to add expense: ' + err.message);
    }
  };

  // === DELETE EXPENSE ===
  const handleDeleteExpense = async (
    expenseId: string,
    expenseName: string
  ) => {
    if (!confirm(`Delete expense "${expenseName}"?`)) return;

    try {
      const { error } = await supabase
        .from('daily_expenses')
        .delete()
        .eq('id', expenseId);

      if (error) throw error;

      triggerToast('Expense deleted', 'success');

      // Refresh the current day
      if (selectedDay?.dateStr) {
        await fetchDayDetails(selectedDay.dateStr);
      }
    } catch (err: any) {
      alert('Failed to delete expense: ' + err.message);
    }
  };

  // === SAVE CALENDAR NOTES (admin only) ===
  const handleSaveCalendarNotes = async () => {
    if (!selectedDay?.dateStr || !selectedBranch?.id) return;
    setIsSavingCalendarNotes(true);
    try {
      const { error } = await supabase.from('daily_reports').upsert(
        {
          branch_id: selectedBranch.id,
          report_date: selectedDay.dateStr,
          branch_name: selectedBranch.branch_name,
          notes: calendarNotes.trim(),
        },
        { onConflict: 'branch_id,report_date' }
      );
      if (error) throw error;

      // Re-fetch ONLY this row so we get saved notes back without
      // triggering fetchDailyReports (which would overwrite notes with null)
      const { data: freshRow } = await supabase
        .from('daily_reports')
        .select('*')
        .eq('branch_id', selectedBranch.id)
        .eq('report_date', selectedDay.dateStr)
        .single();

      // Sync selectedDay so textarea and PDF both see the saved notes
      setSelectedDay((prev: any) => ({
        ...prev,
        report: freshRow ?? {
          ...(prev?.report || {}),
          notes: calendarNotes.trim(),
        },
      }));

      // Also patch the dailyReports list so calendar cards stay current
      setDailyReports((prev: any[]) => {
        const idx = prev.findIndex(
          (r: any) =>
            r.report_date === selectedDay.dateStr &&
            r.branch_id === selectedBranch.id
        );
        if (!freshRow) return prev;
        if (idx === -1) return [...prev, freshRow];
        const updated = [...prev];
        updated[idx] = freshRow;
        return updated;
      });

      triggerToast('Notes saved successfully', 'success');
    } catch (err: any) {
      triggerToast('Failed to save notes: ' + err.message, 'error');
    } finally {
      setIsSavingCalendarNotes(false);
    }
  };

  const handlePrintOrder = async (
    orderId: string,
    orderNumber: string,
    withHeader: boolean = true
  ) => {
    try {
      await supabase
        .from('orders')
        .update({ status: 'FOR DELIVERY' })
        .eq('id', orderId)
        // Only the first PRINT (from FOR PREPARATION) moves the order forward;
        // REPRINTs from FOR DELIVERY / FOR COLLECTION leave the status alone.
        .eq('status', 'PENDING');

      const { data: order } = await supabase
        .from('orders')
        .select('*')
        .eq('id', orderId)
        .single();

      let processedBy = order?.created_by || 'Staff';
      if (order?.created_by) {
        const { data: profile } = await supabase
          .from('profiles')
          .select('full_name')
          .eq('email', order.created_by)
          .single();
        if (profile?.full_name) processedBy = profile.full_name;
      }

      const { data: itemsData } = await supabase
        .from('order_items')
        .select(
          `
          quantity,
          unit_price,
          subtotal,
          discount,
          lot_number,
          expiry_date,
          inventory (item_name)
        `
        )
        .eq('order_id', orderId);

      const items = itemsData || [];
      const { jsPDF } = await import('jspdf');
      const doc = new jsPDF('p', 'mm', 'a4');

      const PAGE_HEIGHT = 278; // Safe bottom margin for A4

      let y = 18;

      if (withHeader) {
        // WITH HEADERS
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(16);
        doc.text('ECONO PHARMA TRADING', 105, y, { align: 'center' });
        y += 6;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.text(
          'Unit A-3 Regalena Bldg., 9049 National Highway, Brgy. Turbina, Calamba Laguna',
          105,
          y,
          { align: 'center' }
        );
        y += 5;
        doc.text('Frederick SJ Arriola - (Proprietor)', 105, y, {
          align: 'center',
        });
        y += 5;
        doc.text('NON VAT TIN# 110-194-523-000', 105, y, { align: 'center' });
        y += 12;

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(14);
        doc.text('DELIVERY RECEIPT', 105, y, { align: 'center' });
        y += 10;

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(10);
        doc.text(`SALES ORDER #: ${orderNumber}`, 20, y);
        doc.text(`DATE: ${new Date().toLocaleDateString('en-US')}`, 145, y);
        y += 7;
        doc.text(`CUSTOMER: ${order?.client_name || 'WALK-IN'}`, 20, y);
        y += 7;
        doc.text(`ADDRESS: ${order?.address || ''}`, 20, y);
        y += 10;
      } else {
        // WITHOUT HEADERS (for pre-printed DR forms)
        y = 45;

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(10);

        doc.text(`${orderNumber}`, 20, y);
        doc.text(`${new Date().toLocaleDateString('en-US')}`, 165, y);
        y += 7;

        doc.text(`${order?.client_name || 'WALK-IN'}`, 45, y);
        y += 7;

        doc.text(`${order?.address || ''}`, 45, y);
        y += 14;
      }

      // Table header only for WITH HEADERS
      if (withHeader) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9);
        doc.text('Qty', 18, y);
        doc.text('Unit', 25, y);
        doc.text('Lot No.', 33, y);
        doc.text('Expiry', 52, y);
        doc.text('Particulars', 78, y);
        doc.text('Amount', 160, y, { align: 'right' });
        doc.text('Discount', 177, y, { align: 'right' });
        doc.text('Total', 195, y, { align: 'right' });

        y += 4;
        doc.setLineWidth(0.3);
        doc.line(18, y, 195, y);
        y += 6;
      }

      // ==================== ITEM ROWS (WITH MULTI-PAGE SUPPORT) ====================
      let itemCount = 0;
      let grandTotal = 0;
      let currentY = y;

      // Helper function to add a new page when content overflows
      const addPageIfNeeded = (spaceNeeded: number = 12) => {
        if (currentY + spaceNeeded > PAGE_HEIGHT) {
          doc.addPage();
          currentY = 20;

          // Continuation header on new pages
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(9);
          doc.text('DELIVERY RECEIPT (continued)', 105, currentY, {
            align: 'center',
          });
          currentY += 7;

          // Repeat compact column headers on continuation pages
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(8);
          doc.text('Qty', 18, currentY);
          doc.text('Unit', 25, currentY);
          doc.text('Lot No.', 33, currentY);
          doc.text('Expiry', 52, currentY);
          doc.text('Particulars', 78, currentY);
          doc.text('Amount', 160, currentY, { align: 'right' });
          doc.text('Discount', 177, currentY, { align: 'right' });
          doc.text('Total', 195, currentY, { align: 'right' });

          currentY += 4;
          doc.setLineWidth(0.2);
          doc.line(18, currentY, 195, currentY);
          currentY += 5;
        }
      };

      // ==================== UPDATED: Expiry MM/YYYY + Uppercase LOT ====================
      const formatExpiryMMYYYY = (dateStr: string): string => {
        if (!dateStr) return '';
        const parts = dateStr.split('-');
        if (parts.length >= 2) {
          return `${parts[1]}/${parts[0]}`; // MM/YYYY
        }
        return dateStr;
      };

      items.forEach((item: any) => {
        const qty = Number(item.quantity || 1);
        const baseUnitPrice = Number(item.unit_price || 0);
        const lineTotal = Number(item.subtotal || 0);
        // order_items.discount is positive for a discount and negative for a
        // markup. Fall back to (gross - subtotal) for rows without it.
        const storedDiscount =
          item.discount === null || item.discount === undefined
            ? qty * baseUnitPrice - lineTotal
            : Number(item.discount);
        // Markup is baked into the printed unit price (customer never sees the
        // base price); a discount keeps the base price and shows the peso amount.
        const isMarkup = storedDiscount < 0;
        const unitPrice =
          isMarkup && qty > 0 ? lineTotal / qty : baseUnitPrice;
        const discountAmount = isMarkup ? 0 : storedDiscount;
        const itemName = (item.inventory?.item_name || '').trim();
        const lotNumber = (item.lot_number || '').trim().toUpperCase(); // ← UPPERCASE
        const expiryDate = item.expiry_date || '';
        const expiryDisplay = formatExpiryMMYYYY(expiryDate); // ← MM/YYYY

        const lotMaxWidth = 32;
        const expiryMaxWidth = 38;
        const particularsMaxWidth = 68;

        const itemNameLines = itemName
          ? doc.splitTextToSize(itemName, particularsMaxWidth)
          : [''];
        const lotLines = lotNumber
          ? doc.splitTextToSize(lotNumber, lotMaxWidth)
          : [''];
        const expiryLines = expiryDisplay
          ? doc.splitTextToSize(expiryDisplay, expiryMaxWidth)
          : [''];

        const numLines = Math.max(
          itemNameLines.length,
          lotLines.length,
          expiryLines.length,
          1
        );
        const lineHeight = 6.5;
        const rowHeight = lineHeight * numLines;

        // === KEY FIX: Check if we need a new page before drawing this row ===
        addPageIfNeeded(rowHeight + 8);

        let rowY = currentY;

        for (let i = 0; i < numLines; i++) {
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(9);

          if (i === 0) {
            doc.text(String(qty), 18, rowY);
            doc.text('1s', 25, rowY);
            if (expiryDisplay)
              doc.text(expiryLines[i] || expiryDisplay, 46, rowY);
          }
          if (lotLines[i]) doc.text(lotLines[i], 30, rowY);
          if (itemNameLines[i]) doc.text(itemNameLines[i], 67, rowY);

          rowY += lineHeight;
        }

        // Amounts aligned to the first line of the row
        doc.text(unitPrice.toFixed(2), 160, currentY, { align: 'right' });
        doc.text(discountAmount.toFixed(2), 177, currentY, { align: 'right' });
        doc.text(lineTotal.toFixed(2), 195, currentY, { align: 'right' });

        grandTotal += lineTotal;
        itemCount += qty;
        currentY += rowHeight;
      });

      y = currentY;

      // Summary + Footer (also protected from overflow)
      addPageIfNeeded(55);

      y += 8;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.text('ITEMS', 20, y);
      doc.text(String(itemCount), 48, y);
      doc.text('TOTAL', 160, y, { align: 'right' });
      doc.text(grandTotal.toFixed(2), 195, y, { align: 'right' });

      y += 12;
      doc.setFontSize(10);
      doc.text(`PROCESSED BY: ${processedBy}`, 20, y);

      y += 10;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.text(
        'WE ONLY ACCEPT RETURN ITEM WITHIN 30 DAYS FROM PURCHASE',
        105,
        y,
        { align: 'center' }
      );
      y += 5;
      doc.text('STORE AT TEMPERATURE NOT EXCEEDING 30°C', 105, y, {
        align: 'center',
      });

      const client = (order?.client_name || 'WALKIN').replace(
        /[^a-zA-Z0-9]/g,
        '_'
      );
      const fileName = `${new Date()
        .toISOString()
        .slice(0, 10)}_${orderNumber}_${client}_DR.pdf`;
      doc.save(fileName);

      triggerToast(`Delivery Receipt #${orderNumber} generated`, 'success');
      await fetchOfficeOrders(selectedBranch.id);
    } catch (err: any) {
      console.error(err);
      triggerToast('Failed to generate PDF: ' + err.message, 'error');
    }
  };

  const handleDownloadDayPDF = async () => {
    if (!selectedDay || !selectedBranch) return;

    // Always fetch the latest notes from DB so the PDF is never stale
    const { data: freshReportForPDF } = await supabase
      .from('daily_reports')
      .select('*')
      .eq('branch_id', selectedBranch.id)
      .eq('report_date', selectedDay.dateStr)
      .single();
    const latestNotes = freshReportForPDF?.notes?.trim() || '';

    const { jsPDF } = await import('jspdf');
    const doc = new jsPDF('p', 'mm', 'a4');
    let y = 20;

    // ====================== HEADER ======================
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(17);
    doc.text(`DAILY REPORT - ${selectedDay.dateStr}`, 105, y, {
      align: 'center',
    });
    y += 7;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10.5);
    doc.text(selectedBranch.branch_name.toUpperCase(), 105, y, {
      align: 'center',
    });
    y += 10;

    doc.setDrawColor(70, 70, 70);
    doc.setLineWidth(0.4);
    doc.line(22, y, 188, y);
    y += 14;

    // ====================== DAILY SALES SUMMARY ======================
    doc.setFontSize(12);
    doc.setFont('helvetica', 'bold');
    doc.text('DAILY SALES', 20, y);
    y += 6;

    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal');

    const gen = Number(selectedDay.report?.generic_sales || 0);
    const brd = Number(selectedDay.report?.branded_sales || 0);
    const disc = Number(selectedDay.report?.discount_total || 0);
    const others = dayOrders
      .filter((o: any) => o.clients?.is_office_account === true)
      .reduce((sum: number, o: any) => sum + Number(o.total_amount || 0), 0);

    const netTotal = gen + brd - disc - others;

    doc.text(`Generic  : PHP ${gen.toLocaleString()}`, 20, y);
    doc.text(`Branded  : PHP ${brd.toLocaleString()}`, 115, y);
    y += 6;
    doc.text(`Others   : PHP ${others.toLocaleString()}`, 20, y);
    doc.text(`Discount : PHP ${disc.toLocaleString()}`, 115, y);
    y += 6;
    doc.text(`TOTAL SALES (NET) : PHP ${netTotal.toLocaleString()}`, 20, y);
    y += 14;

    // ====================== SUMMARY ======================
    const allDailyPayments = [...(sameDayPayments || [])];
    const allRemittances = [...(dayPayments || []), ...(legacyPayments || [])];

    const dailyCash = allDailyPayments
      .filter(
        (p: any) =>
          p.payment_method === 'CASH' && !p.orders?.clients?.is_office_account
      )
      .reduce((sum: number, p: any) => sum + Number(p.amount || 0), 0);
    const dailyCheque = allDailyPayments
      .filter(
        (p: any) =>
          p.payment_method === 'CHEQUE' && !p.orders?.clients?.is_office_account
      )
      .reduce((sum: number, p: any) => sum + Number(p.amount || 0), 0);

    const remCash = allRemittances
      .filter(
        (p: any) =>
          p.payment_method === 'CASH' && !p.orders?.clients?.is_office_account
      )
      .reduce((sum: number, p: any) => sum + Number(p.amount || 0), 0);
    const remCheque = allRemittances
      .filter(
        (p: any) =>
          p.payment_method === 'CHEQUE' && !p.orders?.clients?.is_office_account
      )
      .reduce((sum: number, p: any) => sum + Number(p.amount || 0), 0);
    const remTotal = remCash + remCheque;

    const totalCash = dailyCash + remCash;
    const totalCheque = dailyCheque + remCheque;
    const totalPayments = totalCash + totalCheque;

    const totalExpenses = (dayExpenses || []).reduce(
      (sum: number, exp: any) => sum + Number(exp.amount || 0),
      0
    );
    const actualCash = totalCash - totalExpenses;

    doc.setFontSize(12);
    doc.setFont('helvetica', 'bold');
    doc.text('SUMMARY', 20, y);
    y += 7;

    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal');

    doc.text(`Daily Sales Cash : PHP ${dailyCash.toLocaleString()}`, 20, y);
    doc.text(
      `Daily Sales Cheque : PHP ${dailyCheque.toLocaleString()}`,
      115,
      y
    );
    y += 7;

    doc.text(`Remittances : PHP ${remTotal.toLocaleString()}`, 20, y);
    doc.text(`Cash : PHP ${remCash.toLocaleString()}`, 20, y + 5.5);
    doc.text(`Cheque : PHP ${remCheque.toLocaleString()}`, 115, y + 5.5);
    y += 13;

    doc.text(`Total Payments : PHP ${totalPayments.toLocaleString()}`, 20, y);
    doc.text(`Cash : PHP ${totalCash.toLocaleString()}`, 20, y + 5.5);
    doc.text(`Cheque : PHP ${totalCheque.toLocaleString()}`, 115, y + 5.5);
    y += 13;

    doc.text(`Expenses : PHP ${totalExpenses.toLocaleString()}`, 20, y);
    y += 6;

    doc.setFontSize(11);
    doc.setFont('helvetica', 'bold');
    doc.text(`Actual Cash : PHP ${actualCash.toLocaleString()}`, 20, y);
    y += 18;

    // ====================== DAILY SALES TABLE ======================
    doc.setFontSize(11);
    doc.setFont('helvetica', 'bold');
    doc.text('DAILY SALES TABLE', 20, y);
    y += 7;

    doc.setFontSize(5.8);
    doc.setFont('helvetica', 'normal');

    // Moved CLIENT much closer to ORDER DATE (X: 30)
    doc.text('ORDER DATE', 15, y);
    doc.text('CLIENT', 30, y);
    doc.text('SO#', 58, y);
    doc.text('DR#', 75, y);
    doc.text('PR#', 90, y);
    doc.text('CASH', 115, y, { align: 'right' });
    doc.text('CHECK', 135, y, { align: 'right' });
    doc.text('CHK DATE', 145, y);
    doc.text('DEL DATE', 165, y);
    doc.text('TOTAL', 195, y, { align: 'right' });
    y += 5;

    const groupedSales = dayOrders.reduce((acc: any, order: any) => {
      const clientKey = order.client_name || 'WALK-IN';
      if (!acc[clientKey])
        acc[clientKey] = {
          client_name: clientKey,
          order_dates: [],
          order_numbers: [],
          dr_numbers: [],
          pr_numbers: [],
          cash: 0,
          cheque: 0,
          cheque_dates: [],
          delivery_dates: [],
          total_amount: 0,
        };
      const g = acc[clientKey];

      if (order.created_date_pht) g.order_dates.push(order.created_date_pht);
      g.order_numbers.push(order.order_number || '');
      if (order.dr_number) g.dr_numbers.push(order.dr_number);
      if (order.pr_number) g.pr_numbers.push(order.pr_number);
      g.delivery_dates.push(order.delivery_date || '');

      const paymentsForOrder = sameDayPayments.filter(
        (p: any) => p.order_id === order.id
      );
      const orderCash = paymentsForOrder
        .filter((p: any) => p.payment_method === 'CASH')
        .reduce((sum, p) => sum + Number(p.amount || 0), 0);
      const orderCheque = paymentsForOrder
        .filter((p: any) => p.payment_method === 'CHEQUE')
        .reduce((sum, p) => sum + Number(p.amount || 0), 0);

      g.cash += orderCash;
      g.cheque += orderCheque;
      paymentsForOrder
        .filter((p: any) => p.payment_method === 'CHEQUE' && p.cheque_date)
        .forEach((p: any) => g.cheque_dates.push(p.cheque_date));

      g.total_amount += Number(order.total_amount || 0);

      return acc;
    }, {});

    Object.values(groupedSales)
      // Sorted by ORDER DATE first, then by CLIENT NAME
      .sort((a: any, b: any) => {
        const dateA = (a.order_dates?.filter(Boolean) || []).join(',');
        const dateB = (b.order_dates?.filter(Boolean) || []).join(',');
        if (dateA !== dateB) return dateA.localeCompare(dateB);
        return (a.client_name || '').localeCompare(b.client_name || '');
      })
      .forEach((group: any) => {
        // Strict text widths to ensure no overlapping into neighboring columns
        const dateLines = doc.splitTextToSize(
          [...new Set(group.order_dates.filter(Boolean))].join(', ') || '—',
          14
        );
        const clientLines = doc.splitTextToSize(
          group.client_name || 'WALK-IN',
          26
        );
        const soLines = doc.splitTextToSize(
          [...new Set(group.order_numbers)].join(', ') || '—',
          16
        );
        const drLines = doc.splitTextToSize(
          [...new Set(group.dr_numbers)].join(', ') || '—',
          14
        );
        const prLines = doc.splitTextToSize(
          [...new Set(group.pr_numbers)].join(', ') || '—',
          20
        );
        const delLines = doc.splitTextToSize(
          [...new Set(group.delivery_dates.filter(Boolean))].join(', ') || '—',
          18
        );
        const chequeDateLines = doc.splitTextToSize(
          [...new Set(group.cheque_dates)].join(', ') || '—',
          18
        );

        const maxLines = Math.max(
          clientLines.length,
          dateLines.length,
          soLines.length,
          drLines.length,
          prLines.length,
          delLines.length,
          chequeDateLines.length,
          1
        );

        const lineHeight = 5.2;
        let rowY = y;

        for (let i = 0; i < maxLines; i++) {
          if (dateLines[i]) doc.text(dateLines[i], 15, rowY);
          if (clientLines[i]) doc.text(clientLines[i], 30, rowY); // Rendered at X: 30
          if (soLines[i]) doc.text(soLines[i], 58, rowY);
          if (drLines[i]) doc.text(drLines[i], 75, rowY);
          if (prLines[i]) doc.text(prLines[i], 90, rowY);
          if (chequeDateLines[i]) doc.text(chequeDateLines[i], 145, rowY);
          if (delLines[i]) doc.text(delLines[i], 165, rowY);

          if (i === 0) {
            doc.text(`${group.cash.toLocaleString()}`, 115, rowY, {
              align: 'right',
            });
            doc.text(`${group.cheque.toLocaleString()}`, 135, rowY, {
              align: 'right',
            });
            doc.text(`${group.total_amount.toLocaleString()}`, 195, rowY, {
              align: 'right',
            });
          }

          rowY += lineHeight;
          if (rowY > 265) {
            doc.addPage();
            rowY = 20;
          }
        }

        y = rowY + 2;
        if (y > 265) {
          doc.addPage();
          y = 20;
        }
      });

    y += 15;

    // ====================== REMITTANCES / PAYMENTS TABLE ======================
    doc.setFontSize(11);
    doc.setFont('helvetica', 'bold');
    doc.text('REMITTANCES / PAYMENTS', 20, y);
    y += 7;

    doc.setFontSize(5.8);
    doc.setFont('helvetica', 'normal');

    // Matching Table Headers
    doc.text('ORDER DATE', 15, y);
    doc.text('CLIENT', 30, y);
    doc.text('SO#', 58, y);
    doc.text('DR#', 75, y);
    doc.text('PR#', 90, y);
    doc.text('CASH', 115, y, { align: 'right' });
    doc.text('CHECK', 135, y, { align: 'right' });
    doc.text('CHK DATE', 145, y);
    doc.text('DEL DATE', 165, y);
    doc.text('TOTAL', 195, y, { align: 'right' });
    y += 5;

    const groupedRem = dayPayments.reduce((acc: any, p: any) => {
      const clientKey = p.customer_name || 'WALK-IN';
      if (!acc[clientKey])
        acc[clientKey] = {
          client_name: clientKey,
          order_dates: [],
          order_numbers: [],
          dr_numbers: [],
          pr_numbers: [],
          cash: 0,
          cheque: 0,
          cheque_dates: [],
          delivery_dates: [],
          total: 0,
        };
      const g = acc[clientKey];

      if (p.orders?.created_date_pht)
        g.order_dates.push(p.orders.created_date_pht);
      if (p.orders?.order_number) g.order_numbers.push(p.orders.order_number);
      if (p.orders?.dr_number) g.dr_numbers.push(p.orders.dr_number);
      if (p.pr_number) g.pr_numbers.push(p.pr_number);
      if (p.orders?.delivery_date)
        g.delivery_dates.push(p.orders.delivery_date);
      if (p.cheque_date) g.cheque_dates.push(p.cheque_date);

      const amt = Number(p.amount || 0);
      if (p.payment_method === 'CASH') g.cash += amt;
      else if (p.payment_method === 'CHEQUE') g.cheque += amt;
      g.total += amt;

      return acc;
    }, {});

    Object.values(groupedRem)
      // Sorted by ORDER DATE first, then by CLIENT NAME
      .sort((a: any, b: any) => {
        const dateA = (a.order_dates?.filter(Boolean) || []).join(',');
        const dateB = (b.order_dates?.filter(Boolean) || []).join(',');
        if (dateA !== dateB) return dateA.localeCompare(dateB);
        return (a.client_name || '').localeCompare(b.client_name || '');
      })
      .forEach((group: any) => {
        // Strict text widths to match Daily Sales mapping
        const dateLines = doc.splitTextToSize(
          [...new Set(group.order_dates.filter(Boolean))].join(', ') || '—',
          14
        );
        const clientLines = doc.splitTextToSize(
          group.client_name || 'WALK-IN',
          26
        );
        const soLines = doc.splitTextToSize(
          [...new Set(group.order_numbers)].join(', ') || '—',
          16
        );
        const drLines = doc.splitTextToSize(
          [...new Set(group.dr_numbers)].join(', ') || '—',
          14
        );
        const prLines = doc.splitTextToSize(
          [...new Set(group.pr_numbers)].join(', ') || '—',
          20
        );
        const delLines = doc.splitTextToSize(
          [...new Set(group.delivery_dates.filter(Boolean))].join(', ') || '—',
          18
        );
        const chequeDateLines = doc.splitTextToSize(
          [...new Set(group.cheque_dates)].join(', ') || '—',
          18
        );

        const maxLines = Math.max(
          clientLines.length,
          dateLines.length,
          soLines.length,
          drLines.length,
          prLines.length,
          delLines.length,
          chequeDateLines.length,
          1
        );

        const lineHeight = 5.2;
        let rowY = y;

        for (let i = 0; i < maxLines; i++) {
          if (dateLines[i]) doc.text(dateLines[i], 15, rowY);
          if (clientLines[i]) doc.text(clientLines[i], 30, rowY); // Rendered at X: 30
          if (soLines[i]) doc.text(soLines[i], 58, rowY);
          if (drLines[i]) doc.text(drLines[i], 75, rowY);
          if (prLines[i]) doc.text(prLines[i], 90, rowY);
          if (chequeDateLines[i]) doc.text(chequeDateLines[i], 145, rowY);
          if (delLines[i]) doc.text(delLines[i], 165, rowY);

          if (i === 0) {
            doc.text(group.cash.toLocaleString(), 115, rowY, {
              align: 'right',
            });
            doc.text(group.cheque.toLocaleString(), 135, rowY, {
              align: 'right',
            });
            doc.text(group.total.toLocaleString(), 195, rowY, {
              align: 'right',
            });
          }

          rowY += lineHeight;
          if (rowY > 265) {
            doc.addPage();
            rowY = 20;
          }
        }

        y = rowY + 2;
        if (y > 265) {
          doc.addPage();
          y = 20;
        }
      });

    y += 15;

    // ====================== LEGACY / STANDALONE PAYMENTS ======================
    if (legacyPayments.length > 0) {
      doc.setFontSize(11);
      doc.setFont('helvetica', 'bold');
      doc.text('LEGACY / STANDALONE PAYMENTS (Old POS)', 20, y);
      y += 8;

      doc.setFontSize(9);
      doc.text('CUSTOMER', 20, y);
      doc.text('AMOUNT', 95, y, { align: 'right' });
      doc.text('METHOD', 125, y);
      doc.text('PR#', 150, y);
      doc.text('NOTES', 170, y);
      y += 7;

      [...legacyPayments]
        .sort((a: any, b: any) => {
          const dateA = a.payment_date || a.created_at || '';
          const dateB = b.payment_date || b.created_at || '';
          if (dateA !== dateB) return dateA.localeCompare(dateB);
          return (a.customer_name || '').localeCompare(b.customer_name || '');
        })
        .forEach((p: any) => {
          if (y > 275) {
            doc.addPage();
            y = 20;
          }
          doc.setFont('helvetica', 'normal');
          doc.text((p.customer_name || '—').substring(0, 35), 20, y);
          doc.text(`PHP ${Number(p.amount).toLocaleString()}`, 95, y, {
            align: 'right',
          });
          doc.text(p.payment_method, 125, y);
          doc.text(p.pr_number || '—', 150, y);
          doc.text((p.notes || '—').substring(0, 40), 170, y);
          y += 7;
        });
      y += 15;
    }

    // ====================== ONLINE PAYMENTS TABLE ======================
    const allOnline = [
      ...sameDayPayments.filter((p: any) => p.payment_method === 'ONLINE'),
      ...dayPayments.filter((p: any) => p.payment_method === 'ONLINE'),
    ];

    if (allOnline.length > 0) {
      doc.setFontSize(11);
      doc.setFont('helvetica', 'bold');
      doc.text('ONLINE PAYMENTS', 20, y);
      y += 8;

      doc.setFontSize(9);
      doc.text('CLIENT NAME', 20, y);
      doc.text('SO#', 68, y);
      doc.text('DR#', 88, y);
      doc.text('PR#', 108, y);
      doc.text('AMOUNT', 135, y, { align: 'right' });
      doc.text('METHOD', 140, y);
      doc.text('REFERENCE / NOTES', 160, y);
      y += 7;

      allOnline
        .sort((a: any, b: any) => {
          const dateA = a.orders?.created_date_pht || '';
          const dateB = b.orders?.created_date_pht || '';
          if (dateA !== dateB) return dateA.localeCompare(dateB);
          const nameA = a.customer_name || a.orders?.client_name || '';
          const nameB = b.customer_name || b.orders?.client_name || '';
          return nameA.localeCompare(nameB);
        })
        .forEach((payment: any) => {
          if (y > 275) {
            doc.addPage();
            y = 20;
          }
          const order = payment.orders || {};
          doc.setFont('helvetica', 'normal');
          doc.text(
            (payment.customer_name || order.client_name || '—').substring(
              0,
              28
            ),
            20,
            y
          );
          doc.text(order.order_number || '—', 68, y);
          doc.text(order.dr_number || '—', 88, y);
          doc.text(payment.pr_number || order.pr_number || '—', 108, y);
          doc.text(
            `PHP ${Number(payment.amount || 0).toLocaleString()}`,
            135,
            y,
            { align: 'right' }
          );
          doc.text('ONLINE', 140, y);
          doc.text((payment.notes || '—').substring(0, 35), 160, y);
          y += 7;
        });
      y += 15;
    }

    // ====================== EXPENSES ======================
    doc.setFontSize(11);
    doc.setFont('helvetica', 'bold');
    doc.text('EXPENSES', 20, y);
    y += 7;

    doc.setFontSize(8);
    dayExpenses.forEach((exp: any) => {
      if (y > 275) {
        doc.addPage();
        y = 20;
      }
      doc.text(exp.expense_name || '—', 20, y);
      doc.text(`PHP ${Number(exp.amount || 0).toLocaleString()}`, 195, y, {
        align: 'right',
      });
      y += 6;
    });

    // ====================== NOTES / DISCREPANCIES ======================
    const reportNotes = latestNotes;
    if (reportNotes) {
      y += 10;
      if (y > 260) {
        doc.addPage();
        y = 20;
      }

      doc.setFontSize(11);
      doc.setFont('helvetica', 'bold');
      doc.text('NOTES / DISCREPANCIES', 20, y);
      y += 7;

      doc.setFontSize(8);
      doc.setFont('helvetica', 'normal');

      // Word-wrap the notes to fit within the page width (170mm usable)
      const noteLines = doc.splitTextToSize(reportNotes, 170);
      noteLines.forEach((line: string) => {
        if (y > 275) {
          doc.addPage();
          y = 20;
        }
        doc.text(line, 20, y);
        y += 5.5;
      });
    }

    // Save
    const fileName = `Daily_Report_${selectedDay.dateStr}_${
      selectedBranch.branch_name || 'Office'
    }.pdf`;
    doc.save(fileName);

    triggerToast('Modern daily report PDF downloaded', 'success');
  };

  const handleBranchSelect = async (branch: any) => {
    setSelectedBranch(branch);

    localStorage.setItem('active_branch', JSON.stringify(branch));
    if (branch.is_office_use) {
      await loadBranchClientsAndAgents(branch.id);
    }
    if (profile?.id) {
      await supabase
        .from('profiles')
        .update({ active_branch_id: branch.id })
        .eq('id', profile.id);
    }

    // FORCE DISABLE BUTTON IMMEDIATELY
    setCanCreateNewSale(false);
    setBlockingReason('Checking permissions...');
    setMissingDatesList([]);

    await logSystemActivity(
      'BRANCH_CHANGE',
      branch.branch_name,
      profile?.email,
      profile?.full_name
    );

    setBranchModalOpen(false);

    fetchStats(branch.id);
    updateQuotas(branch);

    // ←←← THIS IS THE IMPORTANT LINE
    await checkNewSalePermission(branch.id);

    fetchDailyReports(branch.id);
    if (branch.is_office_use) await fetchOfficeOrders(branch.id);
    syncDailyReportRealtime(branch.id);
  };
  const handleLogout = async () => {
    localStorage.removeItem('active_branch');
    await supabase.auth.signOut();
    router.push('/login');
  };

  const handleThemeToggle = async () => {
    if (!profile?.id) return;
    const previousTheme = theme;
    const newTheme: 'light' | 'dark' = theme === 'dark' ? 'light' : 'dark';

    // Optimistic UI update
    setTheme(newTheme);
    localStorage.setItem('staffhub_theme', newTheme);
    setProfile((prev: any) => (prev ? { ...prev, theme: newTheme } : prev));

    const { error } = await supabase
      .from('profiles')
      .update({ theme: newTheme })
      .eq('id', profile.id);

    if (error) {
      // Revert on failure
      setTheme(previousTheme);
      localStorage.setItem('staffhub_theme', previousTheme);
      setProfile((prev: any) =>
        prev ? { ...prev, theme: previousTheme } : prev
      );
      triggerToast('Failed to save theme preference', 'error');
    }
  };

  const handleExportInventory = async () => {
    setLogStatus('QUERYING_DATABASE_FOR_EXPORT...');
    try {
      const { data, error } = await supabase
        .from('inventory')
        .select('item_name, stock, buy_cost, price')
        .eq('branch_id', selectedBranch.id);
      if (error) throw error;
      const ws = XLSX.utils.json_to_sheet(data);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Inventory');
      XLSX.writeFile(wb, `${selectedBranch.branch_name}_Inventory.xlsx`);
      setLogStatus('EXPORT_SUCCESSFUL');
      triggerToast('Inventory Exported');
    } catch (err: any) {
      setLogStatus(`EXPORT_ERR: ${err.message}`);
      triggerToast('Export Failed', 'error');
    }
  };

  const handleImportExcel = async (e: any) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLogStatus('PARSING_EXCEL_DATA...');
    const reader = new FileReader();
    reader.onload = async (evt) => {
      try {
        const bstr = evt.target?.result;
        const wb = XLSX.read(bstr, { type: 'binary' });
        const wsname = wb.SheetNames[0];
        const ws = wb.Sheets[wsname];
        const data: any[] = XLSX.utils.sheet_to_json(ws);
        const formattedData = data.map((item) => ({
          item_name: item.item_name,
          stock: item.stock || 0,
          buy_cost: item.buy_cost || 0,
          price: item.price || 0,
          branch_id: selectedBranch.id,
        }));
        const { error } = await supabase
          .from('inventory')
          .insert(formattedData);
        if (error) throw error;
        setLogStatus(`BULK_IMPORT_SUCCESS: ${data.length} ITEMS`);
        triggerToast(`Imported ${data.length} items`);
        fetchStats(selectedBranch.id);
      } catch (err: any) {
        setLogStatus(`IMPORT_ERR: ${err.message}`);
        triggerToast('Import Failed', 'error');
      }
    };
    reader.readAsBinaryString(file);
  };

  const handleSecureReset = async () => {
    if (!selectedBranch) return;
    setIsWiping(true);
    setLogStatus('VERIFYING_MANAGEMENT_IDENTITY...');
    try {
      const ghostSupabase = createClient(
        (supabase as any).supabaseUrl,
        (supabase as any).supabaseKey,
        { auth: { persistSession: false } }
      );
      const { data: authData, error: authError } =
        await ghostSupabase.auth.signInWithPassword({
          email: authDetails.email,
          password: authDetails.password,
        });
      if (authError || !authData.user) throw new Error('AUTH_FAILED');
      const { data: mProf } = await ghostSupabase
        .from('profiles')
        .select('role')
        .eq('id', authData.user.id)
        .single();
      if (mProf?.role !== 'org_manager') throw new Error('NOT_A_MANAGER');

      setLogStatus(
        `IDENTITY_CONFIRMED: WIPING_${selectedBranch.branch_name.toUpperCase()}...`
      );
      const targetId = selectedBranch.id;
      const { data: poRows } = await ghostSupabase
        .from('purchase_orders')
        .select('id')
        .eq('branch_id', targetId);
      const poIds = poRows?.map((r) => r.id) || [];
      const { data: saleRows } = await ghostSupabase
        .from('orders')
        .select('id')
        .eq('branch_id', targetId);
      const saleIds = saleRows?.map((r) => r.id) || [];

      if (poIds.length > 0)
        await ghostSupabase
          .from('purchase_order_items')
          .delete()
          .in('purchase_order_id', poIds);
      if (saleIds.length > 0)
        await ghostSupabase
          .from('order_items')
          .delete()
          .in('order_id', saleIds);
      await ghostSupabase
        .from('purchase_orders')
        .delete()
        .eq('branch_id', targetId);
      await ghostSupabase.from('orders').delete().eq('branch_id', targetId);
      await ghostSupabase.from('inventory').delete().eq('branch_id', targetId);

      setLogStatus('WIPE_COMPLETE: NODE_PURGED');
      triggerToast('Branch Data Reset Successful');
      setShowResetAuth(false);
      setAuthDetails({ email: '', password: '' });
      window.location.reload();
    } catch (err: any) {
      setLogStatus(`ERROR: ${err.message}`);
      triggerToast(
        err.message === 'AUTH_FAILED' ? 'Invalid Credentials' : err.message,
        'error'
      );
    } finally {
      setIsWiping(false);
    }
  };

  const handleRegisterProduct = async () => {
    if (!newProduct.name) return triggerToast('Product Name Required', 'error');
    setLogStatus('EXECUTING_DB_INSERT...');
    try {
      const { error } = await supabase.from('inventory').insert([
        {
          item_name: newProduct.name,
          buy_cost: Number(newProduct.cost),
          price: Number(newProduct.selling),
          stock: 0,
          branch_id: selectedBranch.id,
          item_type: newProduct.type, // ADD THIS LINE [cite: 338, 390]
        },
      ]);
      if (error) throw error;
      triggerToast(`${newProduct.name} Registered!`, 'success');
      setNewProduct({ name: '', cost: 0, selling: 0, type: '' });
      setShowAddModal(false);
    } catch (err: any) {
      triggerToast(err.message, 'error');
    }
  };

  const calculateQuotas = (branch: any) => {
    if (!branch) return { weekly: 0, monthly: 0 };

    const now = new Date();
    // Get total days in the current month
    const daysInMonth = new Date(
      now.getFullYear(),
      now.getMonth() + 1,
      0
    ).getDate();

    const dailyGeneric = parseFloat(branch.daily_generic_quota) || 0;
    const dailyTotal = parseFloat(branch.daily_total_quota) || 0;

    return {
      dailyGeneric,
      dailyTotal,
      weeklyTotal: dailyTotal * 7,
      monthlyTotal: dailyTotal * daysInMonth,
    };
  };

  const handleOpenReport = async () => {
    const todayPHT = new Date().toISOString().split('T')[0];

    setLogStatus(`REFRESHING_SALES_FOR: ${todayPHT}...`);

    const { data: existing } = await supabase
      .from('daily_reports')
      .select('is_checked')
      .eq('branch_id', selectedBranch.id)
      .eq('report_date', todayPHT)
      .single();

    if (existing?.is_checked === true) {
      triggerToast('This report has already been verified.', 'error');
      return;
    }

    const { data: ordersForDate } = await supabase
      .from('orders')
      .select('id')
      .eq('branch_id', selectedBranch.id)
      .eq('created_date_pht', todayPHT);

    const orderIds = (ordersForDate || []).map((o: any) => o.id);

    let genTotal = 0;
    let brdTotal = 0;
    let ttlTotal = 0;
    let discTotal = 0;

    if (orderIds.length > 0) {
      const { data: orderItems } = await supabase
        .from('order_items')
        .select('type, subtotal, discount')
        .in('order_id', orderIds);

      (orderItems || []).forEach((oi: any) => {
        const itemType = String(oi.type || '')
          .trim()
          .toLowerCase();
        const gross = Number(oi.subtotal || 0) + Number(oi.discount || 0);

        if (itemType === 'generic') genTotal += gross;
        else if (itemType === 'branded') brdTotal += gross;

        ttlTotal += gross;
        discTotal += Number(oi.discount || 0);
      });
    }

    await supabase.from('daily_reports').upsert(
      {
        branch_id: selectedBranch.id,
        report_date: todayPHT,
        generic_sales: genTotal,
        branded_sales: brdTotal,
        total_sales: ttlTotal,
        discount_total: discTotal,
        branch_name: selectedBranch.branch_name,
      },
      { onConflict: 'branch_id,report_date' }
    );

    setRemittance({
      ...remittance,
      report_date: todayPHT,
      actual_cash: 0,
      expenses: 0,
      generic_sales: genTotal,
      branded_sales: brdTotal,
      total_sales: ttlTotal,
      discount_total: discTotal,
    });

    setLogStatus(`SYNC_COMPLETE: ${todayPHT}`);
    setShowReportModal(true);
    fetchDailyReports(selectedBranch.id);
  };

  const handleSaveReport = async () => {
    if (!remittance.actual_cash) {
      return triggerToast('Actual Cash Required', 'error');
    }

    if (
      remittance.expenses > 0 &&
      (!remittance.notes || remittance.notes.trim() === '')
    ) {
      return triggerToast(
        'Notes/Discrepancies are required when there are expenses',
        'error'
      );
    }

    const { data: existingReport } = await supabase
      .from('daily_reports')
      .select('is_checked')
      .eq('branch_id', selectedBranch.id)
      .eq('report_date', remittance.report_date)
      .single();

    if (existingReport?.is_checked === true) {
      return triggerToast(
        'This daily report has already been verified by management and cannot be modified.',
        'error'
      );
    }

    const formatMoney = (val: any) => Number(Number(val || 0).toFixed(2));

    const excess = formatMoney(
      (remittance.actual_cash || 0) - (remittance.total_sales || 0)
    );

    const { error } = await supabase.from('daily_reports').upsert(
      [
        {
          branch_id: selectedBranch.id,
          branch_name: selectedBranch.branch_name,
          report_date: remittance.report_date,
          actual_cash: formatMoney(remittance.actual_cash),
          expenses: formatMoney(remittance.expenses),
          generic_sales: formatMoney(remittance.generic_sales),
          branded_sales: formatMoney(remittance.branded_sales),
          total_sales: formatMoney(remittance.total_sales),
          discount_total: formatMoney(remittance.discount_total),
          excess: excess,
          notes: remittance.notes?.trim() || '',
          reported_by: profile?.full_name,
          is_checked: false,
        },
      ],
      {
        onConflict: 'branch_id,report_date',
      }
    );

    if (!error) {
      triggerToast('Audit Synchronized');
      setShowReportModal(false);
      fetchDailyReports(selectedBranch.id);
      syncDailyReportRealtime(selectedBranch.id);
    } else {
      console.error('Save Error:', error.message);
      triggerToast(error.message, 'error');
    }
  };
  const syncDailyReportRealtime = async (branchId: string) => {
    const todayPHT = new Date().toISOString().split('T')[0];
    setLogStatus('REALTIME_SYNC...');

    const { data: ordersForDate } = await supabase
      .from('orders')
      .select('id')
      .eq('branch_id', branchId)
      .eq('created_date_pht', todayPHT);

    const orderIds = (ordersForDate || []).map((o: any) => o.id);

    if (orderIds.length === 0) {
      setLogStatus('IDLE: NO_ORDERS_TODAY');
      return;
    }

    const { data: orderItems } = await supabase
      .from('order_items')
      .select('type, subtotal, discount')
      .in('order_id', orderIds);

    let gen = 0;
    let brd = 0;
    let ttl = 0;
    let disc = 0;

    (orderItems || []).forEach((oi: any) => {
      const itemType = String(oi.type || '')
        .trim()
        .toLowerCase();
      const gross = Number(oi.subtotal || 0) + Number(oi.discount || 0);

      if (itemType === 'generic') gen += gross;
      else if (itemType === 'branded') brd += gross;

      ttl += gross;
      disc += Number(oi.discount || 0);
    });

    await supabase.from('daily_reports').upsert(
      {
        branch_id: branchId,
        report_date: todayPHT,
        generic_sales: gen,
        branded_sales: brd,
        total_sales: ttl,
        discount_total: disc,
        branch_name: selectedBranch?.branch_name,
      },
      { onConflict: 'branch_id,report_date' }
    );

    fetchDailyReports(branchId);
  };

  const handleVerifyReport = async (reportId: string) => {
    if (profile?.role !== 'branch_admin' && profile?.role !== 'org_manager') {
      return triggerToast('Admin Privileges Required', 'error');
    }
    setLogStatus('VERIFYING_REMITTANCE_NODE...');
    const { error } = await supabase
      .from('daily_reports')
      .update({ is_checked: true, checked_by: profile.full_name })
      .eq('id', reportId);

    if (!error) {
      triggerToast('Report Verified');
      fetchDailyReports(selectedBranch.id);
      syncDailyReportRealtime(selectedBranch.id);
    }
  };
  // ==================== PIE CHART COMPONENT (for Sales/Collection tab) ====================
  const PieChart = ({
    data,
    title,
    color,
  }: {
    data: { name: string; value: number }[];
    title: string;
    color: 'emerald' | 'purple';
  }) => {
    const total = data.reduce((sum, item) => sum + item.value, 0);
    if (total === 0) {
      return (
        <div className="text-slate-400 text-center py-12">
          No data for this day
        </div>
      );
    }

    // Rich color palette - different color for each agent
    const palette =
      color === 'emerald'
        ? ['#10b981', '#34d399', '#06b67f', '#14b8a6', '#0ea5e9'] // emerald/teal/cyan
        : ['#a855f7', '#c026d3', '#db2777', '#7e22ce', '#8b5cf6']; // purple/violet/pink

    // Build one single conic-gradient with multiple stops
    let start = 0;
    const stops = data.map((item, index) => {
      const percent = (item.value / total) * 360;
      const sliceColor = palette[index % palette.length];
      const stop = `${sliceColor} ${start}deg ${start + percent}deg`;
      start += percent;
      return stop;
    });

    const conicGradient = `conic-gradient(${stops.join(', ')})`;

    return (
      <div className="flex flex-col items-center">
        <div className="relative w-72 h-72 mx-auto">
          {/* Background ring */}
          <div className="absolute inset-0 bg-slate-950 rounded-full" />

          {/* Multi-color conic gradient */}
          <div
            className="absolute inset-0 rounded-full"
            style={{ background: conicGradient }}
          />

          {/* Inner white circle */}
          <div className="absolute inset-8 bg-slate-900 rounded-full flex items-center justify-center border-8 border-slate-950">
            <div className="text-center">
              <div className="text-5xl font-black text-white">
                {total.toLocaleString()}
              </div>
              <div className="text-xs font-bold text-slate-400 uppercase tracking-widest mt-1">
                {title}
              </div>
            </div>
          </div>
        </div>

        {/* Legend with individual colors */}
        <div className="mt-8 flex flex-wrap gap-x-8 gap-y-3 justify-center">
          {data.map((item, i) => {
            const sliceColor = palette[i % palette.length];
            return (
              <div key={i} className="flex items-center gap-2 text-sm">
                <div
                  className="w-4 h-4 rounded-full"
                  style={{ backgroundColor: sliceColor }}
                />
                <span className="font-medium">{item.name}</span>
                <span className="font-mono text-slate-400">
                  ₱{item.value.toLocaleString()}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  if (loading)
    return (
      <div
        data-theme={theme}
        data-theme-loading={themeReady ? 'false' : 'true'}
        className="min-h-screen bg-slate-950 flex items-center justify-center font-mono text-emerald-500 text-[10px] tracking-[.4em]"
      >
        <style dangerouslySetInnerHTML={{ __html: THEME_OVERRIDES }} />
        AUTHENTICATING...
      </div>
    );

  if (!selectedBranch) {
    return (
      <div
        data-theme={theme}
        data-theme-loading={themeReady ? 'false' : 'true'}
        className="min-h-screen bg-slate-950 flex items-center justify-center p-6"
      >
        <style dangerouslySetInnerHTML={{ __html: THEME_OVERRIDES }} />
        <div className="w-full max-w-4xl">
          <div className="mb-10 text-center">
            <h1 className="text-4xl font-black italic text-white tracking-tighter uppercase">
              ASSIGN STATION
            </h1>
            <p className="text-slate-400 mt-2 text-sm">
              {profile?.usage_type
                ? `Logged in as ${profile.usage_type} User`
                : 'Select your station'}
            </p>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
            {branches.length === 0 && (
              <div className="col-span-full text-center py-12 text-slate-500">
                No accessible branches found for your usage type.
              </div>
            )}

            {branches.map((b: any) => (
              <button
                key={b.id}
                onClick={() => handleBranchSelect(b)}
                className="group p-6 bg-slate-900 border border-white/10 hover:border-emerald-500/60 rounded-3xl transition-all hover:scale-[1.02] active:scale-95 flex flex-col items-center text-center"
              >
                <div className="w-16 h-16 rounded-2xl bg-slate-800 group-hover:bg-emerald-500/10 flex items-center justify-center mb-4 transition-colors">
                  <MapPin size={32} className="text-emerald-500" />
                </div>

                <div className="font-black text-white text-lg tracking-tight mb-1">
                  {b.branch_name}
                </div>
                <div className="text-[10px] text-slate-500 font-medium uppercase tracking-widest">
                  {b.location || '—'}
                </div>

                {b.is_office_use && (
                  <div className="mt-3 text-[9px] px-3 py-1 bg-amber-500/10 text-amber-400 rounded-full font-bold">
                    OFFICE
                  </div>
                )}
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      data-theme={theme}
      data-theme-loading={themeReady ? 'false' : 'true'}
      className="min-h-screen bg-slate-950 text-slate-200"
    >
      <style dangerouslySetInnerHTML={{ __html: THEME_OVERRIDES }} />
      {toast.show && (
        <div
          className={`fixed top-10 left-1/2 -translate-x-1/2 z-[200] flex items-center gap-3 px-6 py-4 rounded-2xl border backdrop-blur-xl shadow-2xl transition-all animate-in fade-in zoom-in slide-in-from-top-4 ${
            toast.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/50 text-emerald-400'
              : 'bg-red-500/10 border-red-500/50 text-red-400'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 size={18} />
          ) : (
            <AlertCircle size={18} />
          )}
          <span className="text-xs font-black uppercase tracking-widest">
            {toast.msg}
          </span>
        </div>
      )}

      <nav className="border-b border-white/5 bg-slate-900/40 backdrop-blur-md px-6 py-4 sticky top-0 z-50">
        <div className="max-w-6xl mx-auto flex justify-between items-center">
          <div className="flex items-center gap-6">
            <div>
              <h1 className="text-lg font-black italic tracking-tighter text-white uppercase leading-none">
                {selectedBranch?.is_office_use ? (
                  <>
                    ECONO_<span className="text-emerald-500">PHARMA</span>
                  </>
                ) : (
                  <>
                    ECONO_<span className="text-emerald-500">DRUGSTORE</span>
                  </>
                )}
              </h1>
              <p className="text-[9px] font-bold text-slate-500 uppercase mt-1 tracking-widest">
                {selectedBranch.branch_name} | {profile?.role}
              </p>
            </div>
            <div className="hidden md:flex gap-4 border-l border-white/10 pl-6">
              <div>
                <span className="block text-[8px] font-black text-slate-500 uppercase">
                  Orders
                </span>
                <span className="text-xs font-black text-emerald-500">
                  {stats.salesCount}
                </span>
              </div>
              <div>
                <span className="block text-[8px] font-black text-slate-500 uppercase">
                  PO
                </span>
                <span className="text-xs font-black text-blue-400">
                  {stats.poCount}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {/* USER DETAILS - MOVED TO THE RIGHT SIDE */}
            <div className="hidden sm:flex items-center gap-3 px-4 border-r border-white/10">
              <div className="text-right">
                <span className="block text-[8px] font-black text-slate-500 uppercase leading-none tracking-widest">
                  Operator_Active
                </span>
                <span className="text-[10px] font-bold text-white uppercase">
                  {profile?.full_name || 'System User'}
                </span>
              </div>
              <div className="bg-emerald-500/10 p-2 rounded-lg text-emerald-500">
                <UserIcon size={16} />
              </div>
            </div>
            <button
              onClick={() => router.push('/staff/reports')}
              className="flex-1 md:flex-none px-6 py-4 bg-slate-900 border border-white/10 hover:border-emerald-500/50 rounded-2xl text-sm font-black uppercase tracking-widest text-white flex items-center justify-center gap-3 transition-all"
            >
              <Calendar size={18} /> Reports_Audit
            </button>

            {/* WEEKLY DELIVERIES BUTTON (Auditor/Admin only) */}
            {/* WEEKLY DELIVERIES BUTTON — ONLY FOR AUDITORS (using auditor boolean) */}
            {profile?.auditor === true && (
              <button
                onClick={() => {
                  setShowWeeklyModal(true);
                  loadWeeklyData();
                }}
                className="flex-1 md:flex-none px-6 py-4 bg-slate-900 border border-amber-500/50 hover:border-amber-500 rounded-2xl text-sm font-black uppercase tracking-widest text-amber-400 flex items-center justify-center gap-3 transition-all"
              >
                <TrendingUp size={18} /> WEEKLY DELIVERIES
              </button>
            )}

            {/* TRIGGER MONTHLY REPORT BUTTON (Admin/Manager only) */}
            {isAdmin && (
              <button
                onClick={() => setShowTriggerReportModal(true)}
                className="flex-1 md:flex-none px-6 py-4 bg-slate-900 border border-sky-500/50 hover:border-sky-500 rounded-2xl text-sm font-black uppercase tracking-widest text-sky-400 flex items-center justify-center gap-3 transition-all"
              >
                <RefreshCw size={18} /> TRIGGER MONTHLY REPORT
              </button>
            )}
            <div className="flex gap-2">
              <button
                onClick={() => setShowReportModal(true)}
                className="p-2 bg-emerald-500/10 hover:bg-emerald-500/20 rounded-lg text-emerald-500 transition-colors"
                title="Daily Report"
              >
                <ClipboardList size={18} />
              </button>
              <button
                onClick={() => {
                  localStorage.removeItem('active_branch');
                  setSelectedBranch(null);
                }}
                className="p-2 hover:bg-white/5 rounded-lg text-slate-500 transition-colors"
                title="Change Branch"
              >
                <LayoutGrid size={18} />
              </button>
              <button
                onClick={handleThemeToggle}
                className="p-2 hover:bg-white/5 rounded-lg text-slate-500 transition-colors"
                title={
                  theme === 'dark'
                    ? 'Switch to Light Mode'
                    : 'Switch to Dark Mode'
                }
              >
                {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
              </button>
              <button
                onClick={handleLogout}
                className="p-2 hover:bg-red-500/10 rounded-lg text-slate-500 hover:text-red-500 transition-colors"
                title="Logout"
              >
                <LogOut size={18} />
              </button>
            </div>
          </div>
        </div>
      </nav>

      <div className="flex flex-col xl:flex-row xl:items-start">
      <main className="flex-1 min-w-0 w-full max-w-6xl mx-auto p-6 lg:p-10 pb-24">
        {/* ==================== OFFICE WORKFLOW - 3 TABLES (COMPACT) ==================== */}
        {/* ==================== OFFICE WORKFLOW - COMPACT FILTERS + SMALL BUTTONS ==================== */}
        {selectedBranch?.is_office_use && (
          <div className="mt-1 mb-10">
            <h3 className="text-[10px] font-black text-amber-400 uppercase tracking-[0.3em] px-1 italic mb-4">
              OFFICE WORKFLOW
            </h3>
            {/* ==================== CLIENT INQUIRIES (Google Form -> Supabase) ==================== */}
            <InquiriesPane
              branchId={selectedBranch.id}
              profile={profile}
              isAdmin={isAdmin}
              agents={branchAgents}
              canCreateSale={canCreateNewSale}
              saleBlockedReason={blockingReason}
              onToast={triggerToast}
            />
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {/* ====================== 1. FOR PREPARATION ====================== */}
              <div className="bg-slate-900/40 border border-amber-500/30 rounded-3xl p-4 flex flex-col h-full">
                <h4 className="font-black text-amber-400 text-sm mb-3">
                  📋 FOR PREPARATION
                </h4>

                <div className="flex gap-2 mb-3">
                  <div className="grid grid-cols-3 gap-2 flex-1">
                    <input
                      type="date"
                      value={prepFilter.date}
                      onChange={(e) =>
                        setPrepFilter({ ...prepFilter, date: e.target.value })
                      }
                      className="bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs outline-none"
                    />
                    <select
                      value={prepFilter.client}
                      onChange={(e) =>
                        setPrepFilter({ ...prepFilter, client: e.target.value })
                      }
                      className="bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs outline-none"
                    >
                      <option value="">All Clients</option>
                      {branchClients
                        .sort((a, b) =>
                          (a.client_name || '').localeCompare(
                            b.client_name || ''
                          )
                        )
                        .map((c: any) => (
                          <option key={c.id} value={c.client_name}>
                            {c.client_name}
                          </option>
                        ))}
                    </select>
                    <select
                      value={prepFilter.agent}
                      onChange={(e) =>
                        setPrepFilter({ ...prepFilter, agent: e.target.value })
                      }
                      className="bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs outline-none"
                    >
                      <option value="">All Agents</option>
                      <option value="MAIN OFFICE">MAIN OFFICE</option>
                      {branchAgents
                        .sort((a, b) =>
                          (a.full_name || a.email || '').localeCompare(
                            b.full_name || b.email || ''
                          )
                        )
                        .map((a: any) => (
                          <option key={a.id} value={a.full_name || a.email}>
                            {a.full_name || a.email}
                          </option>
                        ))}
                    </select>
                  </div>
                  <button
                    onClick={() =>
                      setPrepFilter({ date: '', client: '', agent: '' })
                    }
                    className="px-3 py-1.5 text-xs font-black flex items-center gap-1 bg-slate-800 hover:bg-red-500/10 hover:text-red-400 text-slate-400 rounded-xl transition-colors"
                  >
                    <X size={14} />
                  </button>
                </div>

                <div className="flex-1 overflow-auto space-y-0.5 pr-1 max-h-[380px]">
                  {/* ... your pendingOrders filter + map (unchanged) ... */}
                  {pendingOrders
                    .filter((order: any) => {
                      const matchesDate =
                        !prepFilter.date ||
                        order.created_date_pht === prepFilter.date;
                      const matchesClient =
                        !prepFilter.client ||
                        (order.client_name || '').toLowerCase() ===
                          prepFilter.client.toLowerCase();
                      const matchesAgent =
                        !prepFilter.agent ||
                        (order.agent || 'MAIN OFFICE').toLowerCase() ===
                          prepFilter.agent.toLowerCase();
                      return matchesDate && matchesClient && matchesAgent;
                    })
                    .map((order: any) => (
                      <div
                        key={order.id}
                        className="bg-slate-950 rounded-xl p-2 flex items-center text-xs hover:bg-slate-900 transition-colors"
                      >
                        {/* existing card content */}
                        <div className="flex-1 min-w-0">
                          <div className="font-mono text-[10px] text-slate-400 leading-none">
                            {order.created_date_pht}
                          </div>
                          <div className="font-bold text-white truncate leading-none">
                            {order.order_number}
                          </div>
                        </div>
                        <div className="flex-1 min-w-0 px-3 text-[10px] leading-none">
                          <div className="font-bold text-slate-200 truncate">
                            {order.client_name}
                          </div>
                          <div className="font-bold text-slate-400">
                            {order.agent || 'MAIN OFFICE'}
                          </div>
                        </div>
                        <div className="text-right shrink-0 flex flex-col items-end">
                          <div className="text-emerald-400 text-sm font-bold">
                            ₱{Number(order.total_amount).toLocaleString()}
                          </div>
                          {/* Replace the old PRINT button with this */}
                          <button
                            onClick={() => {
                              setPendingPrintOrder({
                                id: order.id,
                                order_number: order.order_number,
                              });
                              setShowPrintOptionsModal(true);
                            }}
                            className="px-5 py-1 bg-amber-500 hover:bg-amber-400 text-white text-[10px] font-black rounded-lg whitespace-nowrap"
                          >
                            PRINT
                          </button>
                        </div>
                      </div>
                    ))}
                </div>
              </div>

              {/* ====================== 2. FOR DELIVERY ====================== */}
              <div className="bg-slate-900/40 border border-blue-500/30 rounded-3xl p-4 flex flex-col h-full">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="font-black text-blue-400 text-sm">
                    🚚 FOR DELIVERY
                  </h4>
                  {/* EXPORT button */}
                  <button
                    onClick={exportDeliveryOrders}
                    title="Export filtered FOR DELIVERY list to Excel"
                    className="flex items-center gap-1 px-2 py-1 text-[10px] font-black bg-blue-600 hover:bg-blue-500 text-white rounded-lg transition-colors active:scale-95"
                  >
                    <FileDown size={12} />
                    EXPORT
                  </button>
                </div>

                <div className="flex gap-2 mb-3">
                  <div className="grid grid-cols-3 gap-2 flex-1">
                    <input
                      type="date"
                      value={deliveryFilter.date}
                      onChange={(e) =>
                        setDeliveryFilter({
                          ...deliveryFilter,
                          date: e.target.value,
                        })
                      }
                      className="bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs outline-none"
                    />
                    <select
                      value={deliveryFilter.client}
                      onChange={(e) =>
                        setDeliveryFilter({
                          ...deliveryFilter,
                          client: e.target.value,
                        })
                      }
                      className="bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs outline-none"
                    >
                      <option value="">All Clients</option>
                      {branchClients
                        .sort((a, b) =>
                          (a.client_name || '').localeCompare(
                            b.client_name || ''
                          )
                        )
                        .map((c: any) => (
                          <option key={c.id} value={c.client_name}>
                            {c.client_name}
                          </option>
                        ))}
                    </select>
                    <select
                      value={deliveryFilter.agent}
                      onChange={(e) =>
                        setDeliveryFilter({
                          ...deliveryFilter,
                          agent: e.target.value,
                        })
                      }
                      className="bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs outline-none"
                    >
                      <option value="">All Agents</option>
                      <option value="MAIN OFFICE">MAIN OFFICE</option>
                      {branchAgents
                        .sort((a, b) =>
                          (a.full_name || a.email || '').localeCompare(
                            b.full_name || b.email || ''
                          )
                        )
                        .map((a: any) => (
                          <option key={a.id} value={a.full_name || a.email}>
                            {a.full_name || a.email}
                          </option>
                        ))}
                    </select>
                  </div>
                  <button
                    onClick={() =>
                      setDeliveryFilter({ date: '', client: '', agent: '' })
                    }
                    className="px-3 py-1.5 text-xs font-black flex items-center gap-1 bg-slate-800 hover:bg-red-500/10 hover:text-red-400 text-slate-400 rounded-xl transition-colors"
                  >
                    <X size={14} />
                  </button>
                </div>

                <div className="flex-1 overflow-auto space-y-0.5 pr-1 max-h-[380px]">
                  {deliveryOrders
                    .filter((order: any) => {
                      const matchesDate =
                        !deliveryFilter.date ||
                        order.created_date_pht === deliveryFilter.date;
                      const matchesClient =
                        !deliveryFilter.client ||
                        (order.client_name || '').toLowerCase() ===
                          deliveryFilter.client.toLowerCase();
                      const matchesAgent =
                        !deliveryFilter.agent ||
                        (order.agent || 'MAIN OFFICE').toLowerCase() ===
                          deliveryFilter.agent.toLowerCase();
                      const hasAmount = Number(order.total_amount) !== 0;
                      return (
                        matchesDate &&
                        matchesClient &&
                        matchesAgent &&
                        hasAmount
                      );
                    })
                    .map((order: any) => (
                      <div
                        key={order.id}
                        className="bg-slate-950 rounded-xl p-2 flex items-center text-xs hover:bg-slate-900 transition-colors"
                      >
                        <div className="flex-1 min-w-0">
                          <div className="font-mono text-[10px] text-slate-400 leading-none">
                            {order.created_date_pht}
                          </div>
                          <div className="font-bold text-white truncate leading-none">
                            {order.order_number}
                          </div>
                        </div>
                        <div className="flex-1 min-w-0 px-3 text-[10px] leading-none">
                          <div className="font-bold text-slate-200 truncate">
                            {order.client_name}
                          </div>
                          <div className="font-bold text-slate-400">
                            {order.agent || 'MAIN OFFICE'}
                          </div>
                        </div>
                        <div className="text-right shrink-0 flex flex-col items-end gap-2">
                          <div className="text-emerald-400 text-sm font-bold">
                            ₱{Number(order.total_amount).toLocaleString()}
                          </div>

                          {/* Two smaller buttons side-by-side */}
                          <div className="flex gap-1.5">
                            {/* Replace the old REPRINT button with this */}
                            <button
                              onClick={() => {
                                setPendingPrintOrder({
                                  id: order.id,
                                  order_number: order.order_number,
                                });
                                setShowPrintOptionsModal(true);
                              }}
                              className="px-3 py-1 bg-amber-500 hover:bg-amber-400 text-white text-[9px] font-black rounded-lg whitespace-nowrap transition-colors"
                            >
                              REPRINT
                            </button>

                            {/* DELIVERED - now half the size */}
                            <button
                              onClick={() =>
                                markAsForCollection(
                                  order.id,
                                  order.order_number
                                )
                              }
                              className="px-3 py-1 bg-blue-500 hover:bg-blue-400 text-white text-[9px] font-black rounded-lg whitespace-nowrap transition-colors"
                            >
                              DELIVERED
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                </div>
              </div>

              {/* ====================== 3. FOR COLLECTION ====================== */}
              <div className="bg-slate-900/40 border border-purple-500/30 rounded-3xl p-4 flex flex-col h-full">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="font-black text-purple-400 text-sm">
                    💰 FOR COLLECTION
                  </h4>

                  {/* COMPACT ADD PAYMENT BUTTON */}
                  <button
                    onClick={() => setShowAddStandalonePaymentModal(true)}
                    className="flex items-center gap-1 px-2 py-1 text-[10px] font-black bg-purple-600 hover:bg-purple-500 text-white rounded-lg transition-colors active:scale-95"
                  >
                    <Plus size={12} />
                    LEGACY
                  </button>

                  {/* REVERSE PAYMENT button - beside LEGACY PAYMENT, Office Use only */}
                  {selectedBranch?.is_office_use && (
                    <button
                      onClick={openDayPaymentsReverseModal}
                      className="flex items-center gap-1 px-3 py-1.5 text-[10px] font-black bg-red-600 hover:bg-red-500 text-white rounded-lg transition-colors active:scale-95"
                    >
                      REVERSE
                    </button>
                  )}

                  {/* EXPORT button */}
                  <button
                    onClick={exportCollectionOrders}
                    title="Export filtered FOR COLLECTION list to Excel"
                    className="flex items-center gap-1 px-2 py-1 text-[10px] font-black bg-purple-600 hover:bg-purple-500 text-white rounded-lg transition-colors active:scale-95"
                  >
                    <FileDown size={12} />
                    EXPORT
                  </button>
                </div>

                <div className="flex gap-2 mb-3">
                  <div className="grid grid-cols-3 gap-2 flex-1">
                    <input
                      type="date"
                      value={collectionFilter.date}
                      onChange={(e) =>
                        setCollectionFilter({
                          ...collectionFilter,
                          date: e.target.value,
                        })
                      }
                      className="bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs outline-none"
                    />
                    <select
                      value={collectionFilter.client}
                      onChange={(e) =>
                        setCollectionFilter({
                          ...collectionFilter,
                          client: e.target.value,
                        })
                      }
                      className="bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs outline-none"
                    >
                      <option value="">All Clients</option>
                      {branchClients
                        .sort((a, b) =>
                          (a.client_name || '').localeCompare(
                            b.client_name || ''
                          )
                        )
                        .map((c: any) => (
                          <option key={c.id} value={c.client_name}>
                            {c.client_name}
                          </option>
                        ))}
                    </select>
                    <select
                      value={collectionFilter.agent}
                      onChange={(e) =>
                        setCollectionFilter({
                          ...collectionFilter,
                          agent: e.target.value,
                        })
                      }
                      className="bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-xs outline-none"
                    >
                      <option value="">All Agents</option>
                      <option value="MAIN OFFICE">MAIN OFFICE</option>
                      {branchAgents
                        .sort((a, b) =>
                          (a.full_name || a.email || '').localeCompare(
                            b.full_name || b.email || ''
                          )
                        )
                        .map((a: any) => (
                          <option key={a.id} value={a.full_name || a.email}>
                            {a.full_name || a.email}
                          </option>
                        ))}
                    </select>
                  </div>

                  <button
                    onClick={() =>
                      setShowOverdueCollection(!showOverdueCollection)
                    }
                    className={`px-4 py-1.5 text-xs font-black rounded-xl transition-all whitespace-nowrap ${
                      showOverdueCollection
                        ? 'bg-red-600 text-white'
                        : 'bg-slate-800 hover:bg-red-500/10 hover:text-red-400 text-slate-400'
                    }`}
                  >
                    PAST DUE
                  </button>

                  <button
                    onClick={() => {
                      setCollectionFilter({ date: '', client: '', agent: '' });
                      setShowOverdueCollection(false);
                    }}
                    className="px-3 py-1.5 text-xs font-black flex items-center gap-1 bg-slate-800 hover:bg-red-500/10 hover:text-red-400 text-slate-400 rounded-xl transition-colors"
                  >
                    <X size={14} />
                  </button>
                </div>

                <div className="flex-1 overflow-auto space-y-0.5 pr-1 max-h-[380px]">
                  {collectionOrders
                    .filter((order: any) => {
                      const today = new Date().toISOString().split('T')[0];
                      const isOverdue =
                        showOverdueCollection &&
                        order.due_date &&
                        order.due_date < today &&
                        Number(order.remaining_balance || 0) > 0;
                      if (showOverdueCollection && !isOverdue) return false;

                      const matchesDate =
                        !collectionFilter.date ||
                        order.created_date_pht === collectionFilter.date;
                      const matchesClient =
                        !collectionFilter.client ||
                        (order.client_name || '').toLowerCase() ===
                          collectionFilter.client.toLowerCase();
                      const matchesAgent =
                        !collectionFilter.agent ||
                        (order.agent || 'MAIN OFFICE').toLowerCase() ===
                          collectionFilter.agent.toLowerCase();
                      return matchesDate && matchesClient && matchesAgent;
                    })
                    .map((order: any) => (
                      <div
                        key={order.id}
                        className="bg-slate-950 rounded-xl p-2 flex items-center text-xs hover:bg-slate-900 transition-colors"
                      >
                        <div className="flex-1 min-w-0">
                          <div className="font-mono text-[10px] text-slate-400 leading-none">
                            {order.created_date_pht}
                          </div>
                          <div className="font-bold text-white truncate leading-none">
                            {order.order_number}
                          </div>
                        </div>
                        <div className="flex-1 min-w-0 px-3 text-[10px] leading-none">
                          <div className="font-bold text-slate-200 truncate">
                            {order.client_name}
                          </div>
                          <div className="font-bold text-slate-400">
                            {order.agent || 'MAIN OFFICE'}
                          </div>
                        </div>
                        <div className="text-right shrink-0 flex flex-col items-end">
                          <div className="text-emerald-400 text-sm font-bold">
                            ₱{Number(order.total_amount).toLocaleString()}
                          </div>
                          <div className="text-[10px] text-red-400">
                            Bal: ₱
                            {Number(
                              order.remaining_balance || 0
                            ).toLocaleString()}
                          </div>
                          {order.due_date && (
                            <div
                              className={`text-[9px] ${
                                order.due_date <
                                new Date().toISOString().split('T')[0]
                                  ? 'text-red-500'
                                  : 'text-slate-400'
                              }`}
                            >
                              Due: {order.due_date}
                            </div>
                          )}

                          {/* Action buttons - REPRINT + COLLECT */}
                          <div className="flex flex-col items-end gap-1.5 mt-1">
                            {/* REPRINT button */}
                            <button
                              onClick={() => {
                                setPendingPrintOrder({
                                  id: order.id,
                                  order_number: order.order_number,
                                });
                                setShowPrintOptionsModal(true);
                              }}
                              className="px-3 py-1 bg-amber-500 hover:bg-amber-400 text-white text-[9px] font-black rounded-lg whitespace-nowrap"
                            >
                              REPRINT
                            </button>

                            {/* COLLECT button */}
                            <button
                              onClick={() => {
                                setSelectedCollectionOrder(order);
                                setPaymentAmount(0);
                                setPaymentMethodModal('CASH');
                                setChequeDateModal('');
                                setCollectionNotes('');
                                setPrNumberInput('');
                                setShowCollectionModal(true);
                              }}
                              className="px-3 py-1 bg-purple-500 hover:bg-purple-400 text-white text-[10px] font-black rounded-lg whitespace-nowrap"
                            >
                              COLLECT
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            </div>

            {/* ====================== DAILY RECEIVABLES (admin only) ====================== */}
            {isAdmin &&
              (() => {
                const today = new Date().toISOString().split('T')[0];
                // Office-account clients are kept OUT of the totals and are
                // listed under the OTHERS button instead
                const mainRows = dailyReceivables.filter(
                  (p: any) => !p.is_office_account
                );
                const otherRows = dailyReceivables.filter(
                  (p: any) => p.is_office_account
                );
                const viewRowsAllMethods =
                  receivablesView === 'others' ? otherRows : mainRows;
                const clientKeyOf = (p: any) =>
                  String(
                    p.orders?.client_name || p.customer_name || 'LEGACY PAYMENT'
                  )
                    .trim()
                    .toUpperCase();
                // CASH / ONLINE / CHEQUE: that method's payments, plus returns
                // of the clients shown (so the deduction stays visible)
                const filteredPayments = viewRowsAllMethods.filter(
                  (p: any) => p.payment_method === receivablesMethodFilter
                );
                const filteredClients = new Set(
                  filteredPayments.map((p: any) => clientKeyOf(p))
                );
                const viewRows =
                  receivablesMethodFilter === 'ALL'
                    ? viewRowsAllMethods
                    : [
                        ...filteredPayments,
                        ...viewRowsAllMethods.filter(
                          (p: any) =>
                            p._kind === 'RETURN' &&
                            filteredClients.has(clientKeyOf(p))
                        ),
                      ];
                const methodChipClass = (active: boolean) =>
                  `px-3 py-1 rounded-xl border text-[11px] font-black whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-slate-800 border-amber-400'
                      : 'bg-slate-950 border-white/10 hover:border-white/30'
                  }`;
                const othersTotal = otherRows.reduce(
                  (s: number, p: any) => s + Number(p.amount || 0),
                  0
                );
                const sumOf = (method: string) =>
                  mainRows
                    .filter((p: any) => p.payment_method === method)
                    .reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
                const cashTotal = sumOf('CASH');
                const onlineTotal = sumOf('ONLINE');
                const chequeTotal = sumOf('CHEQUE');
                const peso = (n: number) =>
                  `₱${n.toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}`;
                const methodColor: Record<string, string> = {
                  CASH: 'text-emerald-400',
                  ONLINE: 'text-sky-400',
                  CHEQUE: 'text-purple-400',
                  RETURN: 'text-red-400',
                };

                // ---- Sorting (click a column header; click again to flip) ----
                const methodRank: Record<string, number> = {
                  CASH: 0,
                  ONLINE: 1,
                  CHEQUE: 2,
                  RETURN: 3,
                };
                const sortValue = (p: any): string | number => {
                  switch (receivablesSort.key) {
                    case 'method':
                      return methodRank[p.payment_method] ?? 9;
                    case 'client':
                      return (
                        p.orders?.client_name ||
                        p.customer_name ||
                        ''
                      ).toUpperCase();
                    case 'so':
                      return p.orders?.order_number || '';
                    case 'pr':
                      return p.pr_number || '';
                    case 'notes':
                      return (p.notes || '').toUpperCase();
                    case 'created_by':
                      return String(
                        p.created_by_name || p.created_by || ''
                      ).toUpperCase();
                    case 'checked_by':
                      return (p.checked_by || '').toUpperCase();
                    case 'recorded':
                      return p.created_at || '';
                    case 'amount':
                      return Number(p.amount || 0);
                    case 'order_total':
                      return p._kind === 'RETURN'
                        ? -1
                        : Number(p.orders?.total_amount ?? -1);
                    case 'balance':
                      return p._kind === 'RETURN'
                        ? -1
                        : Number(p.orders?.remaining_balance ?? -1);
                    default:
                      return 0;
                  }
                };
                const sortedReceivables = [...viewRows].sort(
                  (a: any, b: any) => {
                    const va = sortValue(a);
                    const vb = sortValue(b);
                    const primary =
                      typeof va === 'number' && typeof vb === 'number'
                        ? va - vb
                        : String(va).localeCompare(String(vb), undefined, {
                            numeric: true,
                          });
                    if (primary !== 0)
                      return receivablesSort.dir === 'asc' ? primary : -primary;
                    // Ties: oldest entry first
                    return String(a.created_at || '').localeCompare(
                      String(b.created_at || '')
                    );
                  }
                );
                // ---- Group by client name. Clients are always A→Z, except when
                // sorting by Amount / Total (clients ordered by their total).
                // Other column sorts apply to the payments inside each client. ----
                const groupMap = new Map<
                  string,
                  {
                    key: string;
                    name: string;
                    rows: any[];
                    total: number;
                    byMethod: Record<string, number>;
                    paymentCount: number;
                    returnsTotal: number;
                    seenOrders: Set<string>;
                    ordersTotal: number;
                    balanceTotal: number;
                  }
                >();
                sortedReceivables.forEach((p: any) => {
                  const name =
                    p.orders?.client_name || p.customer_name || 'LEGACY PAYMENT';
                  const key = String(name).trim().toUpperCase();
                  if (!groupMap.has(key))
                    groupMap.set(key, {
                      key,
                      name,
                      rows: [],
                      total: 0,
                      byMethod: {},
                      paymentCount: 0,
                      returnsTotal: 0,
                      seenOrders: new Set<string>(),
                      ordersTotal: 0,
                      balanceTotal: 0,
                    });
                  const g = groupMap.get(key)!;
                  const amt = Number(p.amount || 0);
                  g.rows.push(p);
                  if (p._kind === 'RETURN') {
                    // Returns are shown for reference only — NOT in totals
                    g.returnsTotal += amt;
                    return;
                  }
                  g.paymentCount += 1;
                  g.total += amt;
                  // Tally: Order Total − Return − Paid = Balance. Each order is
                  // counted once, even if it got 2 payments today.
                  if (p.order_id && !g.seenOrders.has(p.order_id)) {
                    g.seenOrders.add(p.order_id);
                    g.ordersTotal += Number(p.orders?.total_amount || 0);
                    g.balanceTotal += Number(p.orders?.remaining_balance || 0);
                  }
                  g.byMethod[p.payment_method] =
                    (g.byMethod[p.payment_method] || 0) + amt;
                });
                const receivableGroups = Array.from(groupMap.values());
                receivableGroups.sort((a, b) => {
                  // Number columns order the clients by their tally figure
                  const tallyOf: Record<string, (g: any) => number> = {
                    amount: (g) => g.total,
                    order_total: (g) => g.ordersTotal,
                    balance: (g) => g.balanceTotal,
                  };
                  const pick = tallyOf[receivablesSort.key];
                  if (pick) {
                    const diff = pick(a) - pick(b);
                    if (diff !== 0)
                      return receivablesSort.dir === 'asc' ? diff : -diff;
                  }
                  return a.name.localeCompare(b.name);
                });
                const sortHeaders: Array<{
                  key: string;
                  label: string;
                  right?: boolean;
                }> = [
                  { key: 'method', label: 'Method' },
                  { key: 'so', label: 'SO#' },
                  { key: 'pr', label: 'PR#' },
                  { key: 'notes', label: 'Ref / Notes' },
                  { key: 'created_by', label: 'Input By' },
                  { key: 'checked_by', label: 'Checked By' },
                  { key: 'recorded', label: 'Recorded' },
                  { key: 'order_total', label: 'Order Total', right: true },
                  { key: 'amount', label: 'Amount / Total', right: true },
                  { key: 'balance', label: 'Balance', right: true },
                ];
                // Cheques dated today but INPUT on an earlier day
                const oldCheques = viewRows.filter(
                  (p: any) =>
                    p.payment_method === 'CHEQUE' &&
                    p.report_date &&
                    p.report_date < today
                );
                const oldChequeTotal = oldCheques.reduce(
                  (s: number, p: any) => s + Number(p.amount || 0),
                  0
                );
                const checkedCount = viewRows.filter(
                  (p: any) => !!p.checked_by
                ).length;
                const toggleReceivablesSort = (key: string) =>
                  setReceivablesSort((prev) => {
                    // Amount starts biggest-first; everything else A→Z
                    const firstDir =
                      key === 'amount' ||
                      key === 'order_total' ||
                      key === 'balance'
                        ? 'desc'
                        : 'asc';
                    if (prev.key !== key) return { key, dir: firstDir };
                    // 2nd click flips; 3rd click goes back to clients A→Z
                    if (prev.dir === firstDir)
                      return { key, dir: firstDir === 'asc' ? 'desc' : 'asc' };
                    return { key: 'client', dir: 'asc' };
                  });

                return (
                  <div className="mt-6 bg-slate-900/40 border border-emerald-500/30 rounded-3xl p-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                      <h4 className="font-black text-emerald-400 text-sm">
                        💵 DAILY RECEIVABLES
                        <span className="ml-2 font-mono text-[10px] text-slate-400">
                          {today}
                        </span>
                        {receivablesView === 'others' && (
                          <span className="ml-2 text-[10px] text-amber-400">
                            — OTHERS (OFFICE ACCOUNTS · NOT IN TOTALS)
                          </span>
                        )}
                      </h4>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-black">
                        <button
                          onClick={() => {
                            // ALL = every payment, clients A→Z
                            setReceivablesMethodFilter('ALL');
                            setReceivablesSort({ key: 'client', dir: 'asc' });
                          }}
                          className={methodChipClass(
                            receivablesMethodFilter === 'ALL'
                          )}
                        >
                          <span className="text-amber-400">ALL</span>{' '}
                          <span className="text-white">
                            {
                              viewRowsAllMethods.filter(
                                (p: any) => p._kind !== 'RETURN'
                              ).length
                            }
                          </span>
                        </button>
                        <button
                          onClick={() => setReceivablesMethodFilter('CASH')}
                          className={methodChipClass(
                            receivablesMethodFilter === 'CASH'
                          )}
                        >
                          <span className="text-emerald-400">CASH</span>{' '}
                          <span className="text-white">{peso(cashTotal)}</span>
                        </button>
                        <button
                          onClick={() => setReceivablesMethodFilter('ONLINE')}
                          className={methodChipClass(
                            receivablesMethodFilter === 'ONLINE'
                          )}
                        >
                          <span className="text-sky-400">ONLINE</span>{' '}
                          <span className="text-white">{peso(onlineTotal)}</span>
                        </button>
                        <button
                          onClick={() => setReceivablesMethodFilter('CHEQUE')}
                          className={methodChipClass(
                            receivablesMethodFilter === 'CHEQUE'
                          )}
                        >
                          <span className="text-purple-400">CHEQUE</span>{' '}
                          <span className="text-white">{peso(chequeTotal)}</span>
                        </button>
                        <span className="px-3 py-1 rounded-xl bg-slate-950 border border-white/10">
                          <span className="text-slate-400">CHECKED</span>{' '}
                          <span
                            className={
                              viewRows.length > 0 &&
                              checkedCount === viewRows.length
                                ? 'text-emerald-400'
                                : 'text-white'
                            }
                          >
                            {checkedCount}/{viewRows.length}
                          </span>
                        </span>
                        <button
                          onClick={() =>
                            setReceivablesView((v) =>
                              v === 'others' ? 'main' : 'others'
                            )
                          }
                          title="Office-account clients (not counted in the totals)"
                          className={`px-3 py-1 rounded-xl border text-[11px] font-black whitespace-nowrap ${
                            receivablesView === 'others'
                              ? 'bg-amber-500 border-amber-500 text-white'
                              : 'bg-slate-950 border-white/10 hover:border-white/30'
                          }`}
                        >
                          {receivablesView === 'others' ? (
                            '← BACK'
                          ) : (
                            <>
                              <span className="text-amber-400">OTHERS</span>{' '}
                              <span className="text-white">
                                {otherRows.length} · {peso(othersTotal)}
                              </span>
                            </>
                          )}
                        </button>
                        <button
                          onClick={() => {
                            setShowUpcomingModal(true);
                            if (selectedBranch?.id)
                              fetchUpcomingCheques(selectedBranch.id);
                          }}
                          className="px-3 py-1 rounded-xl bg-purple-500 hover:bg-purple-400 text-white text-[11px] font-black whitespace-nowrap"
                        >
                          📅 UPCOMING RECEIVABLES
                        </button>
                        <button
                          onClick={() =>
                            selectedBranch?.id &&
                            fetchDailyReceivables(selectedBranch.id)
                          }
                          disabled={dailyReceivablesLoading}
                          title="Refresh"
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white"
                        >
                          <RefreshCw
                            size={12}
                            className={dailyReceivablesLoading ? 'animate-spin' : ''}
                          />
                        </button>
                      </div>
                    </div>

                    {oldCheques.length > 0 && (
                      <div className="mb-3 px-4 py-2 rounded-xl bg-slate-950 border border-amber-500/40 text-[11px] font-bold text-amber-400">
                        ⚠️ {oldCheques.length} cheque
                        {oldCheques.length !== 1 ? 's' : ''} dated today{' '}
                        {oldCheques.length !== 1 ? 'were' : 'was'} input on a
                        previous day ({peso(oldChequeTotal)}). Marked ⚠️ in the
                        Recorded column.
                      </div>
                    )}
                    <div className="overflow-auto max-h-[220px]">
                      <table className="w-full text-xs">
                        <thead className="sticky top-0 bg-slate-950">
                          <tr className="text-left text-[10px] font-black uppercase tracking-widest text-slate-400">
                            {sortHeaders.map((h) => (
                              <th
                                key={h.key}
                                onClick={() => toggleReceivablesSort(h.key)}
                                className={`px-3 py-2 cursor-pointer select-none whitespace-nowrap hover:text-white ${
                                  h.right ? 'text-right' : ''
                                } ${
                                  receivablesSort.key === h.key
                                    ? 'text-emerald-400'
                                    : ''
                                }`}
                              >
                                {h.label}
                                {receivablesSort.key === h.key
                                  ? receivablesSort.dir === 'asc'
                                    ? ' ▲'
                                    : ' ▼'
                                  : ''}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/10">
                          {viewRows.length === 0 ? (
                            <tr>
                              <td
                                colSpan={10}
                                className="px-3 py-6 text-center text-slate-400"
                              >
                                {dailyReceivablesLoading
                                  ? 'Loading...'
                                  : receivablesView === 'others'
                                  ? 'No office-account entries today.'
                                  : receivablesMethodFilter !== 'ALL'
                                  ? `No ${receivablesMethodFilter} payments today.`
                                  : 'No receivables today.'}
                              </td>
                            </tr>
                          ) : (
                            receivableGroups.flatMap((g) => [
                              <tr key={`grp-${g.key}`} className="bg-slate-950">
                                <td colSpan={7} className="px-3 py-1.5">
                                  <span className="font-black text-white uppercase">
                                    {g.name}
                                  </span>
                                  <span className="ml-2 text-[10px] font-bold text-slate-400">
                                    {g.paymentCount} payment
                                    {g.paymentCount !== 1 ? 's' : ''}
                                    {['CASH', 'ONLINE', 'CHEQUE']
                                      .filter((m) => g.byMethod[m])
                                      .map(
                                        (m) => ` · ${m} ${peso(g.byMethod[m])}`
                                      )
                                      .join('')}
                                    {g.returnsTotal > 0 && (
                                      <span className="text-red-400">
                                        {' '}
                                        · RETURN −{peso(g.returnsTotal)}
                                      </span>
                                    )}
                                  </span>
                                </td>
                                <td className="px-3 py-1.5 text-right font-mono text-slate-400 whitespace-nowrap">
                                  {g.seenOrders.size ? peso(g.ordersTotal) : '—'}
                                </td>
                                <td className="px-3 py-1.5 text-right font-mono font-black text-emerald-400 whitespace-nowrap">
                                  {peso(g.total)}
                                </td>
                                <td className="px-3 py-1.5 text-right font-mono whitespace-nowrap">
                                  {!g.seenOrders.size ? (
                                    <span className="text-slate-400">—</span>
                                  ) : g.balanceTotal <= 0.009 ? (
                                    <span
                                      className="font-bold text-emerald-400"
                                      title="Orders fully paid"
                                    >
                                      ✓ {peso(0)}
                                    </span>
                                  ) : (
                                    <span
                                      className="font-bold text-amber-400"
                                      title="Remaining balance on these orders"
                                    >
                                      ⚠️ {peso(g.balanceTotal)}
                                    </span>
                                  )}
                                </td>
                              </tr>,
                            ...g.rows.map((p: any) => (
                              <tr key={p.id} className="hover:bg-slate-900">
                                <td
                                  className={`px-3 py-1.5 font-black ${
                                    methodColor[p.payment_method] ||
                                    'text-slate-300'
                                  }`}
                                >
                                  {p.payment_method}
                                </td>
                                <td className="px-3 py-1.5 font-mono text-amber-400 whitespace-nowrap">
                                  {p.orders?.order_number || '—'}
                                </td>
                                <td className="px-3 py-1.5 font-mono text-slate-300 whitespace-nowrap">
                                  {p.pr_number || '—'}
                                </td>
                                <td
                                  className="px-3 py-1.5 text-slate-300 max-w-[220px] truncate"
                                  title={p.notes || ''}
                                >
                                  {p.notes || '—'}
                                </td>
                                <td className="px-3 py-1.5 text-slate-200 whitespace-nowrap">
                                  {p.created_by_name || p.created_by || '—'}
                                </td>
                                <td className="px-3 py-1.5 whitespace-nowrap">
                                  {p.checked_by ? (
                                    <span
                                      className="font-bold text-emerald-400"
                                      title={
                                        p.checked_at
                                          ? new Date(
                                              p.checked_at
                                            ).toLocaleString()
                                          : ''
                                      }
                                    >
                                      ✓ {p.checked_by}
                                    </span>
                                  ) : null}
                                  {p.checked_by &&
                                    p.checked_by ===
                                      (profile?.full_name ||
                                        profile?.email ||
                                        'Admin') && (
                                      <button
                                        onClick={() =>
                                          handleUndoCheckReceivable(p)
                                        }
                                        disabled={!!checkingReceivableId}
                                        title="Undo your check"
                                        className="ml-2 px-2 py-0.5 bg-slate-800 hover:bg-slate-700 disabled:bg-slate-700 text-slate-400 hover:text-white text-[10px] font-black rounded-lg"
                                      >
                                        {checkingReceivableId === p.id
                                          ? '...'
                                          : 'UNDO'}
                                      </button>
                                    )}
                                  {p.checked_by ? null : (
                                    <button
                                      onClick={() => handleCheckReceivable(p)}
                                      disabled={!!checkingReceivableId}
                                      className="px-2 py-0.5 bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-700 text-white text-[10px] font-black rounded-lg"
                                    >
                                      {checkingReceivableId === p.id
                                        ? '...'
                                        : 'CHECK'}
                                    </button>
                                  )}
                                </td>
                                <td className="px-3 py-1.5 font-mono text-slate-400 whitespace-nowrap">
                                  {p.report_date === today
                                    ? new Date(p.created_at).toLocaleTimeString(
                                        [],
                                        { hour: '2-digit', minute: '2-digit' }
                                      )
                                    : (
                                        <span
                                          className="font-bold text-amber-400"
                                          title="Cheque input on a previous day"
                                        >
                                          ⚠️ {p.report_date}
                                        </span>
                                      )}
                                </td>
                                <td className="px-3 py-1.5 text-right font-mono text-slate-400 whitespace-nowrap">
                                  {p._kind === 'RETURN' ||
                                  p.orders?.total_amount == null
                                    ? '—'
                                    : peso(Number(p.orders.total_amount))}
                                </td>
                                <td className="px-3 py-1.5 text-right font-mono font-bold text-emerald-400 whitespace-nowrap">
                                  {p._kind === 'RETURN' ? (
                                    <span
                                      className="text-red-400"
                                      title="Return — shown for reference, not included in totals"
                                    >
                                      (−{peso(Number(p.amount || 0))})
                                    </span>
                                  ) : (
                                    peso(Number(p.amount || 0))
                                  )}
                                </td>
                                <td className="px-3 py-1.5 text-right font-mono text-slate-400 whitespace-nowrap">
                                  {p._kind === 'RETURN' ||
                                  p.orders?.remaining_balance == null
                                    ? ''
                                    : peso(Number(p.orders.remaining_balance))}
                                </td>
                              </tr>
                            )),
                            ])
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })()}
          </div>
        )}
        {/* Previous 7 Day Report Audit */}
        {/* 7-Day Report Audit */}
        {/* 7-DAY REPORT AUDIT - ONLY FOR DRUGSTORE BRANCHES */}
        {!selectedBranch?.is_office_use && (
          <div className="mb-10">
            <h3 className="text-[10px] font-black text-slate-600 uppercase tracking-[0.3em] px-1 italic mb-4 flex items-center gap-2">
              <History size={12} /> 7_Day_Report_Audit
            </h3>

            {(() => {
              const now = new Date();
              const todayStr = now.toISOString().split('T')[0];

              // Sunday to Saturday - exact same logic as your PROD file
              const sun = new Date(now);
              sun.setDate(now.getDate() - now.getDay());
              sun.setHours(0, 0, 0, 0);

              const sat = new Date(sun);
              sat.setDate(sun.getDate() + 6);

              const firstDayMonth = new Date(
                now.getFullYear(),
                now.getMonth(),
                1
              );
              const daysInMonth = new Date(
                now.getFullYear(),
                now.getMonth() + 1,
                0
              ).getDate();

              const dailyGen = Number(selectedBranch?.daily_generic_quota || 0);
              const weeklyQuo = dailyGen * 7;
              const monthlyQuo = dailyGen * daysInMonth;

              let weeklyGenericNet = 0;
              let monthlyGenericNet = 0;

              dailyReports.forEach((r) => {
                const reportDateStr = r.report_date;
                const genGross = Number(r.generic_sales || 0);
                const disc = Number(r.discount_total || 0);
                const genNet = genGross - disc;

                const reportDate = new Date(reportDateStr + 'T00:00:00');

                if (reportDate >= sun && reportDate <= sat) {
                  weeklyGenericNet += genNet;
                }
                if (reportDate >= firstDayMonth && reportDate <= now) {
                  monthlyGenericNet += genNet;
                }
              });

              const getProg = (actual: number, quota: number) =>
                quota > 0 ? Math.min((actual / quota) * 100, 100) : 0;

              return (
                <div className="mb-6 grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Weekly */}
                  <div className="bg-slate-900/40 border border-white/5 p-4 rounded-2xl">
                    <div className="flex justify-between items-start mb-2">
                      <div>
                        <p className="text-[9px] font-black text-emerald-500 uppercase tracking-widest">
                          Weekly Generic (Net)
                        </p>
                        <p className="text-xl font-black text-white">
                          ₱{weeklyGenericNet.toLocaleString()}
                        </p>
                      </div>
                      <p className="text-xs font-black text-emerald-500 bg-emerald-500/10 px-2 py-1 rounded-lg">
                        {getProg(weeklyGenericNet, weeklyQuo).toFixed(0)}%
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="flex-1 h-1.5 bg-black rounded-full overflow-hidden">
                        <div
                          className="h-full bg-emerald-500"
                          style={{
                            width: `${getProg(weeklyGenericNet, weeklyQuo)}%`,
                          }}
                        />
                      </div>
                      <span className="text-[9px] font-bold text-slate-500">
                        Target: ₱{weeklyQuo.toLocaleString()}
                      </span>
                    </div>
                  </div>

                  {/* Monthly */}
                  <div className="bg-slate-900/40 border border-white/5 p-4 rounded-2xl">
                    <div className="flex justify-between items-start mb-2">
                      <div>
                        <p className="text-[9px] font-black text-blue-500 uppercase tracking-widest">
                          Monthly Generic (Net)
                        </p>
                        <p className="text-xl font-black text-white">
                          ₱{monthlyGenericNet.toLocaleString()}
                        </p>
                      </div>
                      <p className="text-xs font-black text-blue-500 bg-blue-500/10 px-2 py-1 rounded-lg">
                        {getProg(monthlyGenericNet, monthlyQuo).toFixed(0)}%
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="flex-1 h-1.5 bg-black rounded-full overflow-hidden">
                        <div
                          className="h-full bg-blue-500"
                          style={{
                            width: `${getProg(monthlyGenericNet, monthlyQuo)}%`,
                          }}
                        />
                      </div>
                      <span className="text-[9px] font-bold text-slate-500">
                        Target: ₱{monthlyQuo.toLocaleString()}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* 7-Day Grid */}
            <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
              {(() => {
                const now = new Date();
                const todayStr = now.toISOString().split('T')[0];

                const sun = new Date(now);
                sun.setDate(now.getDate() - now.getDay());
                sun.setHours(0, 0, 0, 0);

                return Array.from({ length: 7 }).map((_, i) => {
                  const date = new Date(sun);
                  date.setDate(sun.getDate() + i);

                  const year = date.getFullYear();
                  const month = String(date.getMonth() + 1).padStart(2, '0');
                  const day = String(date.getDate()).padStart(2, '0');
                  const dateStr = `${year}-${month}-${day}`;

                  const report = dailyReports.find(
                    (r) => r.report_date === dateStr
                  );

                  const isFuture = date > now;
                  const isToday = dateStr === todayStr;

                  const netSales =
                    Number(report?.total_sales || 0) -
                    Number(report?.discount_total || 0);

                  const genActual =
                    Number(report?.generic_sales || 0) -
                    Number(report?.discount_total || 0);

                  return (
                    <div
                      key={dateStr}
                      className={`p-4 rounded-2xl border transition-all ${
                        isFuture
                          ? 'opacity-40 bg-slate-900/20 border-white/5'
                          : !report
                          ? 'bg-red-500/5 border-red-500/20'
                          : isToday
                          ? 'bg-emerald-500/20 border-emerald-400 ring-2 ring-emerald-400 shadow-2xl shadow-emerald-500/30 scale-[1.03]'
                          : 'bg-slate-900/40 border-white/5'
                      }`}
                    >
                      <span
                        className={`text-[8px] font-black uppercase block mb-1 ${
                          isToday ? 'text-emerald-400' : 'text-slate-500'
                        }`}
                      >
                        {isToday
                          ? 'TODAY'
                          : date
                              .toLocaleDateString('en-US', {
                                weekday: 'short',
                                day: 'numeric',
                              })
                              .toUpperCase()}
                      </span>

                      <div className="space-y-1 mb-3 border-b border-white/5 pb-2 text-[9px] font-bold">
                        <div className="flex justify-between">
                          <span className="text-slate-200">GEN</span>
                          <span className="text-slate-500">
                            ₱
                            {Number(
                              report?.generic_sales || 0
                            ).toLocaleString()}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-orange-600">DISC</span>
                          <span className="text-orange-600">
                            ₱
                            {Number(
                              report?.discount_total || 0
                            ).toLocaleString()}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-200">
                            {' '}
                            ---------------
                          </span>
                          <span className="text-slate-200 ">
                            ₱{genActual.toLocaleString()}
                          </span>
                        </div>

                        <div className="flex justify-between">
                          <span className="text-slate-200">BRD</span>
                          <span className="text-white">
                            ₱
                            {Number(
                              report?.branded_sales || 0
                            ).toLocaleString()}
                          </span>
                        </div>

                        <div className="flex justify-between pt-1 border-t border-white/10 font-black">
                          <span className="text-emerald-500">TOTAL</span>
                          <span className="text-emerald-500">
                            ₱
                            {netSales.toLocaleString(undefined, {
                              minimumFractionDigits: 2,
                            })}
                          </span>
                        </div>
                      </div>

                      {report ? (
                        <div className="flex items-center justify-between">
                          <div>
                            <p className="text-[8px] text-slate-500 uppercase font-bold">
                              Cash
                            </p>
                            <p className="text-[10px] font-black text-white">
                              ₱
                              {Number(report.actual_cash || 0).toLocaleString(
                                undefined,
                                { minimumFractionDigits: 2 }
                              )}
                            </p>
                          </div>
                          <button
                            onClick={() =>
                              !report.is_checked &&
                              handleVerifyReport(report.id)
                            }
                            className={
                              report.is_checked
                                ? 'text-emerald-500'
                                : 'text-orange-500 hover:scale-110'
                            }
                          >
                            {report.is_checked ? (
                              <CheckCircle2 size={14} />
                            ) : (
                              <div className="w-2 h-2 rounded-full bg-orange-500 animate-pulse" />
                            )}
                          </button>
                        </div>
                      ) : (
                        <p className="text-[10px] font-black text-red-500 italic">
                          {isFuture ? 'FUTURE' : 'MISSING'}
                        </p>
                      )}
                    </div>
                  );
                });
              })()}
            </div>
          </div>
        )}

        {/* ==================== OFFICE CALENDAR (Sun - Sat) - TODAY HIGHLIGHTED + OTHERS PRELOADED ==================== */}
        {selectedBranch?.is_office_use && (
          <div className="mt-8">
            <div className="flex items-center justify-between px-1 mb-5">
              <h3 className="text-[10px] font-black text-amber-400 uppercase tracking-[0.3em] italic flex items-center gap-2">
                📅 OFFICE CALENDAR (Sun - Sat)
              </h3>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    fetchWeeklyReport();
                  }}
                  disabled={weeklyReportLoading}
                  className="flex items-center gap-1.5 px-4 py-1.5 bg-purple-600/20 hover:bg-purple-600/40 border border-purple-500/40 text-purple-300 text-xs font-black rounded-xl transition-all disabled:opacity-50"
                >
                  <TrendingUp size={13} />
                  {weeklyReportLoading ? 'LOADING...' : 'WEEKLY REPORT'}
                </button>
                <button
                  onClick={() => setCalendarWeekOffset((o) => o - 1)}
                  className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-black rounded-xl transition-all"
                >
                  ← PREV
                </button>
                {calendarWeekOffset !== 0 && (
                  <button
                    onClick={() => setCalendarWeekOffset(0)}
                    className="px-3 py-1.5 bg-amber-500/20 hover:bg-amber-500/30 text-amber-400 text-xs font-black rounded-xl transition-all"
                  >
                    THIS WEEK
                  </button>
                )}
                <button
                  onClick={() =>
                    setCalendarWeekOffset((o) => Math.min(0, o + 1))
                  }
                  disabled={calendarWeekOffset >= 0}
                  className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-30 disabled:cursor-not-allowed text-white text-xs font-black rounded-xl transition-all"
                >
                  NEXT →
                </button>
              </div>
            </div>

            <div className="grid grid-cols-7 gap-3">
              {(() => {
                const now = new Date();
                const sunday = new Date(now);
                sunday.setDate(
                  now.getDate() - now.getDay() + calendarWeekOffset * 7
                );

                return Array.from({ length: 7 }).map((_, i) => {
                  const date = new Date(sunday);
                  date.setDate(sunday.getDate() + i);

                  const year = date.getFullYear();
                  const month = String(date.getMonth() + 1).padStart(2, '0');
                  const day = String(date.getDate()).padStart(2, '0');
                  const dateStr = `${year}-${month}-${day}`;

                  const dayName = date.toLocaleDateString('en-US', {
                    weekday: 'short',
                  });
                  const isToday =
                    dateStr === new Date().toISOString().split('T')[0];

                  const report = dailyReports.find(
                    (r: any) => r.report_date === dateStr
                  );

                  // Calculate OTHERS from preloaded data
                  const othersAmount = last7DaysOrders
                    .filter(
                      (o: any) =>
                        o.created_date_pht === dateStr &&
                        o.clients?.is_office_account === true
                    )
                    .reduce(
                      (sum: number, o: any) =>
                        sum + Number(o.total_amount || 0),
                      0
                    );

                  // Calculate net total (deducts Others)
                  const gen = Number(report?.generic_sales || 0);
                  const brd = Number(report?.branded_sales || 0);
                  const disc = Number(report?.discount_total || 0);
                  const netTotal = gen + brd - disc - othersAmount;

                  return (
                    <button
                      key={dateStr}
                      onClick={() => setSelectedDay({ dateStr, report })}
                      className={`p-4 rounded-2xl border transition-all text-left relative ${
                        isToday
                          ? 'bg-emerald-500/20 border-emerald-400 ring-4 ring-emerald-400 shadow-lg shadow-emerald-500/30'
                          : 'bg-slate-900/40 border-white/10 hover:border-amber-400'
                      }`}
                    >
                      {isToday && (
                        <div className="absolute -top-1 -right-1 bg-emerald-500 text-white text-[9px] font-black px-2 py-0.5 rounded-full">
                          TODAY
                        </div>
                      )}

                      <div className="text-[10px] font-black text-slate-400">
                        {dayName}
                      </div>
                      <div className="text-base font-bold text-white mt-1">
                        {date.getDate()}
                      </div>

                      {report ? (
                        <div className="mt-4 text-xs space-y-2">
                          <div className="flex justify-between">
                            <span className="text-emerald-400">GEN</span>
                            <span className="font-medium">
                              ₱{gen.toLocaleString()}
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-purple-400">BRD</span>
                            <span className="font-medium">
                              ₱{brd.toLocaleString()}
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-amber-400">OTHERS</span>
                            <span className="font-medium text-amber-400">
                              ₱{othersAmount.toLocaleString()}
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-orange-600">DISC</span>
                            <span className="text-orange-600">
                              ₱{disc.toLocaleString()}
                            </span>
                          </div>
                          <div className="flex justify-between border-t border-white/10 pt-2 font-bold text-emerald-400">
                            <span>TOTAL (NET)</span>
                            <span>₱{netTotal.toLocaleString()}</span>
                          </div>
                        </div>
                      ) : (
                        <div className="mt-8 text-[10px] text-slate-500 italic text-center">
                          No data
                        </div>
                      )}
                    </button>
                  );
                });
              })()}
            </div>
          </div>
        )}

        {/* ==================== WEEKLY REPORT MODAL ==================== */}
        {showWeeklyReportModal && weeklyReportData && (
          <div className="fixed inset-0 z-[3100] flex items-center justify-center bg-slate-950/90 backdrop-blur-sm p-4">
            <div className="bg-slate-900 border border-purple-500/30 rounded-3xl w-full max-w-6xl max-h-[94vh] overflow-hidden flex flex-col">
              {/* HEADER */}
              <div className="px-8 py-6 border-b border-white/10 flex items-center justify-between bg-slate-950">
                <div>
                  <h2 className="text-2xl font-black text-purple-400 flex items-center gap-3">
                    <TrendingUp size={24} />
                    WEEKLY REPORT
                  </h2>
                  {(() => {
                    const now = new Date();
                    const sunday = new Date(now);
                    sunday.setDate(
                      now.getDate() - now.getDay() + calendarWeekOffset * 7
                    );
                    const saturday = new Date(sunday);
                    saturday.setDate(sunday.getDate() + 6);
                    return (
                      <p className="text-sm text-slate-400 mt-1 font-mono">
                        {sunday.toLocaleDateString('en-US', {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                        })}
                        {' — '}
                        {saturday.toLocaleDateString('en-US', {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                        })}
                      </p>
                    );
                  })()}
                </div>
                <button
                  onClick={() => {
                    setShowWeeklyReportModal(false);
                    setWeeklyReportData(null);
                  }}
                  className="text-4xl leading-none text-slate-400 hover:text-white"
                >
                  ✕
                </button>
              </div>

              <div className="flex-1 overflow-auto p-8 space-y-10">
                {/* WEEKLY TOTALS CARDS */}
                <div>
                  <h3 className="text-xs font-black uppercase tracking-widest text-slate-400 mb-6">
                    WEEKLY TOTALS
                  </h3>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    <div className="bg-slate-950 rounded-3xl p-6 text-center border border-emerald-400/30">
                      <div className="text-emerald-400 text-xs font-black tracking-widest mb-2">
                        GENERIC
                      </div>
                      <div className="text-3xl font-black font-mono text-white">
                        ₱{weeklyReportData.totals.gen.toLocaleString()}
                      </div>
                    </div>
                    <div className="bg-slate-950 rounded-3xl p-6 text-center border border-purple-400/30">
                      <div className="text-purple-400 text-xs font-black tracking-widest mb-2">
                        BRANDED
                      </div>
                      <div className="text-3xl font-black font-mono text-white">
                        ₱{weeklyReportData.totals.brd.toLocaleString()}
                      </div>
                    </div>
                    <div className="bg-slate-950 rounded-3xl p-6 text-center border border-amber-400/30">
                      <div className="text-amber-400 text-xs font-black tracking-widest mb-2">
                        OTHERS
                      </div>
                      <div className="text-3xl font-black font-mono text-amber-400">
                        ₱{weeklyReportData.totals.others.toLocaleString()}
                      </div>
                    </div>
                    <div className="bg-slate-950 rounded-3xl p-6 text-center border border-orange-400/30">
                      <div className="text-orange-400 text-xs font-black tracking-widest mb-2">
                        DISCOUNT
                      </div>
                      <div className="text-3xl font-black font-mono text-orange-400">
                        ₱{weeklyReportData.totals.disc.toLocaleString()}
                      </div>
                    </div>
                    <div className="bg-emerald-500/10 border-2 border-emerald-400 rounded-3xl p-6 text-center">
                      <div className="text-emerald-400 text-xs font-black tracking-widest mb-2">
                        TOTAL SALES (NET)
                      </div>
                      <div className="text-3xl font-black font-mono text-emerald-400">
                        ₱{weeklyReportData.totals.netTotal.toLocaleString()}
                      </div>
                    </div>
                    <div className="bg-slate-950 rounded-3xl p-6 text-center border border-blue-400/30">
                      <div className="text-blue-400 text-xs font-black tracking-widest mb-2">
                        CASH COLLECTED
                      </div>
                      <div className="text-3xl font-black font-mono text-white">
                        ₱
                        {weeklyReportData.totals.cashCollected.toLocaleString()}
                      </div>
                    </div>
                    <div className="bg-slate-950 rounded-3xl p-6 text-center border border-sky-400/30">
                      <div className="text-sky-400 text-xs font-black tracking-widest mb-2">
                        CHEQUE COLLECTED
                      </div>
                      <div className="text-3xl font-black font-mono text-white">
                        ₱
                        {weeklyReportData.totals.chequeCollected.toLocaleString()}
                      </div>
                    </div>
                    <div className="bg-slate-950 rounded-3xl p-6 text-center border border-red-400/30">
                      <div className="text-red-400 text-xs font-black tracking-widest mb-2">
                        EXPENSES
                      </div>
                      <div className="text-3xl font-black font-mono text-red-400">
                        ₱{weeklyReportData.totals.expenses.toLocaleString()}
                      </div>
                    </div>
                  </div>

                  {/* ACTUAL CASH */}
                  <div className="mt-4 bg-slate-950 rounded-3xl p-6 text-center border border-emerald-500">
                    <div className="text-emerald-400 text-xs font-black uppercase tracking-widest mb-2">
                      ACTUAL CASH (COLLECTED − EXPENSES)
                    </div>
                    <div className="text-4xl font-black font-mono text-emerald-400">
                      ₱{weeklyReportData.totals.actualCash.toLocaleString()}
                    </div>
                  </div>
                </div>

                {/* DAY-BY-DAY TABLE */}
                <div>
                  <h3 className="text-xs font-black uppercase tracking-widest text-slate-400 mb-4">
                    DAY-BY-DAY BREAKDOWN
                  </h3>
                  <div className="bg-slate-950 rounded-3xl overflow-hidden">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-900 border-b border-white/10">
                        <tr>
                          <th className="text-left p-4 font-black text-slate-400">
                            DAY
                          </th>
                          <th className="text-right p-4 font-black text-emerald-400">
                            GEN
                          </th>
                          <th className="text-right p-4 font-black text-purple-400">
                            BRD
                          </th>
                          <th className="text-right p-4 font-black text-amber-400">
                            OTHERS
                          </th>
                          <th className="text-right p-4 font-black text-orange-400">
                            DISC
                          </th>
                          <th className="text-right p-4 font-black text-emerald-300">
                            NET SALES
                          </th>
                          <th className="text-right p-4 font-black text-blue-400">
                            CASH
                          </th>
                          <th className="text-right p-4 font-black text-purple-400">
                            ONLINE
                          </th>
                          <th className="text-right p-4 font-black text-sky-400">
                            CHEQUE
                          </th>
                          <th className="text-center p-4 font-black text-slate-400">
                            STATUS
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/10 text-slate-300">
                        {weeklyReportData.days.map((day) => {
                          const date = new Date(day.dateStr + 'T00:00:00');
                          const isToday =
                            day.dateStr ===
                            new Date().toISOString().split('T')[0];
                          const isFuture = date > new Date();
                          return (
                            <tr
                              key={day.dateStr}
                              className={`transition-colors ${
                                isToday
                                  ? 'bg-emerald-500/10'
                                  : 'hover:bg-slate-900/60'
                              }`}
                            >
                              <td className="p-4">
                                <div className="flex items-center gap-2">
                                  {isToday && (
                                    <span className="text-[9px] font-black px-2 py-0.5 bg-emerald-500 text-white rounded-full">
                                      TODAY
                                    </span>
                                  )}
                                  <div className="font-black text-white">
                                    {date.toLocaleDateString('en-US', {
                                      weekday: 'short',
                                      month: 'short',
                                      day: 'numeric',
                                    })}
                                  </div>
                                </div>
                              </td>
                              <td className="p-4 text-right font-mono text-emerald-300">
                                {day.report
                                  ? `₱${Number(
                                      day.report.generic_sales || 0
                                    ).toLocaleString()}`
                                  : '—'}
                              </td>
                              <td className="p-4 text-right font-mono text-purple-300">
                                {day.report
                                  ? `₱${Number(
                                      day.report.branded_sales || 0
                                    ).toLocaleString()}`
                                  : '—'}
                              </td>
                              <td className="p-4 text-right font-mono text-amber-400">
                                {day.report
                                  ? `₱${day.othersAmount.toLocaleString()}`
                                  : '—'}
                              </td>
                              <td className="p-4 text-right font-mono text-orange-400">
                                {day.report
                                  ? `₱${Number(
                                      day.report.discount_total || 0
                                    ).toLocaleString()}`
                                  : '—'}
                              </td>
                              <td className="p-4 text-right font-black font-mono text-emerald-400">
                                {day.report
                                  ? `₱${day.netTotal.toLocaleString()}`
                                  : '—'}
                              </td>
                              <td className="p-4 text-right font-mono text-blue-300">
                                {`₱${day.cashCollected.toLocaleString()}`}
                              </td>
                              <td className="p-4 text-right font-mono text-purple-300">
                                {`₱${(
                                  (day as any).onlineCollected || 0
                                ).toLocaleString()}`}
                              </td>
                              <td className="p-4 text-right font-mono text-sky-300">
                                {`₱${day.chequeCollected.toLocaleString()}`}
                              </td>
                              <td className="p-4 text-center">
                                {isFuture ? (
                                  <span className="text-[10px] font-black text-slate-500 uppercase">
                                    FUTURE
                                  </span>
                                ) : !day.report ? (
                                  <span className="text-[10px] font-black text-red-500 uppercase">
                                    MISSING
                                  </span>
                                ) : day.report.is_checked ? (
                                  <span className="text-[10px] font-black text-emerald-500 uppercase flex items-center justify-center gap-1">
                                    <CheckCircle2 size={12} /> CHECKED
                                  </span>
                                ) : (
                                  <span className="w-2 h-2 rounded-full bg-orange-500 animate-pulse inline-block" />
                                )}
                              </td>
                            </tr>
                          );
                        })}
                        {/* TOTALS ROW */}
                        <tr className="bg-slate-800 border-t-2 border-white/20">
                          <td className="p-4 font-black text-white uppercase tracking-widest">
                            WEEKLY TOTAL
                          </td>
                          <td className="p-4 text-right font-black font-mono text-emerald-300">
                            ₱{weeklyReportData.totals.gen.toLocaleString()}
                          </td>
                          <td className="p-4 text-right font-black font-mono text-purple-300">
                            ₱{weeklyReportData.totals.brd.toLocaleString()}
                          </td>
                          <td className="p-4 text-right font-black font-mono text-amber-400">
                            ₱{weeklyReportData.totals.others.toLocaleString()}
                          </td>
                          <td className="p-4 text-right font-black font-mono text-orange-400">
                            ₱{weeklyReportData.totals.disc.toLocaleString()}
                          </td>
                          <td className="p-4 text-right font-black font-mono text-emerald-400">
                            ₱{weeklyReportData.totals.netTotal.toLocaleString()}
                          </td>
                          <td className="p-4 text-right font-black font-mono text-blue-300">
                            ₱
                            {weeklyReportData.totals.cashCollected.toLocaleString()}
                          </td>
                          <td className="p-4 text-right font-black font-mono text-purple-300">
                            ₱
                            {(
                              (weeklyReportData.totals as any)
                                .onlineCollected || 0
                            ).toLocaleString()}
                          </td>
                          <td className="p-4 text-right font-black font-mono text-sky-300">
                            ₱
                            {weeklyReportData.totals.chequeCollected.toLocaleString()}
                          </td>
                          <td></td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* ── AGENT PERFORMANCE ── */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
                  {/* SALES BY AGENT */}
                  <div>
                    <h3 className="text-xs font-black uppercase tracking-widest text-emerald-400 mb-4 flex items-center gap-2">
                      📦 WEEKLY SALES BY AGENT
                    </h3>
                    <div className="bg-slate-950 rounded-3xl overflow-hidden">
                      {(weeklyReportData as any).agentSales?.length === 0 ? (
                        <div className="p-6 text-center text-slate-500 text-sm">
                          No sales this week.
                        </div>
                      ) : (
                        <table className="w-full text-sm">
                          <thead className="bg-slate-900 border-b border-white/10">
                            <tr>
                              <th className="text-left p-4 font-black text-slate-400">
                                AGENT
                              </th>
                              <th className="text-right p-4 font-black text-emerald-400">
                                SALES
                              </th>
                              <th className="text-right p-4 font-black text-slate-400">
                                QUOTA
                              </th>
                              <th className="text-left p-4 font-black text-slate-400">
                                PROGRESS
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/10">
                            {((weeklyReportData as any).agentSales || []).map(
                              (row: any, i: number) => {
                                const rawPct =
                                  row.quota > 0
                                    ? (row.total / row.quota) * 100
                                    : 0;
                                const barPct = Math.min(rawPct, 100);
                                const barColor =
                                  rawPct >= 100
                                    ? 'bg-emerald-400'
                                    : rawPct >= 75
                                    ? 'bg-amber-400'
                                    : rawPct >= 50
                                    ? 'bg-orange-400'
                                    : 'bg-red-500';
                                return (
                                  <tr
                                    key={i}
                                    className="hover:bg-slate-900/60 transition-colors"
                                  >
                                    <td className="p-4 font-bold text-white">
                                      {row.agent}
                                    </td>
                                    <td className="p-4 text-right font-black font-mono text-emerald-400">
                                      ₱
                                      {row.total.toLocaleString(undefined, {
                                        minimumFractionDigits: 2,
                                      })}
                                    </td>
                                    <td className="p-4 text-right font-mono text-slate-400 whitespace-nowrap">
                                      {row.quota > 0 ? (
                                        `₱${row.quota.toLocaleString(
                                          undefined,
                                          { minimumFractionDigits: 2 }
                                        )}`
                                      ) : (
                                        <span className="text-slate-700">
                                          —
                                        </span>
                                      )}
                                    </td>
                                    <td className="p-4 min-w-[120px]">
                                      {row.quota > 0 ? (
                                        <div className="space-y-1">
                                          <div className="flex items-center justify-between">
                                            <span
                                              className={`text-[10px] font-black ${
                                                rawPct >= 100
                                                  ? 'text-emerald-400'
                                                  : rawPct >= 75
                                                  ? 'text-amber-400'
                                                  : 'text-red-400'
                                              }`}
                                            >
                                              {rawPct.toFixed(1)}%
                                            </span>
                                            {rawPct >= 100 && (
                                              <span className="text-[9px] font-black text-emerald-300">
                                                ✓ MET
                                              </span>
                                            )}
                                          </div>
                                          <div className="w-full bg-slate-800 rounded-full h-2 overflow-hidden">
                                            <div
                                              className={`h-2 rounded-full ${barColor}`}
                                              style={{ width: `${barPct}%` }}
                                            />
                                          </div>
                                        </div>
                                      ) : (
                                        <span className="text-slate-700 text-xs">
                                          —
                                        </span>
                                      )}
                                    </td>
                                  </tr>
                                );
                              }
                            )}
                            <tr className="bg-slate-800 border-t-2 border-emerald-500/30">
                              <td className="p-4 font-black text-emerald-300 uppercase tracking-widest text-xs">
                                TOTAL
                              </td>
                              <td className="p-4 text-right font-black font-mono text-emerald-300">
                                ₱
                                {((weeklyReportData as any).agentSales || [])
                                  .reduce((s: number, r: any) => s + r.total, 0)
                                  .toLocaleString(undefined, {
                                    minimumFractionDigits: 2,
                                  })}
                              </td>
                              <td className="p-4 text-right font-black font-mono text-slate-400">
                                ₱
                                {((weeklyReportData as any).agentSales || [])
                                  .reduce((s: number, r: any) => s + r.quota, 0)
                                  .toLocaleString(undefined, {
                                    minimumFractionDigits: 2,
                                  })}
                              </td>
                              <td></td>
                            </tr>
                          </tbody>
                        </table>
                      )}
                    </div>
                  </div>

                  {/* COLLECTIONS BY AGENT */}
                  <div>
                    <h3 className="text-xs font-black uppercase tracking-widest text-purple-400 mb-4 flex items-center gap-2">
                      💰 WEEKLY COLLECTIONS BY AGENT
                    </h3>
                    <div className="bg-slate-950 rounded-3xl overflow-hidden">
                      {(weeklyReportData as any).agentCollections?.length ===
                      0 ? (
                        <div className="p-6 text-center text-slate-500 text-sm">
                          No collections this week.
                        </div>
                      ) : (
                        <table className="w-full text-sm">
                          <thead className="bg-slate-900 border-b border-white/10">
                            <tr>
                              <th className="text-left p-4 font-black text-slate-400">
                                AGENT
                              </th>
                              <th className="text-right p-4 font-black text-emerald-400">
                                CASH
                              </th>
                              <th className="text-right p-4 font-black text-amber-400">
                                CHEQUE
                              </th>
                              <th className="text-right p-4 font-black text-sky-400">
                                ONLINE
                              </th>
                              <th className="text-right p-4 font-black text-purple-300">
                                TOTAL
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/10">
                            {(
                              (weeklyReportData as any).agentCollections || []
                            ).map((row: any, i: number) => (
                              <tr
                                key={i}
                                className="hover:bg-slate-900/60 transition-colors"
                              >
                                <td className="p-4 font-bold text-white">
                                  {row.agent}
                                </td>
                                <td className="p-4 text-right font-mono text-emerald-300">
                                  {row.cash > 0 ? (
                                    `₱${row.cash.toLocaleString(undefined, {
                                      minimumFractionDigits: 2,
                                    })}`
                                  ) : (
                                    <span className="text-slate-700">—</span>
                                  )}
                                </td>
                                <td className="p-4 text-right font-mono text-amber-300">
                                  {row.cheque > 0 ? (
                                    `₱${row.cheque.toLocaleString(undefined, {
                                      minimumFractionDigits: 2,
                                    })}`
                                  ) : (
                                    <span className="text-slate-700">—</span>
                                  )}
                                </td>
                                <td className="p-4 text-right font-mono text-sky-300">
                                  {row.online > 0 ? (
                                    `₱${row.online.toLocaleString(undefined, {
                                      minimumFractionDigits: 2,
                                    })}`
                                  ) : (
                                    <span className="text-slate-700">—</span>
                                  )}
                                </td>
                                <td className="p-4 text-right font-black font-mono text-purple-400">
                                  ₱
                                  {row.total.toLocaleString(undefined, {
                                    minimumFractionDigits: 2,
                                  })}
                                </td>
                              </tr>
                            ))}
                            {(() => {
                              const colls =
                                (weeklyReportData as any).agentCollections ||
                                [];
                              const tc = colls.reduce(
                                (s: number, r: any) => s + r.cash,
                                0
                              );
                              const tch = colls.reduce(
                                (s: number, r: any) => s + r.cheque,
                                0
                              );
                              const to = colls.reduce(
                                (s: number, r: any) => s + r.online,
                                0
                              );
                              const tt = tc + tch + to;
                              return (
                                <tr className="bg-slate-800 border-t-2 border-purple-500/30">
                                  <td className="p-4 font-black text-purple-300 uppercase tracking-widest text-xs">
                                    TOTAL
                                  </td>
                                  <td className="p-4 text-right font-black font-mono text-emerald-300">
                                    ₱
                                    {tc.toLocaleString(undefined, {
                                      minimumFractionDigits: 2,
                                    })}
                                  </td>
                                  <td className="p-4 text-right font-black font-mono text-amber-300">
                                    ₱
                                    {tch.toLocaleString(undefined, {
                                      minimumFractionDigits: 2,
                                    })}
                                  </td>
                                  <td className="p-4 text-right font-black font-mono text-sky-300">
                                    ₱
                                    {to.toLocaleString(undefined, {
                                      minimumFractionDigits: 2,
                                    })}
                                  </td>
                                  <td className="p-4 text-right font-black font-mono text-purple-300">
                                    ₱
                                    {tt.toLocaleString(undefined, {
                                      minimumFractionDigits: 2,
                                    })}
                                  </td>
                                </tr>
                              );
                            })()}
                          </tbody>
                        </table>
                      )}
                    </div>
                  </div>
                </div>

                {/* ── ONLINE PAYMENTS TABLE ── */}
                {(weeklyReportData as any).onlinePayments?.length > 0 && (
                  <div>
                    <h3 className="text-xs font-black uppercase tracking-widest text-sky-400 mb-4 flex items-center gap-2">
                      🌐 ONLINE PAYMENTS THIS WEEK
                    </h3>
                    <div className="bg-slate-950 rounded-3xl overflow-hidden">
                      <table className="w-full text-sm">
                        <thead className="bg-slate-900 border-b border-white/10">
                          <tr>
                            <th className="text-left p-4 font-black text-slate-400">
                              DATE
                            </th>
                            <th className="text-left p-4 font-black text-slate-400">
                              CLIENT
                            </th>
                            <th className="text-center p-4 font-black text-slate-400">
                              SO#
                            </th>
                            <th className="text-center p-4 font-black text-slate-400">
                              DR#
                            </th>
                            <th className="text-center p-4 font-black text-slate-400">
                              PR#
                            </th>
                            <th className="text-right p-4 font-black text-sky-400">
                              AMOUNT
                            </th>
                            <th className="text-left p-4 font-black text-slate-400">
                              REFERENCE / NOTES
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/10">
                          {((weeklyReportData as any).onlinePayments || []).map(
                            (p: any, i: number) => {
                              const order = p.orders || {};
                              return (
                                <tr
                                  key={p.id || i}
                                  className="hover:bg-slate-900/60 transition-colors"
                                >
                                  <td className="p-4 font-mono text-slate-400 text-xs">
                                    {p.report_date}
                                  </td>
                                  <td className="p-4 font-bold text-white">
                                    {p.customer_name ||
                                      order.client_name ||
                                      '—'}
                                  </td>
                                  <td className="p-4 text-center font-mono text-slate-300">
                                    {order.order_number || '—'}
                                  </td>
                                  <td className="p-4 text-center font-mono text-slate-300">
                                    {order.dr_number || '—'}
                                  </td>
                                  <td className="p-4 text-center font-mono text-amber-300">
                                    {p.pr_number || order.pr_number || '—'}
                                  </td>
                                  <td className="p-4 text-right font-black font-mono text-sky-400">
                                    ₱
                                    {Number(p.amount || 0).toLocaleString(
                                      undefined,
                                      { minimumFractionDigits: 2 }
                                    )}
                                  </td>
                                  <td className="p-4 text-sky-300 text-sm">
                                    {p.notes?.trim() || '—'}
                                  </td>
                                </tr>
                              );
                            }
                          )}
                          <tr className="bg-slate-800 border-t-2 border-sky-500/30">
                            <td
                              colSpan={5}
                              className="p-4 font-black text-sky-300 uppercase tracking-widest text-xs"
                            >
                              TOTAL ONLINE
                            </td>
                            <td className="p-4 text-right font-black font-mono text-sky-300">
                              ₱
                              {((weeklyReportData as any).onlinePayments || [])
                                .reduce(
                                  (s: number, p: any) =>
                                    s + Number(p.amount || 0),
                                  0
                                )
                                .toLocaleString(undefined, {
                                  minimumFractionDigits: 2,
                                })}
                            </td>
                            <td></td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* ── CLIENT TOTALS TABLE ── */}
                <div>
                  <h3 className="text-xs font-black uppercase tracking-widest text-amber-400 mb-4 flex items-center gap-2">
                    👤 SALES & PAYMENTS BY CLIENT
                  </h3>
                  <div className="bg-slate-950 rounded-3xl overflow-hidden">
                    {(weeklyReportData as any).clientRows?.length === 0 ? (
                      <div className="p-6 text-center text-slate-500 text-sm">
                        No client activity this week.
                      </div>
                    ) : (
                      <table className="w-full text-sm">
                        <thead className="bg-slate-900 border-b border-white/10">
                          <tr>
                            <th className="text-left p-4 font-black text-slate-400">
                              CLIENT
                            </th>
                            <th className="text-left p-4 font-black text-slate-400">
                              AGENT
                            </th>
                            <th className="text-right p-4 font-black text-emerald-400">
                              TOTAL SALES
                            </th>
                            <th className="text-right p-4 font-black text-blue-400">
                              CASH PAID
                            </th>
                            <th className="text-right p-4 font-black text-amber-400">
                              CHEQUE PAID
                            </th>
                            <th className="text-right p-4 font-black text-sky-400">
                              ONLINE PAID
                            </th>
                            <th className="text-right p-4 font-black text-purple-300">
                              TOTAL PAID
                            </th>
                            <th className="text-right p-4 font-black text-red-400">
                              BALANCE
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/10">
                          {((weeklyReportData as any).clientRows || []).map(
                            (row: any, i: number) => {
                              const balance = row.sales - row.totalPaid;
                              return (
                                <tr
                                  key={i}
                                  className="hover:bg-slate-900/60 transition-colors"
                                >
                                  <td className="p-4 font-bold text-white">
                                    {row.client}
                                  </td>
                                  <td className="p-4 text-slate-400 text-xs font-medium">
                                    {row.agent}
                                  </td>
                                  <td className="p-4 text-right font-mono text-emerald-300">
                                    {row.sales > 0 ? (
                                      `₱${row.sales.toLocaleString(undefined, {
                                        minimumFractionDigits: 2,
                                      })}`
                                    ) : (
                                      <span className="text-slate-700">—</span>
                                    )}
                                  </td>
                                  <td className="p-4 text-right font-mono text-blue-300">
                                    {row.cash > 0 ? (
                                      `₱${row.cash.toLocaleString(undefined, {
                                        minimumFractionDigits: 2,
                                      })}`
                                    ) : (
                                      <span className="text-slate-700">—</span>
                                    )}
                                  </td>
                                  <td className="p-4 text-right font-mono text-amber-300">
                                    {row.cheque > 0 ? (
                                      `₱${row.cheque.toLocaleString(undefined, {
                                        minimumFractionDigits: 2,
                                      })}`
                                    ) : (
                                      <span className="text-slate-700">—</span>
                                    )}
                                  </td>
                                  <td className="p-4 text-right font-mono text-sky-300">
                                    {row.online > 0 ? (
                                      `₱${row.online.toLocaleString(undefined, {
                                        minimumFractionDigits: 2,
                                      })}`
                                    ) : (
                                      <span className="text-slate-700">—</span>
                                    )}
                                  </td>
                                  <td className="p-4 text-right font-black font-mono text-purple-400">
                                    {row.totalPaid > 0 ? (
                                      `₱${row.totalPaid.toLocaleString(
                                        undefined,
                                        { minimumFractionDigits: 2 }
                                      )}`
                                    ) : (
                                      <span className="text-slate-700">—</span>
                                    )}
                                  </td>
                                  <td className="p-4 text-right font-black font-mono">
                                    <span
                                      className={
                                        balance > 0
                                          ? 'text-red-400'
                                          : balance < 0
                                          ? 'text-sky-300'
                                          : 'text-slate-600'
                                      }
                                    >
                                      {balance !== 0
                                        ? `₱${Math.abs(balance).toLocaleString(
                                            undefined,
                                            { minimumFractionDigits: 2 }
                                          )}`
                                        : '—'}
                                      {balance < 0 ? ' (over)' : ''}
                                    </span>
                                  </td>
                                </tr>
                              );
                            }
                          )}
                          {(() => {
                            const rows =
                              (weeklyReportData as any).clientRows || [];
                            const ts = rows.reduce(
                              (s: number, r: any) => s + r.sales,
                              0
                            );
                            const tc = rows.reduce(
                              (s: number, r: any) => s + r.cash,
                              0
                            );
                            const tch = rows.reduce(
                              (s: number, r: any) => s + r.cheque,
                              0
                            );
                            const to = rows.reduce(
                              (s: number, r: any) => s + r.online,
                              0
                            );
                            const tp = tc + tch + to;
                            return (
                              <tr className="bg-slate-800 border-t-2 border-amber-500/30">
                                <td
                                  colSpan={2}
                                  className="p-4 font-black text-amber-300 uppercase tracking-widest text-xs"
                                >
                                  TOTAL
                                </td>
                                <td className="p-4 text-right font-black font-mono text-emerald-300">
                                  ₱
                                  {ts.toLocaleString(undefined, {
                                    minimumFractionDigits: 2,
                                  })}
                                </td>
                                <td className="p-4 text-right font-black font-mono text-blue-300">
                                  ₱
                                  {tc.toLocaleString(undefined, {
                                    minimumFractionDigits: 2,
                                  })}
                                </td>
                                <td className="p-4 text-right font-black font-mono text-amber-300">
                                  ₱
                                  {tch.toLocaleString(undefined, {
                                    minimumFractionDigits: 2,
                                  })}
                                </td>
                                <td className="p-4 text-right font-black font-mono text-sky-300">
                                  ₱
                                  {to.toLocaleString(undefined, {
                                    minimumFractionDigits: 2,
                                  })}
                                </td>
                                <td className="p-4 text-right font-black font-mono text-purple-300">
                                  ₱
                                  {tp.toLocaleString(undefined, {
                                    minimumFractionDigits: 2,
                                  })}
                                </td>
                                <td></td>
                              </tr>
                            );
                          })()}
                        </tbody>
                      </table>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ==================== PRINT OPTIONS MODAL ==================== */}
        {showPrintOptionsModal && pendingPrintOrder && (
          <div className="fixed inset-0 z-[3000] flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
            <div className="bg-slate-900 border border-white/10 rounded-3xl w-full max-w-md p-6">
              <h2 className="text-lg font-black text-amber-400 uppercase mb-1">
                DELIVERY RECEIPT
              </h2>
              <p className="text-slate-400 mb-6">
                Order{' '}
                <span className="font-bold text-white">
                  {pendingPrintOrder.order_number}
                </span>
              </p>

              <div className="grid grid-cols-1 gap-3">
                <button
                  onClick={async () => {
                    setShowPrintOptionsModal(false);
                    await handlePrintOrder(
                      pendingPrintOrder.id,
                      pendingPrintOrder.order_number,
                      true
                    );
                    setPendingPrintOrder(null);
                  }}
                  className="py-4 bg-white text-slate-900 font-black uppercase rounded-2xl hover:bg-emerald-500 hover:text-white transition-all"
                >
                  WITH HEADERS
                </button>

                <button
                  onClick={async () => {
                    setShowPrintOptionsModal(false);
                    await handlePrintOrder(
                      pendingPrintOrder.id,
                      pendingPrintOrder.order_number,
                      false
                    );
                    setPendingPrintOrder(null);
                  }}
                  className="py-4 bg-slate-800 text-white font-black uppercase rounded-2xl hover:bg-slate-700 transition-all"
                >
                  WITHOUT HEADERS (for pre-printed DR)
                </button>
              </div>

              <button
                onClick={() => {
                  setShowPrintOptionsModal(false);
                  setPendingPrintOrder(null);
                }}
                className="mt-4 w-full py-3 text-slate-400 hover:text-white text-sm font-medium"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
        {/* DR# INPUT MODAL when clicking DELIVERED */}
        {showDRModal && pendingDROrder && (
          <div className="fixed inset-0 z-[3000] flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
            <div className="bg-slate-900 border border-white/10 rounded-3xl w-full max-w-md p-6">
              <h2 className="text-lg font-black text-blue-400 uppercase mb-1">
                DELIVERED
              </h2>
              <p className="text-slate-400 mb-6">
                Order{' '}
                <span className="font-bold text-white">
                  {pendingDROrder.order_number}
                </span>
              </p>

              <div className="mb-6">
                <label className="block text-xs font-black text-slate-400 mb-2">
                  DR# (Delivery Receipt Number)
                </label>
                <input
                  type="text"
                  value={drNumberInput}
                  onChange={(e) => setDrNumberInput(e.target.value)}
                  className="w-full bg-slate-950 border border-white/10 rounded-2xl px-5 py-4 text-xl font-mono outline-none focus:border-blue-400"
                  placeholder="Enter DR#"
                  autoFocus
                />
              </div>

              <div className="flex gap-3">
                <button
                  onClick={() => {
                    setShowDRModal(false);
                    setPendingDROrder(null);
                  }}
                  className="flex-1 py-4 bg-slate-800 hover:bg-slate-700 text-white font-bold rounded-2xl"
                >
                  CANCEL
                </button>
                <button
                  onClick={handleConfirmDR}
                  className="flex-1 py-4 bg-blue-600 hover:bg-blue-500 text-white font-bold rounded-2xl"
                >
                  SAVE DR# &amp; MARK DELIVERED
                </button>
              </div>
            </div>
          </div>
        )}
        {/* OFFICE DAY DETAIL MODAL - FULL LAYOUT WITH TABS + PIE CHARTS */}
        {selectedDay && (
          <div className="fixed inset-0 z-[3000] flex items-center justify-center bg-slate-950/90 backdrop-blur-sm p-4">
            <div className="bg-slate-900 border border-white/10 rounded-3xl w-full max-w-6xl max-h-[94vh] overflow-hidden flex flex-col">
              {/* HEADER */}
              <div className="px-8 py-6 border-b border-white/10 flex items-center justify-between bg-slate-950">
                <h2 className="text-3xl font-black text-amber-400">
                  {new Date(selectedDay.dateStr).toLocaleDateString('en-US', {
                    weekday: 'long',
                    month: 'long',
                    day: 'numeric',
                    year: 'numeric',
                  })}
                </h2>

                <div className="flex items-center gap-3">
                  <button
                    onClick={handleDownloadDayPDF}
                    className="flex items-center gap-2 px-6 py-3 bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-black uppercase rounded-2xl transition-all shadow-lg"
                  >
                    <FileDown size={18} />
                    Download PDF
                  </button>

                  <button
                    onClick={() => {
                      setSelectedDay(null);
                      setCalendarNotes('');
                    }}
                    className="text-4xl leading-none text-slate-400 hover:text-white"
                  >
                    ✕
                  </button>
                </div>
              </div>

              {/* ==================== TABS ==================== */}
              <div className="px-8 pt-6 border-b border-white/10 bg-slate-950">
                <div className="flex gap-2 border-b border-white/10">
                  <button
                    onClick={() => setDayTab('overview')}
                    className={`px-8 py-3 font-black uppercase tracking-widest text-sm transition-all rounded-t-2xl ${
                      dayTab === 'overview'
                        ? 'bg-emerald-500 text-white shadow-inner'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    OVERVIEW
                  </button>
                  <button
                    onClick={() => setDayTab('sales-collection')}
                    className={`px-8 py-3 font-black uppercase tracking-widest text-sm transition-all rounded-t-2xl ${
                      dayTab === 'sales-collection'
                        ? 'bg-emerald-500 text-white shadow-inner'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    SALES / COLLECTION
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-auto p-8 space-y-10">
                {/* ==================== OVERVIEW TAB ==================== */}
                {dayTab === 'overview' && (
                  <>
                    {/* 1. LARGE DAILY SALES CARDS */}
                    <div>
                      <h3 className="text-xs font-black uppercase tracking-widest text-slate-400 mb-6">
                        DAILY SALES (totals exclude office accounts. It can be
                        seen under OTHERS)
                      </h3>
                      <div className="grid grid-cols-2 md:grid-cols-5 gap-6">
                        {/* GENERIC */}
                        <div className="bg-slate-950 rounded-3xl p-8 text-center border border-emerald-400/30">
                          <div className="text-emerald-400 text-sm font-black tracking-widest">
                            GENERIC
                          </div>
                          <div className="text-4xl md:text-[2.25rem] font-black font-mono tracking-tighter leading-none text-white mt-4">
                            ₱
                            {Number(
                              selectedDay.report?.generic_sales || 0
                            ).toLocaleString()}
                          </div>
                        </div>

                        {/* BRANDED */}
                        <div className="bg-slate-950 rounded-3xl p-8 text-center border border-purple-400/30">
                          <div className="text-purple-400 text-sm font-black tracking-widest">
                            BRANDED
                          </div>
                          <div className="text-4xl md:text-[2.25rem] font-black font-mono tracking-tighter leading-none text-white mt-4">
                            ₱
                            {Number(
                              selectedDay.report?.branded_sales || 0
                            ).toLocaleString()}
                          </div>
                        </div>

                        {/* OTHERS */}
                        <div className="bg-slate-950 rounded-3xl p-8 text-center border border-amber-400/30">
                          <div className="text-amber-400 text-sm font-black tracking-widest">
                            OTHERS
                          </div>
                          <div className="text-4xl md:text-[2.25rem] font-black font-mono tracking-tighter leading-none text-amber-400 mt-4">
                            ₱
                            {dayOrders
                              .filter(
                                (o: any) =>
                                  o.clients?.is_office_account === true
                              )
                              .reduce(
                                (sum, o) => sum + Number(o.total_amount || 0),
                                0
                              )
                              .toLocaleString()}
                          </div>
                        </div>

                        {/* DISCOUNT */}
                        <div className="bg-slate-950 rounded-3xl p-8 text-center border border-orange-400/30">
                          <div className="text-orange-400 text-sm font-black tracking-widest">
                            DISCOUNT
                          </div>
                          <div className="text-4xl md:text-[2.25rem] font-black font-mono tracking-tighter leading-none text-orange-400 mt-4">
                            ₱
                            {Number(
                              selectedDay.report?.discount_total || 0
                            ).toLocaleString()}
                          </div>
                        </div>

                        {/* TOTAL SALES (NET) */}
                        <div className="bg-emerald-500/10 border-2 border-emerald-400 rounded-3xl p-8 text-center">
                          <div className="text-emerald-400 text-sm font-black tracking-widest">
                            TOTAL SALES (NET)
                          </div>
                          <div className="text-4xl md:text-[2.25rem] font-black font-mono tracking-tighter leading-none text-emerald-400 mt-4">
                            ₱
                            {(
                              Number(selectedDay.report?.generic_sales || 0) +
                              Number(selectedDay.report?.branded_sales || 0) -
                              Number(selectedDay.report?.discount_total || 0) -
                              dayOrders
                                .filter(
                                  (o: any) =>
                                    o.clients?.is_office_account === true
                                )
                                .reduce(
                                  (sum, o) => sum + Number(o.total_amount || 0),
                                  0
                                )
                            ).toLocaleString()}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* 2. SUMMARY ROW - Cash and Online SEPARATED */}
                    {/* Legacy payments now added to REMITTANCES (as requested) */}
                    {(() => {
                      const allDailyPayments = [...(sameDayPayments || [])]; // only linked today's orders
                      const allRemittances = [
                        ...(dayPayments || []),
                        ...(legacyPayments || []),
                      ]; // legacy + previous payments

                      const dailyCash = allDailyPayments
                        .filter((p: any) => p.payment_method === 'CASH')
                        .reduce((sum, p) => sum + Number(p.amount || 0), 0);

                      const dailyOnline = allDailyPayments
                        .filter((p: any) => p.payment_method === 'ONLINE')
                        .reduce((sum, p) => sum + Number(p.amount || 0), 0);

                      const dailyCheque = allDailyPayments
                        .filter((p: any) => p.payment_method === 'CHEQUE')
                        .reduce((sum, p) => sum + Number(p.amount || 0), 0);

                      const remCash = allRemittances
                        .filter((p: any) => p.payment_method === 'CASH')
                        .reduce((sum, p) => sum + Number(p.amount || 0), 0);

                      const remOnline = allRemittances
                        .filter((p: any) => p.payment_method === 'ONLINE')
                        .reduce((sum, p) => sum + Number(p.amount || 0), 0);

                      const remCheque = allRemittances
                        .filter((p: any) => p.payment_method === 'CHEQUE')
                        .reduce((sum, p) => sum + Number(p.amount || 0), 0);

                      return (
                        <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
                          {/* DAILY SALES - does NOT include legacy */}
                          <div className="bg-slate-950 rounded-3xl p-6 text-center border border-emerald-500/30">
                            <div className="text-emerald-400 text-xs font-black uppercase tracking-widest mb-2">
                              DAILY SALES
                            </div>
                            <div className="text-3xl md:text-4xl font-black font-mono tracking-tighter leading-none text-white mb-4">
                              ₱
                              {(dayOrders || [])
                                .filter(
                                  (o: any) => !o.clients?.is_office_account
                                )
                                .reduce(
                                  (sum, o) => sum + Number(o.total_amount || 0),
                                  0
                                )
                                .toLocaleString()}
                            </div>
                            <div className="text-xs space-y-1">
                              <div className="flex justify-between">
                                <span className="text-emerald-400">Cash</span>
                                <span>₱{dailyCash.toLocaleString()}</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-sky-400">Online</span>
                                <span>₱{dailyOnline.toLocaleString()}</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-purple-400">Cheque</span>
                                <span>₱{dailyCheque.toLocaleString()}</span>
                              </div>
                            </div>
                          </div>

                          {/* REMITTANCES - NOW INCLUDES LEGACY PAYMENTS */}
                          <div className="bg-slate-950 rounded-3xl p-6 text-center border border-cyan-500/30">
                            <div className="text-cyan-400 text-xs font-black uppercase tracking-widest mb-2">
                              REMITTANCES
                            </div>
                            <div className="text-3xl md:text-4xl font-black font-mono tracking-tighter leading-none text-white mb-4">
                              ₱
                              {allRemittances
                                .filter(
                                  (p: any) =>
                                    !p.orders?.clients?.is_office_account
                                )
                                .reduce(
                                  (sum, p) => sum + Number(p.amount || 0),
                                  0
                                )
                                .toLocaleString()}
                            </div>
                            <div className="text-xs space-y-1">
                              <div className="flex justify-between">
                                <span className="text-emerald-400">Cash</span>
                                <span>₱{remCash.toLocaleString()}</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-sky-400">Online</span>
                                <span>₱{remOnline.toLocaleString()}</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-purple-400">Cheque</span>
                                <span>₱{remCheque.toLocaleString()}</span>
                              </div>
                            </div>
                          </div>

                          {/* TOTAL PAYMENTS */}
                          <div className="bg-slate-950 rounded-3xl p-6 text-center border border-amber-500/50">
                            <div className="text-amber-400 text-xs font-black uppercase tracking-widest mb-2">
                              TOTAL PAYMENTS
                            </div>
                            <div className="text-3xl md:text-4xl font-black font-mono tracking-tighter leading-none text-white mb-4">
                              ₱
                              {[...allDailyPayments, ...allRemittances]
                                .filter(
                                  (p: any) =>
                                    !p.orders?.clients?.is_office_account
                                )
                                .reduce(
                                  (sum, p) => sum + Number(p.amount || 0),
                                  0
                                )
                                .toLocaleString()}
                            </div>
                            <div className="text-xs space-y-1">
                              <div className="flex justify-between">
                                <span className="text-emerald-400">Cash</span>
                                <span>
                                  ₱
                                  {[...allDailyPayments, ...allRemittances]
                                    .filter(
                                      (p: any) =>
                                        !p.orders?.clients?.is_office_account &&
                                        p.payment_method === 'CASH'
                                    )
                                    .reduce(
                                      (sum, p) => sum + Number(p.amount || 0),
                                      0
                                    )
                                    .toLocaleString()}
                                </span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-sky-400">Online</span>
                                <span>
                                  ₱
                                  {[...allDailyPayments, ...allRemittances]
                                    .filter(
                                      (p: any) =>
                                        !p.orders?.clients?.is_office_account &&
                                        p.payment_method === 'ONLINE'
                                    )
                                    .reduce(
                                      (sum, p) => sum + Number(p.amount || 0),
                                      0
                                    )
                                    .toLocaleString()}
                                </span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-purple-400">Cheque</span>
                                <span>
                                  ₱
                                  {[...allDailyPayments, ...allRemittances]
                                    .filter(
                                      (p: any) =>
                                        !p.orders?.clients?.is_office_account &&
                                        p.payment_method === 'CHEQUE'
                                    )
                                    .reduce(
                                      (sum, p) => sum + Number(p.amount || 0),
                                      0
                                    )
                                    .toLocaleString()}
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* EXPENSES */}
                          <div className="bg-slate-950 rounded-3xl p-6 text-center border border-red-500/30">
                            <div className="text-red-400 text-xs font-black uppercase tracking-widest mb-2">
                              EXPENSES
                            </div>
                            <div className="text-3xl md:text-4xl font-black font-mono tracking-tighter leading-none text-red-400">
                              ₱
                              {(dayExpenses || [])
                                .reduce(
                                  (sum, exp) => sum + Number(exp.amount || 0),
                                  0
                                )
                                .toLocaleString()}
                            </div>
                          </div>

                          {/* ACTUAL CASH */}
                          <div className="bg-slate-950 rounded-3xl p-6 text-center border border-emerald-500">
                            <div className="text-emerald-400 text-xs font-black uppercase tracking-widest mb-2">
                              ACTUAL CASH
                            </div>
                            <div className="text-3xl md:text-4xl font-black font-mono tracking-tighter leading-none text-emerald-400">
                              ₱
                              {(
                                [...allDailyPayments, ...allRemittances]
                                  .filter(
                                    (p: any) =>
                                      !p.orders?.clients?.is_office_account &&
                                      p.payment_method === 'CASH'
                                  )
                                  .reduce(
                                    (sum, p) => sum + Number(p.amount || 0),
                                    0
                                  ) -
                                (dayExpenses || []).reduce(
                                  (sum, exp) => sum + Number(exp.amount || 0),
                                  0
                                )
                              ).toLocaleString()}
                            </div>
                          </div>
                        </div>
                      );
                    })()}

                    {/* 3. DAILY SALES TABLE */}
                    <div>
                      <h3 className="text-xs font-black uppercase tracking-widest text-slate-400 mb-4">
                        DAILY SALES TABLE
                      </h3>
                      <div className="bg-slate-950 rounded-3xl overflow-hidden">
                        <table className="w-full text-sm">
                          <thead className="bg-slate-900 border-b border-white/10">
                            <tr>
                              <th className="text-left p-4 font-black text-slate-400">
                                CLIENT NAME
                              </th>
                              <th className="text-center p-4 font-black text-slate-400">
                                SO#
                              </th>
                              <th className="text-center p-4 font-black text-slate-400">
                                DR#
                              </th>
                              <th className="text-center p-4 font-black text-slate-400">
                                PR#
                              </th>
                              <th className="text-right p-4 font-black text-slate-400">
                                CASH / ONLINE
                              </th>
                              <th className="text-right p-4 font-black text-slate-400">
                                CHECK
                              </th>
                              <th className="text-center p-4 font-black text-slate-400">
                                CHECK DATE
                              </th>
                              <th className="text-center p-4 font-black text-slate-400">
                                DELIVERY DATE
                              </th>
                              <th className="text-right p-4 font-black text-slate-400">
                                OTHERS
                              </th>
                              <th className="text-right p-4 font-black text-slate-400">
                                TOTAL
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/10 text-slate-300">
                            {dayOrders.length > 0 ? (
                              (() => {
                                const clientMap: any = {};
                                for (const order of dayOrders) {
                                  const key = order.client_name || 'WALK-IN';
                                  if (!clientMap[key]) {
                                    clientMap[key] = {
                                      client_name: key,
                                      orders: [],
                                      isOfficeAccount:
                                        order.clients?.is_office_account ===
                                        true,
                                    };
                                  }
                                  clientMap[key].orders.push(order);
                                }
                                return Object.values(clientMap)
                                  .sort((a: any, b: any) =>
                                    a.client_name.localeCompare(b.client_name)
                                  )
                                  .map((group: any) => {
                                    const allPaymentsForGroup =
                                      group.orders.flatMap((o: any) =>
                                        sameDayPayments.filter(
                                          (p: any) => p.order_id === o.id
                                        )
                                      );
                                    const cashAmount = allPaymentsForGroup
                                      .filter(
                                        (p: any) => p.payment_method === 'CASH'
                                      )
                                      .reduce(
                                        (sum: number, p: any) =>
                                          sum + Number(p.amount || 0),
                                        0
                                      );
                                    const chequeAmount = allPaymentsForGroup
                                      .filter(
                                        (p: any) =>
                                          p.payment_method === 'CHEQUE'
                                      )
                                      .reduce(
                                        (sum: number, p: any) =>
                                          sum + Number(p.amount || 0),
                                        0
                                      );
                                    const soNumbers =
                                      [
                                        ...new Set(
                                          group.orders
                                            .map((o: any) => o.order_number)
                                            .filter(Boolean)
                                        ),
                                      ].join(', ') || '—';
                                    const drNumbers =
                                      [
                                        ...new Set(
                                          group.orders
                                            .map((o: any) => o.dr_number)
                                            .filter(Boolean)
                                        ),
                                      ].join(', ') || '—';
                                    const prNumbers =
                                      [
                                        ...new Set([
                                          ...allPaymentsForGroup
                                            .map((p: any) =>
                                              p.pr_number?.trim()
                                            )
                                            .filter(Boolean),
                                          ...group.orders
                                            .map((o: any) =>
                                              o.pr_number?.trim()
                                            )
                                            .filter(Boolean),
                                        ]),
                                      ].join(', ') || '—';
                                    const chequeDates =
                                      [
                                        ...new Set(
                                          allPaymentsForGroup
                                            .filter(
                                              (p: any) =>
                                                p.payment_method === 'CHEQUE' &&
                                                p.cheque_date
                                            )
                                            .map((p: any) => p.cheque_date)
                                        ),
                                      ].join(', ') || '—';
                                    const deliveryDates =
                                      [
                                        ...new Set(
                                          group.orders
                                            .map((o: any) => o.delivery_date)
                                            .filter(Boolean)
                                        ),
                                      ].join(', ') || '—';
                                    const orderTotal = group.orders.reduce(
                                      (sum: number, o: any) =>
                                        sum + Number(o.total_amount || 0),
                                      0
                                    );
                                    const isOfficeAccount =
                                      group.isOfficeAccount;
                                    return (
                                      <tr key={group.client_name}>
                                        <td className="p-4">
                                          {group.client_name}
                                        </td>
                                        <td className="p-4 text-center font-mono">
                                          {soNumbers}
                                        </td>
                                        <td className="p-4 text-center">
                                          {drNumbers}
                                        </td>
                                        <td className="p-4 text-center font-mono text-amber-300">
                                          {prNumbers}
                                        </td>
                                        <td className="p-4 text-right">
                                          ₱{cashAmount.toLocaleString()}
                                        </td>
                                        <td className="p-4 text-right">
                                          ₱{chequeAmount.toLocaleString()}
                                        </td>
                                        <td className="p-4 text-center font-mono text-purple-300">
                                          {chequeDates}
                                        </td>
                                        <td className="p-4 text-center">
                                          {deliveryDates}
                                        </td>
                                        <td className="p-4 text-right font-medium text-amber-400">
                                          ₱
                                          {isOfficeAccount
                                            ? orderTotal.toLocaleString()
                                            : '0'}
                                        </td>
                                        <td className="p-4 text-right font-bold">
                                          ₱
                                          {isOfficeAccount
                                            ? '0'
                                            : orderTotal.toLocaleString()}
                                        </td>
                                      </tr>
                                    );
                                  });
                              })()
                            ) : (
                              <tr className="text-slate-400">
                                <td className="p-4" colSpan={10}>
                                  No orders recorded for this day yet
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    {/* 4. REMITTANCES / PAYMENTS TABLE - FIXED: Now shows standalone payments */}
                    <div>
                      <h3 className="text-xs font-black uppercase tracking-widest text-slate-400 mb-4">
                        REMITTANCES / PAYMENTS
                      </h3>
                      <div className="bg-slate-950 rounded-3xl overflow-hidden">
                        <table className="w-full text-sm">
                          <thead className="bg-slate-900 border-b border-white/10">
                            <tr>
                              <th className="text-left p-4 font-black text-slate-400">
                                CLIENT NAME
                              </th>
                              <th className="text-center p-4 font-black text-slate-400">
                                SO#
                              </th>
                              <th className="text-center p-4 font-black text-slate-400">
                                DR#
                              </th>
                              <th className="text-center p-4 font-black text-slate-400">
                                PR#
                              </th>
                              <th className="text-right p-4 font-black text-slate-400">
                                CASH / ONLINE
                              </th>
                              <th className="text-right p-4 font-black text-slate-400">
                                CHECK
                              </th>
                              <th className="text-center p-4 font-black text-slate-400">
                                CHECK DATE
                              </th>
                              <th className="text-center p-4 font-black text-slate-400">
                                DELIVERY DATE
                              </th>
                              <th className="text-right p-4 font-black text-slate-400">
                                OTHERS
                              </th>
                              <th className="text-right p-4 font-black text-slate-400">
                                TOTAL
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/10 text-slate-300">
                            {(() => {
                              // Use all payments from dayPayments (includes standalone with order_id = null)
                              const allPayments = [...(dayPayments || [])];

                              const grouped = allPayments.reduce(
                                (acc: any, p: any) => {
                                  // Group by customer name so the same client's multiple orders merge
                                  const clientKey =
                                    p.customer_name?.trim() ||
                                    p.orders?.client_name?.trim() ||
                                    (p.order_id
                                      ? 'order-' + p.order_id
                                      : 'standalone-' + p.id);

                                  if (!acc[clientKey]) {
                                    acc[clientKey] = {
                                      clientName: clientKey,
                                      orders: [],
                                      payments: [],
                                      isOfficeAccount:
                                        p.orders?.clients?.is_office_account ===
                                        true,
                                    };
                                  }
                                  acc[clientKey].payments.push(p);
                                  if (
                                    p.orders &&
                                    !acc[clientKey].orders.find(
                                      (o: any) => o.id === p.orders.id
                                    )
                                  ) {
                                    acc[clientKey].orders.push(p.orders);
                                  }
                                  return acc;
                                },
                                {}
                              );

                              const rows = Object.values(grouped).map(
                                (group: any) => {
                                  const payments = group.payments;

                                  const cashAmount = payments
                                    .filter(
                                      (p: any) =>
                                        p.payment_method === 'CASH' ||
                                        p.payment_method === 'ONLINE'
                                    )
                                    .reduce(
                                      (sum: number, p: any) =>
                                        sum + Number(p.amount || 0),
                                      0
                                    );

                                  const chequeAmount = payments
                                    .filter(
                                      (p: any) => p.payment_method === 'CHEQUE'
                                    )
                                    .reduce(
                                      (sum: number, p: any) =>
                                        sum + Number(p.amount || 0),
                                      0
                                    );

                                  const soNumbers =
                                    [
                                      ...new Set(
                                        group.orders
                                          .map((o: any) => o.order_number)
                                          .filter(Boolean)
                                      ),
                                    ].join(', ') || '—';

                                  const drNumbers =
                                    [
                                      ...new Set(
                                        group.orders
                                          .map((o: any) => o.dr_number)
                                          .filter(Boolean)
                                      ),
                                    ].join(', ') || '—';

                                  const displayPrNumber =
                                    [
                                      ...new Set([
                                        ...payments
                                          .map((p: any) => p.pr_number?.trim())
                                          .filter(Boolean),
                                        ...group.orders
                                          .map((o: any) => o.pr_number?.trim())
                                          .filter(Boolean),
                                      ]),
                                    ].join(', ') || '—';

                                  const displayChequeDate =
                                    [
                                      ...new Set(
                                        payments
                                          .filter(
                                            (p: any) =>
                                              p.payment_method === 'CHEQUE' &&
                                              p.cheque_date
                                          )
                                          .map((p: any) => p.cheque_date)
                                      ),
                                    ].join(', ') || '—';

                                  const deliveryDates =
                                    [
                                      ...new Set(
                                        group.orders
                                          .map((o: any) => o.delivery_date)
                                          .filter(Boolean)
                                      ),
                                    ].join(', ') || '—';

                                  return {
                                    customer_name: group.clientName,
                                    cashAmount,
                                    chequeAmount,
                                    displayPrNumber,
                                    displayChequeDate,
                                    delivery_date: deliveryDates,
                                    order_number: soNumbers,
                                    dr_number: drNumbers,
                                    isOfficeAccount: group.isOfficeAccount,
                                  };
                                }
                              );

                              return rows.length > 0 ? (
                                [...rows]
                                  .sort((a: any, b: any) =>
                                    (a.customer_name || '').localeCompare(
                                      b.customer_name || ''
                                    )
                                  )
                                  .map((row: any, i: number) => {
                                    const isOfficeAccount = row.isOfficeAccount;
                                    const rowTotal =
                                      row.cashAmount + row.chequeAmount;

                                    return (
                                      <tr key={i}>
                                        <td className="p-4">
                                          {row.customer_name}
                                        </td>
                                        <td className="p-4 text-center font-mono">
                                          {row.order_number || '—'}
                                        </td>
                                        <td className="p-4 text-center">
                                          {row.dr_number || '—'}
                                        </td>
                                        <td className="p-4 text-center font-mono text-amber-300">
                                          {row.displayPrNumber}
                                        </td>
                                        <td className="p-4 text-right">
                                          ₱{row.cashAmount.toLocaleString()}
                                        </td>
                                        <td className="p-4 text-right">
                                          ₱{row.chequeAmount.toLocaleString()}
                                        </td>
                                        <td className="p-4 text-center font-mono text-purple-300">
                                          {row.displayChequeDate}
                                        </td>
                                        <td className="p-4 text-center">
                                          {row.delivery_date || '—'}
                                        </td>
                                        <td className="p-4 text-right font-medium text-amber-400">
                                          ₱
                                          {isOfficeAccount
                                            ? rowTotal.toLocaleString()
                                            : '0'}
                                        </td>
                                        <td className="p-4 text-right font-bold">
                                          ₱
                                          {isOfficeAccount
                                            ? '0'
                                            : rowTotal.toLocaleString()}
                                        </td>
                                      </tr>
                                    );
                                  })
                              ) : (
                                <tr className="text-slate-400">
                                  <td className="p-4" colSpan={10}>
                                    No remittances recorded for this day yet
                                  </td>
                                </tr>
                              );
                            })()}
                          </tbody>
                        </table>
                      </div>
                    </div>
                    {/* 5. ONLINE PAYMENTS TABLE */}
                    <div>
                      <h3 className="text-xs font-black uppercase tracking-widest text-sky-400 mb-4 flex items-center gap-2">
                        ONLINE PAYMENTS
                      </h3>
                      <div className="bg-slate-950 rounded-3xl overflow-hidden">
                        <table className="w-full text-sm">
                          <thead className="bg-slate-900 border-b border-white/10">
                            <tr>
                              <th className="text-left p-4 font-black text-slate-400">
                                CLIENT NAME
                              </th>
                              <th className="text-center p-4 font-black text-slate-400">
                                SO#
                              </th>
                              <th className="text-center p-4 font-black text-slate-400">
                                DR#
                              </th>
                              <th className="text-center p-4 font-black text-slate-400">
                                PR#
                              </th>
                              <th className="text-right p-4 font-black text-slate-400">
                                AMOUNT
                              </th>
                              <th className="text-center p-4 font-black text-slate-400">
                                METHOD
                              </th>
                              <th className="text-left p-4 font-black text-slate-400">
                                REFERENCE / NOTES
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/10 text-slate-300">
                            {(() => {
                              const allOnline = [
                                ...sameDayPayments.filter(
                                  (p: any) => p.payment_method === 'ONLINE'
                                ),
                                ...dayPayments.filter(
                                  (p: any) => p.payment_method === 'ONLINE'
                                ),
                              ];

                              if (allOnline.length === 0) {
                                return (
                                  <tr className="text-slate-400">
                                    <td className="p-4" colSpan={7}>
                                      No online payments recorded for this day
                                    </td>
                                  </tr>
                                );
                              }

                              return allOnline
                                .sort((a: any, b: any) => {
                                  const nameA =
                                    a.customer_name ||
                                    a.orders?.client_name ||
                                    '';
                                  const nameB =
                                    b.customer_name ||
                                    b.orders?.client_name ||
                                    '';
                                  return nameA.localeCompare(nameB);
                                })
                                .map((payment: any, index: number) => {
                                  const order = payment.orders || {};
                                  return (
                                    <tr key={payment.id || index}>
                                      <td className="p-4">
                                        {payment.customer_name ||
                                          order.client_name ||
                                          '—'}
                                      </td>
                                      <td className="p-4 text-center font-mono">
                                        {order.order_number || '—'}
                                      </td>
                                      <td className="p-4 text-center">
                                        {order.dr_number || '—'}
                                      </td>
                                      <td className="p-4 text-center font-mono text-amber-300">
                                        {payment.pr_number ||
                                          order.pr_number ||
                                          '—'}
                                      </td>
                                      <td className="p-4 text-right font-bold text-sky-400">
                                        ₱
                                        {Number(
                                          payment.amount || 0
                                        ).toLocaleString()}
                                      </td>
                                      <td className="p-4 text-center">
                                        <span className="px-3 py-1 bg-sky-500/10 text-sky-400 text-xs font-bold rounded-full">
                                          ONLINE
                                        </span>
                                      </td>
                                      <td className="p-4 text-sm text-sky-300 font-medium">
                                        {payment.notes?.trim() || '—'}
                                      </td>
                                    </tr>
                                  );
                                });
                            })()}
                          </tbody>
                        </table>
                      </div>
                    </div>
                    {/* LEGACY / STANDALONE PAYMENTS (Old POS) - Matching header style */}
                    {legacyPayments.length > 0 && (
                      <div className="mt-8">
                        <h3 className="text-xs font-black uppercase tracking-widest text-purple-400 mb-4 flex items-center gap-2">
                          LEGACY / STANDALONE PAYMENTS (Old POS)
                        </h3>

                        <div className="overflow-x-auto">
                          <table className="w-full text-sm">
                            <thead className="bg-slate-900 border-b border-white/10">
                              <tr>
                                <th className="text-left p-4 font-black text-slate-400">
                                  CUSTOMER
                                </th>
                                <th className="text-right p-4 font-black text-slate-400">
                                  AMOUNT
                                </th>
                                <th className="text-center p-4 font-black text-slate-400">
                                  METHOD
                                </th>
                                <th className="text-center p-4 font-black text-slate-400">
                                  PR#
                                </th>
                                <th className="text-left p-4 font-black text-slate-400">
                                  NOTES
                                </th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-white/10">
                              {legacyPayments.map((payment: any) => (
                                <tr
                                  key={payment.id}
                                  className="hover:bg-white/5"
                                >
                                  <td className="p-4 font-medium">
                                    {payment.customer_name}
                                  </td>
                                  <td className="p-4 text-right font-mono text-emerald-400">
                                    ₱{Number(payment.amount).toLocaleString()}
                                  </td>
                                  <td className="p-4 text-center">
                                    <span
                                      className={`inline-flex items-center px-3 py-1 text-xs font-bold rounded-2xl 
                  ${
                    payment.payment_method === 'CASH'
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : payment.payment_method === 'CHEQUE'
                      ? 'bg-amber-500/20 text-amber-300'
                      : 'bg-purple-500/20 text-purple-300'
                  }`}
                                    >
                                      {payment.payment_method}
                                    </span>
                                  </td>
                                  <td className="p-4 text-center font-mono text-amber-300">
                                    {payment.pr_number || '—'}
                                  </td>
                                  <td className="p-4 text-sm text-slate-400">
                                    {payment.notes || '—'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}

                    {/* 6. EXPENSES TABLE */}
                    <div>
                      <h3 className="text-xs font-black uppercase tracking-widest text-slate-400 mb-4">
                        EXPENSES
                      </h3>
                      {isAdmin && (
                        <button
                          onClick={() => setShowAddExpenseModal(true)}
                          className="mb-4 flex items-center gap-2 text-xs font-black uppercase bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 rounded-xl transition-colors"
                        >
                          <Plus size={14} /> Add Expense
                        </button>
                      )}
                      <div className="bg-slate-950 rounded-3xl overflow-hidden">
                        <table className="w-full text-sm">
                          <thead className="bg-slate-900 border-b border-white/10">
                            <tr>
                              <th className="text-left p-4 font-black text-slate-400">
                                EXPENSE NAME
                              </th>
                              <th className="text-right p-4 font-black text-slate-400">
                                AMOUNT
                              </th>
                              {isAdmin && <th className="w-10"></th>}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-white/10 text-slate-300">
                            {dayExpenses.length > 0 ? (
                              dayExpenses.map((exp: any) => (
                                <tr key={exp.id}>
                                  <td className="p-4">{exp.expense_name}</td>
                                  <td className="p-4 text-right font-bold">
                                    ₱{Number(exp.amount || 0).toLocaleString()}
                                  </td>
                                  {isAdmin && (
                                    <td className="p-4 text-right w-10">
                                      <button
                                        onClick={() =>
                                          handleDeleteExpense(
                                            exp.id,
                                            exp.expense_name
                                          )
                                        }
                                        className="text-red-400 hover:text-red-500 transition-colors"
                                      >
                                        🗑
                                      </button>
                                    </td>
                                  )}
                                </tr>
                              ))
                            ) : (
                              <tr className="text-slate-400">
                                <td className="p-4" colSpan={isAdmin ? 3 : 2}>
                                  No expenses recorded yet
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    {/* 7. NOTES SECTION (admin-only write, everyone can read) */}
                    <div>
                      <h3 className="text-xs font-black uppercase tracking-widest text-yellow-400 mb-4 flex items-center gap-2">
                        📝 NOTES / DISCREPANCIES
                      </h3>
                      <div className="bg-slate-950 rounded-3xl p-6 border border-yellow-400/20">
                        {isAdmin ? (
                          <>
                            <p className="text-[10px] text-slate-500 uppercase font-bold tracking-widest mb-3">
                              Admin — update notes for this day (saved to daily
                              report)
                            </p>
                            <textarea
                              value={
                                calendarNotes !== ''
                                  ? calendarNotes
                                  : selectedDay.report?.notes || ''
                              }
                              onChange={(e) => setCalendarNotes(e.target.value)}
                              onFocus={() => {
                                // Pre-fill with existing notes on first focus
                                if (calendarNotes === '') {
                                  setCalendarNotes(
                                    selectedDay.report?.notes || ''
                                  );
                                }
                              }}
                              rows={5}
                              className="w-full bg-slate-900 border border-white/10 rounded-2xl px-5 py-4 text-sm text-white outline-none focus:border-yellow-400/50 resize-none placeholder:text-slate-600"
                              placeholder="Enter discrepancies, remarks, or any notes for this day..."
                            />
                            <button
                              onClick={handleSaveCalendarNotes}
                              disabled={isSavingCalendarNotes}
                              className="mt-4 px-6 py-3 bg-yellow-500 hover:bg-yellow-400 disabled:bg-slate-700 disabled:text-slate-500 text-slate-900 font-black uppercase text-xs tracking-widest rounded-xl transition-all"
                            >
                              {isSavingCalendarNotes
                                ? 'SAVING...'
                                : 'SAVE NOTES'}
                            </button>
                          </>
                        ) : (
                          // Non-admin: read-only view
                          <div className="text-sm text-slate-300 whitespace-pre-wrap min-h-[60px]">
                            {selectedDay.report?.notes?.trim() ? (
                              selectedDay.report.notes
                            ) : (
                              <span className="text-slate-600 italic">
                                No notes recorded for this day.
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </>
                )}

                {/* ==================== SALES / COLLECTION TAB (unchanged) ==================== */}
                {dayTab === 'sales-collection' && (
                  <>
                    {/* === COMPUTE PIE CHART DATA - EXCLUDE OFFICE ACCOUNTS ("OTHERS") === */}

                    {(() => {
                      // ALL payments today = same-day orders + previous-day orders + legacy
                      const allTodayPayments = [
                        ...sameDayPayments,
                        ...dayPayments,
                        ...legacyPayments,
                      ];

                      // SALES BY AGENT - exclude office accounts
                      const salesMap = new Map();
                      dayOrders
                        .filter(
                          (order: any) => !order.clients?.is_office_account
                        )
                        .forEach((order: any) => {
                          const agent = order.agent || 'Unknown Agent';
                          const amount = Number(order.total_amount || 0);
                          salesMap.set(
                            agent,
                            (salesMap.get(agent) || 0) + amount
                          );
                        });
                      const salesByAgentData = Array.from(
                        salesMap.entries()
                      ).map(([name, value]) => ({
                        name,
                        value,
                      }));

                      // COLLECTIONS BY AGENT - all payments today, exclude office accounts
                      const collMap = new Map();
                      allTodayPayments
                        .filter(
                          (p: any) => !p.orders?.clients?.is_office_account
                        )
                        .forEach((p: any) => {
                          const agent =
                            p.orders?.agent?.trim() ||
                            (p.order_id ? 'Unknown Agent' : 'MAIN OFFICE');
                          const amount = Number(p.amount || 0);
                          collMap.set(
                            agent,
                            (collMap.get(agent) || 0) + amount
                          );
                        });
                      const collectionsByAgentData = Array.from(
                        collMap.entries()
                      ).map(([name, value]) => ({
                        name,
                        value,
                      }));

                      // ── SALES: group by agent → client ──
                      // Map<agent, Map<client, total_amount>>
                      const salesGrouped = new Map<
                        string,
                        Map<string, number>
                      >();
                      dayOrders
                        .filter(
                          (order: any) => !order.clients?.is_office_account
                        )
                        .forEach((order: any) => {
                          const agent = order.agent || 'Unknown Agent';
                          const client = order.client_name || '—';
                          const amount = Number(order.total_amount || 0);
                          if (!salesGrouped.has(agent))
                            salesGrouped.set(agent, new Map());
                          const clientMap = salesGrouped.get(agent)!;
                          clientMap.set(
                            client,
                            (clientMap.get(client) || 0) + amount
                          );
                        });

                      // ── COLLECTIONS: group by agent → client, track per-method totals ──
                      // Map<agent, Map<client, { cash, cheque, online }>>
                      const collGrouped = new Map<
                        string,
                        Map<
                          string,
                          { cash: number; cheque: number; online: number }
                        >
                      >();
                      allTodayPayments
                        .filter(
                          (p: any) => !p.orders?.clients?.is_office_account
                        )
                        .forEach((p: any) => {
                          const agent =
                            p.orders?.agent?.trim() ||
                            (p.order_id ? 'Unknown Agent' : 'MAIN OFFICE');
                          const client =
                            p.orders?.client_name ||
                            p.customer_name ||
                            'LEGACY';
                          const amount = Number(p.amount || 0);
                          const method = (
                            p.payment_method || 'CASH'
                          ).toUpperCase();
                          if (!collGrouped.has(agent))
                            collGrouped.set(agent, new Map());
                          const clientMap = collGrouped.get(agent)!;
                          if (!clientMap.has(client))
                            clientMap.set(client, {
                              cash: 0,
                              cheque: 0,
                              online: 0,
                            });
                          const entry = clientMap.get(client)!;
                          if (method === 'CASH') entry.cash += amount;
                          else if (method === 'CHEQUE') entry.cheque += amount;
                          else entry.online += amount;
                        });

                      const grandSalesTotal = Array.from(
                        salesGrouped.values()
                      ).reduce(
                        (sum, clientMap) =>
                          sum +
                          Array.from(clientMap.values()).reduce(
                            (s, v) => s + v,
                            0
                          ),
                        0
                      );
                      const grandCollTotal = Array.from(
                        collGrouped.values()
                      ).reduce(
                        (sum, clientMap) =>
                          sum +
                          Array.from(clientMap.values()).reduce(
                            (s, e) => s + e.cash + e.cheque + e.online,
                            0
                          ),
                        0
                      );

                      return (
                        <div className="space-y-12">
                          {/* ── PIE CHARTS ── */}
                          <div className="grid grid-cols-1 lg:grid-cols-2 gap-10">
                            {/* SALES BY AGENT PIE */}
                            <div>
                              <h3 className="text-xs font-black uppercase tracking-widest text-emerald-400 mb-6 flex items-center gap-2">
                                📦 SALES BY AGENT
                              </h3>
                              <PieChart
                                data={salesByAgentData}
                                title="Sales"
                                color="emerald"
                              />
                            </div>

                            {/* COLLECTIONS BY AGENT PIE */}
                            <div>
                              <h3 className="text-xs font-black uppercase tracking-widest text-purple-400 mb-6 flex items-center gap-2">
                                💰 COLLECTIONS BY AGENT
                              </h3>
                              <PieChart
                                data={collectionsByAgentData}
                                title="Collections"
                                color="purple"
                              />
                            </div>
                          </div>

                          {/* ── SALES TABLE ── */}
                          <div>
                            <h3 className="text-xs font-black uppercase tracking-widest text-emerald-400 mb-4 flex items-center gap-2">
                              📦 SALES BREAKDOWN BY AGENT
                            </h3>
                            {salesGrouped.size === 0 ? (
                              <div className="text-center py-8 text-slate-500 text-sm bg-slate-900 rounded-2xl border border-white/5">
                                No sales recorded for this day.
                              </div>
                            ) : (
                              <div className="overflow-x-auto rounded-2xl border border-white/10">
                                <table className="w-full text-sm">
                                  <thead>
                                    <tr className="bg-slate-800 text-left">
                                      <th className="px-4 py-3 text-[10px] font-black uppercase tracking-widest text-emerald-400">
                                        Agent
                                      </th>
                                      <th className="px-4 py-3 text-[10px] font-black uppercase tracking-widest text-slate-400">
                                        Client
                                      </th>
                                      <th className="px-4 py-3 text-[10px] font-black uppercase tracking-widest text-slate-400 text-right">
                                        Amount
                                      </th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {Array.from(salesGrouped.entries())
                                      .sort(([a], [b]) => a.localeCompare(b))
                                      .map(([agent, clientMap]) => {
                                        const agentTotal = Array.from(
                                          clientMap.values()
                                        ).reduce((s, v) => s + v, 0);
                                        const clients = Array.from(
                                          clientMap.entries()
                                        ).sort(([a], [b]) =>
                                          a.localeCompare(b)
                                        );
                                        return (
                                          <>
                                            {clients.map(
                                              ([client, amount], ci) => (
                                                <tr
                                                  key={`s-${agent}-${client}`}
                                                  className="border-t border-white/5 hover:bg-slate-800/50 transition-colors"
                                                >
                                                  <td className="px-4 py-3 font-bold text-white">
                                                    {ci === 0 ? agent : ''}
                                                  </td>
                                                  <td className="px-4 py-3 text-slate-300">
                                                    {client}
                                                  </td>
                                                  <td className="px-4 py-3 text-right font-mono text-emerald-400 font-bold">
                                                    ₱
                                                    {amount.toLocaleString(
                                                      undefined,
                                                      {
                                                        minimumFractionDigits: 2,
                                                        maximumFractionDigits: 2,
                                                      }
                                                    )}
                                                  </td>
                                                </tr>
                                              )
                                            )}
                                            <tr
                                              key={`s-sub-${agent}`}
                                              className="border-t border-emerald-500/20 bg-emerald-500/5"
                                            >
                                              <td
                                                colSpan={2}
                                                className="px-4 py-2 text-[10px] font-black uppercase tracking-widest text-emerald-500"
                                              >
                                                {agent} — Subtotal
                                              </td>
                                              <td className="px-4 py-2 text-right font-mono font-black text-emerald-400">
                                                ₱
                                                {agentTotal.toLocaleString(
                                                  undefined,
                                                  {
                                                    minimumFractionDigits: 2,
                                                    maximumFractionDigits: 2,
                                                  }
                                                )}
                                              </td>
                                            </tr>
                                          </>
                                        );
                                      })}
                                    <tr className="border-t-2 border-emerald-500/40 bg-emerald-900/20">
                                      <td
                                        colSpan={2}
                                        className="px-4 py-3 text-xs font-black uppercase tracking-widest text-emerald-300"
                                      >
                                        TOTAL SALES
                                      </td>
                                      <td className="px-4 py-3 text-right font-mono font-black text-emerald-300 text-base">
                                        ₱
                                        {grandSalesTotal.toLocaleString(
                                          undefined,
                                          {
                                            minimumFractionDigits: 2,
                                            maximumFractionDigits: 2,
                                          }
                                        )}
                                      </td>
                                    </tr>
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>

                          {/* ── COLLECTIONS TABLE ── */}
                          <div>
                            <h3 className="text-xs font-black uppercase tracking-widest text-purple-400 mb-4 flex items-center gap-2">
                              💰 COLLECTIONS BREAKDOWN BY AGENT
                            </h3>
                            {collGrouped.size === 0 ? (
                              <div className="text-center py-8 text-slate-500 text-sm bg-slate-900 rounded-2xl border border-white/5">
                                No collections recorded for this day.
                              </div>
                            ) : (
                              <div className="overflow-x-auto rounded-2xl border border-white/10">
                                <table className="w-full text-sm">
                                  <thead>
                                    <tr className="bg-slate-800 text-left">
                                      <th className="px-4 py-3 text-[10px] font-black uppercase tracking-widest text-purple-400">
                                        Agent
                                      </th>
                                      <th className="px-4 py-3 text-[10px] font-black uppercase tracking-widest text-slate-400">
                                        Client
                                      </th>
                                      <th className="px-4 py-3 text-[10px] font-black uppercase tracking-widest text-emerald-400 text-right">
                                        Cash
                                      </th>
                                      <th className="px-4 py-3 text-[10px] font-black uppercase tracking-widest text-amber-400 text-right">
                                        Cheque
                                      </th>
                                      <th className="px-4 py-3 text-[10px] font-black uppercase tracking-widest text-blue-400 text-right">
                                        Online
                                      </th>
                                      <th className="px-4 py-3 text-[10px] font-black uppercase tracking-widest text-slate-400 text-right">
                                        Total
                                      </th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {Array.from(collGrouped.entries())
                                      .sort(([a], [b]) => a.localeCompare(b))
                                      .map(([agent, clientMap]) => {
                                        const agentTotal = Array.from(
                                          clientMap.values()
                                        ).reduce(
                                          (s, e) =>
                                            s + e.cash + e.cheque + e.online,
                                          0
                                        );
                                        const agentCash = Array.from(
                                          clientMap.values()
                                        ).reduce((s, e) => s + e.cash, 0);
                                        const agentCheque = Array.from(
                                          clientMap.values()
                                        ).reduce((s, e) => s + e.cheque, 0);
                                        const agentOnline = Array.from(
                                          clientMap.values()
                                        ).reduce((s, e) => s + e.online, 0);
                                        const clients = Array.from(
                                          clientMap.entries()
                                        ).sort(([a], [b]) =>
                                          a.localeCompare(b)
                                        );
                                        const fmt = (n: number) =>
                                          n > 0 ? (
                                            `₱${n.toLocaleString(undefined, {
                                              minimumFractionDigits: 2,
                                              maximumFractionDigits: 2,
                                            })}`
                                          ) : (
                                            <span className="text-slate-700">
                                              —
                                            </span>
                                          );
                                        return (
                                          <>
                                            {clients.map(
                                              ([client, entry], ci) => (
                                                <tr
                                                  key={`c-${agent}-${client}`}
                                                  className="border-t border-white/5 hover:bg-slate-800/50 transition-colors"
                                                >
                                                  <td className="px-4 py-3 font-bold text-white">
                                                    {ci === 0 ? agent : ''}
                                                  </td>
                                                  <td className="px-4 py-3 text-slate-300">
                                                    {client}
                                                  </td>
                                                  <td className="px-4 py-3 text-right font-mono text-emerald-400">
                                                    {fmt(entry.cash)}
                                                  </td>
                                                  <td className="px-4 py-3 text-right font-mono text-amber-400">
                                                    {fmt(entry.cheque)}
                                                  </td>
                                                  <td className="px-4 py-3 text-right font-mono text-blue-400">
                                                    {fmt(entry.online)}
                                                  </td>
                                                  <td className="px-4 py-3 text-right font-mono text-purple-400 font-bold">
                                                    ₱
                                                    {(
                                                      entry.cash +
                                                      entry.cheque +
                                                      entry.online
                                                    ).toLocaleString(
                                                      undefined,
                                                      {
                                                        minimumFractionDigits: 2,
                                                        maximumFractionDigits: 2,
                                                      }
                                                    )}
                                                  </td>
                                                </tr>
                                              )
                                            )}
                                            <tr
                                              key={`c-sub-${agent}`}
                                              className="border-t border-purple-500/20 bg-purple-500/5"
                                            >
                                              <td
                                                colSpan={2}
                                                className="px-4 py-2 text-[10px] font-black uppercase tracking-widest text-purple-500"
                                              >
                                                {agent} — Subtotal
                                              </td>
                                              <td className="px-4 py-2 text-right font-mono font-black text-emerald-400 text-[11px]">
                                                {agentCash > 0
                                                  ? `₱${agentCash.toLocaleString(
                                                      undefined,
                                                      {
                                                        minimumFractionDigits: 2,
                                                        maximumFractionDigits: 2,
                                                      }
                                                    )}`
                                                  : '—'}
                                              </td>
                                              <td className="px-4 py-2 text-right font-mono font-black text-amber-400 text-[11px]">
                                                {agentCheque > 0
                                                  ? `₱${agentCheque.toLocaleString(
                                                      undefined,
                                                      {
                                                        minimumFractionDigits: 2,
                                                        maximumFractionDigits: 2,
                                                      }
                                                    )}`
                                                  : '—'}
                                              </td>
                                              <td className="px-4 py-2 text-right font-mono font-black text-blue-400 text-[11px]">
                                                {agentOnline > 0
                                                  ? `₱${agentOnline.toLocaleString(
                                                      undefined,
                                                      {
                                                        minimumFractionDigits: 2,
                                                        maximumFractionDigits: 2,
                                                      }
                                                    )}`
                                                  : '—'}
                                              </td>
                                              <td className="px-4 py-2 text-right font-mono font-black text-purple-400">
                                                ₱
                                                {agentTotal.toLocaleString(
                                                  undefined,
                                                  {
                                                    minimumFractionDigits: 2,
                                                    maximumFractionDigits: 2,
                                                  }
                                                )}
                                              </td>
                                            </tr>
                                          </>
                                        );
                                      })}
                                    <tr className="border-t-2 border-purple-500/40 bg-purple-900/20">
                                      <td
                                        colSpan={5}
                                        className="px-4 py-3 text-xs font-black uppercase tracking-widest text-purple-300"
                                      >
                                        TOTAL COLLECTIONS
                                      </td>
                                      <td className="px-4 py-3 text-right font-mono font-black text-purple-300 text-base">
                                        ₱
                                        {grandCollTotal.toLocaleString(
                                          undefined,
                                          {
                                            minimumFractionDigits: 2,
                                            maximumFractionDigits: 2,
                                          }
                                        )}
                                      </td>
                                    </tr>
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
          <div className="space-y-4">
            <h3 className="text-[10px] font-black text-slate-600 uppercase tracking-[0.3em] px-1 italic">
              Retail_Ops
            </h3>
            <div className="grid grid-cols-1 gap-3">
              <button
                onClick={() => {
                  if (canCreateNewSale) {
                    router.push('/staff/order/new');
                  } else {
                    triggerToast(
                      `${blockingReason}. Please complete remittance first.`,
                      'error'
                    );
                  }
                }}
                disabled={!canCreateNewSale}
                className={`flex items-center justify-between p-6 rounded-2xl transition-all shadow-xl w-full ${
                  canCreateNewSale
                    ? 'bg-emerald-600 hover:bg-emerald-500 shadow-emerald-950/20'
                    : 'bg-slate-800 border border-red-500/40 cursor-not-allowed'
                }`}
              >
                <div className="text-left">
                  <span
                    className={`text-sm font-black uppercase italic block ${
                      canCreateNewSale ? 'text-white' : 'text-slate-400'
                    }`}
                  >
                    New Sale
                  </span>

                  {!canCreateNewSale && blockingReason && (
                    <p className="text-[10px] text-red-400 mt-1 font-medium">
                      {blockingReason}
                    </p>
                  )}

                  {/* Show missing dates if any */}
                  {!canCreateNewSale && missingDatesList.length > 0 && (
                    <div className="mt-2 text-[9px] text-red-500/90 font-mono">
                      Missing: {missingDatesList.slice(0, 5).join(', ')}
                      {missingDatesList.length > 5 &&
                        ` +${missingDatesList.length - 5} more`}
                    </div>
                  )}
                </div>

                <Plus
                  size={18}
                  className={canCreateNewSale ? 'text-white' : 'text-slate-500'}
                />
              </button>
              <button
                onClick={() => router.push('/staff/order/list')}
                className="flex items-center justify-between p-6 bg-slate-900 border border-white/5 rounded-2xl hover:bg-slate-800 transition-all"
              >
                <span className="text-sm font-black uppercase italic text-slate-300">
                  Order List
                </span>
                <ClipboardList size={18} className="text-slate-500" />
              </button>
              <button
                onClick={() => router.push('/staff/order/return')}
                className="flex items-center justify-between p-6 bg-slate-900 border border-white/5 rounded-2xl hover:bg-slate-800 transition-all"
              >
                <span className="text-sm font-black uppercase italic text-slate-300">
                  Return Item
                </span>
                <ClipboardList size={18} className="text-slate-500" />
              </button>
              <button
                onClick={() => router.push('/staff/inventory/view')}
                className="flex items-center justify-between p-6 bg-slate-900 border border-white/5 rounded-2xl hover:bg-slate-800 transition-all"
              >
                <span className="text-sm font-black uppercase italic text-slate-300">
                  Inventory
                </span>
                <ClipboardList size={18} className="text-slate-500" />
              </button>
            </div>
          </div>

          <div className="space-y-4">
            <h3 className="text-[10px] font-black text-slate-600 uppercase tracking-[0.3em] px-1 italic">
              Supply_Chain
            </h3>
            <div className="grid grid-cols-1 gap-3">
              <button
                onClick={() =>
                  router.push(
                    `/staff/purchase/new?branchName=${selectedBranch.branch_name}`
                  )
                }
                className="flex items-center justify-between p-6 bg-blue-600 hover:bg-blue-500 rounded-2xl transition-all shadow-xl shadow-blue-950/20"
              >
                <span className="text-sm font-black uppercase italic text-white">
                  New Purchase Order
                </span>
                <Package size={18} />
              </button>
              <button
                onClick={() => router.push('/staff/purchase/list')}
                className="flex items-center justify-between p-6 bg-slate-900 border border-white/5 rounded-2xl hover:bg-slate-800 transition-all"
              >
                <span className="text-sm font-black uppercase italic text-slate-300">
                  Purchase List
                </span>
                <Activity size={18} className="text-slate-500" />
              </button>
              <button
                onClick={() =>
                  router.push(
                    `/staff/purchase/update?branchName=${selectedBranch.branch_name}`
                  )
                }
                className="flex items-center justify-between p-6 bg-slate-900 border border-white/5 rounded-2xl hover:bg-slate-800 transition-all"
              >
                <span className="text-sm font-black uppercase italic text-slate-300">
                  Update PO
                </span>
                <Activity size={18} className="text-slate-500" />
              </button>
            </div>
          </div>

          {profile?.role === 'branch_admin' && (
            <>
              <div className="space-y-4 md:col-span-2 pt-6 border-t border-white/5 mt-6">
                <h3 className="text-[10px] font-black text-emerald-500 uppercase tracking-[0.3em] px-1 italic">
                  Catalog_Authority
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <button
                    onClick={() => setShowAddModal(true)}
                    className="flex items-center justify-between p-6 bg-slate-900 border border-emerald-500/30 rounded-2xl hover:border-emerald-500 transition-all group"
                  >
                    <div className="flex items-center gap-4 text-left">
                      <Database size={20} className="text-emerald-500" />
                      <div>
                        <span className="block text-sm font-black uppercase italic text-white leading-none">
                          Register Product
                        </span>
                        <span className="text-[9px] text-slate-500 uppercase mt-1 block tracking-widest font-bold">
                          New Inventory Entry
                        </span>
                      </div>
                    </div>
                    <Plus
                      size={18}
                      className="text-slate-700 group-hover:text-emerald-500"
                    />
                  </button>
                  <button
                    onClick={() => setShowPriceModal(true)}
                    className="flex items-center justify-between p-6 bg-slate-900 border border-blue-500/30 rounded-2xl hover:border-blue-500 transition-all group"
                  >
                    <div className="flex items-center gap-4 text-left">
                      <Tag size={20} className="text-blue-500" />
                      <div>
                        <span className="block text-sm font-black uppercase italic text-white leading-none">
                          Update Stock Price
                        </span>
                        <span className="text-[9px] text-slate-500 uppercase mt-1 block tracking-widest font-bold">
                          Price Calibration
                        </span>
                      </div>
                    </div>
                    <ArrowRight
                      size={18}
                      className="text-slate-700 group-hover:text-blue-500"
                    />
                  </button>
                  <button
                    onClick={() => {
                      setShowMergeModal(true);
                      resetMergeState();
                    }}
                    className="flex items-center justify-between p-6 bg-slate-900 border border-purple-500/30 rounded-2xl hover:border-purple-500 transition-all group"
                  >
                    <div className="flex items-center gap-4 text-left">
                      <Database size={20} className="text-purple-500" />
                      <div>
                        <span className="block text-sm font-black uppercase italic text-white leading-none">
                          Merge Products
                        </span>
                        <span className="text-[9px] text-slate-500 uppercase mt-1 block tracking-widest font-bold">
                          Combine Duplicates
                        </span>
                      </div>
                    </div>
                    <ArrowRight
                      size={18}
                      className="text-slate-700 group-hover:text-purple-500"
                    />
                  </button>
                  <button
                    onClick={() => {
                      setShowUpdateClientsModal(true);
                      fetchClients();
                    }}
                    className="flex items-center justify-between p-6 bg-slate-900 border border-amber-500/30 rounded-2xl hover:border-amber-500 transition-all group"
                  >
                    <div className="flex items-center gap-4 text-left">
                      <UserIcon size={20} className="text-amber-500" />
                      <div>
                        <span className="block text-sm font-black uppercase italic text-white leading-none">
                          Update Clients
                        </span>
                        <span className="text-[9px] text-slate-500 uppercase mt-1 block tracking-widest font-bold">
                          Client Directory
                        </span>
                      </div>
                    </div>
                    <ArrowRight
                      size={18}
                      className="text-slate-700 group-hover:text-amber-500"
                    />
                  </button>
                </div>
              </div>

              <div className="space-y-4 md:col-span-2 pt-6 border-t border-white/5 mt-6">
                <h3 className="text-[10px] font-black text-blue-400 uppercase tracking-[0.3em] px-1 italic">
                  Data_Management_Authority
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <button
                    onClick={handleExportInventory}
                    className="flex items-center gap-4 p-4 bg-slate-900 border border-white/5 rounded-2xl hover:border-blue-500/50 transition-all text-left group"
                  >
                    <div className="p-2 bg-blue-500/10 rounded-lg text-blue-400 group-hover:bg-blue-500 group-hover:text-black transition-all">
                      <FileDown size={18} />
                    </div>
                    <div>
                      <span className="block text-xs font-black uppercase text-white leading-none">
                        Export Excel
                      </span>
                      <span className="text-[9px] text-slate-500 uppercase mt-1 block">
                        Inventory Data
                      </span>
                    </div>
                  </button>
                  <button
                    onClick={() => router.push('/staff/data-management')}
                    className="flex items-center gap-4 p-4 bg-slate-900 border border-white/5 rounded-2xl hover:border-emerald-500/50 transition-all text-left group"
                  >
                    <div className="p-2 bg-emerald-500/10 rounded-lg text-emerald-400 group-hover:bg-emerald-500 group-hover:text-black transition-all">
                      <FileUp size={18} />
                    </div>
                    <div>
                      <span className="block text-xs font-black uppercase text-white leading-none">
                        Import Excel
                      </span>
                      <span className="text-[9px] text-slate-500 uppercase mt-1 block">
                        Bulk Injection
                      </span>
                    </div>
                  </button>
                  <button
                    onClick={() => setShowResetAuth(true)}
                    className="flex items-center gap-4 p-4 bg-slate-900 border border-red-500/20 rounded-2xl hover:bg-red-500/10 hover:border-red-500 transition-all text-left group"
                  >
                    <div className="p-2 bg-red-500/10 rounded-lg text-red-500 group-hover:bg-red-500 group-hover:text-black transition-all">
                      <RefreshCw
                        size={18}
                        className={isWiping ? 'animate-spin' : ''}
                      />
                    </div>
                    <div>
                      <span className="block text-xs font-black uppercase text-white leading-none text-red-500">
                        Reset Node
                      </span>
                      <span className="text-[9px] text-slate-500 uppercase mt-1 block">
                        Wipe Current Node
                      </span>
                    </div>
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
        {/* ADD EXPENSE MODAL */}
        {showAddExpenseModal && (
          <div className="fixed inset-0 z-[3100] flex items-center justify-center bg-slate-950/90 backdrop-blur-sm p-4">
            <div className="bg-slate-900 border border-white/10 rounded-3xl w-full max-w-md p-6">
              <h2 className="text-lg font-black text-emerald-400 mb-6">
                ADD EXPENSE
              </h2>

              <div className="space-y-4">
                <input
                  type="text"
                  placeholder="Expense name (e.g. Gas, Salary, etc)"
                  value={newExpenseName}
                  onChange={(e) => setNewExpenseName(e.target.value)}
                  className="w-full bg-slate-950 border border-white/10 rounded-2xl px-5 py-4 text-white outline-none"
                />

                <input
                  type="number"
                  placeholder="Amount"
                  value={newExpenseAmount}
                  onChange={(e) =>
                    setNewExpenseAmount(parseFloat(e.target.value) || 0)
                  }
                  className="w-full bg-slate-950 border border-white/10 rounded-2xl px-5 py-4 text-white outline-none text-2xl"
                />

                <div className="flex gap-3 pt-4">
                  <button
                    onClick={() => {
                      setShowAddExpenseModal(false);
                      setNewExpenseName('');
                      setNewExpenseAmount(0);
                    }}
                    className="flex-1 py-4 bg-slate-800 text-white font-bold rounded-2xl"
                  >
                    CANCEL
                  </button>
                  <button
                    onClick={handleAddExpense}
                    disabled={!newExpenseName || newExpenseAmount <= 0}
                    className="flex-1 py-4 bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-700 text-white font-bold rounded-2xl"
                  >
                    SAVE EXPENSE
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
        {/* DAILY REPORT MODAL */}
        {showReportModal && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-6">
            <div
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
              onClick={() => setShowReportModal(false)}
            />
            <div className="relative bg-slate-900 border border-emerald-500/30 w-full max-w-md rounded-3xl p-8 shadow-2xl">
              <div className="flex justify-between items-center mb-6">
                <h2 className="text-xl font-black italic text-white uppercase tracking-tighter">
                  Daily_Remittance
                </h2>
                <button
                  onClick={() => setShowReportModal(false)}
                  className="text-slate-500 hover:text-white"
                >
                  <X size={20} />
                </button>
              </div>
              <div className="space-y-4">
                <div>
                  <label className="text-[9px] font-black text-slate-500 uppercase tracking-widest block mb-2 flex items-center gap-2">
                    <Calendar size={10} /> Report Date (For Missing Entries)
                  </label>
                  <input
                    type="date"
                    value={remittance.report_date}
                    onChange={(e) =>
                      setRemittance({
                        ...remittance,
                        report_date: e.target.value,
                      })
                    }
                    className="w-full bg-slate-950 border border-white/5 rounded-xl px-4 py-3 text-sm text-white outline-none focus:border-emerald-500/50"
                  />
                </div>
                <div>
                  <label className="text-[9px] font-black text-slate-500 uppercase tracking-widest block mb-2">
                    Actual Cash On Hand
                  </label>
                  <input
                    type="number"
                    value={remittance.actual_cash}
                    onChange={(e) =>
                      setRemittance({
                        ...remittance,
                        actual_cash: parseFloat(e.target.value) || 0,
                      })
                    }
                    className="w-full bg-slate-950 border border-white/5 rounded-xl px-4 py-3 text-sm text-white outline-none focus:border-emerald-500/50"
                    placeholder="0.00"
                  />
                </div>
                <div>
                  <label className="text-[9px] font-black text-slate-500 uppercase tracking-widest block mb-2">
                    Total Expenses
                  </label>
                  <input
                    type="number"
                    value={remittance.expenses}
                    onChange={(e) =>
                      setRemittance({
                        ...remittance,
                        expenses: parseFloat(e.target.value) || 0,
                      })
                    }
                    className="w-full bg-slate-950 border border-white/5 rounded-xl px-4 py-3 text-sm text-white outline-none focus:border-emerald-500/50"
                    placeholder="0.00"
                  />
                </div>
                <div>
                  <label className="text-[9px] font-black text-slate-500 uppercase tracking-widest block mb-2">
                    Notes / Discrepancies
                  </label>
                  <textarea
                    value={remittance.notes}
                    onChange={(e) =>
                      setRemittance({ ...remittance, notes: e.target.value })
                    }
                    className="w-full bg-slate-950 border border-white/5 rounded-xl px-4 py-3 text-sm text-white outline-none focus:border-emerald-500/50 h-24 resize-none"
                    placeholder="Enter details..."
                  />
                </div>
                <button
                  onClick={handleSaveReport}
                  className="w-full py-4 bg-emerald-600 hover:bg-emerald-500 rounded-xl text-sm font-black uppercase tracking-widest text-white mt-4 transition-all"
                >
                  Submit Final Report
                </button>
              </div>
            </div>
          </div>
        )}
        {/* ==================== WEEKLY DELIVERIES MODAL (with Bypass) ==================== */}
        {/* ==================== WEEKLY DELIVERIES MODAL (Per-Row Bypass + Sorted) ==================== */}
        {/* ==================== WEEKLY DELIVERIES MODAL (Compact + Per-Row Save) ==================== */}
        {showWeeklyModal && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-6">
            <div
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
              onClick={() => setShowWeeklyModal(false)}
            />
            <div className="relative bg-slate-900 border border-amber-500/30 w-full max-w-4xl rounded-3xl p-6 shadow-2xl max-h-[90vh] overflow-hidden flex flex-col">
              <div className="flex justify-between items-center mb-5">
                <div>
                  <h2 className="text-2xl font-black italic text-amber-400 uppercase tracking-tighter">
                    WEEKLY DELIVERIES
                  </h2>
                  <p className="text-xs text-slate-400 font-mono">
                    Week of {currentWeekStart} (Sun–Sat)
                  </p>
                </div>
                <button
                  onClick={() => setShowWeeklyModal(false)}
                  className="text-slate-500 hover:text-white"
                >
                  <X size={24} />
                </button>
              </div>

              <div className="flex-1 overflow-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-white/10 text-[10px] font-black uppercase tracking-widest text-slate-400">
                      <th className="text-left py-3 px-4">BRANCH</th>
                      <th className="text-right py-3 px-4">
                        EXPECTED DELIVERY
                      </th>
                      <th className="text-right py-3 px-4">
                        WEEKLY CURRENT (PO)
                      </th>
                      <th className="text-center py-3 px-4 w-20">BYPASS</th>
                      <th className="text-center py-3 px-4 w-24">ACTION</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...branches]
                      .sort((a, b) =>
                        a.branch_name.localeCompare(b.branch_name)
                      )
                      .map((branch: any) => {
                        const expected = weeklyTargets[branch.id] || 0;
                        const current = weeklyPOData[branch.id] || 0;
                        const isBypassed = weeklyBypasses[branch.id] || false;

                        return (
                          <tr
                            key={branch.id}
                            className="border-b border-white/5 hover:bg-slate-800/50 transition-colors"
                          >
                            <td className="px-4 py-2.5 font-medium text-white">
                              {branch.branch_name}
                            </td>
                            <td className="px-4 py-2.5 text-right">
                              <input
                                type="number"
                                value={expected}
                                onChange={(e) =>
                                  setWeeklyTargets((prev) => ({
                                    ...prev,
                                    [branch.id]:
                                      parseFloat(e.target.value) || 0,
                                  }))
                                }
                                className="w-32 bg-slate-950 border border-white/10 rounded-xl px-3 py-1.5 text-right text-base font-semibold text-amber-400 focus:border-amber-400 outline-none"
                                placeholder="0.00"
                              />
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono text-emerald-400 text-base font-black">
                              ₱{current.toLocaleString()}
                            </td>
                            <td className="px-4 py-2.5 text-center">
                              <input
                                type="checkbox"
                                checked={isBypassed}
                                onChange={(e) =>
                                  setWeeklyBypasses((prev) => ({
                                    ...prev,
                                    [branch.id]: e.target.checked,
                                  }))
                                }
                                className="w-4 h-4 accent-amber-500 bg-slate-900 border border-white/30 rounded focus:ring-0"
                              />
                            </td>
                            <td className="px-4 py-2.5 text-center">
                              <button
                                onClick={() => handleSaveSingleRow(branch.id)}
                                className="px-4 py-1 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black uppercase tracking-widest rounded-xl transition-all"
                              >
                                Save
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>

              <div className="pt-4 border-t border-white/10 flex items-center justify-end">
                <button
                  onClick={() => setShowWeeklyModal(false)}
                  className="px-8 py-3 text-slate-400 hover:text-white font-black uppercase text-sm tracking-widest transition-colors"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}
        {/* ================================================================== */}
        {/* ================================================================== */}

        {/* ==================== TRIGGER MONTHLY REPORT MODAL ==================== */}
        {showTriggerReportModal && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-6">
            <div
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
              onClick={() => !triggerReportLoading && setShowTriggerReportModal(false)}
            />
            <div className="relative bg-slate-900 border border-sky-500/30 w-full max-w-md rounded-3xl p-6 shadow-2xl">
              <div className="flex justify-between items-center mb-5">
                <div>
                  <h2 className="text-2xl font-black italic text-sky-400 uppercase tracking-tighter">
                    TRIGGER MONTHLY REPORT
                  </h2>
                  <p className="text-xs text-slate-400 font-mono">
                    Office branches — sends the monthly email for the month below
                  </p>
                </div>
                <button
                  onClick={() => !triggerReportLoading && setShowTriggerReportModal(false)}
                  className="text-slate-500 hover:text-white"
                >
                  <X size={24} />
                </button>
              </div>

              <label className="block text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2">
                Month
              </label>
              <input
                type="month"
                value={triggerReportMonth}
                onChange={(e) => setTriggerReportMonth(e.target.value)}
                disabled={triggerReportLoading}
                className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-3 text-base font-semibold text-sky-400 focus:border-sky-400 outline-none disabled:opacity-50"
              />
              <p className="mt-2 text-[11px] text-slate-500">
                A month still in progress reports up through today only — same as the regular cron run.
              </p>

              <div className="pt-5 mt-3 border-t border-white/10 flex items-center justify-end gap-3">
                <button
                  onClick={() => setShowTriggerReportModal(false)}
                  disabled={triggerReportLoading}
                  className="px-6 py-3 text-slate-400 hover:text-white font-black uppercase text-sm tracking-widest transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  onClick={handleTriggerMonthlyReport}
                  disabled={triggerReportLoading || !triggerReportMonth}
                  className="px-6 py-3 bg-sky-500 hover:bg-sky-400 disabled:opacity-50 disabled:cursor-not-allowed rounded-xl text-sm font-black uppercase tracking-widest text-slate-950 flex items-center gap-2 transition-all"
                >
                  <RefreshCw size={16} className={triggerReportLoading ? 'animate-spin' : ''} />
                  {triggerReportLoading ? 'Sending…' : 'Trigger Report'}
                </button>
              </div>
            </div>
          </div>
        )}
        {/* ================================================================== */}
        {/* ================================================================== */}

        {/* ==================== STANDALONE / LEGACY ADD PAYMENT MODAL ==================== */}
        {showAddStandalonePaymentModal && (
          <div className="fixed inset-0 z-[3100] flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
            <div className="bg-slate-900 border border-white/10 rounded-2xl w-full max-w-md p-6">
              <div className="flex justify-between items-center mb-4">
                <h2 className="text-lg font-black text-purple-400 uppercase tracking-tight">
                  ADD STANDALONE PAYMENT
                </h2>
                <button
                  onClick={() => setShowAddStandalonePaymentModal(false)}
                  className="text-slate-500 hover:text-white"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="space-y-4">
                {/* Customer Name */}
                <div>
                  <label className="text-xs font-black text-slate-400 mb-2 block">
                    CUSTOMER NAME
                  </label>
                  <input
                    type="text"
                    value={standalonePayment.customer_name}
                    onChange={(e) =>
                      setStandalonePayment({
                        ...standalonePayment,
                        customer_name: e.target.value,
                      })
                    }
                    className="w-full bg-slate-950 border border-white/10 rounded-2xl px-5 py-4 text-white outline-none"
                    placeholder="Enter customer name"
                  />
                </div>

                {/* PR# (Payment Receipt Number) - Dedicated field */}
                <div>
                  <label className="text-xs font-black text-slate-400 mb-2 block">
                    PR# (Payment Receipt Number)
                  </label>
                  <input
                    type="text"
                    value={standalonePayment.pr_number}
                    onChange={(e) =>
                      setStandalonePayment({
                        ...standalonePayment,
                        pr_number: e.target.value,
                      })
                    }
                    className="w-full bg-slate-950 border border-white/10 rounded-2xl px-5 py-4 text-xl font-mono outline-none focus:border-purple-400"
                    placeholder="Enter PR#"
                  />
                </div>

                {/* Payment Method */}
                <div>
                  <label className="text-xs font-black text-slate-400 mb-2 block">
                    PAYMENT METHOD
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      onClick={() =>
                        setStandalonePayment({
                          ...standalonePayment,
                          payment_method: 'CASH',
                        })
                      }
                      className={`py-3 rounded-xl font-bold text-sm ${
                        standalonePayment.payment_method === 'CASH'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                      }`}
                    >
                      CASH
                    </button>
                    <button
                      onClick={() =>
                        setStandalonePayment({
                          ...standalonePayment,
                          payment_method: 'CHEQUE',
                        })
                      }
                      className={`py-3 rounded-xl font-bold text-sm ${
                        standalonePayment.payment_method === 'CHEQUE'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                      }`}
                    >
                      CHEQUE
                    </button>
                    <button
                      onClick={() =>
                        setStandalonePayment({
                          ...standalonePayment,
                          payment_method: 'ONLINE',
                        })
                      }
                      className={`py-3 rounded-xl font-bold text-sm ${
                        standalonePayment.payment_method === 'ONLINE'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                      }`}
                    >
                      ONLINE
                    </button>
                  </div>
                </div>

                {/* Amount */}
                <div>
                  <label className="text-xs font-black text-slate-400 mb-2 block">
                    AMOUNT
                  </label>
                  <input
                    type="number"
                    value={standalonePayment.amount}
                    onChange={(e) =>
                      setStandalonePayment({
                        ...standalonePayment,
                        amount: parseFloat(e.target.value) || 0,
                      })
                    }
                    step="0.01"
                    className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-3 text-xl font-mono outline-none"
                    placeholder="0.00"
                  />
                </div>

                {/* Cheque Date */}
                {standalonePayment.payment_method === 'CHEQUE' && (
                  <div>
                    <label className="text-xs font-black text-slate-400 mb-2 block">
                      CHEQUE DATE
                    </label>
                    <input
                      type="date"
                      value={standalonePayment.cheque_date}
                      onChange={(e) =>
                        setStandalonePayment({
                          ...standalonePayment,
                          cheque_date: e.target.value,
                        })
                      }
                      className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-3"
                    />
                  </div>
                )}

                {/* Reference / Notes */}
                <div>
                  <label className="text-xs font-black text-slate-400 mb-2 block">
                    {standalonePayment.payment_method === 'ONLINE'
                      ? 'REFERENCE NUMBER / NOTES (required)'
                      : 'NOTES'}
                  </label>
                  <textarea
                    value={standalonePayment.notes}
                    onChange={(e) =>
                      setStandalonePayment({
                        ...standalonePayment,
                        notes: e.target.value,
                      })
                    }
                    className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-3 h-24 resize-none"
                    placeholder={
                      standalonePayment.payment_method === 'ONLINE'
                        ? 'Enter reference / transaction ID...'
                        : 'Additional notes...'
                    }
                  />
                </div>

                <button
                  onClick={handleAddStandalonePayment}
                  disabled={standalonePayment.amount <= 0}
                  className="w-full py-4 bg-purple-600 hover:bg-purple-500 disabled:bg-slate-700 text-white font-black text-sm uppercase tracking-widest rounded-xl"
                >
                  RECORD STANDALONE PAYMENT
                </button>
              </div>
            </div>
          </div>
        )}
        {/* Add Product Modal */}
        {showAddModal && (
          <div className="fixed inset-0 z- flex items-center justify-center p-6">
            <div
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
              onClick={() => setShowAddModal(false)}
            />
            <div className="relative bg-slate-900 border border-emerald-500/30 w-full max-w-md rounded-3xl p-8 shadow-2xl">
              <div className="flex justify-between items-center mb-6">
                <h2 className="text-xl font-black italic text-white uppercase tracking-tighter">
                  New_Product_Entry
                </h2>
                <button
                  onClick={() => setShowAddModal(false)}
                  className="text-slate-500 hover:text-white"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="space-y-4">
                {/* Product Name */}
                <input
                  type="text"
                  value={newProduct.name}
                  onChange={(e) =>
                    setNewProduct({ ...newProduct, name: e.target.value })
                  }
                  className="w-full bg-slate-950 border border-white/5 rounded-xl px-4 py-3 text-sm text-white outline-none focus:border-emerald-500/50 transition-colors"
                  placeholder="Product Name"
                />

                {/* Pricing Grid */}
                <div className="grid grid-cols-2 gap-4">
                  <input
                    type="number"
                    value={newProduct.cost || ''}
                    onChange={(e) =>
                      setNewProduct({
                        ...newProduct,
                        cost: parseFloat(e.target.value) || 0,
                      })
                    }
                    className="w-full bg-slate-950 border border-white/5 rounded-xl px-4 py-3 text-sm text-white outline-none"
                    placeholder="Cost Price"
                  />
                  <input
                    type="number"
                    value={newProduct.selling || ''}
                    onChange={(e) =>
                      setNewProduct({
                        ...newProduct,
                        selling: parseFloat(e.target.value) || 0,
                      })
                    }
                    className="w-full bg-slate-950 border border-white/5 rounded-xl px-4 py-3 text-sm text-white outline-none"
                    placeholder="Selling Price"
                  />
                </div>

                {/* MANDATORY TYPE SELECTION */}
                <div className="space-y-2">
                  <div className="flex justify-between items-center">
                    <label className="text-[10px] font-black text-slate-500 uppercase tracking-[0.2em]">
                      Classification_Required
                    </label>
                    {!newProduct.type && (
                      <span className="text-[9px] text-red-500 font-bold animate-pulse">
                        * SELECT TYPE
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2 p-1 bg-slate-950 rounded-xl border border-white/5">
                    {['GENERIC', 'BRANDED'].map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() =>
                          setNewProduct({ ...newProduct, type: t })
                        }
                        className={`py-3 rounded-lg text-[10px] font-black transition-all ${
                          newProduct.type === t
                            ? t === 'GENERIC'
                              ? 'bg-blue-600 text-white shadow-lg'
                              : 'bg-amber-600 text-white shadow-lg'
                            : 'text-slate-600 hover:text-slate-400'
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                </div>

                {/* SUBMIT BUTTON - Disabled if no name or no type */}
                <button
                  disabled={!newProduct.name || !newProduct.type}
                  onClick={handleRegisterProduct}
                  className={`w-full py-4 rounded-xl text-sm font-black uppercase tracking-widest mt-4 transition-all ${
                    newProduct.name && newProduct.type
                      ? 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-xl shadow-emerald-500/20'
                      : 'bg-slate-800 text-slate-600 cursor-not-allowed opacity-50'
                  }`}
                >
                  {newProduct.type
                    ? 'Execute Registration'
                    : 'Complete Form to Register'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Compact & Mobile-Friendly Price Calibration Modal */}
        {showPriceModal && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <div
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
              onClick={() => {
                setShowPriceModal(false);
                refreshInventoryState();
              }}
            />
            <div className="relative bg-slate-900 border border-blue-500/30 w-full max-w-md rounded-3xl p-5 shadow-2xl">
              <div className="flex justify-between items-center mb-4">
                <h2 className="text-base font-black italic text-white uppercase tracking-tight">
                  Price Calibration
                </h2>
                <button
                  onClick={() => {
                    setShowPriceModal(false);
                    refreshInventoryState();
                  }}
                  className="text-slate-500 hover:text-white p-1"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="space-y-4">
                {/* Search */}
                <div className="relative">
                  <Search
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                    size={15}
                  />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="w-full bg-slate-950 border border-white/5 rounded-xl pl-10 pr-4 py-3 text-sm text-white outline-none"
                    placeholder="Search product..."
                  />
                </div>

                {/* Search Results */}
                {!selectedProduct && searchResults.length > 0 && (
                  <div className="bg-slate-950 border border-white/5 rounded-xl overflow-hidden max-h-44 overflow-y-auto">
                    {searchResults.map((p) => (
                      <button
                        key={p.id}
                        onClick={() => {
                          setSelectedProduct(p);
                          setUpdatePrices({
                            cost: Number(p.buy_cost || 0),
                            selling: Number(p.price || 0),
                            type: (
                              p.item_type ||
                              p.type ||
                              'GENERIC'
                            ).toUpperCase(),
                          });
                        }}
                        className="w-full px-4 py-3 text-left border-b border-white/5 hover:bg-blue-500/10 group"
                      >
                        <div className="flex justify-between items-center">
                          <span className="text-sm font-medium text-slate-200 line-clamp-1">
                            {p.item_name}
                          </span>
                          <span className="text-xs text-emerald-400 whitespace-nowrap ml-2">
                            Stock: {p.stock}
                          </span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {/* Form */}
                {selectedProduct && (
                  <div className="space-y-4">
                    {/* Product Name */}
                    <div className="text-center">
                      <p className="font-semibold text-white text-base leading-tight">
                        {selectedProduct.item_name}
                      </p>
                    </div>

                    {/* Buy Cost - Locked */}
                    <div className="bg-slate-950 border border-amber-500/30 rounded-2xl p-4 text-center">
                      <p className="text-[9px] font-black text-amber-400 uppercase tracking-widest">
                        BUY COST (LOCKED)
                      </p>
                      <p className="text-2xl font-black text-amber-400 mt-1">
                        ₱{Number(updatePrices.cost).toFixed(2)}
                      </p>
                    </div>

                    {/* Selling Price */}
                    <div>
                      <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest block mb-1">
                        New Selling Price
                      </label>
                      <input
                        type="number"
                        value={updatePrices.selling}
                        onChange={(e) =>
                          setUpdatePrices({
                            ...updatePrices,
                            selling: parseFloat(e.target.value) || 0,
                          })
                        }
                        className="w-full bg-slate-950 border border-white/5 rounded-xl px-4 py-3 text-lg font-semibold text-white outline-none focus:border-emerald-500"
                        placeholder="0.00"
                      />
                    </div>

                    {/* Classification */}
                    <div>
                      <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest block mb-1">
                        Classification
                      </label>
                      <select
                        value={updatePrices.type}
                        onChange={(e) =>
                          setUpdatePrices({
                            ...updatePrices,
                            type: e.target.value,
                          })
                        }
                        className="w-full bg-slate-950 border border-white/5 rounded-xl px-4 py-3 text-sm font-medium text-white outline-none focus:border-emerald-500"
                      >
                        <option value="GENERIC">GENERIC</option>
                        <option value="BRANDED">BRANDED</option>
                      </select>
                    </div>

                    {/* Suggested Markup + Warning - Matching NewPurchaseOrder Logic */}
                    <div className="bg-emerald-500/5 border border-emerald-500/30 rounded-2xl p-4">
                      <p className="text-xs font-black text-emerald-400 uppercase tracking-widest mb-1">
                        Suggested Markup
                      </p>

                      {(() => {
                        const suggestedMarkup = calculateMarkup(
                          updatePrices.type,
                          selectedProduct?.item_name,
                          selectedBranch?.is_office_use,
                          selectedBranch?.generic_markup,
                          selectedBranch?.branded_markup
                        );
                        const suggestedPrice = Math.ceil(
                          updatePrices.cost * (1 + suggestedMarkup / 100)
                        );

                        return (
                          <>
                            <p className="text-xl font-black text-emerald-400">
                              {suggestedMarkup}%
                            </p>
                            <p className="text-xs text-slate-300 mt-1">
                              Suggested Price: ₱{suggestedPrice}
                            </p>

                            {updatePrices.selling > 0 && (
                              <div
                                className={`mt-3 p-3 rounded-xl text-xs border ${
                                  updatePrices.selling >= suggestedPrice
                                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                                    : 'bg-red-500/10 border-red-500/30 text-red-400'
                                }`}
                              >
                                {updatePrices.selling >= suggestedPrice
                                  ? '✓ Healthy margin'
                                  : '⚠️ Selling price is too low (below suggested markup)'}
                              </div>
                            )}
                          </>
                        );
                      })()}
                    </div>

                    <button
                      onClick={handleUpdatePrice}
                      className="w-full py-4 bg-blue-600 hover:bg-blue-500 rounded-2xl text-sm font-black uppercase tracking-widest text-white"
                    >
                      Update Selling Price Only
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Secure Reset Modal */}
        {showResetAuth && (
          <div className="fixed inset-0 z-[150] flex items-center justify-center p-6">
            <div
              className="absolute inset-0 bg-black/90 backdrop-blur-md"
              onClick={() => setShowResetAuth(false)}
            />
            <div className="relative bg-slate-900 border border-red-500/30 w-full max-w-md rounded-3xl p-8 shadow-2xl">
              <div className="flex justify-between items-center mb-6">
                <h2 className="text-xl font-black italic text-red-500 uppercase tracking-tighter">
                  Manager_Auth_Required
                </h2>
                <button
                  onClick={() => setShowResetAuth(false)}
                  className="text-slate-500 hover:text-white"
                >
                  <X size={20} />
                </button>
              </div>
              <p className="text-[10px] text-slate-400 uppercase font-bold mb-6">
                Wiping Data for:{' '}
                <span className="text-white">{selectedBranch.branch_name}</span>
              </p>
              <div className="space-y-4">
                <input
                  type="email"
                  placeholder="MANAGER EMAIL"
                  value={authDetails.email}
                  onChange={(e) =>
                    setAuthDetails({ ...authDetails, email: e.target.value })
                  }
                  className="w-full bg-slate-950 border border-white/5 rounded-xl px-4 py-3 text-sm text-white outline-none"
                />
                <input
                  type="password"
                  placeholder="MANAGER PASSWORD"
                  value={authDetails.password}
                  onChange={(e) =>
                    setAuthDetails({ ...authDetails, password: e.target.value })
                  }
                  className="w-full bg-slate-950 border border-white/5 rounded-xl px-4 py-3 text-sm text-white outline-none"
                />
                <button
                  onClick={handleSecureReset}
                  disabled={isWiping}
                  className="w-full py-4 bg-red-600 hover:bg-red-500 rounded-xl text-sm font-black uppercase text-white mt-4"
                >
                  {isWiping ? 'Wiping Node...' : 'Confirm Node Reset'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== MERGE PRODUCT MODAL ==================== */}
        {showMergeModal && (
          <div className="fixed inset-0 z-[110] flex items-center justify-center p-6">
            <div
              className="absolute inset-0 bg-black/80 backdrop-blur-sm"
              onClick={() => {
                setShowMergeModal(false);
                resetMergeState();
              }}
            />
            <div className="relative bg-slate-900 border border-purple-500/30 w-full max-w-4xl rounded-3xl p-8 shadow-2xl max-h-[95vh] overflow-auto">
              <div className="flex justify-between items-center mb-8">
                <div>
                  <h2 className="text-3xl font-black italic text-purple-400 uppercase tracking-tighter">
                    Merge Products
                  </h2>
                  <p className="text-slate-400 text-sm">
                    Combine duplicates • Transfer all history
                  </p>
                </div>
                <button
                  onClick={() => {
                    setShowMergeModal(false);
                    resetMergeState();
                  }}
                  className="text-slate-400 hover:text-white"
                >
                  <X size={28} />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-8">
                {/* TARGET - KEEP THIS */}
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-emerald-400 font-black uppercase text-xs tracking-widest">
                    <CheckCircle2 size={16} /> KEEP THIS PRODUCT (Target)
                  </div>
                  <div className="relative">
                    <Search
                      className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400"
                      size={18}
                    />
                    <input
                      type="text"
                      value={mergeSearchTermTarget}
                      onChange={(e) => setMergeSearchTermTarget(e.target.value)}
                      className="w-full bg-slate-950 border border-emerald-500/30 rounded-3xl pl-12 py-4 text-white outline-none focus:border-emerald-400"
                      placeholder="Search target product..."
                    />
                  </div>

                  {mergeSearchResultsTarget.length > 0 && !targetProduct && (
                    <div className="max-h-64 overflow-auto bg-slate-950 border border-white/10 rounded-3xl">
                      {mergeSearchResultsTarget.map((p) => (
                        <button
                          key={p.id}
                          onClick={() => setTargetProduct(p)}
                          className="w-full text-left px-6 py-4 hover:bg-emerald-500/10 border-b border-white/5 flex justify-between items-center"
                        >
                          <span className="font-medium">{p.item_name}</span>
                          <span className="text-emerald-400 text-sm">
                            Stock: {p.stock}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {targetProduct && (
                    <div className="p-6 bg-emerald-950/60 border border-emerald-400/30 rounded-3xl">
                      <p className="font-bold text-lg">
                        {targetProduct.item_name}
                      </p>
                      <p className="text-emerald-400">
                        Stock:{' '}
                        <span className="font-mono">{targetProduct.stock}</span>
                      </p>
                      <button
                        onClick={() => setTargetProduct(null)}
                        className="text-xs text-red-400 mt-4 underline"
                      >
                        Change Target
                      </button>
                    </div>
                  )}
                </div>

                {/* SOURCE - MERGE AWAY */}
                <div className="space-y-4">
                  <div className="flex items-center gap-2 text-red-400 font-black uppercase text-xs tracking-widest">
                    <X size={16} /> MERGE THIS AWAY (Source)
                  </div>
                  {/* Mirror the target column but with red theme and source states */}
                  <div className="relative">
                    <Search
                      className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400"
                      size={18}
                    />
                    <input
                      type="text"
                      value={mergeSearchTermSource}
                      onChange={(e) => setMergeSearchTermSource(e.target.value)}
                      className="w-full bg-slate-950 border border-red-500/30 rounded-3xl pl-12 py-4 text-white outline-none focus:border-red-400"
                      placeholder="Search source product..."
                    />
                  </div>

                  {mergeSearchResultsSource.length > 0 && !sourceProduct && (
                    <div className="max-h-64 overflow-auto bg-slate-950 border border-white/10 rounded-3xl">
                      {mergeSearchResultsSource.map((p) => (
                        <button
                          key={p.id}
                          onClick={() => setSourceProduct(p)}
                          className="w-full text-left px-6 py-4 hover:bg-red-500/10 border-b border-white/5 flex justify-between items-center"
                        >
                          <span className="font-medium">{p.item_name}</span>
                          <span className="text-red-400 text-sm">
                            Stock: {p.stock}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {sourceProduct && (
                    <div className="p-6 bg-red-950/60 border border-red-400/30 rounded-3xl">
                      <p className="font-bold text-lg">
                        {sourceProduct.item_name}
                      </p>
                      <p className="text-red-400">
                        Stock:{' '}
                        <span className="font-mono">{sourceProduct.stock}</span>
                      </p>
                      <button
                        onClick={() => setSourceProduct(null)}
                        className="text-xs text-red-400 mt-4 underline"
                      >
                        Change Source
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Merge Confirmation */}
              {sourceProduct && targetProduct && (
                <div className="mt-10 p-8 border border-amber-400/30 bg-amber-500/5 rounded-3xl text-center">
                  <p className="text-amber-400 font-black text-lg mb-2">
                    FINAL STEP
                  </p>
                  <p className="text-slate-300">
                    Transfer{' '}
                    <span className="font-mono text-amber-400">
                      {sourceProduct.stock}
                    </span>{' '}
                    stock and reassign all history from
                    <span className="font-semibold text-red-400">
                      {' '}
                      {sourceProduct.item_name}
                    </span>{' '}
                    →{' '}
                    <span className="font-semibold text-emerald-400">
                      {targetProduct.item_name}
                    </span>
                  </p>
                  <button
                    onClick={handleMergeProducts}
                    disabled={isMerging}
                    className="mt-8 w-full py-6 bg-gradient-to-r from-red-600 to-purple-600 hover:from-red-500 hover:to-purple-500 text-white font-black text-xl rounded-3xl transition-all disabled:opacity-50"
                  >
                    {isMerging ? 'MERGING...' : 'CONFIRM PERMANENT MERGE'}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
        {/* ==================== UPCOMING RECEIVABLES (PDC) MODAL ==================== */}
        {showUpcomingModal &&
          isAdmin &&
          selectedBranch?.is_office_use &&
          (() => {
            const today = new Date().toISOString().split('T')[0];
            const peso = (n: number) =>
              `₱${n.toLocaleString(undefined, {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}`;
            const daysUntil = (d: string) =>
              Math.round((Date.parse(d) - Date.parse(today)) / 86400000);
            const total = upcomingCheques.reduce(
              (s: number, p: any) => s + Number(p.amount || 0),
              0
            );
            const next7Total = upcomingCheques
              .filter((p: any) => daysUntil(p.cheque_date) <= 7)
              .reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
            return (
              <div className="fixed inset-0 z-[3000] flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
                <div className="bg-slate-900 border border-white/10 rounded-2xl w-full max-w-5xl max-h-[85vh] flex flex-col p-6">
                  <div className="flex flex-wrap justify-between items-start gap-3 mb-4">
                    <div>
                      <h2 className="text-lg font-black text-purple-400 uppercase tracking-tight">
                        📅 Upcoming Receivables (PDC)
                      </h2>
                      <p className="text-[10px] text-slate-400 uppercase tracking-widest mt-0.5">
                        {selectedBranch?.branch_name} — cheques dated after{' '}
                        {today}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-black">
                      <span className="px-3 py-1 rounded-xl bg-slate-950 border border-white/10">
                        <span className="text-slate-400">CHEQUES</span>{' '}
                        <span className="text-white">
                          {upcomingCheques.length}
                        </span>
                      </span>
                      <span className="px-3 py-1 rounded-xl bg-slate-950 border border-white/10">
                        <span className="text-amber-400">NEXT 7 DAYS</span>{' '}
                        <span className="text-white">{peso(next7Total)}</span>
                      </span>
                      <span className="px-3 py-1 rounded-xl bg-slate-950 border border-white/10">
                        <span className="text-purple-400">ALL PDC</span>{' '}
                        <span className="text-white">{peso(total)}</span>
                      </span>
                      <button
                        onClick={() =>
                          selectedBranch?.id &&
                          fetchUpcomingCheques(selectedBranch.id)
                        }
                        disabled={upcomingLoading}
                        title="Refresh"
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white"
                      >
                        <RefreshCw
                          size={12}
                          className={upcomingLoading ? 'animate-spin' : ''}
                        />
                      </button>
                      <button
                        onClick={() => setShowUpcomingModal(false)}
                        className="text-slate-400 hover:text-white ml-1"
                      >
                        <X size={20} />
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 overflow-auto">
                    <table className="w-full text-xs">
                      <thead className="sticky top-0 bg-slate-950">
                        <tr className="text-left text-[10px] font-black uppercase tracking-widest text-slate-400">
                          <th className="px-3 py-2 whitespace-nowrap">
                            Cheque Date
                          </th>
                          <th className="px-3 py-2 whitespace-nowrap">Due In</th>
                          <th className="px-3 py-2">Client</th>
                          <th className="px-3 py-2">SO#</th>
                          <th className="px-3 py-2">PR#</th>
                          <th className="px-3 py-2">Ref / Notes</th>
                          <th className="px-3 py-2 whitespace-nowrap">
                            Input By
                          </th>
                          <th className="px-3 py-2">Recorded</th>
                          <th className="px-3 py-2 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/10">
                        {upcomingCheques.length === 0 ? (
                          <tr>
                            <td
                              colSpan={9}
                              className="px-3 py-8 text-center text-slate-400"
                            >
                              {upcomingLoading
                                ? 'Loading...'
                                : 'No post-dated cheques.'}
                            </td>
                          </tr>
                        ) : (
                          upcomingCheques.map((p: any) => {
                            const days = daysUntil(p.cheque_date);
                            return (
                              <tr key={p.id} className="hover:bg-slate-900">
                                <td className="px-3 py-1.5 font-mono font-bold text-purple-400 whitespace-nowrap">
                                  {p.cheque_date}
                                </td>
                                <td
                                  className={`px-3 py-1.5 font-bold whitespace-nowrap ${
                                    days <= 7
                                      ? 'text-amber-400'
                                      : 'text-slate-300'
                                  }`}
                                >
                                  {days === 1 ? 'Tomorrow' : `${days} days`}
                                </td>
                                <td className="px-3 py-1.5 font-bold text-slate-200 whitespace-nowrap">
                                  {p.orders?.client_name ||
                                    p.customer_name ||
                                    'LEGACY PAYMENT'}
                                </td>
                                <td className="px-3 py-1.5 font-mono text-amber-400 whitespace-nowrap">
                                  {p.orders?.order_number || '—'}
                                </td>
                                <td className="px-3 py-1.5 font-mono text-slate-300 whitespace-nowrap">
                                  {p.pr_number || '—'}
                                </td>
                                <td
                                  className="px-3 py-1.5 text-slate-300 max-w-[220px] truncate"
                                  title={p.notes || ''}
                                >
                                  {p.notes || '—'}
                                </td>
                                <td className="px-3 py-1.5 text-slate-200 whitespace-nowrap">
                                  {p.created_by_name || p.created_by || '—'}
                                </td>
                                <td className="px-3 py-1.5 font-mono text-slate-400 whitespace-nowrap">
                                  {p.report_date || '—'}
                                </td>
                                <td className="px-3 py-1.5 text-right font-mono font-bold text-white whitespace-nowrap">
                                  {peso(Number(p.amount || 0))}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            );
          })()}

        {/* COLLECTION PAYMENT MODAL */}
        {showCollectionModal && selectedCollectionOrder && (
          <div className="fixed inset-0 z-[3000] flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
            <div className="bg-slate-900 border border-white/10 rounded-2xl w-full max-w-md p-6">
              <div className="flex justify-between items-center mb-4">
                <h2 className="text-lg font-black text-white uppercase tracking-tight">
                  COLLECT PAYMENT
                </h2>
                <button
                  onClick={() => {
                    setShowCollectionModal(false);
                    setIsSubmittingPayment(false);
                  }}
                  className="text-slate-500 hover:text-white"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="mb-6">
                <p className="text-sm font-bold">
                  {selectedCollectionOrder.order_number}
                </p>
                <p className="text-slate-400">
                  {selectedCollectionOrder.client_name}
                </p>
                <p className="text-emerald-400 font-bold mt-2">
                  Current Balance: ₱
                  {Number(
                    selectedCollectionOrder.remaining_balance || 0
                  ).toLocaleString()}
                </p>

                {/* PAY FULL BUTTON */}
                <button
                  onClick={() => {
                    const balance = Number(
                      selectedCollectionOrder.remaining_balance || 0
                    );
                    const rounded = parseFloat(balance.toFixed(2));
                    setPaymentAmount(rounded);
                  }}
                  className="mt-4 w-full py-3 bg-emerald-600 hover:bg-emerald-500 text-white font-black text-sm uppercase tracking-widest rounded-xl shadow-lg transition-all active:scale-[0.98]"
                >
                  💰 PAY FULL BALANCE
                </button>
              </div>

              <div className="space-y-4">
                {/* PR# INPUT */}
                <div className="mb-6">
                  <label className="block text-xs font-black text-slate-400 mb-2">
                    PR# (Payment Receipt Number)
                  </label>
                  <input
                    type="text"
                    value={prNumberInput}
                    onChange={(e) => setPrNumberInput(e.target.value)}
                    className="w-full bg-slate-950 border border-white/10 rounded-2xl px-5 py-4 text-xl font-mono outline-none focus:border-purple-400"
                    placeholder="Enter PR#"
                    autoFocus
                  />
                </div>

                {/* Payment Method - 3 options */}
                <div>
                  <label className="text-xs font-black text-slate-500 block mb-2">
                    PAYMENT METHOD
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      onClick={() => setPaymentMethodModal('CASH')}
                      className={`py-3 rounded-xl font-bold text-sm transition-all ${
                        paymentMethodModal === 'CASH'
                          ? 'bg-emerald-600 text-white shadow-inner'
                          : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                      }`}
                    >
                      CASH
                    </button>
                    <button
                      onClick={() => setPaymentMethodModal('CHEQUE')}
                      className={`py-3 rounded-xl font-bold text-sm transition-all ${
                        paymentMethodModal === 'CHEQUE'
                          ? 'bg-emerald-600 text-white shadow-inner'
                          : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                      }`}
                    >
                      CHEQUE
                    </button>
                    <button
                      onClick={() => setPaymentMethodModal('ONLINE')}
                      className={`py-3 rounded-xl font-bold text-sm transition-all ${
                        paymentMethodModal === 'ONLINE'
                          ? 'bg-emerald-600 text-white shadow-inner'
                          : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                      }`}
                    >
                      ONLINE
                    </button>
                  </div>
                </div>

                {/* Amount */}
                <div>
                  <label className="text-xs font-black text-slate-500 block mb-2">
                    PAYMENT AMOUNT
                  </label>
                  <input
                    type="number"
                    value={paymentAmount}
                    onChange={(e) =>
                      setPaymentAmount(parseFloat(e.target.value) || 0)
                    }
                    step="0.01"
                    className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-3 text-xl font-mono outline-none"
                    placeholder="0.00"
                  />
                </div>

                {/* Cheque Date - only for CHEQUE */}
                {paymentMethodModal === 'CHEQUE' && (
                  <div>
                    <label className="text-xs font-black text-slate-500 block mb-2">
                      CHEQUE DATE{' '}
                      <span className="text-red-400">*required</span>
                    </label>
                    <input
                      type="date"
                      value={chequeDateModal}
                      min={
                        selectedCollectionOrder.created_date_pht?.slice(0, 10) ||
                        undefined
                      }
                      onChange={(e) => setChequeDateModal(e.target.value)}
                      className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-3"
                    />
                    {getChequeDateError(
                      chequeDateModal,
                      selectedCollectionOrder.created_date_pht
                    ) && (
                      <p className="text-[11px] font-bold text-red-400 mt-2">
                        ⚠️{' '}
                        {getChequeDateError(
                          chequeDateModal,
                          selectedCollectionOrder.created_date_pht
                        )}
                      </p>
                    )}
                  </div>
                )}

                {/* REFERENCE / NOTES - now clearly labeled as Reference for ONLINE */}
                <div>
                  <label className="block text-xs font-black text-slate-400 mb-2">
                    {paymentMethodModal === 'ONLINE'
                      ? 'REFERENCE NUMBER / NOTES (required)'
                      : 'REFERENCE / NOTES'}
                  </label>
                  <textarea
                    value={collectionNotes}
                    onChange={(e) => setCollectionNotes(e.target.value)}
                    className="w-full bg-slate-950 border border-white/10 rounded-xl px-4 py-3 h-24 resize-none"
                    placeholder={
                      paymentMethodModal === 'ONLINE'
                        ? 'Enter reference number, transaction ID, or notes...'
                        : 'Additional notes...'
                    }
                  />
                </div>

                <button
                  onClick={handleCollectPayment}
                  disabled={
                    (paymentAmount <= 0 &&
                      Number(selectedCollectionOrder?.remaining_balance || 0) >
                        0) ||
                    isSubmittingPayment ||
                    (paymentMethodModal === 'CHEQUE' && !chequeDateModal) ||
                    (paymentMethodModal === 'CHEQUE' &&
                      !!getChequeDateError(
                        chequeDateModal,
                        selectedCollectionOrder?.created_date_pht
                      ))
                  }
                  className="w-full py-4 bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-700 text-white font-black text-sm uppercase tracking-widest rounded-xl"
                >
                  {isSubmittingPayment ? 'RECORDING...' : 'RECORD PAYMENT'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== UPDATE CLIENTS MODAL ==================== */}
        {showUpdateClientsModal && (
          <div className="fixed inset-0 z-[3200] flex items-center justify-center bg-slate-950/90 backdrop-blur-sm p-4">
            <div className="bg-slate-900 border border-amber-500/20 rounded-3xl w-full max-w-4xl max-h-[90vh] flex flex-col">
              {/* Header */}
              <div className="flex justify-between items-center px-6 py-5 border-b border-white/10">
                <div>
                  <h2 className="text-xl font-black text-amber-400 uppercase tracking-tight">
                    Update Clients
                  </h2>
                  <p className="text-[10px] text-slate-500 uppercase tracking-widest mt-0.5">
                    {selectedBranch?.branch_name} — {clientsList.length} client
                    {clientsList.length !== 1 ? 's' : ''}
                  </p>
                </div>
                <button
                  onClick={() => {
                    setShowUpdateClientsModal(false);
                    setEditingClient(null);
                    setClientForm({});
                  }}
                  className="text-slate-400 hover:text-white"
                >
                  <X size={22} />
                </button>
              </div>

              {/* Body */}
              <div className="flex-1 overflow-auto p-6">
                {clientsLoading ? (
                  <div className="text-center py-16 text-slate-500 text-sm">
                    Loading clients...
                  </div>
                ) : clientsList.length === 0 ? (
                  <div className="text-center py-16 text-slate-500 text-sm">
                    No clients found for this branch.
                  </div>
                ) : editingClient ? (
                  /* ── EDIT FORM ── */
                  <div className="space-y-6 max-w-2xl mx-auto">
                    <div className="flex items-center gap-3 mb-2">
                      <button
                        onClick={() => {
                          setEditingClient(null);
                          setClientForm({});
                        }}
                        className="text-slate-400 hover:text-white text-xs font-black uppercase tracking-widest"
                      >
                        ← Back
                      </button>
                      <span className="text-slate-600">|</span>
                      <span className="text-sm font-black text-white uppercase">
                        {editingClient.client_name}
                      </span>
                    </div>

                    {/* Read-only info strip */}
                    <div className="grid grid-cols-2 gap-3 p-4 bg-slate-950 rounded-2xl border border-white/5">
                      <div>
                        <p className="text-[9px] font-black text-slate-600 uppercase tracking-widest">
                          Pending Collection
                        </p>
                        <p className="text-sm font-mono text-amber-400 mt-0.5">
                          ₱
                          {Number(
                            editingClient.pending_collection || 0
                          ).toLocaleString()}
                        </p>
                      </div>
                      <div>
                        <p className="text-[9px] font-black text-slate-600 uppercase tracking-widest">
                          Total Orders
                        </p>
                        <p className="text-sm font-mono text-slate-300 mt-0.5">
                          {editingClient.total_orders || 0}
                        </p>
                      </div>
                    </div>

                    {/* Office Account Toggle */}
                    <div className="flex items-center justify-between p-4 bg-slate-950 rounded-2xl border border-white/10">
                      <div>
                        <p className="text-sm font-black text-white uppercase tracking-wide">
                          Office Account
                        </p>
                        <p className="text-[10px] text-slate-500 mt-0.5">
                          Orders from this client are tagged as OTHERS in
                          reports
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setClientForm({
                            ...clientForm,
                            is_office_account: !clientForm.is_office_account,
                          })
                        }
                        className={`relative w-14 h-7 rounded-full transition-all duration-200 ${
                          clientForm.is_office_account
                            ? 'bg-amber-500'
                            : 'bg-slate-700'
                        }`}
                      >
                        <span
                          className={`absolute top-1 w-5 h-5 bg-white rounded-full shadow transition-all duration-200 ${
                            clientForm.is_office_account ? 'left-8' : 'left-1'
                          }`}
                        />
                      </button>
                    </div>

                    {/* Editable fields */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="md:col-span-2">
                        <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1.5">
                          Client Name *
                        </label>
                        <input
                          type="text"
                          value={clientForm.client_name ?? ''}
                          onChange={(e) =>
                            setClientForm({
                              ...clientForm,
                              client_name: e.target.value,
                            })
                          }
                          className="w-full bg-slate-950 border border-white/10 focus:border-amber-500 rounded-xl px-4 py-3 text-sm outline-none transition-colors"
                        />
                      </div>

                      <div>
                        <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1.5">
                          Owner / Contact Person
                        </label>
                        <input
                          type="text"
                          value={clientForm.owner ?? ''}
                          onChange={(e) =>
                            setClientForm({
                              ...clientForm,
                              owner: e.target.value,
                            })
                          }
                          className="w-full bg-slate-950 border border-white/10 focus:border-amber-500 rounded-xl px-4 py-3 text-sm outline-none transition-colors"
                        />
                      </div>

                      <div>
                        <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1.5">
                          Birthday
                        </label>
                        <input
                          type="date"
                          value={clientForm.birthday ?? ''}
                          onChange={(e) =>
                            setClientForm({
                              ...clientForm,
                              birthday: e.target.value,
                            })
                          }
                          className="w-full bg-slate-950 border border-white/10 focus:border-amber-500 rounded-xl px-4 py-3 text-sm outline-none transition-colors"
                        />
                      </div>

                      <div>
                        <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1.5">
                          Phone
                        </label>
                        <input
                          type="text"
                          value={clientForm.phone ?? ''}
                          onChange={(e) =>
                            setClientForm({
                              ...clientForm,
                              phone: e.target.value,
                            })
                          }
                          className="w-full bg-slate-950 border border-white/10 focus:border-amber-500 rounded-xl px-4 py-3 text-sm outline-none transition-colors"
                          placeholder="+63..."
                        />
                      </div>

                      <div>
                        <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1.5">
                          Email
                        </label>
                        <input
                          type="email"
                          value={clientForm.email ?? ''}
                          onChange={(e) =>
                            setClientForm({
                              ...clientForm,
                              email: e.target.value,
                            })
                          }
                          className="w-full bg-slate-950 border border-white/10 focus:border-amber-500 rounded-xl px-4 py-3 text-sm outline-none transition-colors"
                          placeholder="email@example.com"
                        />
                      </div>

                      <div>
                        <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1.5">
                          Allowed Terms
                        </label>
                        <input
                          type="text"
                          value={clientForm.allowed_terms ?? ''}
                          onChange={(e) =>
                            setClientForm({
                              ...clientForm,
                              allowed_terms: e.target.value,
                            })
                          }
                          className="w-full bg-slate-950 border border-white/10 focus:border-amber-500 rounded-xl px-4 py-3 text-sm outline-none transition-colors"
                          placeholder="e.g. 30 days, COD"
                        />
                      </div>

                      <div>
                        <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1.5">
                          Assigned Agent
                        </label>
                        <input
                          type="text"
                          value={clientForm.agent ?? ''}
                          onChange={(e) =>
                            setClientForm({
                              ...clientForm,
                              agent: e.target.value,
                            })
                          }
                          className="w-full bg-slate-950 border border-white/10 focus:border-amber-500 rounded-xl px-4 py-3 text-sm outline-none transition-colors"
                        />
                      </div>

                      <div>
                        <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1.5">
                          Average Order (₱)
                        </label>
                        <input
                          type="number"
                          value={clientForm.average_order ?? 0}
                          onChange={(e) =>
                            setClientForm({
                              ...clientForm,
                              average_order: e.target.value,
                            })
                          }
                          className="w-full bg-slate-950 border border-white/10 focus:border-amber-500 rounded-xl px-4 py-3 text-sm outline-none transition-colors font-mono"
                          min="0"
                        />
                      </div>

                      <div>
                        <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1.5">
                          Monthly Order (₱)
                        </label>
                        <input
                          type="number"
                          value={clientForm.monthly_order ?? 0}
                          onChange={(e) =>
                            setClientForm({
                              ...clientForm,
                              monthly_order: e.target.value,
                            })
                          }
                          className="w-full bg-slate-950 border border-white/10 focus:border-amber-500 rounded-xl px-4 py-3 text-sm outline-none transition-colors font-mono"
                          min="0"
                        />
                      </div>

                      <div className="md:col-span-2">
                        <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1.5">
                          Address
                        </label>
                        <input
                          type="text"
                          value={clientForm.address ?? ''}
                          onChange={(e) =>
                            setClientForm({
                              ...clientForm,
                              address: e.target.value,
                            })
                          }
                          className="w-full bg-slate-950 border border-white/10 focus:border-amber-500 rounded-xl px-4 py-3 text-sm outline-none transition-colors"
                        />
                      </div>

                      <div className="md:col-span-2">
                        <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1.5">
                          Notes
                        </label>
                        <textarea
                          value={clientForm.notes ?? ''}
                          onChange={(e) =>
                            setClientForm({
                              ...clientForm,
                              notes: e.target.value,
                            })
                          }
                          rows={3}
                          className="w-full bg-slate-950 border border-white/10 focus:border-amber-500 rounded-xl px-4 py-3 text-sm outline-none transition-colors resize-none"
                        />
                      </div>
                    </div>

                    <div className="flex gap-3 pt-2">
                      <button
                        onClick={() => {
                          setEditingClient(null);
                          setClientForm({});
                        }}
                        className="flex-1 py-4 bg-slate-800 hover:bg-slate-700 text-white font-bold rounded-2xl text-sm"
                      >
                        CANCEL
                      </button>
                      <button
                        onClick={handleSaveClient}
                        disabled={
                          isSavingClient || !clientForm.client_name?.trim()
                        }
                        className="flex-1 py-4 bg-amber-500 hover:bg-amber-400 disabled:bg-slate-700 text-black font-black rounded-2xl text-sm uppercase tracking-widest transition-all"
                      >
                        {isSavingClient ? 'SAVING...' : 'SAVE CHANGES'}
                      </button>
                    </div>
                  </div>
                ) : (
                  /* ── CLIENT LIST ── */
                  <div className="space-y-2">
                    {clientsList.map((client: any) => (
                      <button
                        key={client.id}
                        onClick={() => {
                          setEditingClient(client);
                          setClientForm({
                            client_name: client.client_name || '',
                            owner: client.owner || '',
                            birthday: client.birthday || '',
                            allowed_terms: client.allowed_terms || '',
                            average_order: client.average_order || 0,
                            monthly_order: client.monthly_order || 0,
                            agent: client.agent || '',
                            phone: client.phone || '',
                            address: client.address || '',
                            email: client.email || '',
                            notes: client.notes || '',
                            is_office_account:
                              client.is_office_account || false,
                          });
                        }}
                        className="w-full flex items-center justify-between p-4 bg-slate-950 border border-white/5 hover:border-amber-500/40 rounded-2xl transition-all text-left group"
                      >
                        <div className="flex items-center gap-4">
                          <div className="w-9 h-9 rounded-xl bg-amber-500/10 flex items-center justify-center text-amber-400 font-black text-sm">
                            {(client.client_name || '?')[0].toUpperCase()}
                          </div>
                          <div>
                            <p className="text-sm font-black text-white">
                              {client.client_name}
                            </p>
                            <p className="text-[10px] text-slate-500 mt-0.5">
                              {[client.owner, client.phone]
                                .filter(Boolean)
                                .join(' · ') || 'No contact info'}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          {client.is_office_account && (
                            <span className="text-[9px] font-black px-2 py-0.5 bg-amber-500/10 text-amber-400 rounded-full uppercase">
                              Office
                            </span>
                          )}
                          {client.pending_collection > 0 && (
                            <span className="text-[9px] font-mono text-red-400">
                              ₱
                              {Number(
                                client.pending_collection
                              ).toLocaleString()}
                            </span>
                          )}
                          <ArrowRight
                            size={14}
                            className="text-slate-700 group-hover:text-amber-400 transition-colors"
                          />
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ==================== DAY PAYMENTS REVERSE MODAL ==================== */}
        {showDayReverseModal && (
          <div className="fixed inset-0 z-[3200] flex items-center justify-center bg-slate-950/90 backdrop-blur-sm p-4">
            <div className="bg-slate-900 border border-red-500/30 rounded-3xl w-full max-w-2xl p-6 max-h-[85vh] flex flex-col">
              <div className="flex justify-between items-center mb-4">
                <h2 className="text-xl font-black text-red-400 uppercase tracking-tight">
                  REVERSE PAYMENT - Today's Payments
                </h2>
                <button
                  onClick={() => {
                    setShowDayReverseModal(false);
                    setDayPaymentsList([]);
                    setSelectedDayPayment(null);
                    setIsChangingPaymentMethod(false);
                  }}
                  className="text-slate-400 hover:text-white"
                >
                  <X size={22} />
                </button>
              </div>

              <p className="text-sm text-slate-400 mb-4">
                Select any payment made today to reverse (works for orders +
                legacy payments).
              </p>

              <div className="flex-1 overflow-auto space-y-2 pr-2 mb-4">
                {dayPaymentsList.length === 0 ? (
                  <div className="text-center py-8 text-slate-500">
                    No payments found today.
                  </div>
                ) : (
                  dayPaymentsList.map((payment) => (
                    <div
                      key={payment.id}
                      onClick={() => {
                        setSelectedDayPayment(payment);
                        setIsChangingPaymentMethod(false);
                      }}
                      className={`p-4 rounded-2xl border cursor-pointer transition-all ${
                        selectedDayPayment?.id === payment.id
                          ? 'bg-red-500/10 border-red-500'
                          : 'bg-slate-950 border-white/10 hover:border-white/30'
                      }`}
                    >
                      <div className="flex justify-between">
                        <div>
                          <div className="font-bold text-lg">
                            ₱{Number(payment.amount).toLocaleString()}
                          </div>
                          <div className="text-sm text-slate-300">
                            {payment.customer_name ||
                              payment.orders?.client_name ||
                              'LEGACY PAYMENT'}
                          </div>
                          {payment.orders?.order_number && (
                            <div className="text-xs font-mono text-amber-400 mt-0.5">
                              {payment.orders.order_number}
                            </div>
                          )}
                        </div>
                        <div className="text-right text-xs">
                          <div className="font-mono text-slate-400">
                            {new Date(payment.created_at).toLocaleTimeString(
                              [],
                              { hour: '2-digit', minute: '2-digit' }
                            )}
                          </div>
                          <div className="mt-1">{payment.payment_method}</div>
                          {payment.pr_number && (
                            <div className="text-amber-400 font-mono mt-1">
                              PR#: {payment.pr_number}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {isChangingPaymentMethod && selectedDayPayment && (
                <div className="mb-4 p-4 bg-slate-950 border border-amber-500/30 rounded-2xl">
                  <label className="text-xs font-black text-amber-400 mb-2 block">
                    CHANGE PAYMENT METHOD (current:{' '}
                    {selectedDayPayment.payment_method})
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {(['CASH', 'CHEQUE', 'ONLINE'] as const).map((method) => (
                      <button
                        key={method}
                        onClick={() => setPendingPaymentMethod(method)}
                        className={`py-3 rounded-xl font-bold text-sm ${
                          pendingPaymentMethod === method
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-800 text-slate-400 hover:bg-slate-700'
                        }`}
                      >
                        {method}
                      </button>
                    ))}
                  </div>

                  {pendingPaymentMethod === 'CHEQUE' && (
                    <div className="mt-3">
                      <label className="text-xs font-black text-slate-400 mb-2 block">
                        CHEQUE DATE{' '}
                        <span className="text-red-400">*required</span>
                      </label>
                      <input
                        type="date"
                        value={pendingChequeDate}
                        min={
                          selectedDayPayment.orders?.created_date_pht?.slice(
                            0,
                            10
                          ) || undefined
                        }
                        onChange={(e) => setPendingChequeDate(e.target.value)}
                        className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-3 text-sm text-white outline-none focus:border-amber-400/50"
                      />
                      {getChequeDateError(
                        pendingChequeDate,
                        selectedDayPayment.orders?.created_date_pht
                      ) && (
                        <p className="text-[11px] font-bold text-red-400 mt-2">
                          ⚠️{' '}
                          {getChequeDateError(
                            pendingChequeDate,
                            selectedDayPayment.orders?.created_date_pht
                          )}
                        </p>
                      )}
                    </div>
                  )}

                  {pendingPaymentMethod === 'ONLINE' && (
                    <div className="mt-3">
                      <label className="text-xs font-black text-slate-400 mb-2 block">
                        REFERENCE NUMBER / NOTES{' '}
                        <span className="text-red-400">*required</span>
                      </label>
                      <input
                        type="text"
                        value={pendingPaymentNotes}
                        onChange={(e) => setPendingPaymentNotes(e.target.value)}
                        placeholder="Enter reference number or notes"
                        className="w-full bg-slate-900 border border-white/10 rounded-xl px-4 py-3 text-sm text-white outline-none focus:border-amber-400/50"
                      />
                    </div>
                  )}

                  <div className="flex gap-2 mt-4">
                    <button
                      onClick={() => setIsChangingPaymentMethod(false)}
                      className="flex-1 py-2.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-black rounded-xl"
                    >
                      CANCEL
                    </button>
                    <button
                      onClick={handleChangePaymentMethod}
                      className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black rounded-xl"
                    >
                      CONFIRM CHANGE
                    </button>
                  </div>
                </div>
              )}

              <div className="flex gap-3 pt-4 border-t border-white/10">
                <button
                  onClick={() => {
                    setShowDayReverseModal(false);
                    setDayPaymentsList([]);
                    setSelectedDayPayment(null);
                    setIsChangingPaymentMethod(false);
                  }}
                  className="flex-1 py-4 bg-slate-800 hover:bg-slate-700 text-white font-bold rounded-2xl"
                >
                  CANCEL
                </button>
                <button
                  onClick={() => {
                    const next = !isChangingPaymentMethod;
                    if (next && selectedDayPayment) {
                      setPendingPaymentMethod(
                        selectedDayPayment.payment_method
                      );
                      setPendingChequeDate(
                        selectedDayPayment.cheque_date || ''
                      );
                      setPendingPaymentNotes(selectedDayPayment.notes || '');
                    }
                    setIsChangingPaymentMethod(next);
                  }}
                  disabled={!selectedDayPayment}
                  className="flex-1 py-4 bg-amber-500 hover:bg-amber-400 disabled:bg-slate-700 disabled:text-slate-500 text-white font-black rounded-2xl"
                >
                  {isChangingPaymentMethod ? 'CLOSE' : 'CHANGE METHOD'}
                </button>
                <button
                  onClick={handleReverseDayPayment}
                  disabled={!selectedDayPayment}
                  className="flex-1 py-4 bg-red-600 hover:bg-red-500 disabled:bg-slate-700 text-white font-black rounded-2xl"
                >
                  CONFIRM REVERSE
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

        {/* ==================== TOP 100 PRODUCTS SIDE PANE ==================== */}
        {showTopProductsPane ? (
          <aside className="w-full xl:w-96 shrink-0 px-6 pb-24 xl:px-0 xl:pr-4 xl:pt-10 xl:pb-4 xl:sticky xl:top-[76px] xl:h-[calc(100vh-76px)]">
            <div className="bg-slate-900/40 border border-emerald-500/30 rounded-3xl p-4 flex flex-col h-full max-h-[600px] xl:max-h-none">
              <div className="flex items-start justify-between mb-3">
                <div>
                  <h4 className="font-black text-emerald-400 text-sm flex items-center gap-2">
                    <TrendingUp size={16} />
                    TOP 100 PRODUCTS
                  </h4>
                  <p className="text-[9px] text-slate-500 uppercase tracking-widest mt-0.5">
                    {topProductsType === 'ALL' ? 'All items' : topProductsType}{' '}
                    · last month + this month
                    {topProductsUpdatedAt && ` · ${topProductsUpdatedAt}`}
                  </p>
                </div>
                <div className="flex gap-1">
                  <button
                    onClick={() =>
                      selectedBranch?.id &&
                      loadTopProducts(selectedBranch.id, topProductsType)
                    }
                    title="Refresh"
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-emerald-500/10 hover:text-emerald-400 text-slate-400 transition-colors"
                  >
                    <RefreshCw
                      size={12}
                      className={topProductsLoading ? 'animate-spin' : ''}
                    />
                  </button>
                  <button
                    onClick={toggleTopProductsPane}
                    title="Hide pane"
                    className="p-1.5 rounded-lg bg-slate-800 hover:bg-red-500/10 hover:text-red-400 text-slate-400 transition-colors"
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>

              {/* ALL / GENERIC / BRANDED toggle */}
              <div className="grid grid-cols-3 gap-1 mb-2 p-1 bg-slate-950 rounded-xl">
                {(['ALL', 'GENERIC', 'BRANDED'] as const).map((t) => (
                  <button
                    key={t}
                    onClick={() => setTopProductsType(t)}
                    className={`py-1 text-[9px] font-black rounded-lg transition-colors ${
                      topProductsType === t
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-500 hover:text-slate-300'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>

              {/* NEEDS ACTION filter: every OUT / LOW item (for ordering) */}
              {(() => {
                const statuses = topProducts.map((p: any) =>
                  getTopProductStatus(p)
                );
                const actionCount = statuses.filter(
                  (st: any) => st.isOut || st.isLow
                ).length;
                const staleCount = statuses.filter(
                  (st: any) => st.needsAction
                ).length;
                return (
                  <button
                    onClick={() =>
                      setTopProductsNeedsActionOnly(!topProductsNeedsActionOnly)
                    }
                    className={`mb-2 py-1.5 text-[9px] font-black rounded-xl transition-colors ${
                      topProductsNeedsActionOnly
                        ? 'bg-red-600 text-white'
                        : 'bg-slate-950 text-red-400 hover:bg-red-500/10'
                    }`}
                  >
                    ⚠ NEEDS ACTION — OUT / LOW ({actionCount})
                    {staleCount > 0 && ` · ${staleCount} no restock 2+ wks`}
                  </button>
                );
              })()}

              <div className="relative mb-2">
                <Search
                  size={12}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500"
                />
                <input
                  value={topProductsSearch}
                  onChange={(e) => setTopProductsSearch(e.target.value)}
                  placeholder="Filter items..."
                  className="w-full bg-slate-950 border border-white/10 rounded-xl pl-7 pr-3 py-1.5 text-xs outline-none"
                />
              </div>

              <div className="grid grid-cols-[22px_1fr_36px_36px_50px] gap-1 px-2 pb-1 text-[8px] font-black text-slate-500 uppercase">
                <button
                  onClick={() => sortTopProductsBy('rank')}
                  className="text-left uppercase hover:text-emerald-400"
                >
                  #{topSortArrow('rank')}
                </button>
                <span className="flex gap-1">
                  <button
                    onClick={() => sortTopProductsBy('item_name')}
                    className="uppercase hover:text-emerald-400"
                  >
                    Item{topSortArrow('item_name')}
                  </button>
                  <span>/</span>
                  <button
                    onClick={() => sortTopProductsBy('last_restock_date')}
                    className="uppercase hover:text-emerald-400"
                  >
                    Last Restock{topSortArrow('last_restock_date')}
                  </button>
                  <span>/</span>
                  <button
                    onClick={() => sortTopProductsBy('item_type')}
                    title="Group by Generic / Branded"
                    className="uppercase hover:text-emerald-400"
                  >
                    G/B{topSortArrow('item_type')}
                  </button>
                </span>
                <button
                  onClick={() => sortTopProductsBy('sold_weekly')}
                  className="text-right uppercase hover:text-emerald-400"
                >
                  Avg/Wk{topSortArrow('sold_weekly')}
                </button>
                <button
                  onClick={() => sortTopProductsBy('sold_monthly')}
                  className="text-right uppercase hover:text-emerald-400"
                >
                  Mo+MTD{topSortArrow('sold_monthly')}
                </button>
                <button
                  onClick={() => sortTopProductsBy('stock')}
                  className="text-right uppercase hover:text-emerald-400"
                >
                  Stock{topSortArrow('stock')}
                </button>
              </div>

              <div className="flex-1 overflow-auto space-y-0.5 pr-1 min-h-0">
                {topProductsLoading && topProducts.length === 0 ? (
                  <div className="p-6 text-center text-slate-500 text-xs">
                    Loading...
                  </div>
                ) : topProducts.length === 0 ? (
                  <div className="p-6 text-center text-slate-500 text-xs">
                    No sales recorded yet.
                  </div>
                ) : (
                  topProducts
                    .map((p: any, i: number) => ({ ...p, _rank: i + 1 }))
                    .filter(
                      (p: any) =>
                        !topProductsSearch ||
                        (p.item_name || '')
                          .toLowerCase()
                          .includes(topProductsSearch.toLowerCase())
                    )
                    .filter(
                      (p: any) =>
                        !topProductsNeedsActionOnly ||
                        getTopProductStatus(p).isOut ||
                        getTopProductStatus(p).isLow
                    )
                    .sort((a: any, b: any) => {
                      const { key, dir } = topProductsSort;
                      const mult = dir === 'asc' ? 1 : -1;
                      if (key === 'rank') return (a._rank - b._rank) * mult;
                      if (key === 'item_name')
                        return (
                          (a.item_name || '').localeCompare(b.item_name || '') *
                          mult
                        );
                      if (key === 'item_type') {
                        // ▲ = Generic first, ▼ = Branded first; rank within each group
                        const order = (t: any) =>
                          String(t || '').toUpperCase() === 'GENERIC'
                            ? 0
                            : String(t || '').toUpperCase() === 'BRANDED'
                            ? 1
                            : 2;
                        const ta = order(a.item_type);
                        const tb = order(b.item_type);
                        if (ta === 2 || tb === 2)
                          return ta - tb || a._rank - b._rank;
                        return (ta - tb) * mult || a._rank - b._rank;
                      }
                      if (key === 'last_restock_date') {
                        // Items with no restock date always go to the bottom
                        const da = a.last_restock_date || '';
                        const db = b.last_restock_date || '';
                        if (!da && !db) return a._rank - b._rank;
                        if (!da) return 1;
                        if (!db) return -1;
                        return da.localeCompare(db) * mult;
                      }
                      const field =
                        key === 'sold_weekly'
                          ? '_avgWeekly'
                          : key === 'sold_monthly'
                          ? '_monthBasis'
                          : key;
                      const diff =
                        (Number(a[field] || 0) - Number(b[field] || 0)) * mult;
                      return diff !== 0 ? diff : a._rank - b._rank;
                    })
                    .map((p: any) => {
                      const {
                        stock,
                        weekly,
                        isOut,
                        isLow,
                        daysSinceRestock,
                        needsAction,
                      } = getTopProductStatus(p);
                      return (
                        <div
                          key={p.id}
                          className={`grid grid-cols-[22px_1fr_36px_36px_50px] gap-1 items-center rounded-xl px-2 py-1.5 text-xs transition-colors border-l-2 ${
                            isOut
                              ? 'bg-red-500/10 hover:bg-red-500/15'
                              : isLow
                              ? 'bg-amber-500/10 hover:bg-amber-500/15'
                              : 'bg-slate-950 hover:bg-slate-900'
                          } ${
                            needsAction ? 'border-red-500/70' : 'border-transparent'
                          }`}
                        >
                          <span className="font-mono text-[9px] text-slate-500">
                            {p._rank}
                          </span>
                          <div className="min-w-0 leading-tight">
                            <div
                              className="font-bold text-white truncate text-[11px]"
                              title={p.item_name}
                            >
                              {p.item_name}
                            </div>
                            <div className="font-mono text-[9px] text-slate-500">
                              {(p.item_type || '').toUpperCase() ===
                                'BRANDED' && (
                                <span className="font-sans font-black text-slate-300 mr-1">
                                  B
                                </span>
                              )}
                              {(p.item_type || '').toUpperCase() ===
                                'GENERIC' && (
                                <span className="font-sans font-black text-slate-500 mr-1">
                                  G
                                </span>
                              )}
                              {p.last_restock_date
                                ? `Restock ${p.last_restock_date} (${daysSinceRestock}d)`
                                : 'No restock date'}
                            </div>
                            {needsAction && (
                              <div className="text-[9px] font-bold text-red-400 leading-tight mt-0.5">
                                ⚠ Restock now or find alternative
                              </div>
                            )}
                          </div>
                          <span
                            className="text-right text-[10px] text-slate-300"
                            title={`Last week: ${Number(
                              p.sold_weekly_snapshot || 0
                            ).toLocaleString()} · This week so far: ${Number(
                              p.sold_weekly || 0
                            ).toLocaleString()}`}
                          >
                            {Math.round(weekly).toLocaleString()}
                          </span>
                          <span
                            className="text-right text-[10px] text-slate-400"
                            title={`Last month: ${Number(
                              p._lastMonth || 0
                            ).toLocaleString()} · This month so far: ${Number(
                              p.sold_monthly || 0
                            ).toLocaleString()}`}
                          >
                            {Number(
                              p._monthBasis ?? p.sold_monthly ?? 0
                            ).toLocaleString()}
                          </span>
                          <span
                            className={`text-right font-black text-[12px] ${
                              isOut
                                ? 'text-red-400'
                                : isLow
                                ? 'text-amber-300'
                                : 'text-white'
                            }`}
                          >
                            {stock.toLocaleString()}
                            {(isOut || isLow) && (
                              <span
                                className={`block text-[8px] font-bold leading-none mt-0.5 ${
                                  isOut ? 'text-red-400' : 'text-amber-300'
                                }`}
                              >
                                {isOut ? 'OUT' : 'LOW'}
                              </span>
                            )}
                          </span>
                        </div>
                      );
                    })
                )}
              </div>

              <div className="mt-2 pt-2 border-t border-white/5 flex flex-wrap gap-x-3 gap-y-0.5 text-[9px] text-slate-500">
                <span className="text-red-400">OUT = 0 stock</span>
                <span className="text-amber-300">
                  LOW = &lt; 1 week of sales left
                </span>
                <span className="text-red-400">
                  ⚠ = OUT/LOW + no restock in 14+ days
                </span>
              </div>
            </div>
          </aside>
        ) : (
          <button
            onClick={toggleTopProductsPane}
            title="Show Top 100 Products"
            className="fixed right-0 top-1/2 -translate-y-1/2 z-40 flex items-center gap-1 px-2 py-3 bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-black rounded-l-xl shadow-lg [writing-mode:vertical-rl]"
          >
            <TrendingUp size={12} className="rotate-90" />
            TOP 100
          </button>
        )}
      </div>
    </div>
  );
}

// ==================== CLIENT INQUIRIES PANE (office branches) ====================
// Google Form -> Google Sheet -> Supabase `inquiries` -> this pane.
// Loads OPEN inquiries only (max 200); closed ones load only when clicked.

const REFRESH_MS = 3 * 60 * 1000;
const WAIT_AMBER_MIN = 30; // no reply yet after 30 minutes = amber
const WAIT_RED_MIN = 120; // no reply yet after 2 hours = red

const OPEN_STATUSES = ['NEW', 'CONTACTED', 'QUOTED'];
const CLOSED_STATUSES = ['WON', 'LOST'];
const PRIORITIES = ['URGENT', 'HIGH', 'NORMAL'];
const COLUMNS =
  'id, source, customer_name, business_name, facebook_name, phone, email, customer_type, items, needed_when, estimated_amount, delivery_area, priority, status, matched_client_name, matched_by, assigned_agent, assigned_by, assigned_at, notes, created_at, contacted_at, closed_at, quote_items, order_number';

const EMPTY_FORM = {
  customer_name: '',
  business_name: '',
  facebook_name: '',
  phone: '',
  email: '',
  customer_type: '',
  items: '',
  needed_when: '',
  estimated_amount: '',
  delivery_area: '',
};

type View = 'OPEN' | 'UNASSIGNED' | 'URGENT' | 'MINE' | 'CLOSED';

// Status / inquiry date filter. Dates are Philippine dates (YYYY-MM-DD).
const NO_FILTER = { status: '', from: '', to: '' };
const formatInquiryDate = (iso: string) =>
  new Date(iso).toLocaleString('en-PH', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

interface Props {
  branchId: string;
  profile: any;
  isAdmin: boolean;
  agents: any[];
  // Same rule as the NEW SALE button (remittance check etc.)
  canCreateSale: boolean;
  saleBlockedReason: string;
  onToast: (msg: string, type?: 'success' | 'error') => void;
}

const sameName = (a?: string | null, b?: string | null) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

const formatWait = (mins: number) => {
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m`;
  if (mins < 1440) return `${Math.floor(mins / 60)}h ${mins % 60}m`;
  return `${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}h`;
};
const minutesBetween = (from: string, to: number) =>
  Math.max(0, Math.floor((to - Date.parse(from)) / 60000));

const priorityStyle: Record<string, string> = {
  URGENT: 'text-red-400 border-red-500/40',
  HIGH: 'text-amber-400 border-amber-500/40',
  NORMAL: 'text-slate-400 border-white/10',
};
const inputClass =
  'w-full bg-slate-950 border border-white/10 rounded-xl px-3 py-2 text-sm text-white outline-none';
const selectClass =
  'bg-slate-950 border rounded-xl px-2 py-1.5 text-xs font-bold outline-none disabled:opacity-60';

function InquiriesPane({
  branchId,
  profile,
  isAdmin,
  agents,
  canCreateSale,
  saleBlockedReason,
  onToast,
}: Props) {
  const router = useRouter();
  const [openRows, setOpenRows] = useState<any[]>([]);
  const [closedRows, setClosedRows] = useState<any[]>([]);
  const [view, setView] = useState<View>('OPEN');
  const [filter, setFilter] = useState(NO_FILTER);
  const [filteredRows, setFilteredRows] = useState<any[]>([]);
  const [filterReload, setFilterReload] = useState(0);
  const isFiltering = !!(filter.status || filter.from || filter.to);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [statusCounts, setStatusCounts] = useState<Record<string, number> | null>(
    null
  );
  const [savingId, setSavingId] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [adding, setAdding] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const fetchRows = useCallback(
    (closed: boolean) =>
      supabase
        .from('inquiries')
        .select(COLUMNS)
        .eq('branch_id', branchId)
        .in('status', closed ? CLOSED_STATUSES : OPEN_STATUSES)
        .order(closed ? 'closed_at' : 'created_at', { ascending: false })
        .limit(closed ? 50 : 200),
    [branchId]
  );

  const load = useCallback(
    async (closed: boolean) => {
      setLoading(true);
      const { data, error } = await fetchRows(closed);
      if (error) {
        setLoadError(error.message);
      } else {
        setLoadError('');
        if (closed) setClosedRows(data || []);
        else setOpenRows(data || []);
      }
      setNow(Date.now());
      setLoading(false);
    },
    [fetchRows]
  );

  // Count per status for the filter: one small query, follows the date filter.
  const loadCounts = useCallback(async () => {
    const { data, error } = await supabase.rpc('inquiry_counts', {
      p_branch_id: branchId,
      p_from: filter.from || null,
      p_to: filter.to || null,
    });
    if (error) {
      setStatusCounts(null); // counts are simply hidden if unavailable
      return;
    }
    const next: Record<string, number> = {};
    (data || []).forEach((c: any) => {
      next[c.status] = Number(c.total);
    });
    setStatusCounts(next);
  }, [branchId, filter.from, filter.to]);
  useEffect(() => {
    loadCounts();
  }, [loadCounts, openRows]);
  const countOf = (statuses: string[]) =>
    statuses.reduce((sum, s) => sum + (statusCounts?.[s] || 0), 0);
  const countLabel = (statuses: string[]) =>
    statusCounts ? ` (${countOf(statuses)})` : '';

  // Load on open / branch change, then refresh while the tab is visible.
  useEffect(() => {
    let active = true;
    const run = async () => {
      const { data, error } = await fetchRows(false);
      if (!active) return; // branch changed while loading
      setLoadError(error ? error.message : '');
      if (!error) setOpenRows(data || []);
      setNow(Date.now());
    };
    setOpenRows([]);
    setClosedRows([]);
    setView('OPEN');
    setFilter(NO_FILTER);
    setExpandedId(null);
    run();
    const runIfVisible = () => {
      if (!document.hidden) run();
    };
    const interval = setInterval(runIfVisible, REFRESH_MS);
    // Coming back to the tab shows new inquiries right away.
    document.addEventListener('visibilitychange', runIfVisible);
    return () => {
      active = false;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', runIfVisible);
    };
  }, [fetchRows]);

  // Status / date filter: searches open AND closed inquiries, only when used.
  useEffect(() => {
    if (!filter.status && !filter.from && !filter.to) {
      setFilteredRows([]);
      return;
    }
    let active = true;
    const run = async () => {
      setLoading(true);
      let q = supabase.from('inquiries').select(COLUMNS).eq('branch_id', branchId);
      if (filter.status) q = q.eq('status', filter.status);
      if (filter.from) q = q.gte('created_at', `${filter.from}T00:00:00+08:00`);
      if (filter.to) q = q.lte('created_at', `${filter.to}T23:59:59.999+08:00`);
      const { data, error } = await q
        .order('created_at', { ascending: false })
        .limit(200);
      if (!active) return; // filter changed while loading
      setLoadError(error ? error.message : '');
      setFilteredRows(error ? [] : data || []);
      setNow(Date.now());
      setLoading(false);
    };
    run();
    return () => {
      active = false;
    };
  }, [branchId, filter, filterReload]);

  // Keep the waiting time moving without another query.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60 * 1000);
    return () => clearInterval(t);
  }, []);

  const agentNames = useMemo(
    () =>
      Array.from(
        new Set(
          agents
            .map((a: any) => String(a.full_name || a.email || '').trim())
            .filter(Boolean)
        )
      ).sort((a, b) => a.localeCompare(b)),
    [agents]
  );

  const isMine = (r: any) => sameName(r.assigned_agent, profile?.full_name);
  const counts = {
    OPEN: openRows.length,
    UNASSIGNED: openRows.filter((r) => !r.assigned_agent).length,
    URGENT: openRows.filter((r) => r.priority === 'URGENT').length,
    MINE: openRows.filter(isMine).length,
  };

  // Unassigned first, then priority, then longest waiting.
  // Filtered results are listed newest first.
  const rows = isFiltering
    ? filteredRows
    : view === 'CLOSED'
      ? closedRows
      : openRows
          .filter((r) =>
            view === 'UNASSIGNED'
              ? !r.assigned_agent
              : view === 'URGENT'
                ? r.priority === 'URGENT'
                : view === 'MINE'
                  ? isMine(r)
                  : true
          )
          .sort(
            (a, b) =>
              Number(!!a.assigned_agent) - Number(!!b.assigned_agent) ||
              PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority) ||
              Date.parse(a.created_at) - Date.parse(b.created_at)
          );

  const updateRow = async (row: any, changes: Record<string, any>, msg: string) => {
    setSavingId(row.id);
    const { data, error } = await supabase
      .from('inquiries')
      .update(changes)
      .eq('id', row.id)
      .select(COLUMNS)
      .single();
    setSavingId(null);
    if (error) {
      onToast(error.message || 'Failed to update inquiry', 'error');
      return;
    }
    const saved: any = data;
    const isOpen = OPEN_STATUSES.includes(saved.status);
    const place = (list: any[], keep: boolean) => {
      if (!keep) return list.filter((r) => r.id !== saved.id);
      return list.some((r) => r.id === saved.id)
        ? list.map((r) => (r.id === saved.id ? saved : r))
        : [saved, ...list];
    };
    setOpenRows((prev) => place(prev, isOpen));
    setClosedRows((prev) => place(prev, !isOpen));
    setFilteredRows((prev) => prev.map((r) => (r.id === saved.id ? saved : r)));
    onToast(msg, 'success');
  };

  const toggleExpand = (row: any) =>
    setExpandedId((prev) => (prev === row.id ? null : row.id));

  // Saves the matched items quietly (no toast on every small edit).
  const saveQuoteItems = async (rowId: string, quoteItems: QuoteItem[]) => {
    const { error } = await supabase
      .from('inquiries')
      .update({ quote_items: quoteItems })
      .eq('id', rowId);
    if (error) {
      onToast(`Failed to save items: ${error.message}`, 'error');
      return false;
    }
    const patch = (list: any[]) =>
      list.map((r) => (r.id === rowId ? { ...r, quote_items: quoteItems } : r));
    setOpenRows(patch);
    setClosedRows(patch);
    setFilteredRows(patch);
    return true;
  };

  const openInNewOrder = (row: any) => {
    if (!canCreateSale) {
      onToast(
        `${saleBlockedReason || 'New Sale is locked'}. Please complete remittance first.`,
        'error'
      );
      return;
    }
    router.push(`/staff/order/new?inquiry=${row.id}`);
  };

  const handleAdd = async () => {
    setAdding(true);
    const { error } = await supabase.rpc('add_inquiry', {
      p_branch_id: branchId,
      p_data: form,
    });
    setAdding(false);
    if (error) {
      onToast(`Failed to add inquiry: ${error.message}`, 'error');
      return;
    }
    onToast('Inquiry added', 'success');
    setShowAdd(false);
    setForm(EMPTY_FORM);
    setView('OPEN');
    setFilter(NO_FILTER);
    load(false);
  };

  const field = (key: keyof typeof EMPTY_FORM, label: string, type = 'text') => (
    <label className="block">
      <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
        {label}
      </span>
      <input
        type={type}
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        className={inputClass}
      />
    </label>
  );
  const choice = (key: keyof typeof EMPTY_FORM, label: string, options: string[]) => (
    <label className="block">
      <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
        {label}
      </span>
      <select
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        className={inputClass}
      >
        <option value="">Select...</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </label>
  );

  const views: { key: View; label: string }[] = [
    { key: 'OPEN', label: `ALL OPEN ${counts.OPEN}` },
    { key: 'UNASSIGNED', label: `UNASSIGNED ${counts.UNASSIGNED}` },
    { key: 'URGENT', label: `URGENT ${counts.URGENT}` },
    ...(profile?.is_agent
      ? [{ key: 'MINE' as View, label: `MINE ${counts.MINE}` }]
      : []),
    {
      key: 'CLOSED',
      label:
        statusCounts && !filter.from && !filter.to
          ? `CLOSED ${countOf(CLOSED_STATUSES)}`
          : 'CLOSED',
    },
  ];

  return (
    <div className="bg-slate-900/40 border border-sky-500/30 rounded-3xl p-4 mb-6">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <h4 className="font-black text-sky-400 text-sm">💬 CLIENT INQUIRIES</h4>
        <div className="flex flex-wrap items-center gap-2">
          {views.map((v) => (
            <button
              key={v.key}
              onClick={() => {
                setView(v.key);
                setFilter(NO_FILTER);
                setExpandedId(null);
                if (v.key === 'CLOSED') load(true);
              }}
              className={`px-3 py-1 rounded-xl border text-[11px] font-black whitespace-nowrap transition-colors text-white ${
                view === v.key && !isFiltering
                  ? 'bg-slate-800 border-sky-400'
                  : 'bg-slate-950 border-white/10 hover:border-white/30'
              }`}
            >
              {v.label}
            </button>
          ))}
          <button
            onClick={() => setShowAdd(true)}
            className="px-3 py-1 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-[11px] font-black whitespace-nowrap flex items-center gap-1"
            style={{ color: '#fff' }}
          >
            <Plus size={12} /> ADD INQUIRY
          </button>
          <button
            onClick={() =>
              isFiltering
                ? setFilterReload((n) => n + 1)
                : load(view === 'CLOSED')
            }
            disabled={loading}
            title="Refresh"
            aria-label="Refresh inquiries"
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* STATUS + INQUIRY DATE FILTER */}
      <div className="flex flex-wrap items-center gap-2 mb-3 text-[11px] font-bold text-slate-400">
        <label className="flex items-center gap-1">
          STATUS
          <select
            aria-label="Filter by status"
            value={filter.status}
            onChange={(e) => setFilter({ ...filter, status: e.target.value })}
            className={`${selectClass} border-white/10 text-white`}
          >
            <option value="">
              ANY{countLabel([...OPEN_STATUSES, ...CLOSED_STATUSES])}
            </option>
            {[...OPEN_STATUSES, ...CLOSED_STATUSES].map((s) => (
              <option key={s} value={s}>
                {s}
                {countLabel([s])}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1">
          FROM
          <input
            type="date"
            aria-label="Inquiry date from"
            value={filter.from}
            max={filter.to || undefined}
            onChange={(e) => setFilter({ ...filter, from: e.target.value })}
            className={`${selectClass} border-white/10 text-white`}
          />
        </label>
        <label className="flex items-center gap-1">
          TO
          <input
            type="date"
            aria-label="Inquiry date to"
            value={filter.to}
            min={filter.from || undefined}
            onChange={(e) => setFilter({ ...filter, to: e.target.value })}
            className={`${selectClass} border-white/10 text-white`}
          />
        </label>
        {isFiltering && (
          <>
            <button
              onClick={() => setFilter(NO_FILTER)}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-black"
            >
              CLEAR
            </button>
            <span>
              {statusCounts
                ? countOf(
                    filter.status
                      ? [filter.status]
                      : [...OPEN_STATUSES, ...CLOSED_STATUSES]
                  )
                : filteredRows.length}{' '}
              found{filteredRows.length === 200 && ' (latest 200 shown)'}
            </span>
          </>
        )}
      </div>

      {loadError && (
        <div className="mb-3 px-4 py-2 rounded-xl bg-slate-950 border border-red-500/40 text-xs font-bold text-red-400">
          Could not load inquiries: {loadError}
        </div>
      )}

      <div className="space-y-2 overflow-auto max-h-[700px] pr-1">
        {rows.length === 0 && !loadError && (
          <div className="py-8 text-center text-xs text-slate-400">
            {loading ? 'Loading...' : 'No inquiries here.'}
          </div>
        )}
        {rows.map((r) => {
          const expanded = expandedId === r.id;
          const saving = savingId === r.id;
          const waited = minutesBetween(r.created_at, now);
          const waitColor =
            waited >= WAIT_RED_MIN
              ? 'text-red-400'
              : waited >= WAIT_AMBER_MIN
                ? 'text-amber-400'
                : 'text-slate-400';
          const canAssign = isAdmin || (!profile?.is_agent && !r.assigned_agent);
          const known = ['MAIN OFFICE', ...agentNames].find((n) =>
            sameName(n, r.assigned_agent)
          );
          return (
            <div
              key={r.id}
              className={`bg-slate-950 border rounded-2xl p-3 ${
                r.assigned_agent ? 'border-white/10' : 'border-amber-500/40'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <button
                  onClick={() => toggleExpand(r)}
                  aria-expanded={expanded}
                  className="flex-1 min-w-[200px] text-left"
                >
                  <div className="font-black text-sm text-white">
                    {r.customer_name}
                    {r.business_name && (
                      <span className="text-slate-400"> · {r.business_name}</span>
                    )}
                  </div>
                  <div className="text-xs text-slate-300 mt-0.5 line-clamp-2 break-words">
                    {r.items || 'No items given'}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">
                    {[r.customer_type, r.delivery_area, r.needed_when, r.estimated_amount]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                  <div className="flex flex-wrap gap-x-3 text-[11px] font-bold mt-1">
                    <span className="text-slate-400">
                      📅 {formatInquiryDate(r.created_at)}
                    </span>
                    {r.status === 'NEW' ? (
                      <span className={waitColor}>
                        ⏱ No reply yet: {formatWait(waited)}
                      </span>
                    ) : (
                      r.contacted_at && (
                        <span className="text-slate-400">
                          Replied after{' '}
                          {formatWait(
                            minutesBetween(r.created_at, Date.parse(r.contacted_at))
                          )}
                        </span>
                      )
                    )}
                    {r.order_number && (
                      <span className="text-sky-400">🧾 {r.order_number}</span>
                    )}
                    {r.matched_client_name && (
                      <span className="text-emerald-400">
                        ✓ Existing client: {r.matched_client_name}
                      </span>
                    )}
                  </div>
                </button>
                <div className="flex flex-wrap gap-2">
                  <select
                    aria-label="Priority"
                    value={r.priority}
                    disabled={saving}
                    onChange={(e) =>
                      updateRow(r, { priority: e.target.value }, 'Priority updated')
                    }
                    className={`${selectClass} ${priorityStyle[r.priority]}`}
                  >
                    {PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Status"
                    value={r.status}
                    disabled={saving}
                    onChange={(e) =>
                      updateRow(
                        r,
                        { status: e.target.value },
                        `Marked as ${e.target.value}`
                      )
                    }
                    className={`${selectClass} border-white/10 text-sky-400`}
                  >
                    {[...OPEN_STATUSES, ...CLOSED_STATUSES].map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Assigned agent"
                    value={known || r.assigned_agent || ''}
                    disabled={saving || !canAssign}
                    title={
                      canAssign
                        ? 'Assign agent'
                        : 'Only an admin can reassign; agents cannot assign'
                    }
                    onChange={(e) =>
                      updateRow(
                        r,
                        { assigned_agent: e.target.value || null },
                        e.target.value
                          ? `Assigned to ${e.target.value}`
                          : 'Set to Unassigned'
                      )
                    }
                    className={`${selectClass} ${
                      r.assigned_agent
                        ? 'border-white/10 text-white'
                        : 'border-amber-500/40 text-amber-400'
                    }`}
                  >
                    <option value="">UNASSIGNED</option>
                    <option value="MAIN OFFICE">MAIN OFFICE</option>
                    {r.assigned_agent && !known && (
                      <option value={r.assigned_agent}>{r.assigned_agent}</option>
                    )}
                    {agentNames.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {expanded && (
                <div className="mt-3 pt-3 border-t border-white/10 space-y-3 text-xs text-slate-300">
                  <div className="whitespace-pre-wrap break-words">{r.items}</div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {r.phone && (
                      <a
                        href={`tel:${String(r.phone).replace(/[^\d+]/g, '')}`}
                        className="font-bold text-sky-400"
                      >
                        📞 {r.phone}
                      </a>
                    )}
                    {r.email && (
                      <a href={`mailto:${r.email}`} className="font-bold text-sky-400">
                        ✉️ {r.email}
                      </a>
                    )}
                    {r.facebook_name && <span>Facebook: {r.facebook_name}</span>}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Received via{' '}
                    {r.source === 'FORM' ? 'Google Form' : 'staff entry'}
                    {r.matched_by && ` · Client matched by ${r.matched_by.toLowerCase()}`}
                    {r.assigned_by &&
                      ` · ${r.assigned_agent ? 'Assigned' : 'Unassigned'} ${
                        r.assigned_by === 'AUTO'
                          ? 'automatically'
                          : `by ${r.assigned_by}`
                      } ${new Date(r.assigned_at).toLocaleString('en-PH')}`}
                  </div>
                  {r.notes && (
                    <div className="text-slate-400">Notes: {r.notes}</div>
                  )}
                  <InquiryItems
                    key={r.id}
                    row={r}
                    branchId={branchId}
                    onSave={(quoteItems) => saveQuoteItems(r.id, quoteItems)}
                    onOpenOrder={() => openInNewOrder(r)}
                    onMarkQuoted={() =>
                      updateRow(r, { status: 'QUOTED' }, 'Marked as QUOTED')
                    }
                    onToast={onToast}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {showAdd && (
        <div className="fixed inset-0 z-[3100] flex items-center justify-center bg-slate-950/90 backdrop-blur-sm p-4">
          <div className="bg-slate-900 border border-white/10 rounded-3xl w-full max-w-lg p-6 max-h-[90vh] overflow-auto">
            <h2 className="text-lg font-black text-emerald-400 mb-4">ADD INQUIRY</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {field('customer_name', 'Name *')}
              {field('business_name', 'Business name')}
              {field('phone', 'Mobile number', 'tel')}
              {field('email', 'Email', 'email')}
              {field('facebook_name', 'Facebook name')}
              {field('delivery_area', 'Delivery area')}
              {choice('customer_type', 'Type', [
                'Drugstore',
                'Clinic',
                'Hospital',
                'Reseller',
                'Personal use',
              ])}
              {choice('needed_when', 'When needed', [
                'Today or tomorrow',
                'Within 3 days',
                'Within this week',
                'No rush, just asking',
              ])}
              {choice('estimated_amount', 'Estimated amount', [
                'Below ₱5,000',
                '₱5,000 to ₱20,000',
                '₱20,000 to ₱50,000',
                'Above ₱50,000',
                'Not sure yet',
              ])}
            </div>
            <label className="block mt-3">
              <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">
                Items and quantities
              </span>
              <textarea
                rows={3}
                value={form.items}
                onChange={(e) => setForm({ ...form, items: e.target.value })}
                className={inputClass}
              />
            </label>
            <div className="flex gap-3 pt-4">
              <button
                onClick={() => setShowAdd(false)}
                className="flex-1 py-3 bg-slate-800 text-white font-bold rounded-2xl"
              >
                CANCEL
              </button>
              <button
                onClick={handleAdd}
                disabled={adding || !form.customer_name.trim()}
                className="flex-1 py-3 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 font-bold rounded-2xl"
                style={{ color: '#fff' }}
              >
                {adding ? 'SAVING...' : 'SAVE INQUIRY'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ==================== INQUIRY ITEMS: AI READ + INVENTORY MATCH ====================
// 1. The same AI used by New Order (Paste Text) reads what the client typed.
// 2. Each item is compared with this branch's inventory.
// 3. Staff confirm or change the match; edits save by themselves.
// 4. OPEN IN NEW ORDER carries everything over for the quotation / order.

interface QuoteItem {
  requested: string; // what the client asked for
  qty: number;
  product_id: string; // '' = no inventory item chosen
  item_name: string;
  price: number;
  stock: number;
  status: 'MATCH' | 'CHECK' | 'NONE';
}
interface InventoryHit {
  id: string;
  item_name: string;
  price: number;
  stock: number;
}

const MAX_AI_ITEMS = 40;
const ITEM_FORMS: Record<string, string> = {
  tablet: 'tab', tablets: 'tab', tabs: 'tab', tab: 'tab',
  capsule: 'cap', capsules: 'cap', caps: 'cap', cap: 'cap',
  syrup: 'syr', syr: 'syr',
  suspension: 'susp', susp: 'susp',
  cream: 'cream', ointment: 'oint', oint: 'oint', gel: 'gel',
  drops: 'drops', drop: 'drops',
  injection: 'inj', inj: 'inj', ampule: 'inj', vial: 'inj',
};
const ITEM_IGNORED = new Set(
  'pcs pc piece pieces box boxes bx pack packs bottle bottles bot btl case cases and the for with per each'.split(
    ' '
  )
);

// Splits a product name into words, strengths (500mg) and forms (tab, cap).
const readItemName = (raw: string) => {
  const tokens = raw
    .toLowerCase()
    .replace(/(\d),(?=\d{3})/g, '$1')
    .replace(/(\d)\s+(?=(mg|mcg|ml|g|gm|iu|l|cc|%)(?![a-z]))/g, '$1')
    .replace(/[^a-z0-9.%]+/g, ' ')
    .split(' ')
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter(Boolean);
  const words: string[] = [];
  const strengths: string[] = [];
  const forms: string[] = [];
  tokens.forEach((t) => {
    const m = t.match(/^(\d+(?:\.\d+)?)(mg|mcg|ml|g|gm|iu|l|cc|%)$/);
    if (m) {
      const n = Number(m[1]);
      if (m[2] === 'g' || m[2] === 'gm') strengths.push(`${n * 1000}mg`);
      else if (m[2] === 'l') strengths.push(`${n * 1000}ml`);
      else strengths.push(`${n}${m[2] === 'cc' ? 'ml' : m[2]}`);
    } else if (ITEM_FORMS[t]) forms.push(ITEM_FORMS[t]);
    else if (/[a-z]/.test(t) && t.length >= 3 && !ITEM_IGNORED.has(t)) words.push(t);
  });
  return { words, strengths, forms };
};

const editDistance = (a: string, b: string) => {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    prev = cur;
  }
  return prev[b.length];
};
const wordLikeness = (a: string, b: string) => {
  if (a === b) return 1;
  const short = Math.min(a.length, b.length);
  if (short >= 4 && (a.startsWith(b) || b.startsWith(a))) return 0.85;
  const likeness = 1 - editDistance(a, b) / Math.max(a.length, b.length);
  return likeness >= 0.7 ? likeness * 0.95 : 0;
};

// True when two inventory names are the same product written differently, such
// as "BIOGESIC TAB 1'S" and "BIOGESIC TABLET 1s". Sizes and counts must agree.
const sameProductName = (a: string, b: string) => {
  const key = (name: string) =>
    name
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9.%]+/g, ' ')
      .trim()
      .split(' ')
      .map((t) => ITEM_FORMS[t] || t)
      .sort()
      .join(' ');
  return key(a) === key(b);
};

// Ranks inventory items for one request. A different strength is never picked
// automatically (500mg is not 250mg), it is only listed as a similar item.
const rankInventory = (requested: string, hits: InventoryHit[]) => {
  const want = readItemName(requested);
  const ranked = hits
    .map((hit) => {
      const have = readItemName(hit.item_name);
      const scores = want.words.map((w) =>
        Math.max(0, ...have.words.map((h) => wordLikeness(w, h)))
      );
      const wordScore = scores.length
        ? scores.reduce((sum, n) => sum + n, 0) / scores.length
        : 0;
      const strengthFound = want.strengths.every((x) => have.strengths.includes(x));
      const strengthConflict =
        want.strengths.length > 0 && have.strengths.length > 0 && !strengthFound;
      const formConflict =
        want.forms.length > 0 &&
        have.forms.length > 0 &&
        !want.forms.some((f) => have.forms.includes(f));
      const extraWords = Math.max(0, have.words.length - want.words.length);
      return {
        hit,
        wordScore,
        strengthConflict,
        sure:
          scores.length > 0 &&
          scores.every((n) => n === 1) &&
          !formConflict &&
          strengthFound &&
          have.strengths.every((x) => want.strengths.includes(x)) &&
          extraWords === 0,
        score:
          wordScore -
          (strengthConflict ? 0.3 : 0) -
          (!strengthConflict && !strengthFound ? 0.05 : 0) -
          (formConflict ? 0.1 : 0) -
          Math.min(extraWords, 5) * 0.02,
      };
    })
    .filter((x) => x.wordScore >= 0.45)
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.hit.stock > 0) - Number(a.hit.stock > 0) ||
        a.hit.item_name.localeCompare(b.hit.item_name)
    );
  const best = ranked[0];
  const usable = best && best.wordScore >= 0.7 && !best.strengthConflict;
  // Equally good items need a person to choose, except an out-of-stock
  // duplicate of the item that is in stock.
  const tied =
    usable &&
    ranked
      .slice(1)
      .some(
        (x) =>
          x.score === best.score &&
          !(
            best.hit.stock > 0 &&
            x.hit.stock <= 0 &&
            sameProductName(best.hit.item_name, x.hit.item_name)
          )
      );
  return {
    pick: usable ? best.hit : null,
    status: (!usable ? 'NONE' : best.sure && !tied ? 'MATCH' : 'CHECK') as
      QuoteItem['status'],
    similar: ranked.slice(0, 6).map((x) => x.hit),
  };
};

const toInventoryHit = (p: any): InventoryHit => ({
  id: String(p.id),
  item_name: p.item_name || 'Unnamed Item',
  price: Number(p.price || 0),
  stock: Number(p.stock || 0),
});
const pesoText = (n: number) =>
  `₱${n.toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
const quoteStatusStyle: Record<QuoteItem['status'], { label: string; cls: string }> = {
  MATCH: { label: '✓ MATCH', cls: 'text-emerald-400' },
  CHECK: { label: '? PLEASE CHECK', cls: 'text-amber-400' },
  NONE: { label: '✕ NOT FOUND', cls: 'text-red-400' },
};

// Drafts the reply to the client. Exact stock is mentioned only when we cannot
// fill the whole quantity.
const buildInquiryReply = (row: any, items: QuoteItem[]) => {
  const asked = (i: QuoteItem) => i.requested || i.item_name;
  const available = items.filter((i) => i.product_id && i.stock > 0);
  const missing = items.filter((i) => !i.product_id || i.stock <= 0);
  const lines: string[] = [
    `Hi ${String(row.customer_name || '').trim() || 'there'},`,
    '',
    'Thank you for your inquiry with Econo Pharma Trading. Here is what we have for you:',
  ];
  if (available.length > 0) {
    lines.push('', 'AVAILABLE');
    let total = 0;
    available.forEach((i) => {
      const qty = Math.min(i.qty, i.stock);
      total += qty * i.price;
      lines.push(
        `- ${i.item_name}: ${qty.toLocaleString()} pcs x ${pesoText(i.price)} = ${pesoText(
          qty * i.price
        )}${
          qty < i.qty
            ? ` (only ${qty.toLocaleString()} of ${i.qty.toLocaleString()} pcs available)`
            : ''
        }`
      );
    });
    lines.push('', `TOTAL: ${pesoText(total)}`);
  }
  if (missing.length > 0) {
    lines.push('', 'NOT AVAILABLE RIGHT NOW');
    missing.forEach((i) => lines.push(`- ${asked(i)}`));
  }
  lines.push(
    '',
    available.length > 0
      ? 'Prices and stock may change until your order is confirmed. If you would like to proceed, just reply to this message and we will prepare your order.'
      : 'We are sorry we cannot fill this for now. Reply to this message if you would like us to look for an alternative.',
    '',
    'Thank you,',
    'Econo Pharma Trading'
  );
  return {
    subject:
      available.length > 0
        ? 'Your quotation from Econo Pharma Trading'
        : 'Your inquiry with Econo Pharma Trading',
    body: lines.join('\n'),
  };
};

function InquiryItems({
  row,
  branchId,
  onSave,
  onOpenOrder,
  onMarkQuoted,
  onToast,
}: {
  row: any;
  branchId: string;
  onSave: (items: QuoteItem[]) => Promise<boolean>;
  onOpenOrder: () => void;
  onMarkQuoted: () => void;
  onToast: (msg: string, type?: 'success' | 'error') => void;
}) {
  const [items, setItems] = useState<QuoteItem[]>(row.quote_items || []);
  const [checked, setChecked] = useState(Array.isArray(row.quote_items));
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState('');
  const [saveState, setSaveState] = useState<'' | 'Saving...' | 'Saved'>('');
  const [similar, setSimilar] = useState<Record<number, InventoryHit[]>>({});
  const [pickIndex, setPickIndex] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [searchHits, setSearchHits] = useState<InventoryHit[]>([]);
  const [reply, setReply] = useState<{ subject: string; body: string } | null>(null);
  const locked = !!row.order_number;

  // ---- Auto-save (short delay, and right away when the card closes) ----
  const saveRef = useRef(onSave);
  saveRef.current = onSave;
  const pending = useRef<QuoteItem[] | null>(null);
  const timer = useRef<any>(null);
  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    if (!pending.current) return true;
    const toSave = pending.current;
    pending.current = null;
    setSaveState('Saving...');
    const ok = await saveRef.current(toSave);
    if (!ok && !pending.current) pending.current = toSave; // try again later
    setSaveState(ok ? 'Saved' : '');
    return ok;
  }, []);
  const change = (next: QuoteItem[]) => {
    setItems(next);
    setReply(null); // the drafted reply would be out of date
    pending.current = next;
    setSaveState('');
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 800);
  };
  useEffect(
    () => () => {
      flush();
    },
    [flush]
  );

  // ---- Inventory lookup: one small query per item, never the whole list ----
  const findInventory = async (requested: string): Promise<InventoryHit[]> => {
    const { words } = readItemName(requested);
    // First letters only, so small misspellings are still found.
    const parts = Array.from(
      new Set(
        [...words]
          .sort((a, b) => b.length - a.length)
          .slice(0, 3)
          .map((w) => w.replace(/[^a-z0-9]/g, '').slice(0, 4))
          .filter((w) => w.length >= 3)
      )
    );
    if (parts.length === 0) return [];
    const { data, error } = await supabase
      .from('inventory')
      .select('id, item_name, price, stock')
      .eq('branch_id', branchId)
      .or(parts.map((w) => `item_name.ilike.%${w}%`).join(','))
      .limit(300);
    if (error) throw error;
    return (data || []).map(toInventoryHit);
  };

  const runCheck = async () => {
    setChecking(true);
    setReply(null);
    setProblem('');
    setPickIndex(null);
    try {
      const extracted: any = await parseInvoiceText(row.items);
      if (!extracted || extracted.error) {
        throw new Error(extracted?.error || 'The AI gave no answer');
      }
      const list: any[] = (
        Array.isArray(extracted) ? extracted : extracted.items || extracted.data || []
      )
        .map((x: any) => ({
          requested: String(x.item_name || x.name || '').trim(),
          qty: Math.max(1, Math.round(parseFloat(x.qty || x.quantity) || 1)),
        }))
        .filter((x: any) => x.requested)
        .slice(0, MAX_AI_ITEMS);
      if (list.length === 0) throw new Error('No items found in the message');

      const nextSimilar: Record<number, InventoryHit[]> = {};
      const next: QuoteItem[] = [];
      // 5 at a time, to stay light on Supabase
      for (let i = 0; i < list.length; i += 5) {
        const batch = list.slice(i, i + 5);
        const hits = await Promise.all(batch.map((x) => findInventory(x.requested)));
        batch.forEach((x, k) => {
          const result = rankInventory(x.requested, hits[k]);
          nextSimilar[i + k] = result.similar;
          next.push({
            requested: x.requested,
            qty: x.qty,
            product_id: result.pick?.id || '',
            item_name: result.pick?.item_name || '',
            price: result.pick?.price || 0,
            stock: result.pick?.stock || 0,
            status: result.status,
          });
        });
      }
      setSimilar(nextSimilar);
      setItems(next);
      setChecked(true);
      pending.current = next;
      await flush();
    } catch (err: any) {
      setProblem(err?.message || 'Could not check the items');
    } finally {
      setChecking(false);
    }
  };

  // First time opened: check automatically. Later: just refresh price + stock.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!checked) {
      if (row.items && !locked && row.status !== 'LOST') runCheck();
      return;
    }
    const ids = items.map((i) => i.product_id).filter(Boolean);
    if (locked || ids.length === 0) return;
    supabase
      .from('inventory')
      .select('id, item_name, price, stock')
      .in('id', ids)
      .then(({ data }: any) => {
        if (!data) return;
        const live = new Map<string, InventoryHit>(
          data.map((p: any) => [String(p.id), toInventoryHit(p)])
        );
        setItems((prev) =>
          prev.map((i) => {
            const p = live.get(i.product_id);
            return p
              ? { ...i, item_name: p.item_name, price: p.price, stock: p.stock }
              : i;
          })
        );
      });
  }, []);

  // Manual search while choosing an item
  useEffect(() => {
    const term = search.trim().replace(/[%,()]/g, ' ').trim();
    if (pickIndex === null || term.length < 2) {
      setSearchHits([]);
      return;
    }
    let active = true;
    const t = setTimeout(async () => {
      const { data } = await supabase
        .from('inventory')
        .select('id, item_name, price, stock')
        .eq('branch_id', branchId)
        .ilike('item_name', `%${term}%`)
        .order('item_name', { ascending: true })
        .limit(20);
      if (active) setSearchHits((data || []).map(toInventoryHit));
    }, 300);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [search, pickIndex, branchId]);

  const openPicker = (index: number | null) => {
    setPickIndex((prev) => (prev === index ? null : index));
    setSearch('');
  };
  const choose = (index: number, p: InventoryHit) => {
    change(
      items.map((i, k) =>
        k === index
          ? {
              ...i,
              product_id: p.id,
              item_name: p.item_name,
              price: p.price,
              stock: p.stock,
              status: 'MATCH' as const,
            }
          : i
      )
    );
    openPicker(null);
  };
  const removeAt = (index: number) => {
    change(items.filter((_, k) => k !== index));
    setSimilar({});
    openPicker(null);
  };

  const openReply = () => {
    const unsure = items.filter((i) => i.status === 'CHECK').length;
    if (unsure > 0) {
      onToast(
        `Please confirm ${unsure} item${unsure > 1 ? 's' : ''} marked PLEASE CHECK first`,
        'error'
      );
      return;
    }
    setReply(buildInquiryReply(row, items));
  };
  const copyReply = async () => {
    if (!reply) return false;
    try {
      await navigator.clipboard.writeText(reply.body);
      return true;
    } catch {
      onToast('Could not copy. Please select the text and copy it.', 'error');
      return false;
    }
  };
  const emailReply = async () => {
    if (!reply) return;
    const to = `mailto:${encodeURIComponent(String(row.email).trim())}?subject=${encodeURIComponent(
      reply.subject
    )}`;
    const full = `${to}&body=${encodeURIComponent(reply.body.replace(/\n/g, '\r\n'))}`;
    if (full.length <= 1900) {
      window.location.href = full;
      return;
    }
    // Some email apps cut long drafts, so long replies are pasted instead.
    if (await copyReply()) {
      onToast('Long message copied. Paste it into the email.', 'success');
      window.location.href = to;
    }
  };

  const chosen = items.filter((i) => i.product_id);
  const total = chosen.reduce((sum, i) => sum + i.qty * i.price, 0);
  const mentionsPack = /\b(box|boxes|bx|pack|packs|case|cases|dozen)\b/i.test(
    row.items || ''
  );
  const options = search.trim().length >= 2 ? searchHits : similar[pickIndex ?? -1] || [];

  return (
    <div className="rounded-xl border border-white/10 bg-slate-900/40 p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[10px] font-black uppercase tracking-widest text-sky-400">
          Items vs. our inventory
          {checked && !checking && ` · ${items.filter((i) => i.status === 'MATCH').length} of ${
              items.length
            } confirmed`}
        </span>
        <span className="flex items-center gap-2 text-[11px] text-slate-400">
          {saveState}
          {!locked && row.items && (
            <button
              onClick={() => {
                if (
                  !checked ||
                  window.confirm('Check again with AI? This replaces the list below.')
                )
                  runCheck();
              }}
              disabled={checking}
              className="px-3 py-1 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-black disabled:opacity-50"
            >
              {checking ? 'CHECKING...' : checked ? '✨ CHECK AGAIN' : '✨ CHECK WITH AI'}
            </button>
          )}
        </span>
      </div>

      {problem && (
        <div className="text-red-400 font-bold">
          Could not check the items: {problem}. Try again, or add them by hand.
        </div>
      )}
      {mentionsPack && items.length > 0 && !locked && (
        <div className="text-amber-400 font-bold">
          ⚠️ The client mentioned boxes or packs. Our price and stock are per
          piece, so please check each quantity.
        </div>
      )}

      {items.map((item, index) => {
        const style = quoteStatusStyle[item.status];
        const short = item.product_id && item.stock < item.qty;
        return (
          <div key={index} className="border-t border-white/10 pt-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex-1 min-w-[180px]">
                <div className="text-[11px] text-slate-400">
                  Asked: {item.requested || 'added by staff'}
                </div>
                <div className="font-bold text-white break-words">
                  {item.item_name || 'No inventory item chosen'}
                </div>
                <div className="flex flex-wrap gap-x-3 text-[11px] font-bold">
                  <span className={style.cls}>{style.label}</span>
                  {item.product_id && (
                    <>
                      <span className={short ? 'text-red-400' : 'text-slate-400'}>
                        Stock {item.stock.toLocaleString()}
                        {short &&
                          (item.stock > 0
                            ? ` (short by ${(item.qty - item.stock).toLocaleString()})`
                            : ' (out of stock)')}
                      </span>
                      <span className="text-slate-400">{pesoText(item.price)} each</span>
                    </>
                  )}
                </div>
              </div>
              <input
                type="number"
                min={1}
                aria-label={`Quantity for ${item.requested || item.item_name}`}
                value={item.qty || ''}
                disabled={locked}
                onChange={(e) =>
                  change(
                    items.map((i, k) =>
                      k === index
                        ? { ...i, qty: Math.max(0, Math.floor(Number(e.target.value))) }
                        : i
                    )
                  )
                }
                onBlur={() => {
                  if (item.qty < 1)
                    change(items.map((i, k) => (k === index ? { ...i, qty: 1 } : i)));
                }}
                className="w-20 bg-slate-950 border border-white/10 rounded-xl px-2 py-1.5 text-center font-bold text-white outline-none"
              />
              <span className="w-24 text-right font-black text-white">
                {item.product_id ? pesoText(item.qty * item.price) : '—'}
              </span>
              {!locked && (
                <>
                  {item.status === 'CHECK' && (
                    <button
                      onClick={() =>
                        change(
                          items.map((i, k) =>
                            k === index ? { ...i, status: 'MATCH' as const } : i
                          )
                        )
                      }
                      className="px-2 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 font-black"
                      style={{ color: '#fff' }}
                    >
                      CORRECT
                    </button>
                  )}
                  <button
                    onClick={() => openPicker(index)}
                    aria-expanded={pickIndex === index}
                    className="px-2 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-black"
                  >
                    {item.product_id ? 'CHANGE' : 'FIND ITEM'}
                  </button>
                  <button
                    onClick={() => removeAt(index)}
                    aria-label={`Remove ${item.requested || item.item_name}`}
                    className="px-2 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-red-400 font-black"
                  >
                    ✕
                  </button>
                </>
              )}
            </div>
            {pickIndex === index && (
              <div className="mt-2 rounded-xl border border-white/10 bg-slate-950 p-2">
                <input
                  autoFocus
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search inventory..."
                  aria-label="Search inventory"
                  className={inputClass}
                />
                <div className="max-h-48 overflow-auto mt-1">
                  {options.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => choose(index, p)}
                      className="w-full flex justify-between gap-3 text-left px-2 py-1.5 rounded-lg hover:bg-slate-800 text-white"
                    >
                      <span className="break-words">{p.item_name}</span>
                      <span className="whitespace-nowrap text-slate-400">
                        {pesoText(p.price)} · {p.stock.toLocaleString()} in stock
                      </span>
                    </button>
                  ))}
                  {options.length === 0 && (
                    <div className="px-2 py-1.5 text-slate-400">
                      {search.trim().length >= 2
                        ? 'No item found.'
                        : 'Type at least 2 letters.'}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2">
        {locked ? (
          <span className="font-bold text-sky-400">
            Order {row.order_number} was created from this inquiry.
          </span>
        ) : (
          <button
            onClick={() => {
              change([
                ...items,
                {
                  requested: '',
                  qty: 1,
                  product_id: '',
                  item_name: '',
                  price: 0,
                  stock: 0,
                  status: 'NONE',
                },
              ]);
              setChecked(true);
              setPickIndex(items.length);
              setSearch('');
            }}
            disabled={checking}
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-black disabled:opacity-50"
          >
            + ADD ITEM
          </button>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-black text-white">Total {pesoText(total)}</span>
          {!locked && (
            <button
              onClick={() => (reply ? setReply(null) : openReply())}
              disabled={checking || items.length === 0}
              aria-expanded={!!reply}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-sky-400 font-black disabled:opacity-50"
            >
              ✉️ REPLY
            </button>
          )}
          {!locked && (
            <button
              onClick={async () => {
                if (await flush()) onOpenOrder();
              }}
              disabled={checking || chosen.length === 0}
              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 font-black disabled:opacity-50"
              style={{ color: '#fff' }}
            >
              QUOTE / ORDER →
            </button>
          )}
        </div>
      </div>

      {reply && !locked && (
        <div className="rounded-xl border border-sky-500/30 bg-slate-950 p-3 space-y-2">
          <div className="text-[11px] text-slate-400">
            To: {row.email || 'no email given, use COPY for Messenger or text'}
          </div>
          {items.some((i) => !i.product_id) && (
            <div className="text-amber-400 font-bold">
              ⚠️ Items marked NOT FOUND are listed as not available. Search for
              them first if you may carry them under another name.
            </div>
          )}
          <input
            value={reply.subject}
            onChange={(e) => setReply({ ...reply, subject: e.target.value })}
            aria-label="Email subject"
            className={inputClass}
          />
          <textarea
            value={reply.body}
            onChange={(e) => setReply({ ...reply, body: e.target.value })}
            aria-label="Reply message"
            rows={14}
            className={inputClass}
          />
          <div className="flex flex-wrap gap-2">
            <button
              onClick={emailReply}
              disabled={!row.email}
              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 font-black disabled:opacity-50"
              style={{ color: '#fff' }}
            >
              OPEN IN EMAIL
            </button>
            <button
              onClick={async () => {
                if (await copyReply()) onToast('Message copied', 'success');
              }}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-black"
            >
              COPY
            </button>
            {(row.status === 'NEW' || row.status === 'CONTACTED') && (
              <button
                onClick={onMarkQuoted}
                className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-black"
              >
                SENT, MARK AS QUOTED
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}