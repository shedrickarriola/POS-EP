'use client';
import React, {
  useEffect,
  useState,
  useMemo,
  useLayoutEffect,
  useRef,
} from 'react';
import { supabase } from '@/lib/supabase';
import { useRouter } from 'next/navigation';
import {
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
  Search,
  Calendar,
  XCircle,
  Calculator,
  ShoppingCart,
  Hash,
  UserCheck,
  ShieldCheck,
  AlertCircle,
  Store,
  CheckCircle2,
  Clock,
  Loader2,
  MapPin,
  Plus,
  PlusCircle,
  Sparkles,
  Check,
  User,
  ShieldAlert,
  FileText,
  Camera,
  X,
} from 'lucide-react';

// Verification Helper: same AI extraction action used on the New Order page
import { parseInvoiceImage } from '@/app/actions/parseInvoice';

// --- LEVENSHTEIN DISTANCE UTILITY (same approach as New Order's AI matching) ---
const getLevenshteinDistance = (a: string, b: string): number => {
  const matrix = Array.from({ length: a.length + 1 }, () =>
    Array.from({ length: b.length + 1 }, (_, i) => i)
  );
  for (let i = 1; i <= a.length; i++) matrix[i][0] = i;
  for (let j = 1; j <= b.length; j++) matrix[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      matrix[i][j] = Math.min(
        matrix[i - 1][j] + 1,
        matrix[i][j - 1] + 1,
        matrix[i - 1][j - 1] + cost
      );
    }
  }
  return matrix[a.length][b.length];
};

// Lowercase, strip punctuation, collapse whitespace so "Biogesic 500mg" and
// "biogesic-500 mg" compare the same way.
const normalizeItemNameForMatch = (s: string): string =>
  (s || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// Scores how likely `shortName` (usually the shortened, human-written name
// from the uploaded document) refers to the same product as `fullName`
// (the full POS/inventory item name). Returns 0 (no relation) to 1 (identical).
const computeItemNameMatchScore = (
  shortName: string,
  fullName: string
): number => {
  const a = normalizeItemNameForMatch(shortName);
  const b = normalizeItemNameForMatch(fullName);
  if (!a || !b) return 0;
  if (a === b) return 1;

  // The shortened name is usually a truncated version of the full POS name,
  // e.g. "Biogesic" inside "Biogesic 500mg Tablet" — treat that as a strong match.
  if (b.includes(a) || a.includes(b)) {
    const shorter = Math.min(a.length, b.length);
    const longer = Math.max(a.length, b.length);
    return 0.75 + 0.25 * (shorter / longer);
  }

  // Token-by-token prefix overlap (handles abbreviations like "Amox" -> "Amoxicillin")
  const tokensA = a.split(' ').filter(Boolean);
  const tokensB = b.split(' ').filter(Boolean);
  const tokenScore = tokensA.length
    ? tokensA.filter((ta) =>
        tokensB.some(
          (tb) => tb === ta || tb.startsWith(ta) || ta.startsWith(tb)
        )
      ).length / tokensA.length
    : 0;

  // Fallback: normalized edit distance, for near-miss spelling/OCR differences
  const dist = getLevenshteinDistance(a, b);
  const levScore = 1 - dist / Math.max(a.length, b.length, 1);

  return Math.max(tokenScore * 0.9, levScore, 0);
};

// --- PAGED FETCH HELPER ---
// Supabase/PostgREST silently caps every response at the project's max_rows
// (1000 by default), no matter what .limit() asks for. Anything that needs
// "all matching rows" (Day View month, header totals, staff dropdown) has to
// page through with .range(). Stops on the first empty page, so it still
// works if max_rows was lowered below FETCH_CHUNK. `isStale` lets a caller
// abandon the loop if a newer request has started in the meantime.
const FETCH_CHUNK = 1000;
const fetchAllPages = async (
  makeQuery: () => any,
  isStale?: () => boolean
): Promise<any[] | null> => {
  const rows: any[] = [];
  let from = 0;
  for (let guard = 0; guard < 500; guard++) {
    const { data, error } = await makeQuery().range(
      from,
      from + FETCH_CHUNK - 1
    );
    if (error) throw error;
    if (isStale && isStale()) return null;
    if (!data || data.length === 0) break;
    rows.push(...data);
    from += data.length;
  }
  return rows;
};

// Sums the order-level amount columns. Number() guards against numeric
// columns arriving as strings (which would string-concatenate with +).
const sumOrderTotals = (rows: any[]) =>
  (rows || []).reduce(
    (acc, o) => ({
      total: acc.total + (Number(o.total_amount) || 0),
      generic: acc.generic + (Number(o.generic_amt) || 0),
      branded: acc.branded + (Number(o.branded_amt) || 0),
    }),
    { total: 0, generic: 0, branded: 0 }
  );

// PostgREST's .or() filter string treats commas and parentheses as syntax,
// so a search like "Juan, Dela Cruz" would break the whole query.
const sanitizeSearchTerm = (s: string): string =>
  (s || '').replace(/[,()]/g, ' ').replace(/\s+/g, ' ').trim();

const ORDER_LIST_SELECT = '*, order_items(*, inventory!product_id(item_name))';

// ==================== THEME (LIGHT/DARK) ====================
// Scoped light-mode overrides, same elevation system as StaffHub/NewOrder/
// NewPO/PurchaseOrderList. Applied only when an ancestor has
// data-theme="light"; dark stays untouched. Like PurchaseOrderList, this
// file leans on translucent slate-950/slate-900 surfaces for toolbars,
// table headers, and recessed detail panels rather than solid ones, so the
// mapping is tailored to that rather than reused verbatim.
// NOTE: bg-slate-950 and text-white both sit directly on the root wrapper
// div alongside data-theme, so both need the same-element selector form
// (no space) in addition to the normal descendant form.
const THEME_OVERRIDES = `
  [data-theme-loading='true'],
  [data-theme-loading='true'] * { transition: none !important; }

  [data-theme='dark'] { color-scheme: dark; }
  [data-theme='light'] { color-scheme: light; }

  /* Page & recessed/inset wells (translucent slate-950) */
  [data-theme='light'] .bg-slate-950,
  [data-theme='light'].bg-slate-950 { background-color: #f1f5f9 !important; }
  [data-theme='light'] .bg-slate-950\\/20 { background-color: rgba(203,213,225,0.55) !important; }
  [data-theme='light'] .bg-slate-950\\/30 { background-color: rgba(203,213,225,0.6) !important; }
  [data-theme='light'] .bg-slate-950\\/60 {
    background-color: rgba(255,255,255,0.9) !important;
    box-shadow: 0 1px 3px rgba(15,23,42,0.06) !important;
  }
  [data-theme='light'] .bg-slate-950\\/40 {
    background-color: rgba(255,255,255,0.94) !important;
    box-shadow: 0 1px 3px rgba(15,23,42,0.07), 0 6px 20px rgba(15,23,42,0.10) !important;
  }
  [data-theme='light'] .bg-slate-950\\/50 {
    background-color: rgba(255,255,255,0.92) !important;
    box-shadow: 0 1px 3px rgba(15,23,42,0.07), 0 6px 20px rgba(15,23,42,0.10) !important;
  }
  [data-theme='light'] .bg-black\\/20 { background-color: rgba(203,213,225,0.55) !important; }
  [data-theme='light'] .bg-black\\/40 { background-color: rgba(203,213,225,0.68) !important; }

  /* Card / panel surfaces */
  [data-theme='light'] .bg-slate-900 {
    background-color: #ffffff !important;
    box-shadow: 0 1px 3px rgba(15,23,42,0.07), 0 6px 20px rgba(15,23,42,0.10) !important;
  }
  [data-theme='light'] .bg-slate-900\\/50 {
    background-color: rgba(255,255,255,0.92) !important;
    box-shadow: 0 1px 3px rgba(15,23,42,0.07), 0 6px 20px rgba(15,23,42,0.10) !important;
  }
  [data-theme='light'] .bg-slate-900\\/80 {
    background-color: rgba(255,255,255,0.96) !important;
    box-shadow: 0 1px 3px rgba(15,23,42,0.06) !important;
  }
  [data-theme='light'] .bg-slate-900\\/30 { background-color: rgba(255,255,255,0.72) !important; }
  [data-theme='light'] .bg-slate-800 { background-color: #e2e8f0 !important; }
  [data-theme='light'] .bg-slate-800\\/40 { background-color: rgba(203,213,225,0.65) !important; }
  [data-theme='light'] .bg-slate-800\\/50 { background-color: rgba(226,232,240,0.75) !important; }
  [data-theme='light'] .bg-slate-700 { background-color: #cbd5e1 !important; }

  /* Hover / disabled states */
  [data-theme='light'] .hover\\:bg-slate-800:hover { background-color: #e2e8f0 !important; }
  [data-theme='light'] .hover\\:bg-slate-800\\/40:hover { background-color: rgba(203,213,225,0.65) !important; }
  [data-theme='light'] .hover\\:bg-slate-700:hover { background-color: #cbd5e1 !important; }
  [data-theme='light'] .disabled\\:bg-slate-800:disabled { background-color: #e2e8f0 !important; }
  [data-theme='light'] .disabled\\:bg-slate-700:disabled { background-color: #e2e8f0 !important; }
  [data-theme='light'] .disabled\\:text-slate-600:disabled { color: #94a3b8 !important; }
  [data-theme='light'] .hover\\:bg-white\\/\\[0\\.02\\]:hover { background-color: rgba(15,23,42,0.03) !important; }
  [data-theme='light'] .bg-white\\/5 { background-color: rgba(15,23,42,0.04) !important; }

  /* Text */
  [data-theme='light'] .text-white,
  [data-theme='light'].text-white { color: #0f172a !important; }
  [data-theme='light'] .text-slate-100 { color: #0f172a !important; }
  [data-theme='light'] .text-slate-200 { color: #1e293b !important; }
  [data-theme='light'] .text-slate-300 { color: #334155 !important; }
  [data-theme='light'] .text-slate-400 { color: #475569 !important; }
  [data-theme='light'] .text-slate-600 { color: #94a3b8 !important; }
  [data-theme='light'] .text-slate-700 { color: #cbd5e1 !important; }
  [data-theme='light'] .hover\\:text-white:hover { color: #0f172a !important; }
  [data-theme='light'] .hover\\:text-slate-300:hover { color: #334155 !important; }

  /* Borders */
  [data-theme='light'] .border-white\\/5 { border-color: rgba(15,23,42,0.06) !important; }
  [data-theme='light'] .border-white\\/10 { border-color: rgba(15,23,42,0.08) !important; }
  [data-theme='light'] .divide-white\\/5 > :not([hidden]) ~ :not([hidden]) { border-color: rgba(15,23,42,0.06) !important; }

  /* Accent text: darken bright dark-mode shades for light-background contrast */
  [data-theme='light'] .text-blue-400 { color: #2563eb !important; }
  [data-theme='light'] .text-blue-500 { color: #2563eb !important; }
  [data-theme='light'] .text-blue-300 { color: #2563eb !important; }
  [data-theme='light'] .text-emerald-400 { color: #059669 !important; }
  [data-theme='light'] .text-emerald-500 { color: #059669 !important; }
  [data-theme='light'] .text-amber-400 { color: #d97706 !important; }
  [data-theme='light'] .text-amber-500 { color: #b45309 !important; }
  [data-theme='light'] .text-red-400 { color: #dc2626 !important; }
  [data-theme='light'] .text-red-500 { color: #dc2626 !important; }
`;

export default function SalesOrderList() {
  const router = useRouter();

  // Data States
  const [orders, setOrders] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const [confirmingCreate, setConfirmingCreate] = useState<string | null>(null);
  // Auth & Verification States (From Purchase Order Logic)
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [isVerifying, setIsVerifying] = useState<string | null>(null);
  // Theme preference: mirrors profiles.theme (same source/cache key as
  // StaffHub, NewOrder, NewPO, and PurchaseOrderList). Defaults to 'dark'
  // until loaded, and stays 'dark' if the column is null/unset. No toggle
  // control here.
  const [theme, setTheme] = useState<'light' | 'dark'>('dark');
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
  // Authoritative sync. Fully self-contained (own getSession call) rather
  // than reusing the existing init effect below, since that effect's
  // profile query only selects full_name/role/auditor, not id/theme. Also
  // refreshes the shared cache the layout effect above reads from.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session || cancelled) return;
      const { data } = await supabase
        .from('profiles')
        .select('theme')
        .eq('id', session.user.id)
        .single();
      if (!cancelled) {
        const resolved = data?.theme === 'light' ? 'light' : 'dark';
        setTheme(resolved);
        localStorage.setItem('staffhub_theme', resolved);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  const [view, setView] = useState('day');
  const [currentMonth, setCurrentMonth] = useState(new Date());
  // Branch State
  const [currentBranchId, setCurrentBranchId] = useState<string | null>(null);
  const [currentBranchName, setCurrentBranchName] = useState<string>('');

  // Pagination & Filter States
  const [currentPage, setCurrentPage] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [pageSize] = useState(30);
  const [searchTerm, setSearchTerm] = useState('');
  const [searchTotals, setSearchTotals] = useState({
    total: 0,
    generic: 0,
    branded: 0,
  });
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [staffList, setStaffList] = useState<string[]>([]);
  const [selectedStaff, setSelectedStaff] = useState('');
  // Draft filter values: what's typed/picked in the filter bar but not yet
  // applied. The applied values above (searchTerm/startDate/endDate/
  // selectedStaff) only change when Search (or Enter) is pressed, so a
  // half-typed search or half-set date range never fires a query.
  const [searchInput, setSearchInput] = useState('');
  const [startDateInput, setStartDateInput] = useState('');
  const [endDateInput, setEndDateInput] = useState('');
  const [selectedStaffInput, setSelectedStaffInput] = useState('');
  // Bumped by the Search button so pressing it always re-runs the query,
  // even when the filters didn't change (acts as a refresh).
  const [refreshKey, setRefreshKey] = useState(0);
  const [totalsLoading, setTotalsLoading] = useState(false);
  // Request sequence numbers: only the newest request may write to state,
  // so a slow older response can't overwrite a newer one.
  const fetchSeqRef = useRef(0);
  const totalsSeqRef = useRef(0);
  // Agent reassignment (office branches only)
  const [agentList, setAgentList] = useState<any[]>([]);
  const [isEditingAgent, setIsEditingAgent] = useState<string | null>(null);
  const [tempAgent, setTempAgent] = useState<string>('');
  const [isSavingAgent, setIsSavingAgent] = useState(false);
  // Add this near your other useState hooks (like loading, orders, etc.)
  const [justMappedId, setJustMappedId] = useState<string | null>(null);
  // Near your other states (orders, loading, etc.)
  const [mappingSuggestions, setMappingSuggestions] = useState<{
    [key: string]: any[];
  }>({});
  const [isSearchingSuggestions, setIsSearchingSuggestions] = useState<
    string | null
  >(null);
  // Add these to your state declarations

  const [isEditingBranch, setIsEditingBranch] = useState<string | null>(null);

  const [tempBranch, setTempBranch] = useState('');
  const [isUpdating, setIsUpdating] = useState(false);
  const [justMapped, setJustMapped] = useState<string | null>(null);
  // Get today's date in PHT for validation
  const todayPHT = new Date().toLocaleDateString('en-CA', {
    timeZone: 'Asia/Manila',
  });
  // This stores the list of branches from the DB
  const [availableBranches, setAvailableBranches] = useState<any[]>([]);
  // This stores the branch ID while you are clicking the dropdown
  const [tempBranchId, setTempBranchId] = useState<string>('');
  // 1. Add View State
  const [viewMode, setViewMode] = useState<'orders' | 'days'>('orders');

  // --- VERIFICATION HELPER STATE (Auditor-only, Day View) ---
  const [showVerificationHelper, setShowVerificationHelper] = useState(false);
  const [vhDate, setVhDate] = useState('');
  const [vhSoFrom, setVhSoFrom] = useState('');
  const [vhSoTo, setVhSoTo] = useState('');
  const [vhPosItems, setVhPosItems] = useState<any[]>([]);
  const [vhLoadingPos, setVhLoadingPos] = useState(false);
  const [vhUploadedItems, setVhUploadedItems] = useState<any[]>([]);
  const [vhIsScanning, setVhIsScanning] = useState(false);
  const [vhHasVerified, setVhHasVerified] = useState(false);
  const [vhBulkVerifying, setVhBulkVerifying] = useState(false);

  const daySummary = useMemo(() => {
    if (!orders || orders.length === 0) return [];

    const groups = {};

    orders.forEach((order) => {
      const dateKey = order.created_date_pht || 'No Date';

      if (!groups[dateKey]) {
        groups[dateKey] = {
          date: dateKey,
          genericSales: 0,
          brandedSales: 0,
          totalSales: 0, // Gross Total
          discount: 0, // Total Day Discount
          actualSales: 0, // Net Total
          needsVerification: 0,
          orders: [],
        };
      }

      // Track verification using the is_checked property
      if (!order.is_checked) {
        groups[dateKey].needsVerification += 1;
      }

      const items = order.order_items || [];

      items.forEach((item) => {
        // Calculate Gross: (Quantity * Unit Price)
        const itemGross =
          (Number(item.quantity) || 0) * (Number(item.unit_price) || 0);

        // Get Actual: (Subtotal column from DB)
        const itemActual = Number(item.subtotal || 0);

        // Calculate Discount: (Gross - Actual)
        const itemDiscount = itemGross - itemActual;

        // Identify Category (Generic vs Branded)
        const cat = (
          item.type ||
          item.inventory?.item_type ||
          ''
        ).toUpperCase();
        if (cat === 'GENERIC') {
          groups[dateKey].genericSales += itemGross;
        } else {
          groups[dateKey].brandedSales += itemGross;
        }

        // Aggregate into Day Totals
        groups[dateKey].totalSales += itemGross;
        groups[dateKey].discount += itemDiscount;
        groups[dateKey].actualSales += itemActual;
      });

      groups[dateKey].orders = [...groups[dateKey].orders, order].sort(
        (a, b) =>
          new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
      );
    });

    return Object.values(groups).sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
    );
  }, [orders]);

  useEffect(() => {
    const fetchBranches = async () => {
      const { data, error } = await supabase
        .from('branches')
        .select('id, branch_name, is_office_use')
        .order('branch_name', { ascending: true });

      if (error) {
        console.error('Error loading branches:', error);
      } else {
        // This is the function that was "not defined" before
        setAvailableBranches(data || []);
      }
    };

    fetchBranches();
  }, []);
  // 1. INITIALIZATION & BRANCH RECOVERY (Retained from ol3526.txt)
  useEffect(() => {
    const init = async () => {
      setLoading(true);
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) return router.push('/login');

      // Fetch profile for role-based verification
      const { data: profile } = await supabase
        .from('profiles')
        .select('full_name, role, auditor')
        .eq('id', session.user.id)
        .single();
      setCurrentUser(profile);

      const savedBranch = localStorage.getItem('active_branch');
      let id = null;
      let name = null;

      if (savedBranch) {
        try {
          const parsedBranch = JSON.parse(savedBranch);
          id = parsedBranch.id;
          name = parsedBranch.branch_name;
        } catch (err) {
          console.error('Error parsing branch:', err);
        }
      }

      if (!id && session.user?.user_metadata?.branch_id) {
        id = session.user.user_metadata.branch_id;
        name = session.user.user_metadata.branch_name || 'Assigned Branch';
      }

      if (id) {
        setCurrentBranchId(id);
        setCurrentBranchName(name || 'Active Branch');
      }
      setLoading(false);
    };
    init();
  }, [router]);
  const fetchSuggestions = async (item: any, branchId: string) => {
    setIsSearchingSuggestions(item.id);

    try {
      const { data, error } = await supabase.rpc(
        'find_similar_inventory_items',
        {
          p_branch_id: branchId,
          p_search_name: item.inventory?.item_name || '',
          p_threshold: 12, // Adjusts the "fuzziness" of the match
        }
      );

      if (error) throw error;

      if (data) {
        setMappingSuggestions((prev) => ({ ...prev, [item.id]: data }));
      }
    } catch (err: any) {
      console.error('Fuzzy search failed:', err.message);
    } finally {
      setIsSearchingSuggestions(null);
    }
  };

  const handleMapToDifferentId = async (
    orderId: string,
    item: any,
    newInventoryId: string
  ) => {
    setLoading(true);
    try {
      const currentOrder = orders.find((o) => o.id === orderId);
      if (!currentOrder) throw new Error('Order context not found.');

      // 1. Deduct from the NEW matched inventory ID
      const { error: stockErr } = await supabase.rpc(
        'decrement_inventory_stock',
        {
          p_branch_id: currentOrder.branch_id,
          p_product_id: newInventoryId,
          p_quantity: Number(item.quantity),
        }
      );
      if (stockErr) throw stockErr;

      // 2. Update the specific order_item
      const { error: itemErr } = await supabase
        .from('order_items')
        .update({
          product_id: newInventoryId,
          isTransferred: 'NO',
        })
        .eq('id', item.id);
      if (itemErr) throw itemErr;

      // --- STEP 3: CHECK IF ALL ITEMS ARE NOW MAPPED ---
      // Check if there are any OTHER items in this order that still have isTransferred === 'YES'
      const stillNeedsMapping = currentOrder.order_items.some(
        (oi: any) => oi.id !== item.id && oi.isTransferred === 'YES'
      );

      // If no other items need mapping, update the main order flag
      if (!stillNeedsMapping) {
        await supabase
          .from('orders')
          .update({ isTransferred: 'NO' })
          .eq('id', orderId);
      }
      // ------------------------------------------------

      // --- MODERN SUCCESS SIGNAL (NO POPUPS) ---
      setJustMapped(item.id); // Triggers the green glow in your UI

      // Give the user 1.5 seconds to see the "READY ✓" success state before refreshing
      setTimeout(() => {
        window.location.reload();
      }, 1500);
    } catch (err: any) {
      alert(`Mapping failed: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handleCreateAndMapItem = async (orderId: string, item: any) => {
    setLoading(true);
    try {
      const currentOrder = orders.find((o) => o.id === orderId);
      if (!currentOrder) throw new Error('Order context not found.');

      const { data: newProd, error: invErr } = await supabase
        .from('inventory')
        .insert([
          {
            branch_id: currentOrder.branch_id,
            item_name: item.inventory?.item_name || 'New Transferred Item',
            price: item.unit_price,
            item_type: item.type || 'GENERIC',
            stock: -Number(item.quantity),
            stock_quantity: 0,
            sold_weekly: 0,
            sold_monthly: 0,
            sold_yearly: 0,
          },
        ])
        .select()
        .single();

      if (invErr) throw invErr;

      const { error: itemErr } = await supabase
        .from('order_items')
        .update({ product_id: newProd.id, isTransferred: 'NO' })
        .eq('id', item.id);

      if (itemErr) throw itemErr;

      const stillNeeds = currentOrder.order_items.some(
        (oi: any) => oi.id !== item.id && oi.isTransferred === 'YES'
      );

      if (!stillNeeds) {
        await supabase
          .from('orders')
          .update({ isTransferred: 'NO' })
          .eq('id', orderId);
      }

      // --- SUCCESS LOGIC WITHOUT POPUPS ---
      setConfirmingCreate(null);
      setJustMappedId(item.id); // Triggers the green UI state

      // Optional: Only reload after 1.5 seconds so the user sees the success
      setTimeout(() => {
        window.location.reload();
      }, 1500);
    } catch (err: any) {
      console.error(err);
      // For errors, a toast is better, but alert is fine for now
      alert(`Failed: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };
  // 2. FETCH STAFF LIST
  useEffect(() => {
    async function getStaff() {
      if (!currentBranchId) return;
      // Paged: a single select stops at 1000 rows, which dropped any staff
      // who only appear in older orders from the dropdown.
      let data: any[] | null = null;
      try {
        data = await fetchAllPages(() =>
          supabase
            .from('orders')
            .select('created_by')
            .eq('branch_id', currentBranchId)
            .order('created_at', { ascending: false })
        );
      } catch (err: any) {
        console.error('Staff list fetch error:', err?.message || err);
      }

      if (data) {
        const uniqueStaff = Array.from(
          new Set(data.map((item) => item.created_by).filter(Boolean))
        ).sort();
        setStaffList(uniqueStaff as string[]);
      }
    }
    getStaff();
  }, [currentBranchId]);
  // 1. Create a "sliced" version of your orders based on the current page
  // Replace the old paginatedOrders with this:
  // Replace the entire paginatedOrders with this:
  const paginatedOrders = useMemo(() => {
    if (viewMode === 'days') {
      return orders; // Day View = full month
    }
    return orders; // Order View = already paginated by Supabase
  }, [orders, viewMode]);

  // Builds the orders query with every active filter applied. Shared by the
  // list fetch and the header totals fetch so both always agree on exactly
  // which orders are in scope.
  const buildFilteredOrdersQuery = (select: string, withCount = false) => {
    let query: any = supabase
      .from('orders')
      .select(select, withCount ? { count: 'exact' } : undefined)
      .eq('branch_id', currentBranchId);

    // Date filters
    if (startDate) query = query.gte('created_date_pht', startDate);
    if (endDate) query = query.lte('created_date_pht', endDate);

    // DAY VIEW with no explicit dates — scope to the month being browsed
    if (viewMode === 'days' && !startDate && !endDate) {
      const year = currentMonth.getFullYear();
      const month = String(currentMonth.getMonth() + 1).padStart(2, '0');
      const lastDay = new Date(year, currentMonth.getMonth() + 1, 0).getDate();

      query = query
        .gte('created_date_pht', `${year}-${month}-01`)
        .lte(
          'created_date_pht',
          `${year}-${month}-${String(lastDay).padStart(2, '0')}`
        );
    }

    // Text search (Reference / Client) — now applies in both views
    const term = sanitizeSearchTerm(searchTerm);
    if (term) {
      query = query.or(
        `order_number.ilike.%${term}%,client_name.ilike.%${term}%`
      );
    }

    // Staff filter (was in the dependency list but never actually applied)
    if (selectedStaff) query = query.eq('created_by', selectedStaff);

    return query;
  };

  const fetchData = async () => {
    if (!currentBranchId) return;
    const seq = ++fetchSeqRef.current;
    const isStale = () => seq !== fetchSeqRef.current;
    setLoading(true);

    try {
      if (viewMode === 'orders') {
        // ORDER VIEW — clean server-side pagination
        const from = currentPage * pageSize;
        const { data, error, count } = await buildFilteredOrdersQuery(
          ORDER_LIST_SELECT,
          true
        )
          .order('created_at', { ascending: false })
          .range(from, from + pageSize - 1);
        if (error) throw error;
        if (isStale()) return;

        setOrders(data || []);
        setTotalCount(count ?? data?.length ?? 0);
      } else {
        // DAY VIEW — full month, paged past the 1000-row API cap
        const data = await fetchAllPages(
          () =>
            buildFilteredOrdersQuery(ORDER_LIST_SELECT)
              .order('created_date_pht', { ascending: false })
              .order('id', { ascending: true }),
          isStale
        );
        if (data === null || isStale()) return;

        setOrders(data);
        setTotalCount(data.length);
      }
    } catch (err) {
      if (!isStale()) console.error('Fetch Error:', err);
    } finally {
      if (!isStale()) setLoading(false);
    }
  };
  useEffect(() => {
    if (currentBranchId) fetchData();
  }, [
    currentPage,
    viewMode,
    currentMonth,
    searchTerm,
    startDate,
    endDate,
    selectedStaff,
    currentBranchId,
    refreshKey,
  ]);

  // HEADER TOTALS (Order View): sums every order matching the filters, not
  // just the 30 on the current page. Only pulls the three amount columns.
  // Day View totals come straight from the loaded month (see pageMetrics).
  const fetchTotals = async () => {
    if (!currentBranchId || viewMode !== 'orders') return;
    const seq = ++totalsSeqRef.current;
    const isStale = () => seq !== totalsSeqRef.current;
    setTotalsLoading(true);
    try {
      const rows = await fetchAllPages(
        () =>
          buildFilteredOrdersQuery('id, total_amount, generic_amt, branded_amt')
            .order('id', { ascending: true }),
        isStale
      );
      if (rows === null || isStale()) return;
      setSearchTotals(sumOrderTotals(rows));
    } catch (err: any) {
      if (!isStale()) console.error('Totals Fetch Error:', err?.message || err);
    } finally {
      if (!isStale()) setTotalsLoading(false);
    }
  };
  useEffect(() => {
    if (currentBranchId && viewMode === 'orders') fetchTotals();
  }, [
    viewMode,
    searchTerm,
    startDate,
    endDate,
    selectedStaff,
    currentBranchId,
    refreshKey,
  ]);

  // SEARCH BUTTON: commits the draft filter values and re-runs the query.
  const applyFilters = () => {
    let nextStart = startDateInput;
    let nextEnd = endDateInput;
    // A reversed range would always return nothing — swap it instead.
    if (nextStart && nextEnd && nextStart > nextEnd) {
      [nextStart, nextEnd] = [nextEnd, nextStart];
      setStartDateInput(nextStart);
      setEndDateInput(nextEnd);
    }
    setSearchTerm(searchInput.trim());
    setStartDate(nextStart);
    setEndDate(nextEnd);
    setSelectedStaff(selectedStaffInput);
    setCurrentPage(0);
    setRefreshKey((k) => k + 1);
  };

  const resetFilters = () => {
    setSearchInput('');
    setStartDateInput('');
    setEndDateInput('');
    setSelectedStaffInput('');
    setSearchTerm('');
    setStartDate('');
    setEndDate('');
    setSelectedStaff('');
    setCurrentPage(0);
  };

  // True when the filter bar has edits that haven't been searched yet.
  const hasPendingFilters =
    searchInput.trim() !== searchTerm ||
    startDateInput !== startDate ||
    endDateInput !== endDate ||
    selectedStaffInput !== selectedStaff;
  // 1. UPDATED CHANGE DATE LOGIC
  // Inside SalesOrderList component, add these states:
  const [isEditingDate, setIsEditingDate] = useState<string | null>(null);
  const [tempDate, setTempDate] = useState<string>('');
  const [successId, setSuccessId] = useState<string | null>(null);

  // Add the modernization logic:
  const handleChangeDate = async (order: any, newDate: string) => {
    console.log('1. Function Started', { orderId: order.id, newDate });

    if (!newDate || order.created_date_pht === newDate) {
      console.log('2. No change detected, exiting.');
      setIsEditingDate(null);
      return;
    }

    setLoading(true);

    // Safety Timeout: If it takes > 10 seconds, force stop the loading state
    const timeout = setTimeout(() => {
      if (loading) {
        console.error('STUCK: Operation timed out after 10s');
        setLoading(false);
        setIsEditingDate(null);
        alert('The request is taking too long. Please refresh and try again.');
      }
    }, 10000);

    try {
      console.log('3. Updating Orders table...');
      const { error: ordErr } = await supabase
        .from('orders')
        .update({ created_date_pht: newDate })
        .eq('id', order.id);
      if (ordErr) throw ordErr;

      console.log('4. Updating Order Items...');
      const { error: itmErr } = await supabase
        .from('order_items')
        .update({ created_date_pht: newDate })
        .eq('order_id', order.id);
      if (itmErr) throw itmErr;

      console.log('5. Running RPC: Subtract Old Totals...');
      const { error: rpc1 } = await supabase.rpc('sync_daily_sales', {
        p_branch_id: order.branch_id,
        p_date: order.created_date_pht,
        p_gen_amt: -Number(order.generic_amt || 0),
        p_bran_amt: -Number(order.branded_amt || 0),
      });
      if (rpc1) throw rpc1;

      console.log('6. Running RPC: Add New Totals...');
      const { error: rpc2 } = await supabase.rpc('sync_daily_sales', {
        p_branch_id: order.branch_id,
        p_date: newDate,
        p_gen_amt: Number(order.generic_amt || 0),
        p_bran_amt: Number(order.branded_amt || 0),
      });
      if (rpc2) throw rpc2;

      console.log('7. Success! Cleaning up UI...');
      clearTimeout(timeout);
      setSuccessId(`${order.id}-date`);
      setIsEditingDate(null);
      setLoading(false);

      // Give it 1 second to show the "Updated!" checkmark
      setTimeout(() => window.location.reload(), 1000);
    } catch (err: any) {
      clearTimeout(timeout);
      console.error('CRITICAL ERROR CAPTURED:', err);
      setLoading(false);
      setIsEditingDate(null);
      alert(`Error: ${err.message || 'Check database permissions (RLS)'}`);
    }
  };

  // 2. UPDATED CHANGE BRANCH LOGIC
  const handleChangeBranch = async (order: any, newBranchId: string) => {
    if (!newBranchId || order.branch_id === newBranchId) {
      setIsEditingBranch(null);
      return;
    }

    setLoading(true);

    try {
      // --- STEP 1: RETURN STOCK TO OLD BRANCH ---
      if (order.order_items && order.order_items.length > 0) {
        console.log(`Returning stock to branch: ${order.branch_id}`);

        for (const item of order.order_items) {
          // Ensure product_id is the UUID linked to inventory.id
          const pId = item.product_id;
          const qty = Number(item.quantity);

          if (pId) {
            const { error: stockErr } = await supabase.rpc(
              'increment_inventory_stock',
              {
                p_branch_id: order.branch_id, // OLD Branch
                p_product_id: pId, // This is the 'id' in inventory table
                p_quantity: qty,
              }
            );

            if (stockErr) {
              console.error(`Stock update failed for ${pId}:`, stockErr);
            } else {
              console.log(`✅ Returned ${qty} units to inventory id: ${pId}`);
            }
          }
        }
      }

      // --- STEP 2: Update the Order (Move Branch + Flag) ---
      const { error: ordErr } = await supabase
        .from('orders')
        .update({
          branch_id: newBranchId,
          isTransferred: 'YES',
        })
        .eq('id', order.id);

      if (ordErr) throw ordErr;

      // --- STEP 3: Update Order Items (Flag Only) ---
      await supabase
        .from('order_items')
        .update({ isTransferred: 'YES' })
        .eq('order_id', order.id);

      // --- STEP 4: Move Sales Totals (Accounting) ---
      // Subtract from old branch
      await supabase.rpc('sync_daily_sales', {
        p_branch_id: order.branch_id,
        p_date: order.created_date_pht,
        p_gen_amt: -Number(order.generic_amt || 0),
        p_bran_amt: -Number(order.branded_amt || 0),
      });

      // Add to new branch
      await supabase.rpc('sync_daily_sales', {
        p_branch_id: newBranchId,
        p_date: order.created_date_pht,
        p_gen_amt: Number(order.generic_amt || 0),
        p_bran_amt: Number(order.branded_amt || 0),
      });

      setSuccessId(`${order.id}-branch`);
      setIsEditingBranch(null);
      setLoading(false);

      // Reload to reflect changes
      setTimeout(() => window.location.reload(), 1200);
    } catch (err: any) {
      console.error('Transfer Failed:', err);
      setLoading(false);
      alert(`Error: ${err.message}`);
    }
  };

  // 3. CHANGE AGENT (office branches only)
  // orders.agent holds the agent's name; an empty selection saves NULL,
  // which the office reports treat as MAIN OFFICE (no agent). Agent only
  // affects attribution, not stock or daily sales totals, so no RPCs are
  // needed and the row is updated in place instead of reloading the page.
  const handleChangeAgent = async (order: any, newAgent: string) => {
    const nextAgent = newAgent ? newAgent : null;
    if ((order.agent || null) === nextAgent) {
      setIsEditingAgent(null);
      return;
    }

    setIsSavingAgent(true);
    try {
      const { error } = await supabase
        .from('orders')
        .update({ agent: nextAgent })
        .eq('id', order.id);
      if (error) throw error;

      setOrders((prev) =>
        prev.map((o) => (o.id === order.id ? { ...o, agent: nextAgent } : o))
      );
      setIsEditingAgent(null);
      const flagId = `${order.id}-agent`;
      setSuccessId(flagId);
      setTimeout(
        () => setSuccessId((prev) => (prev === flagId ? null : prev)),
        1500
      );
    } catch (err: any) {
      console.error('Agent update failed:', err);
      alert(`Agent update failed: ${err.message || 'Check RLS permissions'}`);
    } finally {
      setIsSavingAgent(false);
    }
  };

  const [suggestions, setSuggestions] = useState<{ [key: string]: any[] }>({});

  const getSuggestions = async (item: any, branchId: string) => {
    const { data, error } = await supabase.rpc('find_similar_inventory_items', {
      p_branch_id: branchId,
      p_search_name: item.product_name, // The name from the old branch
      p_threshold: 10, // Adjust sensitivity here
    });

    if (!error) {
      setSuggestions((prev) => ({ ...prev, [item.id]: data }));
    }
  };
  // 4. VERIFICATION LOGIC (Mirrored from Purchase Order pol3525.txt)
  const handleVerifyOrder = async (orderId: string) => {
    if (!currentUser) return;
    setIsVerifying(orderId);
    try {
      const { error } = await supabase
        .from('orders')
        .update({
          is_checked: true,
          checked_by_name: currentUser.full_name,
          checked_at: new Date().toISOString(),
        })
        .eq('id', orderId);

      if (error) throw error;
      await fetchData();
    } catch (err: any) {
      alert(err.message);
    } finally {
      setIsVerifying(null);
    }
  };

  const canVerify = ['branch_admin', 'org_manager', 'super_admin'].includes(
    currentUser?.role
  );

  // Verification Helper button (Day View) is restricted to the auditor role
  const isAuditor = currentUser?.auditor === true;

  // --- AGENT REASSIGNMENT (office branches only) ---
  const isOfficeBranch = !!availableBranches.find(
    (b) => String(b.id) === String(currentBranchId)
  )?.is_office_use;
  const canChangeAgent = isOfficeBranch && canVerify;

  // Loads every profile flagged is_agent, only when viewing an office branch.
  useEffect(() => {
    if (!isOfficeBranch) {
      setAgentList([]);
      return;
    }
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, full_name, email')
        .eq('is_agent', true)
        .order('full_name', { ascending: true });
      if (cancelled) return;
      if (error) {
        console.error('Error loading agents:', error);
        setAgentList([]);
      } else {
        setAgentList(data || []);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOfficeBranch]);

  // Agent names for the dropdown. If an order already carries a name that
  // isn't in the agent list (renamed / no longer flagged), it's kept as an
  // option so opening the editor never silently changes it.
  const getAgentOptions = (currentAgent?: string | null): string[] => {
    const names = Array.from(
      new Set(
        agentList
          .map((a: any) => (a.full_name || a.email || '').trim())
          .filter(Boolean)
      )
    ) as string[];
    if (currentAgent && !names.includes(currentAgent)) {
      return [currentAgent, ...names];
    }
    return names;
  };

  // Shared inline editor (select + save/cancel) used by both views.
  const renderAgentEditor = (order: any) => (
    <div
      onClick={(e) => e.stopPropagation()}
      className="flex items-center gap-1 bg-slate-900 p-1.5 rounded-lg border border-amber-500/50 shadow-lg shadow-amber-500/10"
    >
      <UserCheck size={12} className="text-amber-400 shrink-0" />
      <select
        value={tempAgent}
        disabled={isSavingAgent}
        autoFocus
        onChange={(e) => setTempAgent(e.target.value)}
        className="bg-slate-900 text-amber-400 text-[10px] font-bold outline-none w-36 cursor-pointer disabled:opacity-50"
      >
        <option value="" className="bg-slate-900 text-slate-400">
          Main Office (No Agent)
        </option>
        {getAgentOptions(order.agent).map((name) => (
          <option key={name} value={name} className="bg-slate-900 text-white">
            {name}
          </option>
        ))}
      </select>
      <button
        disabled={isSavingAgent}
        onClick={(e) => {
          e.stopPropagation();
          handleChangeAgent(order, tempAgent);
        }}
        className="text-emerald-500 p-1 hover:bg-emerald-500/20 rounded disabled:opacity-50"
      >
        {isSavingAgent ? (
          <Loader2 size={14} className="animate-spin" />
        ) : (
          <Check size={14} strokeWidth={3} />
        )}
      </button>
      {!isSavingAgent && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            setIsEditingAgent(null);
          }}
          className="text-red-500 p-1"
        >
          <XCircle size={14} />
        </button>
      )}
    </div>
  );

  const startEditingAgent = (order: any) => {
    setIsEditingAgent(order.id);
    setTempAgent(order.agent || '');
  };

  // --- VERIFICATION HELPER LOGIC (Auditor-only, Day View) ---
  const openVerificationHelper = () => {
    setVhDate(todayPHT);
    setVhSoFrom('');
    setVhSoTo('');
    setVhPosItems([]);
    setVhUploadedItems([]);
    setVhHasVerified(false);
    setShowVerificationHelper(true);
  };

  // Loads this branch's order items for the chosen date, narrowed to the
  // SO# range if one was entered. SO# ranges are compared numerically
  // (e.g. "SO9" vs "SO10") rather than as text, since order_number isn't
  // zero-padded consistently once counts pass 99.
  const fetchVerificationPosItems = async () => {
    if (!currentBranchId || !vhDate) {
      setVhPosItems([]);
      return;
    }
    setVhLoadingPos(true);
    setVhHasVerified(false);
    try {
      const { data, error } = await supabase
        .from('orders')
        .select(
          'id, order_number, is_checked, order_items(id, quantity, inventory!product_id(item_name))'
        )
        .eq('branch_id', currentBranchId)
        .eq('created_date_pht', vhDate);

      if (error) throw error;

      const fromNum = vhSoFrom !== '' ? parseInt(vhSoFrom, 10) : null;
      const toNum = vhSoTo !== '' ? parseInt(vhSoTo, 10) : null;

      const inRange = (data || []).filter((order: any) => {
        const soNum = parseInt(
          String(order.order_number || '').replace(/\D/g, ''),
          10
        );
        if (fromNum !== null && (isNaN(soNum) || soNum < fromNum)) return false;
        if (toNum !== null && (isNaN(soNum) || soNum > toNum)) return false;
        return true;
      });

      inRange.sort((a: any, b: any) => {
        const na =
          parseInt(String(a.order_number || '').replace(/\D/g, ''), 10) || 0;
        const nb =
          parseInt(String(b.order_number || '').replace(/\D/g, ''), 10) || 0;
        return na - nb;
      });

      const flattened: any[] = [];
      inRange.forEach((order: any) => {
        (order.order_items || []).forEach((item: any) => {
          flattened.push({
            id: item.id,
            order_id: order.id,
            order_number: order.order_number,
            is_checked: !!order.is_checked,
            item_name: item.inventory?.item_name || 'UNKNOWN PRODUCT',
            qty: Number(item.quantity) || 0,
          });
        });
      });

      setVhPosItems(flattened);
    } catch (err: any) {
      console.error('Verification Helper fetch error:', err.message);
      setVhPosItems([]);
    } finally {
      setVhLoadingPos(false);
    }
  };

  // Auto-load Table 1 (POS) whenever the auditor's date or SO# range changes,
  // same reactive pattern as the main filters — debounced so typing a
  // multi-digit SO# doesn't fire a query per keystroke.
  useEffect(() => {
    if (!showVerificationHelper) return;
    const timer = setTimeout(() => {
      fetchVerificationPosItems();
    }, 400);
    return () => clearTimeout(timer);
  }, [showVerificationHelper, vhDate, vhSoFrom, vhSoTo, currentBranchId]);

  // Table 2: same AI upload -> base64 -> parseInvoiceImage flow as New Order's
  // "Scan Photo", but the extracted items are compared against Table 1
  // instead of being matched into inventory. Accepts multiple photos in one
  // selection: each file is scanned independently and all extracted items
  // are combined into Table 2 (Uploaded Document), in file order.
  const scanVerificationFile = (file: File): Promise<any[] | null> =>
    new Promise((resolve) => {
      const reader = new FileReader();
      reader.readAsDataURL(file);
      reader.onload = async () => {
        try {
          const base64Data = (reader.result as string).split(',')[1];
          const extracted = await parseInvoiceImage(base64Data, file.type);
          const dataToProcess = Array.isArray(extracted)
            ? extracted
            : extracted?.items || extracted?.data || [];

          resolve(
            (dataToProcess || []).map((aiItem: any) => ({
              id: crypto.randomUUID(),
              item_name: (aiItem.item_name || aiItem.name || '').toString(),
              qty: parseFloat(aiItem.qty || aiItem.quantity) || 0,
            }))
          );
        } catch (err) {
          console.error('Verification Helper AI parse error:', file.name, err);
          resolve(null);
        }
      };
      reader.onerror = () => {
        console.error('Verification Helper file read error:', file.name);
        resolve(null);
      };
    });

  const handleVerificationAiUpload = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setVhIsScanning(true);
    setVhHasVerified(false);
    try {
      const results = await Promise.all(files.map(scanVerificationFile));
      const failed = files.filter((_, i) => results[i] === null);

      setVhUploadedItems(results.filter((r): r is any[] => r !== null).flat());

      if (failed.length > 0) {
        alert(
          `Could not read ${failed.length} file(s): ${failed
            .map((f) => f.name)
            .join(', ')}. Items from the rest were still added below.`
        );
      }
    } finally {
      setVhIsScanning(false);
      e.target.value = '';
    }
  };

  // Compares Table 1 (POS, full names) against Table 2 (uploaded, usually
  // shortened/human-written names) with a greedy best-score pairing: every
  // candidate pair is scored, sorted best-first (ties broken by exact qty
  // match), then claimed pair by pair so each row is only matched once.
  // Anything left unclaimed had no reasonable counterpart on the other side.
  // This scoring is entirely content-based (name + qty) — it never looks at
  // row position, so it doesn't matter what order items were written on the
  // notebook page or what order the AI happened to extract them in.
  const handleVerifyCompare = () => {
    const posRows = vhPosItems.map((p) => ({
      ...p,
      matched: false,
      qtyMatch: false,
      matchedWith: null as string | null,
      matchedQty: null as number | null,
      matchedId: null as string | null,
    }));
    const upRows = vhUploadedItems.map((u) => ({
      ...u,
      matched: false,
      qtyMatch: false,
      matchedWith: null as string | null,
      matchedQty: null as number | null,
      matchedId: null as string | null,
    }));

    const candidates: { posIdx: number; upIdx: number; score: number }[] = [];
    posRows.forEach((p, posIdx) => {
      upRows.forEach((u, upIdx) => {
        const score = computeItemNameMatchScore(u.item_name, p.item_name);
        if (score >= 0.5) candidates.push({ posIdx, upIdx, score });
      });
    });

    candidates.sort((x, y) => {
      if (y.score !== x.score) return y.score - x.score;
      const xQty = posRows[x.posIdx].qty === upRows[x.upIdx].qty ? 1 : 0;
      const yQty = posRows[y.posIdx].qty === upRows[y.upIdx].qty ? 1 : 0;
      return yQty - xQty;
    });

    const claimedPos = new Set<number>();
    const claimedUp = new Set<number>();

    candidates.forEach(({ posIdx, upIdx }) => {
      if (claimedPos.has(posIdx) || claimedUp.has(upIdx)) return;
      claimedPos.add(posIdx);
      claimedUp.add(upIdx);

      const qtyMatch = posRows[posIdx].qty === upRows[upIdx].qty;

      posRows[posIdx].matched = true;
      posRows[posIdx].qtyMatch = qtyMatch;
      posRows[posIdx].matchedWith = upRows[upIdx].item_name;
      posRows[posIdx].matchedQty = upRows[upIdx].qty;
      posRows[posIdx].matchedId = upRows[upIdx].id;

      upRows[upIdx].matched = true;
      upRows[upIdx].qtyMatch = qtyMatch;
      upRows[upIdx].matchedWith = posRows[posIdx].item_name;
      upRows[upIdx].matchedQty = posRows[posIdx].qty;
      upRows[upIdx].matchedId = posRows[posIdx].id;
    });

    // Table 1 stays in SO# order (that sequence is meaningful). Table 2 is
    // re-ordered so a matched row sits at the same position as its Table 1
    // counterpart — since the notebook page/AI extraction order rarely
    // matches SO# order, without this the two tables can look jumbled
    // relative to each other even when every match underneath is correct.
    // Unmatched uploaded rows fall to the bottom, in their original order,
    // still flagged red so they stay visible rather than getting buried.
    const posPositionById = new Map(posRows.map((p, idx) => [p.id, idx]));
    const alignedUpRows = upRows
      .map((u, originalIdx) => ({ u, originalIdx }))
      .sort((a, b) => {
        const aKey = a.u.matched
          ? posPositionById.get(a.u.matchedId) ?? Infinity
          : Infinity;
        const bKey = b.u.matched
          ? posPositionById.get(b.u.matchedId) ?? Infinity
          : Infinity;
        if (aKey !== bKey) return aKey - bKey;
        return a.originalIdx - b.originalIdx;
      })
      .map(({ u }) => u);

    setVhPosItems(posRows);
    setVhUploadedItems(alignedUpRows);
    setVhHasVerified(true);
  };

  const vhSummary = useMemo(() => {
    if (!vhHasVerified) return null;
    return {
      matchedFull: vhPosItems.filter((p) => p.matched && p.qtyMatch).length,
      qtyMismatch: vhPosItems.filter((p) => p.matched && !p.qtyMatch).length,
      posUnmatched: vhPosItems.filter((p) => !p.matched).length,
      upUnmatched: vhUploadedItems.filter((u) => !u.matched).length,
    };
  }, [vhHasVerified, vhPosItems, vhUploadedItems]);

  // Groups the flat POS item rows back up by order, in the same SO# order
  // they were fetched in, so Table 1 can rowSpan the SO# and Status cells
  // instead of repeating them on every item row. allGreen is only ever true
  // once a comparison has actually run — before that we don't know either way.
  const vhGroupedPosItems = useMemo(() => {
    const groups: Record<string, any> = {};
    const orderIds: string[] = [];
    vhPosItems.forEach((item) => {
      if (!groups[item.order_id]) {
        groups[item.order_id] = {
          order_id: item.order_id,
          order_number: item.order_number,
          is_checked: item.is_checked,
          items: [],
        };
        orderIds.push(item.order_id);
      }
      groups[item.order_id].items.push(item);
    });
    return orderIds.map((id) => {
      const g = groups[id];
      const allGreen =
        vhHasVerified &&
        g.items.length > 0 &&
        g.items.every((it: any) => it.matched && it.qtyMatch);
      return { ...g, allGreen };
    });
  }, [vhPosItems, vhHasVerified]);

  // SOs that are safe to bulk-verify: every item on the SO matched the
  // uploaded document with the correct qty, and it isn't already verified.
  const vhEligibleGreenGroups = useMemo(
    () => vhGroupedPosItems.filter((g) => g.allGreen && !g.is_checked),
    [vhGroupedPosItems]
  );

  const renderSoVerificationStatus = (group: any) => {
    if (group.is_checked) {
      return (
        <span className="inline-flex items-center gap-1.5 text-emerald-400 text-[9px] font-black uppercase tracking-wider whitespace-nowrap">
          <ShieldCheck size={12} /> Verified
        </span>
      );
    }
    if (!vhHasVerified) {
      return (
        <span className="inline-flex items-center gap-1.5 text-slate-500 text-[9px] font-black uppercase tracking-wider whitespace-nowrap">
          <Clock size={12} /> Not Compared
        </span>
      );
    }
    if (group.allGreen) {
      return (
        <span className="inline-flex items-center gap-1.5 text-blue-400 text-[9px] font-black uppercase tracking-wider whitespace-nowrap">
          <CheckCircle2 size={12} /> Ready to Verify
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-red-400 text-[9px] font-black uppercase tracking-wider whitespace-nowrap">
        <AlertCircle size={12} /> Discrepancy
      </span>
    );
  };

  // Bulk-applies the exact same update handleVerifyOrder uses for a single
  // SO (is_checked / checked_by_name / checked_at), to every SO that's
  // fully green, in one request. Updates the local rows immediately so the
  // Status column flips without waiting on a refetch, then refreshes the
  // main table underneath so it's in sync too.
  const handleVerifyAllGreenSOs = async () => {
    if (!currentUser || vhEligibleGreenGroups.length === 0) return;
    setVhBulkVerifying(true);
    try {
      const orderIds = vhEligibleGreenGroups.map((g) => g.order_id);
      const { error } = await supabase
        .from('orders')
        .update({
          is_checked: true,
          checked_by_name: currentUser.full_name,
          checked_at: new Date().toISOString(),
        })
        .in('id', orderIds);

      if (error) throw error;

      setVhPosItems((prev) =>
        prev.map((item) =>
          orderIds.includes(item.order_id)
            ? { ...item, is_checked: true }
            : item
        )
      );
      await fetchData();
    } catch (err: any) {
      alert(`Bulk verify failed: ${err.message}`);
    } finally {
      setVhBulkVerifying(false);
    }
  };

  // 5. METRICS CALCULATION (Retained from ol3526.txt)
  const pageMetrics = useMemo(() => {
    return sumOrderTotals(orders);
  }, [orders]);

  // Day View already loads every order in scope (whole month or the chosen
  // date range), so its header totals are simply the sum of what's loaded.
  // Order View totals come from fetchTotals (all pages, not just this one).
  useEffect(() => {
    if (viewMode === 'days') setSearchTotals(pageMetrics);
  }, [viewMode, pageMetrics]);

  // Small caption under the totals so it's clear what they cover.
  const totalsScopeLabel = useMemo(() => {
    const parts: string[] = [];
    if (startDate || endDate) {
      parts.push(`${startDate || 'Start'} → ${endDate || 'Today'}`);
    } else if (viewMode === 'days') {
      parts.push(
        currentMonth.toLocaleString('default', {
          month: 'long',
          year: 'numeric',
        })
      );
    } else {
      parts.push('All Dates');
    }
    if (selectedStaff) parts.push(selectedStaff.split('@')[0]);
    if (searchTerm) parts.push(`"${searchTerm}"`);
    return parts.join(' · ');
  }, [startDate, endDate, viewMode, currentMonth, selectedStaff, searchTerm]);

  return (
    <div
      data-theme={theme}
      data-theme-loading={themeReady ? 'false' : 'true'}
      className="min-h-screen w-full bg-slate-950 text-white p-4 md:px-6 md:py-4 font-sans selection:bg-blue-500/30"
    >
      <style dangerouslySetInnerHTML={{ __html: THEME_OVERRIDES }} />
      {/* BRANCH ERROR OVERLAY */}
      {!currentBranchId && !loading && (
        <div className="fixed inset-0 z-50 bg-slate-950/95 backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-red-500/20 p-8 rounded-2xl max-w-sm w-full text-center shadow-2xl">
            <AlertCircle className="text-red-500 mx-auto mb-4" size={32} />
            <h2 className="text-xl font-black uppercase italic tracking-tighter mb-2">
              Branch_ID_Missing
            </h2>
            <button
              onClick={() => router.push('/staff')}
              className="w-full py-3 bg-red-600 hover:bg-red-500 text-white rounded-xl text-xs font-black uppercase tracking-widest transition-all"
            >
              Return to Dashboard
            </button>
          </div>
        </div>
      )}

      {/* VERIFICATION HELPER MODAL (Auditor-only, triggered from Day View) */}
      {showVerificationHelper && (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
          <div className="bg-slate-900 border border-white/10 rounded-2xl w-full max-w-6xl max-h-[92vh] flex flex-col shadow-2xl">
            {/* Modal Header */}
            <div className="flex justify-between items-start p-6 border-b border-white/10">
              <div>
                <h2 className="text-lg font-black text-white uppercase tracking-tight flex items-center gap-2">
                  <FileText size={18} className="text-blue-400" />
                  Verification Helper
                </h2>
                <p className="text-[11px] text-slate-500 mt-1">
                  Upload the day's written log and compare it against what's
                  recorded in the POS for {currentBranchName || 'this branch'}.
                </p>
              </div>
              <button
                onClick={() => setShowVerificationHelper(false)}
                className="text-slate-500 hover:text-white"
              >
                <X size={20} />
              </button>
            </div>

            {/* Filters + Upload + Verify */}
            <div className="p-4 border-b border-white/5 flex flex-wrap items-end gap-4">
              <div>
                <label className="text-[10px] font-black text-slate-500 uppercase mb-1 block tracking-wider">
                  Date
                </label>
                <input
                  type="date"
                  value={vhDate}
                  onChange={(e) => setVhDate(e.target.value)}
                  className="bg-slate-950 border border-white/10 rounded-lg px-3 py-2 text-white outline-none focus:border-blue-500 text-xs"
                />
              </div>
              <div>
                <label className="text-[10px] font-black text-slate-500 uppercase mb-1 block tracking-wider">
                  SO# From
                </label>
                <input
                  type="number"
                  value={vhSoFrom}
                  onChange={(e) => setVhSoFrom(e.target.value)}
                  placeholder="e.g. 14"
                  className="bg-slate-950 border border-white/10 rounded-lg px-3 py-2 text-white outline-none focus:border-blue-500 text-xs w-24"
                />
              </div>
              <div>
                <label className="text-[10px] font-black text-slate-500 uppercase mb-1 block tracking-wider">
                  SO# To
                </label>
                <input
                  type="number"
                  value={vhSoTo}
                  onChange={(e) => setVhSoTo(e.target.value)}
                  placeholder="e.g. 26"
                  className="bg-slate-950 border border-white/10 rounded-lg px-3 py-2 text-white outline-none focus:border-blue-500 text-xs w-24"
                />
              </div>

              <div className="ml-auto flex items-center gap-3">
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  id="verification-ai-upload"
                  onChange={handleVerificationAiUpload}
                  disabled={vhIsScanning}
                />
                <label
                  htmlFor="verification-ai-upload"
                  className="flex items-center gap-2 px-4 py-2 rounded-lg border border-white/10 hover:border-blue-500 bg-slate-800/50 transition-all cursor-pointer group"
                >
                  {vhIsScanning ? (
                    <Loader2 size={14} className="animate-spin text-blue-400" />
                  ) : (
                    <Camera
                      size={14}
                      className="text-blue-400 group-hover:scale-110 transition-transform"
                    />
                  )}
                  <span className="text-[9px] font-black uppercase tracking-widest">
                    {vhIsScanning ? 'Reading...' : 'Upload AI Files'}
                  </span>
                </label>

                <button
                  onClick={handleVerifyCompare}
                  disabled={
                    vhPosItems.length === 0 || vhUploadedItems.length === 0
                  }
                  className="flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:bg-slate-800 disabled:text-slate-600 text-white transition-all"
                >
                  <ShieldCheck size={14} />
                  <span className="text-[9px] font-black uppercase tracking-widest">
                    Verify
                  </span>
                </button>
              </div>
            </div>

            {/* Summary bar (appears after Verify is run) */}
            {vhSummary && (
              <div className="px-4 py-3 bg-slate-950/40 border-b border-white/5 flex flex-wrap items-center gap-4 text-[10px] font-black uppercase tracking-wider">
                <span className="text-emerald-400 flex items-center gap-1.5">
                  <CheckCircle2 size={12} /> {vhSummary.matchedFull} Matched
                </span>
                <span className="text-amber-400 flex items-center gap-1.5">
                  <AlertCircle size={12} /> {vhSummary.qtyMismatch} Qty Mismatch
                </span>
                <span className="text-red-400 flex items-center gap-1.5">
                  <XCircle size={12} /> {vhSummary.posUnmatched} POS Unmatched
                </span>
                <span className="text-red-400 flex items-center gap-1.5">
                  <XCircle size={12} /> {vhSummary.upUnmatched} Upload Unmatched
                </span>

                <button
                  onClick={handleVerifyAllGreenSOs}
                  disabled={
                    vhEligibleGreenGroups.length === 0 || vhBulkVerifying
                  }
                  className="ml-auto flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 disabled:text-slate-600 text-white normal-case tracking-normal transition-all"
                >
                  {vhBulkVerifying ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <ShieldCheck size={14} />
                  )}
                  <span className="text-[9px] font-black uppercase tracking-widest">
                    Verify All Green SO# ({vhEligibleGreenGroups.length})
                  </span>
                </button>
              </div>
            )}

            {/* Two Tables */}
            <div className="flex-1 overflow-y-auto p-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* TABLE 1: POS */}
              <div className="border border-white/5 rounded-xl overflow-hidden flex flex-col">
                <div className="bg-white/5 px-4 py-2 text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center justify-between">
                  <span>POS Records — {currentBranchName || 'Branch'}</span>
                  <span className="text-slate-600">
                    {vhPosItems.length} items
                  </span>
                </div>
                <div className="overflow-y-auto max-h-[50vh]">
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-slate-950/60 text-[9px] font-black uppercase text-slate-600 sticky top-0">
                      <tr>
                        <th className="p-2">SO#</th>
                        <th className="p-2">Item Name</th>
                        <th className="p-2 text-center w-16">Qty</th>
                        <th className="p-2 text-center w-10"></th>
                        <th className="p-2 text-center w-32">SO Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {vhLoadingPos ? (
                        <tr>
                          <td
                            colSpan={5}
                            className="p-8 text-center text-slate-500"
                          >
                            <Loader2
                              className="animate-spin inline"
                              size={18}
                            />
                          </td>
                        </tr>
                      ) : vhGroupedPosItems.length === 0 ? (
                        <tr>
                          <td
                            colSpan={5}
                            className="p-8 text-center text-slate-600 text-[10px] uppercase font-bold"
                          >
                            No POS orders for this date / range
                          </td>
                        </tr>
                      ) : (
                        vhGroupedPosItems.map((group) => (
                          <React.Fragment key={group.order_id}>
                            {group.items.map((item: any, idx: number) => (
                              <tr
                                key={item.id}
                                className={`border-t border-white/5 ${
                                  !vhHasVerified
                                    ? ''
                                    : item.matched && item.qtyMatch
                                    ? 'bg-emerald-500/10'
                                    : item.matched
                                    ? 'bg-amber-500/10'
                                    : 'bg-red-500/10'
                                }`}
                              >
                                {idx === 0 && (
                                  <td
                                    rowSpan={group.items.length}
                                    className="p-2 text-blue-400 font-mono font-bold whitespace-nowrap align-top border-r border-white/5"
                                  >
                                    {group.order_number}
                                  </td>
                                )}
                                <td className="p-2 text-slate-300">
                                  {item.item_name}
                                  {vhHasVerified && item.matched && (
                                    <div className="text-[9px] text-slate-500 mt-0.5">
                                      matched: {item.matchedWith}
                                    </div>
                                  )}
                                </td>
                                <td className="p-2 text-center font-mono text-slate-400">
                                  {item.qty}
                                  {vhHasVerified &&
                                    item.matched &&
                                    !item.qtyMatch && (
                                      <div className="text-[9px] text-amber-400">
                                        doc: {item.matchedQty}
                                      </div>
                                    )}
                                </td>
                                <td className="p-2 text-center">
                                  {vhHasVerified &&
                                    (item.matched && item.qtyMatch ? (
                                      <CheckCircle2
                                        size={14}
                                        className="text-emerald-500 inline"
                                      />
                                    ) : item.matched ? (
                                      <AlertCircle
                                        size={14}
                                        className="text-amber-500 inline"
                                      />
                                    ) : (
                                      <XCircle
                                        size={14}
                                        className="text-red-500 inline"
                                      />
                                    ))}
                                </td>
                                {idx === 0 && (
                                  <td
                                    rowSpan={group.items.length}
                                    className="p-2 text-center align-top border-l border-white/5"
                                  >
                                    {renderSoVerificationStatus(group)}
                                  </td>
                                )}
                              </tr>
                            ))}
                          </React.Fragment>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* TABLE 2: Uploaded Document */}
              <div className="border border-white/5 rounded-xl overflow-hidden flex flex-col">
                <div className="bg-white/5 px-4 py-2 text-[10px] font-black uppercase tracking-widest text-slate-400 flex items-center justify-between">
                  <span>Uploaded Document(s)</span>
                  <span className="text-slate-600">
                    {vhUploadedItems.length} items
                  </span>
                </div>
                <div className="overflow-y-auto max-h-[50vh]">
                  <table className="w-full text-left text-[11px]">
                    <thead className="bg-slate-950/60 text-[9px] font-black uppercase text-slate-600 sticky top-0">
                      <tr>
                        <th className="p-2">Item Name (as written)</th>
                        <th className="p-2 text-center w-16">Qty</th>
                        <th className="p-2 text-center w-10"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {vhIsScanning ? (
                        <tr>
                          <td
                            colSpan={3}
                            className="p-8 text-center text-slate-500"
                          >
                            <Loader2
                              className="animate-spin inline"
                              size={18}
                            />
                          </td>
                        </tr>
                      ) : vhUploadedItems.length === 0 ? (
                        <tr>
                          <td
                            colSpan={3}
                            className="p-8 text-center text-slate-600 text-[10px] uppercase font-bold"
                          >
                            Upload a file to extract items
                          </td>
                        </tr>
                      ) : (
                        vhUploadedItems.map((item) => (
                          <tr
                            key={item.id}
                            className={`border-t border-white/5 ${
                              !vhHasVerified
                                ? ''
                                : item.matched && item.qtyMatch
                                ? 'bg-emerald-500/10'
                                : item.matched
                                ? 'bg-amber-500/10'
                                : 'bg-red-500/10'
                            }`}
                          >
                            <td className="p-2 text-slate-300">
                              {item.item_name || (
                                <span className="text-slate-600 italic">
                                  Unnamed
                                </span>
                              )}
                              {vhHasVerified && item.matched && (
                                <div className="text-[9px] text-slate-500 mt-0.5">
                                  matched: {item.matchedWith}
                                </div>
                              )}
                            </td>
                            <td className="p-2 text-center font-mono text-slate-400">
                              {item.qty}
                              {vhHasVerified &&
                                item.matched &&
                                !item.qtyMatch && (
                                  <div className="text-[9px] text-amber-400">
                                    pos: {item.matchedQty}
                                  </div>
                                )}
                            </td>
                            <td className="p-2 text-center">
                              {vhHasVerified &&
                                (item.matched && item.qtyMatch ? (
                                  <CheckCircle2
                                    size={14}
                                    className="text-emerald-500 inline"
                                  />
                                ) : item.matched ? (
                                  <AlertCircle
                                    size={14}
                                    className="text-amber-500 inline"
                                  />
                                ) : (
                                  <XCircle
                                    size={14}
                                    className="text-red-500 inline"
                                  />
                                ))}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* HEADER & METRIC CARDS (Exact UI from ol3526.txt) */}
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-end mb-6 gap-4">
        <div>
          <button
            onClick={() => router.push('/staff')}
            className="flex items-center gap-1.5 text-slate-500 hover:text-white transition-colors mb-2 text-[10px] font-bold uppercase tracking-widest"
          >
            <ArrowLeft size={12} /> Back to POS
          </button>
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-500/10 rounded-xl border border-blue-500/20">
              <Store size={22} className="text-blue-500" />
            </div>
            <div>
              <h1 className="text-2xl font-black italic tracking-tighter uppercase leading-none">
                {currentBranchName.replace(/\s+/g, '_')}_
                <span className="text-blue-500">Archives</span>
              </h1>
              <p className="text-[9px] text-slate-500 font-mono mt-1 uppercase tracking-widest">
                SYS_ACTIVE // BRANCH_REF:{' '}
                <span className="text-blue-400">
                  {currentBranchId || '---'}
                </span>
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-3 w-full lg:w-auto">
          <div className="bg-slate-900/50 border border-white/5 p-3 rounded-xl flex-1 lg:flex-none lg:min-w-[150px]">
            <p className="text-[8px] font-black text-blue-500/70 uppercase tracking-widest mb-1">
              Generic
            </p>
            <p
              className={`text-base font-black text-slate-100 font-mono transition-opacity ${
                totalsLoading ? 'opacity-40' : ''
              }`}
            >
              ₱{searchTotals.generic.toLocaleString(undefined, { maximumFractionDigits: 2 })}
            </p>
          </div>
          <div className="bg-slate-900/50 border border-white/5 p-3 rounded-xl flex-1 lg:flex-none lg:min-w-[150px]">
            <p className="text-[8px] font-black text-purple-500/70 uppercase tracking-widest mb-1">
              Branded
            </p>
            <p
              className={`text-base font-black text-slate-100 font-mono transition-opacity ${
                totalsLoading ? 'opacity-40' : ''
              }`}
            >
              ₱{searchTotals.branded.toLocaleString(undefined, { maximumFractionDigits: 2 })}
            </p>
          </div>
          <div className="bg-emerald-500/5 border border-emerald-500/20 p-3 rounded-xl flex-1 lg:flex-none lg:min-w-[180px]">
            <p className="text-[8px] font-black text-emerald-500 uppercase tracking-widest mb-1 flex items-center gap-1.5">
              <Calculator size={10} /> Grand Total
              {totalsLoading && (
                <Loader2 size={10} className="animate-spin text-emerald-500" />
              )}
            </p>
            <p
              className={`text-base font-black text-emerald-400 font-mono transition-opacity ${
                totalsLoading ? 'opacity-40' : ''
              }`}
            >
              ₱{searchTotals.total.toLocaleString(undefined, { maximumFractionDigits: 2 })}
            </p>
            <p
              className="text-[8px] text-slate-500 font-mono uppercase tracking-wider mt-1 truncate max-w-[220px]"
              title={totalsScopeLabel}
            >
              {totalsScopeLabel}
            </p>
          </div>
        </div>
      </div>

      {/* SEARCH & FILTERS (Exact UI from ol3526.txt) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-8 gap-3 mb-6">
        <div className="relative lg:col-span-2">
          <Search
            className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-600"
            size={14}
          />
          <input
            type="text"
            placeholder="Search Reference or Client..."
            className="w-full bg-slate-900/80 border border-white/5 rounded-xl py-2.5 pl-9 pr-4 text-xs focus:border-blue-500/50 outline-none transition-all font-mono placeholder:text-slate-700"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') applyFilters();
            }}
          />
        </div>
        <div className="relative lg:col-span-1">
          <UserCheck
            className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-600"
            size={14}
          />
          <select
            className="w-full bg-slate-900/80 border border-white/5 rounded-xl py-2.5 pl-9 pr-4 text-[10px] font-black uppercase outline-none focus:border-blue-500/50 appearance-none text-slate-400 cursor-pointer"
            value={selectedStaffInput}
            onChange={(e) => setSelectedStaffInput(e.target.value)}
          >
            <option value="">All Staff</option>
            {staffList.map((email) => (
              <option key={email} value={email}>
                {email.split('@')[0]}
              </option>
            ))}
          </select>
        </div>
        <div className="lg:col-span-3 flex items-center bg-slate-900/80 border border-white/5 rounded-xl px-3 gap-3">
          <Calendar size={14} className="text-slate-600 shrink-0" />
          <input
            type="date"
            className="bg-transparent text-[10px] font-bold uppercase outline-none w-full text-slate-400 py-2.5"
            value={startDateInput}
            onChange={(e) => setStartDateInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') applyFilters();
            }}
          />
          <span className="text-slate-800 text-[10px] font-black tracking-widest">
            —
          </span>
          <input
            type="date"
            className="bg-transparent text-[10px] font-bold uppercase outline-none w-full text-slate-400 py-2.5"
            value={endDateInput}
            onChange={(e) => setEndDateInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') applyFilters();
            }}
          />
        </div>
        <button
          onClick={applyFilters}
          disabled={loading && !hasPendingFilters}
          title={
            hasPendingFilters
              ? 'Apply the new filters'
              : 'Re-run the current search'
          }
          className={`rounded-xl text-[10px] font-black uppercase tracking-widest flex items-center justify-center gap-2 transition-all px-4 py-2.5 text-white disabled:opacity-60 ${
            hasPendingFilters
              ? 'bg-blue-600 hover:bg-blue-500 shadow-lg shadow-blue-900/30 ring-2 ring-blue-400/40'
              : 'bg-blue-600/80 hover:bg-blue-500'
          }`}
        >
          {loading ? (
            <Loader2 size={14} className="animate-spin" />
          ) : (
            <Search size={14} />
          )}
          Search
        </button>
        <button
          onClick={resetFilters}
          className="bg-slate-800 hover:bg-slate-700 border border-white/5 rounded-xl text-[10px] font-black uppercase tracking-widest flex items-center justify-center gap-2 transition-all px-4"
        >
          <XCircle size={14} /> Reset
        </button>
      </div>
      {/* TABS NAVIGATION */}
      <div className="flex gap-2 mb-6 bg-slate-950/30 p-1.5 rounded-2xl border border-white/5 w-fit">
        <button
          onClick={() => setViewMode('orders')}
          className={`px-8 py-2.5 rounded-xl text-[10px] font-black tracking-[0.2em] uppercase transition-all flex items-center gap-2 ${
            viewMode === 'orders'
              ? 'bg-blue-600 text-white shadow-lg'
              : 'text-slate-500 hover:text-slate-300'
          }`}
        >
          <Hash size={14} /> Order View
        </button>
        <button
          onClick={() => setViewMode('days')}
          className={`px-8 py-2.5 rounded-xl text-[10px] font-black tracking-[0.2em] uppercase transition-all flex items-center gap-2 ${
            viewMode === 'days'
              ? 'bg-blue-600 text-white shadow-lg'
              : 'text-slate-500 hover:text-slate-300'
          }`}
        >
          <Calendar size={14} /> Day View
        </button>
      </div>

      {/* VIEW CONTENT */}
      {viewMode === 'orders' ? (
        <div className="rounded-xl border border-white/5 bg-slate-950/50 overflow-hidden">
          <div className="bg-slate-900/30 border border-white/5 rounded-2xl overflow-hidden shadow-xl mb-4">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse">
                <thead>
                  <tr className="border-b border-white/5 bg-white/5 text-left text-[9px] font-black uppercase text-slate-500 tracking-[0.2em]">
                    <th className="p-4 w-12">#</th>
                    <th className="p-4">Reference / Date</th>
                    <th className="p-4">Client Name</th>
                    <th className="p-4 text-center">Staff</th>
                    <th className="p-4 text-right">Total Amount</th>
                    <th className="p-4 text-center">Status</th>
                    <th className="p-4 w-12 text-center">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {orders.length === 0 && !loading && (
                    <tr>
                      <td
                        colSpan={7}
                        className="p-16 text-center text-slate-600 font-mono text-xs tracking-widest"
                      >
                        EMPTY_QUERY_RESULT
                      </td>
                    </tr>
                  )}
                  {paginatedOrders.map((order) => (
                    <React.Fragment key={order.id}>
                      <tr
                        onClick={() =>
                          setExpandedRow(
                            expandedRow === order.id ? null : order.id
                          )
                        }
                        className={`cursor-pointer transition-all duration-150 group ${
                          expandedRow === order.id
                            ? 'bg-blue-600/5'
                            : 'hover:bg-white/[0.02]'
                        }`}
                      >
                        <td className="p-4 text-center">
                          <Hash
                            size={12}
                            className={
                              expandedRow === order.id
                                ? 'text-blue-400'
                                : 'text-slate-700'
                            }
                          />
                        </td>
                        <td className="p-4">
                          <div className="flex flex-col font-mono leading-tight">
                            <span className="text-blue-400 font-black text-xs">
                              {order.order_number}
                            </span>
                            <span className="text-[9px] text-slate-500 uppercase mt-0.5">
                              {new Date(
                                order.created_date_pht
                              ).toLocaleDateString()}
                            </span>
                          </div>
                        </td>
                        <td className="p-4 font-black uppercase text-[10px] text-slate-300 tracking-tight">
                          {order.client_name || 'Walk-in'}
                          {isOfficeBranch && (
                            <div
                              className={`mt-0.5 flex items-center gap-1 text-[8px] tracking-wider transition-colors duration-500 ${
                                successId === `${order.id}-agent`
                                  ? 'text-emerald-400'
                                  : order.agent
                                  ? 'text-amber-400/80'
                                  : 'text-slate-600'
                              }`}
                            >
                              <UserCheck size={9} />
                              {order.agent || 'Main Office'}
                            </div>
                          )}
                        </td>
                        <td className="p-4 text-center">
                          <span className="bg-slate-800 text-slate-500 px-2 py-1 rounded text-[8px] font-black uppercase">
                            {order.created_by?.split('@')[0] || 'SYS'}
                          </span>
                        </td>
                        <td className="p-4 text-right font-black text-slate-100 font-mono text-sm tracking-tighter">
                          ₱
                          {order.total_amount?.toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                          })}
                        </td>

                        {/* VERIFICATION STATUS CELL (Mirrored from pol3525.txt) */}
                        <td className="p-4 text-center">
                          {order.is_checked ? (
                            <div className="flex flex-col items-center">
                              <div className="bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-0.5 rounded text-[8px] font-black uppercase flex items-center gap-1">
                                <CheckCircle2 size={10} /> Checked
                              </div>
                              <span className="text-[7px] text-slate-600 uppercase mt-1 italic">
                                {order.checked_by_name}
                              </span>
                            </div>
                          ) : (
                            <div className="bg-slate-800 text-slate-500 px-2 py-0.5 rounded text-[8px] font-black uppercase inline-flex items-center gap-1">
                              <Clock size={10} /> Pending
                            </div>
                          )}
                        </td>

                        <td className="p-4 text-slate-700 group-hover:text-blue-500 transition-colors text-center">
                          {expandedRow === order.id ? (
                            <ChevronUp size={16} />
                          ) : (
                            <ChevronDown size={16} />
                          )}
                        </td>
                      </tr>

                      {/* EXPANDED SECTION WITH VERIFY BUTTON */}
                      {expandedRow === order.id && (
                        <tr>
                          <td
                            colSpan={7}
                            className="bg-black/40 border-y border-blue-500/10 p-5"
                          >
                            <div className="flex flex-col gap-4">
                              <div className="flex justify-between items-center border-b border-white/5 pb-2">
                                <h3 className="text-[9px] font-black text-blue-500 uppercase tracking-widest flex items-center gap-2">
                                  <ShoppingCart size={12} /> Transaction
                                  Itemization
                                </h3>

                                {/* TRANSACTION ACTIONS CONTAINER */}
                                <div className="flex items-center gap-3 flex-wrap mt-2 pt-2 border-t border-white/5">
                                  {/* VERIFY BUTTON RETAINED FROM ORIGINAL */}
                                  {canVerify &&
                                    !order.is_checked &&
                                    !isEditingDate &&
                                    !isEditingBranch && (
                                      <button
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleVerifyOrder(order.id);
                                        }}
                                        disabled={isVerifying === order.id}
                                        className="bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-widest flex items-center gap-2 transition-all shadow-lg shadow-emerald-900/20"
                                      >
                                        {isVerifying === order.id ? (
                                          <Loader2
                                            size={12}
                                            className="animate-spin"
                                          />
                                        ) : (
                                          <ShieldCheck size={12} />
                                        )}
                                        Verify Transaction
                                      </button>
                                    )}

                                  {currentUser?.role === 'branch_admin' && (
                                    <>
                                      {/* MODERN DATE PICKER INLINE */}
                                      <div className="flex items-center gap-2">
                                        {isEditingDate === order.id ? (
                                          <div className="flex items-center gap-2 bg-slate-900 border border-blue-500/50 p-1 rounded-xl shadow-[0_0_15px_rgba(59,130,246,0.2)] animate-in fade-in zoom-in duration-200">
                                            <input
                                              type="date"
                                              max={todayPHT}
                                              value={tempDate}
                                              autoFocus
                                              disabled={loading}
                                              onClick={(e) =>
                                                e.stopPropagation()
                                              }
                                              onChange={(e) =>
                                                setTempDate(e.target.value)
                                              }
                                              className="bg-transparent text-[10px] font-bold uppercase outline-none px-2 py-1 text-blue-400 disabled:opacity-50"
                                            />
                                            <button
                                              disabled={loading}
                                              onClick={async (e) => {
                                                e.stopPropagation();
                                                await handleChangeDate(
                                                  order,
                                                  tempDate
                                                );
                                              }}
                                              className="p-1 bg-blue-600 hover:bg-blue-500 text-white rounded-lg transition-all active:scale-90 disabled:bg-slate-700"
                                            >
                                              {loading ? (
                                                <Loader2
                                                  size={14}
                                                  className="animate-spin"
                                                />
                                              ) : (
                                                <CheckCircle2 size={14} />
                                              )}
                                            </button>
                                            {!loading && (
                                              <button
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  setIsEditingDate(null);
                                                }}
                                                className="p-1 text-red-500 hover:bg-red-500/10 rounded-lg"
                                              >
                                                <XCircle size={14} />
                                              </button>
                                            )}
                                          </div>
                                        ) : (
                                          <button
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              setIsEditingDate(order.id);
                                              setTempDate(
                                                order.created_date_pht
                                              );
                                            }}
                                            className={`group flex items-center gap-2 px-3 py-1.5 rounded-xl transition-all duration-500 border 
        ${
          successId === `${order.id}-date`
            ? 'bg-emerald-500/10 border-emerald-500/50 text-emerald-400 shadow-[0_0_15px_rgba(16,185,129,0.2)]'
            : 'bg-slate-800/50 border-white/5 text-slate-400 hover:border-blue-500/30 hover:text-white'
        }`}
                                          >
                                            {successId ===
                                            `${order.id}-date` ? (
                                              <>
                                                <CheckCircle2
                                                  size={12}
                                                  className="animate-bounce"
                                                />
                                                <span className="text-[9px] font-black uppercase tracking-tighter">
                                                  Updated!
                                                </span>
                                              </>
                                            ) : (
                                              <>
                                                <Calendar
                                                  size={12}
                                                  className="text-blue-500 group-hover:scale-110 transition-transform"
                                                />
                                                <span className="text-[9px] font-black uppercase tracking-widest">
                                                  Change Date
                                                </span>
                                              </>
                                            )}
                                          </button>
                                        )}
                                      </div>

                                      {/* MODERN BRANCH SELECT INLINE */}
                                      <div className="flex items-center gap-2">
                                        {isEditingBranch === order.id ? (
                                          <div className="flex items-center gap-2 bg-slate-900 border border-blue-500/50 p-1 rounded-xl shadow-[0_0_15px_rgba(59,130,246,0.2)] animate-in fade-in zoom-in duration-200">
                                            <select
                                              value={tempBranchId}
                                              disabled={loading}
                                              onChange={(e) =>
                                                setTempBranchId(e.target.value)
                                              }
                                              className="bg-transparent text-[10px] font-bold uppercase outline-none px-2 py-1 text-blue-400"
                                            >
                                              <option
                                                value=""
                                                disabled
                                                className="bg-slate-900 text-slate-500"
                                              >
                                                Select Branch
                                              </option>
                                              {/* Changed 'branches' to 'availableBranches' */}
                                              {availableBranches.map((b) => (
                                                <option
                                                  key={b.id}
                                                  value={b.id}
                                                  className="bg-slate-900 text-white"
                                                >
                                                  {/* Changed 'b.name' to 'b.branch_name' to match your DB query */}
                                                  {b.branch_name}
                                                </option>
                                              ))}
                                            </select>
                                            <button
                                              disabled={loading}
                                              onClick={() =>
                                                handleChangeBranch(
                                                  order,
                                                  tempBranchId
                                                )
                                              }
                                              className="p-1 bg-blue-600 hover:bg-blue-500 text-white rounded-lg transition-all active:scale-90"
                                            >
                                              {loading ? (
                                                <Loader2
                                                  size={14}
                                                  className="animate-spin"
                                                />
                                              ) : (
                                                <CheckCircle2 size={14} />
                                              )}
                                            </button>
                                            <button
                                              onClick={() =>
                                                setIsEditingBranch(null)
                                              }
                                              className="p-1 text-red-500"
                                            >
                                              <XCircle size={14} />
                                            </button>
                                          </div>
                                        ) : (
                                          <button
                                            onClick={() => {
                                              setIsEditingBranch(order.id);
                                              setTempBranchId(order.branch_id);
                                            }}
                                            className={`group flex items-center gap-2 px-3 py-1.5 rounded-xl transition-all duration-500 border 
        ${
          successId === `${order.id}-branch`
            ? 'bg-emerald-500/10 border-emerald-500/50 text-emerald-400 shadow-[0_0_15px_rgba(16,185,129,0.2)]'
            : 'bg-slate-800/50 border-white/5 text-slate-400 hover:border-blue-500/30 hover:text-white'
        }`}
                                          >
                                            {successId ===
                                            `${order.id}-branch` ? (
                                              <>
                                                <CheckCircle2
                                                  size={12}
                                                  className="animate-bounce"
                                                />
                                                <span className="text-[9px] font-black uppercase tracking-tighter">
                                                  Updated!
                                                </span>
                                              </>
                                            ) : (
                                              <>
                                                <MapPin
                                                  size={12}
                                                  className="text-blue-500"
                                                />
                                                <span className="text-[9px] font-black uppercase tracking-widest">
                                                  {order.branch_name ||
                                                    'Change Branch'}
                                                </span>
                                              </>
                                            )}
                                          </button>
                                        )}
                                      </div>
                                    </>
                                  )}

                                  {/* AGENT REASSIGNMENT (office branches only) */}
                                  {canChangeAgent && (
                                    <div className="flex items-center gap-2">
                                      {isEditingAgent === order.id ? (
                                        renderAgentEditor(order)
                                      ) : (
                                        <button
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            startEditingAgent(order);
                                          }}
                                          className={`group flex items-center gap-2 px-3 py-1.5 rounded-xl transition-all duration-500 border 
        ${
          successId === `${order.id}-agent`
            ? 'bg-emerald-500/10 border-emerald-500/50 text-emerald-400 shadow-[0_0_15px_rgba(16,185,129,0.2)]'
            : 'bg-slate-800/50 border-white/5 text-slate-400 hover:border-amber-500/30 hover:text-white'
        }`}
                                        >
                                          {successId === `${order.id}-agent` ? (
                                            <>
                                              <CheckCircle2
                                                size={12}
                                                className="animate-bounce"
                                              />
                                              <span className="text-[9px] font-black uppercase tracking-tighter">
                                                Updated!
                                              </span>
                                            </>
                                          ) : (
                                            <>
                                              <UserCheck
                                                size={12}
                                                className="text-amber-500 group-hover:scale-110 transition-transform"
                                              />
                                              <span className="text-[9px] font-black uppercase tracking-widest">
                                                {order.agent
                                                  ? `Agent: ${order.agent}`
                                                  : 'Assign Agent'}
                                              </span>
                                            </>
                                          )}
                                        </button>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </div>

                              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
                                {order.order_items?.map((item: any) => (
                                  <div
                                    key={item.id}
                                    className="flex flex-col gap-2"
                                  >
                                    <div
                                      className={`flex justify-between items-center p-3 rounded-lg border transition-all duration-500 ${
                                        justMappedId === item.id
                                          ? 'bg-emerald-500/20 border-emerald-500/50 shadow-[0_0_15px_rgba(16,185,129,0.2)] scale-[1.01]'
                                          : item.isTransferred === 'YES'
                                          ? 'bg-red-500/10 border-red-500/40 shadow-[0_0_10px_rgba(239,68,68,0.1)]'
                                          : 'bg-white/[0.02] border-white/5'
                                      }`}
                                    >
                                      <div className="flex flex-col text-left">
                                        <div className="flex items-center gap-2">
                                          <span className="text-[10px] font-black text-slate-300 uppercase leading-tight">
                                            {item.inventory?.item_name ||
                                              'Unknown Item'}
                                          </span>

                                          {/* DYNAMIC STATUS BADGE */}
                                          {justMappedId === item.id ? (
                                            <span className="bg-emerald-600 text-[7px] px-1.5 py-0.5 rounded text-white font-black animate-in fade-in zoom-in tracking-tighter">
                                              READY ✓
                                            </span>
                                          ) : (
                                            item.isTransferred === 'YES' && (
                                              <span className="bg-red-600 text-[7px] px-1 rounded text-white font-black animate-pulse tracking-tighter">
                                                NEEDS MAPPING
                                              </span>
                                            )
                                          )}
                                        </div>
                                        <span
                                          className={`text-[8px] font-black uppercase ${
                                            item.type === 'branded'
                                              ? 'text-purple-500/60'
                                              : 'text-blue-500/60'
                                          }`}
                                        >
                                          {item.type || 'generic'}
                                        </span>
                                      </div>

                                      <div className="flex items-center gap-3">
                                        <div className="text-right">
                                          <span className="text-[9px] text-slate-600 font-mono block uppercase">
                                            {item.quantity} PCS
                                          </span>
                                          <span className="text-xs font-black text-emerald-500/80 font-mono">
                                            ₱{' '}
                                            {(
                                              item.quantity * item.unit_price
                                            ).toLocaleString()}
                                          </span>
                                        </div>

                                        {/* NEW: Explicit Success Feedback replacing the button */}
                                        {justMappedId === item.id ? (
                                          <div className="flex items-center gap-1.5 bg-emerald-500/20 text-emerald-400 px-3 py-1.5 rounded-lg border border-emerald-500/50 animate-bounce shadow-[0_0_15px_rgba(16,185,129,0.3)]">
                                            <Check size={12} strokeWidth={3} />
                                            <span className="text-[10px] font-black uppercase tracking-tighter">
                                              Mapped
                                            </span>
                                          </div>
                                        ) : (
                                          item.isTransferred === 'YES' && (
                                            <button
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                if (
                                                  !mappingSuggestions[item.id]
                                                ) {
                                                  fetchSuggestions(
                                                    item,
                                                    order.branch_id
                                                  );
                                                } else {
                                                  setMappingSuggestions(
                                                    (prev) => {
                                                      const next = { ...prev };
                                                      delete next[item.id];
                                                      return next;
                                                    }
                                                  );
                                                }
                                              }}
                                              className="p-1.5 bg-red-600 hover:bg-red-500 text-white rounded-lg transition-all active:scale-90"
                                            >
                                              {isSearchingSuggestions ===
                                              item.id ? (
                                                <Loader2
                                                  size={12}
                                                  className="animate-spin"
                                                />
                                              ) : (
                                                <Search size={12} />
                                              )}
                                            </button>
                                          )
                                        )}
                                      </div>
                                    </div>

                                    {/* SUGGESTIONS PANEL */}
                                    {item.isTransferred === 'YES' &&
                                      justMappedId !== item.id &&
                                      mappingSuggestions[item.id] && (
                                        <div className="mx-2 p-2 bg-slate-900 border border-white/10 rounded-b-lg shadow-xl animate-in slide-in-from-top-2">
                                          <p className="text-[8px] font-black text-slate-500 uppercase mb-2">
                                            Similar Items in this Branch:
                                          </p>
                                          <div className="flex flex-col gap-1">
                                            {mappingSuggestions[item.id]
                                              .length > 0 ? (
                                              mappingSuggestions[item.id].map(
                                                (sug: any) => (
                                                  <button
                                                    key={sug.id}
                                                    disabled={loading}
                                                    onClick={() =>
                                                      handleMapToDifferentId(
                                                        order.id,
                                                        item,
                                                        sug.id
                                                      )
                                                    }
                                                    className="flex justify-between items-center p-2 rounded hover:bg-emerald-500/20 border border-transparent hover:border-emerald-500/30 group transition-all"
                                                  >
                                                    <div className="text-left">
                                                      <p className="text-[10px] font-bold text-slate-200">
                                                        {sug.item_name}
                                                      </p>
                                                      <p className="text-[8px] text-slate-500 uppercase">
                                                        Stock: {sug.stock}
                                                      </p>
                                                    </div>
                                                    <span className="text-[9px] font-black text-emerald-500 opacity-0 group-hover:opacity-100 uppercase transition-opacity">
                                                      {loading ? (
                                                        <Loader2
                                                          size={10}
                                                          className="animate-spin"
                                                        />
                                                      ) : (
                                                        'Map Item'
                                                      )}
                                                    </span>
                                                  </button>
                                                )
                                              )
                                            ) : (
                                              <p className="text-[9px] text-slate-600 italic p-2 text-center">
                                                No similar items found
                                              </p>
                                            )}

                                            {/* QUICK REGISTER ACTION */}
                                            <div className="mt-3 pt-3 border-t border-white/5">
                                              <div className="bg-blue-500/5 rounded-xl border border-blue-500/20 p-3 overflow-hidden transition-all duration-300">
                                                {confirmingCreate ===
                                                item.id ? (
                                                  <div className="flex flex-col gap-2 animate-in fade-in zoom-in-95 duration-200">
                                                    <div className="text-center space-y-1">
                                                      <p className="text-[10px] font-black text-blue-300 uppercase tracking-tighter">
                                                        Confirm Registration?
                                                      </p>
                                                      <p className="text-[9px] text-slate-400 italic">
                                                        Adding to this branch
                                                      </p>
                                                    </div>
                                                    <div className="flex gap-2 mt-1">
                                                      <button
                                                        onClick={() =>
                                                          setConfirmingCreate(
                                                            null
                                                          )
                                                        }
                                                        className="flex-1 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 text-[9px] font-black uppercase transition-colors"
                                                      >
                                                        Cancel
                                                      </button>
                                                      <button
                                                        onClick={() =>
                                                          handleCreateAndMapItem(
                                                            order.id,
                                                            item
                                                          )
                                                        }
                                                        disabled={loading}
                                                        className="flex-1 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[9px] font-black uppercase shadow-lg transition-all active:scale-95 flex items-center justify-center"
                                                      >
                                                        {loading ? (
                                                          <Loader2
                                                            size={10}
                                                            className="animate-spin"
                                                          />
                                                        ) : (
                                                          'Confirm'
                                                        )}
                                                      </button>
                                                    </div>
                                                  </div>
                                                ) : (
                                                  <button
                                                    onClick={() =>
                                                      setConfirmingCreate(
                                                        item.id
                                                      )
                                                    }
                                                    className="w-full py-2.5 px-3 bg-blue-600/10 hover:bg-blue-600/20 text-blue-400 rounded-lg text-[9px] font-black uppercase tracking-widest border border-blue-500/30 transition-all flex items-center justify-center gap-2 group"
                                                  >
                                                    <Sparkles
                                                      size={12}
                                                      className="group-hover:rotate-12 transition-transform"
                                                    />
                                                    <span>
                                                      Quick Register & Map
                                                    </span>
                                                  </button>
                                                )}
                                              </div>
                                            </div>
                                          </div>
                                        </div>
                                      )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        //END OF ORDER VIEW
        //START OF DAY VIEW
        <div className="space-y-4">
          {isAuditor && (
            <div className="flex justify-end">
              <button
                onClick={openVerificationHelper}
                className="flex items-center gap-2 px-4 py-2 rounded-xl border border-blue-500/30 bg-blue-500/10 hover:bg-blue-500/20 text-blue-400 transition-all"
              >
                <FileText size={14} />
                <span className="text-[10px] font-black uppercase tracking-widest">
                  Verification Helper
                </span>
              </button>
            </div>
          )}

          {daySummary.map((day) => (
            <div
              key={day.date}
              className="rounded-2xl border border-white/5 bg-slate-950/40 overflow-hidden shadow-xl"
            >
              {/* DAY SUMMARY HEADER */}
              <button
                onClick={() =>
                  setExpandedRow(expandedRow === day.date ? null : day.date)
                }
                className="w-full grid grid-cols-2 md:grid-cols-6 p-5 items-center hover:bg-white/[0.02] transition-all group text-left"
              >
                <div className="flex items-center gap-3">
                  <Calendar size={16} className="text-blue-500" />
                  <span className="text-sm font-black text-slate-200 uppercase tracking-tighter">
                    {day.date || 'Unknown Date'}
                  </span>
                </div>

                {/* Generic Sales - Strictly from order_items */}
                <div className="hidden md:block text-[9px] font-bold text-slate-500 uppercase text-center">
                  Gen:{' '}
                  <span className="text-slate-300">
                    ₱{(day.genericSales ?? 0).toLocaleString()}
                  </span>
                </div>

                {/* Branded Sales - Strictly from order_items */}
                <div className="hidden md:block text-[9px] font-bold text-slate-500 uppercase text-center">
                  Brand:{' '}
                  <span className="text-slate-300">
                    ₱{(day.brandedSales ?? 0).toLocaleString()}
                  </span>
                </div>

                {/* Total Gross - Sum of (Gen + Brand) */}
                <div className="hidden md:block text-[9px] font-bold text-slate-500 uppercase text-center">
                  Gross:{' '}
                  <span className="text-slate-300">
                    ₱{(day.totalSales ?? 0).toLocaleString()}
                  </span>
                </div>

                {/* Total Discounts for the day */}
                <div className="hidden md:block text-[9px] font-bold text-red-500/70 uppercase text-center">
                  Disc: -₱{(day.discount ?? 0).toLocaleString()}
                </div>

                <div className="text-right flex items-center justify-end gap-3">
                  {/* Final Net Total: Gross - Discount */}
                  <span className="text-emerald-400 font-mono font-bold text-sm">
                    ₱{(day.actualSales ?? 0).toLocaleString()}
                  </span>
                  {expandedRow === day.date ? (
                    <ChevronUp size={14} className="text-slate-700" />
                  ) : (
                    <ChevronDown size={14} className="text-slate-700" />
                  )}
                </div>
              </button>

              {/* EXPANDED SALES ORDERS */}
              {expandedRow === day.date && (
                <div className="border-t border-white/5 bg-black/20 p-4 overflow-x-auto">
                  <table className="w-full border-separate border-spacing-y-1">
                    <thead>
                      <tr className="text-[9px] font-black text-slate-600 uppercase tracking-[0.2em] border-b border-white/5">
                        <th className="text-left px-4 py-2">Item Name</th>
                        <th className="text-center w-12">Qty</th>
                        <th className="text-right w-20">Gross</th>
                        <th className="text-right w-20">Discount</th>
                        <th className="text-right w-24 text-emerald-500/80">
                          Actual
                        </th>
                        <th className="text-left w-32 px-4">Client / Staff</th>
                        <th className="text-center w-16">Status</th>
                        <th className="text-right w-36">Order # / Time</th>
                        <th className="text-right px-4 w-32">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {day.orders.map((so: any) => {
                        const items = so.order_items || [];

                        return (
                          <React.Fragment key={so.id}>
                            {items.map((item: any, idx: number) => {
                              const actualTotal = item.subtotal || 0;
                              const grossTotal =
                                (item.quantity || 0) * (item.unit_price || 0);
                              const itemDiscount = grossTotal - actualTotal;

                              return (
                                <tr
                                  key={item.id}
                                  className="bg-slate-900/30 hover:bg-slate-800/40 transition-colors group/row text-left"
                                >
                                  {/* 1. ITEM NAME */}
                                  <td className="px-4 py-3 text-[11px] font-medium text-slate-300 border-l-2 border-transparent group-hover/row:border-blue-500">
                                    <div className="flex flex-col">
                                      <span className="text-[9px] font-bold text-blue-500/50 uppercase tracking-tighter">
                                        {item.type || 'N/A'}
                                      </span>
                                      {item.inventory?.item_name ||
                                        'UNKNOWN PRODUCT'}
                                    </div>
                                  </td>

                                  {/* 2. QTY */}
                                  <td className="text-center font-mono text-[11px] text-slate-500">
                                    {item.quantity}
                                  </td>

                                  {/* 3. GROSS */}
                                  <td className="text-right font-mono text-[11px] text-slate-500/60 line-through">
                                    ₱{grossTotal.toLocaleString()}
                                  </td>

                                  {/* 4. ITEM DISCOUNT */}
                                  <td className="text-right font-mono text-[11px] text-red-400 font-bold">
                                    {itemDiscount > 0 ? (
                                      `-₱${itemDiscount.toLocaleString()}`
                                    ) : (
                                      <span className="opacity-10">—</span>
                                    )}
                                  </td>

                                  {/* 5. ACTUAL (Emerald Green) */}
                                  <td className="text-right font-mono text-[11px] text-emerald-400 font-black">
                                    ₱{actualTotal.toLocaleString()}
                                  </td>

                                  {/* 6. CLIENT NAME & STAFF (Order Level) */}
                                  {idx === 0 && (
                                    <td
                                      rowSpan={items.length}
                                      className="px-4 py-3 align-middle border-x border-white/5 bg-slate-950/20"
                                    >
                                      <div className="text-[11px] font-bold text-slate-200 truncate w-32">
                                        {so.client_name || 'Walk-in Customer'}
                                      </div>
                                      <div className="text-[9px] text-slate-500 font-medium flex items-center gap-1 mt-0.5">
                                        <User
                                          size={10}
                                          className="opacity-50"
                                        />
                                        <span
                                          className="truncate w-24"
                                          title={so.created_by}
                                        >
                                          {so.created_by || 'System'}
                                        </span>
                                      </div>
                                      {isOfficeBranch && (
                                        <div
                                          className={`text-[9px] font-bold flex items-center gap-1 mt-0.5 transition-colors duration-500 ${
                                            successId === `${so.id}-agent`
                                              ? 'text-emerald-400'
                                              : so.agent
                                              ? 'text-amber-400/80'
                                              : 'text-slate-600'
                                          }`}
                                        >
                                          <UserCheck
                                            size={10}
                                            className="opacity-70"
                                          />
                                          <span
                                            className="truncate w-24"
                                            title={so.agent || 'Main Office'}
                                          >
                                            {so.agent || 'Main Office'}
                                          </span>
                                        </div>
                                      )}
                                    </td>
                                  )}

                                  {/* 7. VERIFICATION STATUS (Using is_checked) */}
                                  {idx === 0 && (
                                    <td
                                      rowSpan={items.length}
                                      className="text-center align-middle bg-slate-950/20 px-2"
                                    >
                                      {so.is_checked ? (
                                        <div className="flex flex-col items-center gap-0.5 text-emerald-500">
                                          <ShieldCheck
                                            size={18}
                                            weight="fill"
                                          />
                                          <span className="text-[7px] font-black uppercase tracking-widest">
                                            Verified
                                          </span>
                                        </div>
                                      ) : (
                                        <div className="flex flex-col items-center gap-0.5 text-slate-600">
                                          <ShieldAlert size={18} />
                                          <span className="text-[7px] font-black uppercase tracking-widest">
                                            Pending
                                          </span>
                                        </div>
                                      )}
                                    </td>
                                  )}

                                  {/* 8. ORDER NUMBER & TIME (Large Blue Font) */}
                                  {idx === 0 && (
                                    <td
                                      rowSpan={items.length}
                                      className="text-right px-4 bg-blue-500/5 align-middle border-x border-white/5"
                                    >
                                      <div className="text-blue-400 font-black text-[14px] leading-tight tracking-tight">
                                        {so.order_number || 'N/A'}
                                      </div>
                                      <div className="text-slate-300 text-[11px] font-bold font-mono mt-1 uppercase tracking-wider">
                                        {new Date(
                                          so.created_at
                                        ).toLocaleTimeString([], {
                                          hour: '2-digit',
                                          minute: '2-digit',
                                        })}
                                      </div>
                                    </td>
                                  )}

                                  {/* 9. ACTIONS (Restricted by canVerify logic) */}
                                  {idx === 0 && (
                                    <td
                                      rowSpan={items.length}
                                      className="text-right px-4 py-3 bg-blue-500/5 border-r-2 border-blue-600 align-middle min-w-[160px]"
                                    >
                                      {/* Use the same canVerify check from your Order View */}
                                      {[
                                        'branch_admin',
                                        'org_manager',
                                        'super_admin',
                                      ].includes(currentUser?.role) ? (
                                        <div className="flex justify-end items-center gap-1.5 transition-all">
                                          {/* 1. DATE EDIT MODE */}
                                          {isEditingDate === so.id ? (
                                            <div className="flex items-center gap-1 bg-slate-900 p-1.5 rounded-lg border border-blue-500/50">
                                              <input
                                                type="date"
                                                value={tempDate}
                                                onChange={(e) =>
                                                  setTempDate(e.target.value)
                                                }
                                                className="bg-transparent text-blue-400 text-[10px] font-mono outline-none w-28 appearance-none"
                                              />
                                              <button
                                                onClick={() => {
                                                  handleChangeDate(
                                                    so,
                                                    tempDate
                                                  );
                                                  setIsEditingDate(null);
                                                }}
                                                className="text-emerald-500 hover:bg-emerald-500/20 p-1 rounded"
                                              >
                                                <Check
                                                  size={16}
                                                  strokeWidth={3}
                                                />
                                              </button>
                                              <button
                                                onClick={() =>
                                                  setIsEditingDate(null)
                                                }
                                                className="text-red-500 p-1"
                                              >
                                                <XCircle size={16} />
                                              </button>
                                            </div>
                                          ) : /* 2. BRANCH EDIT MODE */
                                          isEditingBranch === so.id ? (
                                            <div className="flex items-center gap-1 bg-slate-900 p-1.5 rounded-lg border border-amber-500/50 shadow-lg shadow-amber-500/10">
                                              <select
                                                value={
                                                  tempBranchId
                                                    ? String(tempBranchId)
                                                    : ''
                                                }
                                                onChange={(e) =>
                                                  setTempBranchId(
                                                    e.target.value
                                                  )
                                                }
                                                className="bg-slate-900 text-amber-400 text-[10px] outline-none w-28 cursor-pointer"
                                              >
                                                <option
                                                  value=""
                                                  className="bg-slate-900 text-slate-500"
                                                >
                                                  Select Branch...
                                                </option>
                                                {availableBranches?.map(
                                                  (b: any) => (
                                                    <option
                                                      key={String(b.id)}
                                                      value={String(b.id)}
                                                      className="bg-slate-900 text-white"
                                                    >
                                                      {b.branch_name}
                                                    </option>
                                                  )
                                                )}
                                              </select>
                                              <button
                                                onClick={() => {
                                                  handleChangeBranch(
                                                    so,
                                                    tempBranchId
                                                  );
                                                  setIsEditingBranch(null);
                                                }}
                                                className="text-emerald-500 p-1 hover:bg-emerald-500/20 rounded"
                                              >
                                                <Check
                                                  size={16}
                                                  strokeWidth={3}
                                                />
                                              </button>
                                              <button
                                                onClick={() =>
                                                  setIsEditingBranch(null)
                                                }
                                                className="text-red-500 p-1"
                                              >
                                                <XCircle size={16} />
                                              </button>
                                            </div>
                                          ) : /* 2b. AGENT EDIT MODE (office only) */
                                          canChangeAgent &&
                                            isEditingAgent === so.id ? (
                                            renderAgentEditor(so)
                                          ) : (
                                            /* 3. DEFAULT STATE (Icons) */
                                            <div className="flex justify-end gap-1.5 opacity-40 group-hover/row:opacity-100 transition-opacity">
                                              {!so.is_checked && (
                                                <button
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    handleVerifyOrder(so.id);
                                                  }}
                                                  className="p-2 bg-slate-950 border border-white/5 rounded-lg hover:text-emerald-400"
                                                >
                                                  {isVerifying === so.id ? (
                                                    <Loader2
                                                      className="animate-spin"
                                                      size={18}
                                                    />
                                                  ) : (
                                                    <ShieldCheck size={18} />
                                                  )}
                                                </button>
                                              )}

                                              <button
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  setIsEditingDate(so.id);
                                                  setTempDate(
                                                    so.created_date_pht || ''
                                                  );
                                                }}
                                                className="p-2 bg-slate-950 border border-white/5 rounded-lg hover:text-blue-400"
                                              >
                                                <Calendar size={18} />
                                              </button>

                                              <button
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  setIsEditingBranch(so.id);
                                                  setTempBranchId(
                                                    so.branch_id
                                                      ? String(so.branch_id)
                                                      : ''
                                                  );
                                                }}
                                                className="p-2 bg-slate-950 border border-white/5 rounded-lg hover:text-amber-400"
                                              >
                                                <Store size={18} />
                                              </button>

                                              {canChangeAgent && (
                                                <button
                                                  title="Change Agent"
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    startEditingAgent(so);
                                                  }}
                                                  className={`p-2 bg-slate-950 border rounded-lg hover:text-amber-400 transition-colors ${
                                                    successId === `${so.id}-agent`
                                                      ? 'border-emerald-500/50 text-emerald-400'
                                                      : 'border-white/5'
                                                  }`}
                                                >
                                                  <UserCheck size={18} />
                                                </button>
                                              )}
                                            </div>
                                          )}
                                        </div>
                                      ) : (
                                        /* Fallback for Staff/Unauthorized users */
                                        <div className="flex justify-end items-center gap-2 opacity-30">
                                          <span className="text-[9px] font-black uppercase tracking-tighter text-slate-500">
                                            {so.is_checked
                                              ? 'Verified'
                                              : 'Read Only'}
                                          </span>
                                          {so.is_checked ? (
                                            <ShieldCheck
                                              size={14}
                                              className="text-emerald-500"
                                            />
                                          ) : (
                                            <Clock
                                              size={14}
                                              className="text-slate-500"
                                            />
                                          )}
                                        </div>
                                      )}
                                    </td>
                                  )}
                                </tr>
                              );
                            })}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
        </div>

        //END OF DAY VIEW
      )}

      {/* FOOTER NAVIGATION */}
      <div className="flex flex-col sm:flex-row justify-between items-center px-2 gap-4 mt-6">
        <p className="text-[9px] font-black text-slate-700 uppercase tracking-widest">
          {/* Was a second "TOTAL_SOs" (page count) that disagreed with the
              real total beside it — now labelled for what it actually is. */}
          {loading
            ? 'SYNCING...'
            : viewMode === 'orders'
            ? orders.length > 0
              ? `SHOWING: ${currentPage * pageSize + 1}–${
                  currentPage * pageSize + orders.length
                }`
              : 'SHOWING: 0'
            : `DAYS: ${daySummary.length}`}
        </p>

        {/* FOOTER NAVIGATION */}
        <div className="flex flex-col sm:flex-row justify-between items-center px-2 gap-4 mt-6">
          <p className="text-[9px] font-black text-slate-700 uppercase tracking-widest">
            {loading ? 'SYNCING...' : `TOTAL_SOs: ${totalCount}`}
          </p>

          <div className="flex items-center gap-2">
            {/* PREVIOUS BUTTON */}
            <button
              disabled={
                loading || (viewMode === 'orders' && currentPage === 0)
              }
              onClick={() => {
                if (viewMode === 'orders') {
                  setCurrentPage((p) => Math.max(0, p - 1));
                } else {
                  // DAY VIEW: Previous month
                  const baseDate = currentMonth || new Date();
                  setCurrentMonth(
                    new Date(baseDate.getFullYear(), baseDate.getMonth() - 1, 1)
                  );
                  setCurrentPage(0);
                }
              }}
              className="p-2 bg-slate-900/50 border border-white/5 rounded-lg disabled:opacity-20 text-blue-500 hover:bg-slate-800 transition-colors"
            >
              <ChevronLeft size={16} />
            </button>

            <div className="flex flex-col items-center">
              <div className="bg-slate-900/50 border border-white/5 px-4 py-1.5 rounded-lg font-mono text-[10px] font-black uppercase text-slate-400 min-w-[160px] text-center">
                {viewMode === 'orders' ? (
                  <>
                    PAGE {currentPage + 1} /{' '}
                    {Math.max(1, Math.ceil(totalCount / pageSize))}
                  </>
                ) : (
                  currentMonth?.toLocaleString('default', {
                    month: 'long',
                    year: 'numeric',
                  }) || 'LOADING...'
                )}
              </div>

              {viewMode === 'days' && (
                <button
                  onClick={() => {
                    setCurrentMonth(new Date());
                    setCurrentPage(0);
                  }}
                  className="text-[9px] text-blue-500 mt-1 uppercase font-black hover:underline"
                >
                  Jump to Today
                </button>
              )}
            </div>

            {/* NEXT BUTTON */}
            <button
              disabled={
                loading ||
                (viewMode === 'orders' &&
                  currentPage + 1 >= Math.ceil(totalCount / pageSize))
              }
              onClick={() => {
                if (viewMode === 'orders') {
                  setCurrentPage((p) => p + 1);
                } else {
                  // DAY VIEW: Next month
                  const baseDate = currentMonth || new Date();
                  setCurrentMonth(
                    new Date(baseDate.getFullYear(), baseDate.getMonth() + 1, 1)
                  );
                  setCurrentPage(0);
                }
              }}
              className="p-2 bg-slate-900/50 border border-white/5 rounded-lg disabled:opacity-20 text-blue-500 hover:bg-slate-800 transition-colors"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}