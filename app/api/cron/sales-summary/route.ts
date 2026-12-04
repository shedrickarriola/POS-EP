import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const type = (searchParams.get('type') || 'EOD').toUpperCase();
  const key = searchParams.get('key');
  const monthParam = searchParams.get('month'); // optional "YYYY-MM" override (used by MONTHLY_EMAIL and DRUGSTORE_EMAIL_MONTHLY)

  if (key !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const supabaseAdmin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  try {
    const BOT_TOKEN = '8743953425:AAF2qLUU5aMK7SySJ9txxkEoda08GeP8kb8';
    const { Resend } = await import('resend');
    const resend = new Resend(process.env.RESEND_API_KEY!);

    // ── Who input a payment ("Input By" column in the Daily / Weekly / Monthly payment tables) ──
    // daily_payments.created_by can hold a profile id (like purchase_orders.created_by) or an email
    // (like orders.created_by) — both resolve to the person's full name from profiles. An email with no
    // profile shows as-is; an unmatched id shows "Unknown user"; nothing on file shows "—".
    // ── Per-cell collection breakdown (quota checkers: Daily, Weekly, Monthly, Yearly) ──
    // Splits each payment into its GENERIC-NET share by method (what quotas count: generic − discount)
    // and its BRANDED share, which never counts. Callers pass non-PDC payments only (PDCs are shown
    // separately). Lines: Cash / Online / Cheque = generic-net share by method; Other = any other method
    // (never counted); Branded = branded share of the payment (never counted); No SO = payment with no
    // linked SO (can't be split, never counted). The ✓ lines always add up to the cell's counted figure.
    type CellBreakdown = { cash: number; online: number; cheque: number; other: number; branded: number; noSo: number };
    const emptyCellBreakdown = (): CellBreakdown => ({ cash: 0, online: 0, cheque: 0, other: 0, branded: 0, noSo: 0 });
    const addToCellBreakdown = (bd: CellBreakdown, p: any) => {
      const amt = Number(p?.amount || 0);
      const ord = p?.orders as any;
      const oGen = Number(ord?.generic_amt || 0);
      const oBrd = Number(ord?.branded_amt || 0);
      const oDisc = Number(ord?.discount_total || 0);
      const oNet = oGen + oBrd - oDisc;
      if (!ord || oNet <= 0) {
        bd.noSo += amt;
        return;
      }
      const genNet = amt * ((oGen - oDisc) / oNet);
      bd.branded += amt * (oBrd / oNet);
      const method = (p.payment_method || 'CASH').toUpperCase();
      if (method === 'CASH') bd.cash += genNet;
      else if (method === 'ONLINE') bd.online += genNet;
      else if (method === 'CHEQUE') bd.cheque += genNet;
      else bd.other += genNet;
    };
    // chequeCounts: true for agents (dated cheques count), false for the OFFICE row (cash + online only).
    // dark: true for the dark Weekly/Monthly tables, false for the light Daily/Yearly ones.
    const cellBreakdownHtml = (bd: CellBreakdown, chequeCounts: boolean, fmtFn: (n: number) => string, dark = true) => {
      const muted = dark ? '#64748b' : '#94a3b8';
      const lines: string[] = [];
      const add = (label: string, amt: number, counted: boolean) => {
        if (Math.abs(amt) < 0.005) return;
        const mark = counted ? '<span style="color:#10b981;">✓</span>' : '<span style="color:#ef4444;">✗</span>';
        const amtStyle = counted ? '' : `color:${muted};text-decoration:line-through;`;
        lines.push(`<div style="white-space:nowrap;"><span style="color:${muted};">${label}</span> <span style="${amtStyle}">${fmtFn(amt)}</span> ${mark}</div>`);
      };
      add('Cash', bd.cash, true);
      add('Online', bd.online, true);
      add('Cheque', bd.cheque, chequeCounts);
      add('Other', bd.other, false);
      add('Branded', bd.branded, false);
      add('No SO', bd.noSo, false);
      return lines.length
        ? `<div style="display:inline-block;margin-top:4px;font-size:8px;font-weight:400;line-height:1.45;text-align:right;">${lines.join('')}</div>`
        : '';
    };

    const paymentInputKey = (p: any): string | null => p?.created_by || p?.recorded_by || p?.encoded_by || null;
    const buildPaymentInputByLookup = async (payments: any[]) => {
      const keys = [...new Set((payments || []).map(paymentInputKey).filter(Boolean))] as string[];
      const names = new Map<string, string>();
      const ids = keys.filter((k) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k));
      const emails = keys.filter((k) => k.includes('@'));
      if (ids.length > 0) {
        const { data: idProfiles } = await supabaseAdmin.from('profiles').select('id, full_name').in('id', ids);
        (idProfiles || []).forEach((pr: any) => {
          if (pr.id && pr.full_name) names.set(pr.id, pr.full_name.trim());
        });
      }
      if (emails.length > 0) {
        const { data: emailProfiles } = await supabaseAdmin.from('profiles').select('email, full_name').in('email', emails);
        (emailProfiles || []).forEach((pr: any) => {
          if (pr.email && pr.full_name) names.set(pr.email, pr.full_name.trim());
        });
      }
      return (p: any): string => {
        const k = paymentInputKey(p);
        if (!k) return '—';
        return names.get(k) || (k.includes('@') ? k : ids.includes(k) ? 'Unknown user' : k);
      };
    };

    // ── KEY CLIENTS (Weekly / Monthly office reports) ──
    // Same idea as the Yearly "Top 10 Clients per Agent": for each agent, their 10 biggest clients
    // this period, so you can see which key clients are being kept up and how they're performing.
    //  • Sales     = SOs created this period (orders.total_amount), office accounts excluded
    //  • Collected = payments this period from that client on that agent's SOs (PDCs excluded;
    //                payments with no linked SO go under MAIN OFFICE by customer name)
    //  • Still Owed = remaining balance TODAY on ALL that client's open SOs with that agent (any date)
    // Ranked by Sales, then Collected — a client who only paid this period still shows if there's room.
    // Returns '' on any problem so it can never break the rest of the report.
    const buildKeyClientsHtml = (opts: {
      orders: any[];
      payments: any[];
      openOrders: any[];
      isOfficeOrder: (o: any) => boolean;
      isOfficePayment: (p: any) => boolean;
      isPdc: (p: any) => boolean;
      periodWord: string; // 'week' | 'month'
    }): string => {
      try {
        const kcFmt = (n: number) =>
          `₱${Number(n || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        const kcPct = (part: number, whole: number) => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : '—');
        const kcEsc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const agentKeyOf = (name: any) => String(name || 'MAIN OFFICE').trim().toUpperCase();

        type KcClient = { client: string; sales: number; soCount: number; paid: number; owed: number };
        type KcAgent = { name: string; sales: number; paid: number; clients: Map<string, KcClient> };
        const agents = new Map<string, KcAgent>();
        const getAgent = (rawName: any) => {
          const key = agentKeyOf(rawName);
          if (!agents.has(key))
            agents.set(key, { name: String(rawName || 'MAIN OFFICE').trim() || 'MAIN OFFICE', sales: 0, paid: 0, clients: new Map() });
          return { key, a: agents.get(key)! };
        };
        const getClient = (a: KcAgent, client: string) => {
          if (!a.clients.has(client)) a.clients.set(client, { client, sales: 0, soCount: 0, paid: 0, owed: 0 });
          return a.clients.get(client)!;
        };

        // Sales this period
        (opts.orders || [])
          .filter((o: any) => !opts.isOfficeOrder(o))
          .forEach((o: any) => {
            const { a } = getAgent(o.agent);
            const amt = Number(o.total_amount || 0);
            a.sales += amt;
            const c = getClient(a, String(o.client_name || 'WALK-IN').trim());
            c.sales += amt;
            c.soCount += 1;
          });

        // Collections this period (PDCs excluded)
        (opts.payments || [])
          .filter((p: any) => !opts.isOfficePayment(p) && !opts.isPdc(p))
          .forEach((p: any) => {
            const { a } = getAgent((p.orders as any)?.agent);
            const amt = Number(p.amount || 0);
            a.paid += amt;
            getClient(a, String((p.orders as any)?.client_name || p.customer_name || 'WALK-IN').trim()).paid += amt;
          });

        // Still owed today on open SOs (any date) — only attached to clients already listed above
        const owedMap = new Map<string, number>();
        (opts.openOrders || []).forEach((o: any) => {
          const k = `${agentKeyOf(o.agent)}__${String(o.client_name || 'WALK-IN').trim()}`;
          owedMap.set(k, (owedMap.get(k) || 0) + Number(o.remaining_balance || 0));
        });
        agents.forEach((a, key) => {
          a.clients.forEach((c) => {
            c.owed = owedMap.get(`${key}__${c.client}`) || 0;
          });
        });

        const groups = Array.from(agents.entries())
          .map(([key, a]) => {
            const all = Array.from(a.clients.values())
              .filter((c) => c.sales > 0 || c.paid > 0)
              .sort((x, y) => y.sales - x.sales || y.paid - x.paid);
            const top = all.slice(0, 10);
            return {
              key,
              name: a.name,
              isHouse: key === 'MAIN OFFICE',
              top,
              allCount: all.length,
              agentSales: a.sales,
              agentPaid: a.paid,
              topSales: top.reduce((s, c) => s + c.sales, 0),
              topPaid: top.reduce((s, c) => s + c.paid, 0),
              topOwed: top.reduce((s, c) => s + c.owed, 0),
              topSoCount: top.reduce((s, c) => s + c.soCount, 0),
            };
          })
          .filter((g) => g.top.length > 0)
          .sort(
            (x, y) => Number(x.isHouse) - Number(y.isHouse) || y.agentSales - x.agentSales || y.agentPaid - x.agentPaid
          );

        const thBase = 'padding:10px 12px; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;';
        const title = `<h3 style="color:#fbbf24; font-size:12px; font-weight:700; letter-spacing:2px; text-transform:uppercase; margin:0 0 12px 0;">⭐ Key Clients — Top 10 per Agent <span style="font-size:9px; color:#64748b; letter-spacing:1px;">(this ${opts.periodWord}, by sales)</span></h3>`;
        if (groups.length === 0)
          return `
              <!-- KEY CLIENTS -->
              ${title}
              <p style="margin:0 0 28px 0; color:#64748b; font-size:12px; font-style:italic;">No client sales or collections recorded this ${opts.periodWord}.</p>`;

        const rowsHtml = groups
          .map((g) => {
            const header = `
                    <tr style="background:#422006; border-top:2px solid #f59e0b;">
                      <td colspan="3" style="padding:9px 12px; font-weight:900; color:#fcd34d; font-size:12px; text-transform:uppercase; letter-spacing:1px;">👤 ${kcEsc(g.name)}${g.isHouse ? ' <span style="font-weight:400; font-size:10px; text-transform:none; letter-spacing:0; color:#d97706;">(no agent on SO)</span>' : ''}</td>
                      <td colspan="3" style="padding:9px 12px; text-align:right; font-size:11px; color:#fbbf24;">${g.allCount} client${g.allCount === 1 ? '' : 's'} • ${kcFmt(g.agentSales)} sales • ${kcFmt(g.agentPaid)} collected</td>
                    </tr>`;
            const body = g.top
              .map(
                (c, i) => `
                    <tr style="background:${i % 2 === 0 ? '#0f172a' : '#1e293b'};">
                      <td style="padding:8px 12px; text-align:center; color:#64748b;">${i + 1}</td>
                      <td style="padding:8px 12px; font-weight:700; color:#e2e8f0;">${kcEsc(c.client)}</td>
                      <td style="padding:8px 12px; text-align:center; color:#94a3b8;">${c.soCount || '—'}</td>
                      <td style="padding:8px 12px; text-align:right; font-family:monospace; font-weight:700; color:#c4b5fd;">${c.sales > 0 ? kcFmt(c.sales) : '—'}</td>
                      <td style="padding:8px 12px; text-align:right; font-family:monospace; color:#6ee7b7;">${c.paid > 0 ? kcFmt(c.paid) : '—'}</td>
                      <td style="padding:8px 12px; text-align:right; font-family:monospace; font-weight:${c.owed > 0 ? '700' : '400'}; color:${c.owed > 0 ? '#f87171' : '#475569'};">${c.owed > 0 ? kcFmt(c.owed) : '—'}</td>
                    </tr>`
              )
              .join('');
            const footer = `
                    <tr style="background:#1e293b; border-bottom:2px solid #f59e0b;">
                      <td colspan="2" style="padding:8px 12px; font-weight:800; color:#fbbf24; font-size:10px; text-transform:uppercase; letter-spacing:1px;">Top ${g.top.length} total — ${kcPct(g.topSales, g.agentSales)} of ${kcEsc(g.name)}'s sales</td>
                      <td style="padding:8px 12px; text-align:center; font-weight:700; color:#fbbf24;">${g.topSoCount}</td>
                      <td style="padding:8px 12px; text-align:right; font-family:monospace; font-weight:900; color:#c4b5fd;">${kcFmt(g.topSales)}</td>
                      <td style="padding:8px 12px; text-align:right; font-family:monospace; font-weight:800; color:#6ee7b7;">${kcFmt(g.topPaid)}</td>
                      <td style="padding:8px 12px; text-align:right; font-family:monospace; font-weight:800; color:${g.topOwed > 0 ? '#f87171' : '#475569'};">${g.topOwed > 0 ? kcFmt(g.topOwed) : '—'}</td>
                    </tr>`;
            return header + body + footer;
          })
          .join('');

        return `
              <!-- KEY CLIENTS -->
              ${title}
              <div style="overflow-x:auto; margin-bottom:8px;">
                <table style="width:100%; border-collapse:collapse; font-size:13px;">
                  <thead>
                    <tr>
                      <th style="${thBase} text-align:center;">#</th>
                      <th style="${thBase} text-align:left;">Client</th>
                      <th style="${thBase} text-align:center;"># SOs</th>
                      <th style="${thBase} text-align:right;">Sales</th>
                      <th style="${thBase} text-align:right;">Collected</th>
                      <th style="${thBase} text-align:right;">Still Owed</th>
                    </tr>
                  </thead>
                  <tbody>${rowsHtml}
                  </tbody>
                </table>
              </div>
              <p style="margin:0 2px 28px 2px; color:#64748b; font-size:10px; line-height:1.5;">Each agent's 10 biggest clients this ${opts.periodWord}, ranked by <strong>Sales</strong> (SOs created this ${opts.periodWord}), then by Collected. <strong>Collected</strong> = payments this ${opts.periodWord} from that client on that agent's SOs (can include payments on older SOs; post-dated cheques excluded). <strong>Still Owed</strong> = remaining balance today on <em>all</em> of that client's open SOs with that agent, whatever date they were made — red = follow up. The Top 10 row shows how much of the agent's sales depends on these clients. Office accounts excluded.</p>`;
      } catch (kcErr: any) {
        console.error('⚠️ Key Clients section failed:', kcErr);
        return '';
      }
    };
    // Get reliable PHT date for today
    const { data: todayPHT, error: dateError } = await supabaseAdmin.rpc(
      'get_current_pht_date'
    );

    if (dateError || !todayPHT) {
      console.error('Failed to get PHT date:', dateError);
      return NextResponse.json({ error: 'Date error' }, { status: 500 });
    }

    // Calculate yesterday for safe buffer (3 AM PHT yesterday)
    const yesterdayDate = new Date(todayPHT);
    yesterdayDate.setDate(yesterdayDate.getDate() - 1);
    const yesterdayStr = yesterdayDate.toISOString().split('T')[0];

    // 1. DATA FETCHING
    const [
      { data: allUncheckedOrders },
      { data: todaySales },
      { data: branches },
      { data: orgs },
      { data: todayLogs },
      { data: allPendingReports },
      { data: allPendingPOs },
      { data: products },
    ] = await Promise.all([
      supabaseAdmin
        .from('orders')
        .select('branch_id, is_checked')
        .or('is_checked.eq.false,is_checked.is.null'),

      supabaseAdmin.from('orders').select('*').eq('created_date_pht', todayPHT),

      supabaseAdmin.from('branches').select('*'),
      supabaseAdmin.from('organizations').select('*'),

      // FIXED: Safe buffer starting from 3:00 AM PHT yesterday
      supabaseAdmin
        .from('system_logs')
        .select('*')
        .in('event_type', ['LOGIN', 'BRANCH_CHANGE'])
        .gte('created_at', `${yesterdayStr}T19:00:00Z`) // 3:00 AM PHT yesterday (19:00 UTC)
        .lte('created_at', `${todayPHT}T23:59:59Z`)
        .order('created_at', { ascending: true }),

      supabaseAdmin
        .from('daily_reports')
        .select('branch_id, is_checked')
        .or('is_checked.eq.false,is_checked.is.null'),

      supabaseAdmin
        .from('purchase_orders')
        .select('branch_id, is_checked')
        .or('is_checked.eq.false,is_checked.is.null'),

      supabaseAdmin
        .from('inventory')
        .select('*')
        .order('sold_weekly', { ascending: false })
        .range(0, 9999),
    ]);

    // 2. STAFF MAPPING
    const activeStaffMap: Record<string, string[]> = {};
    todayLogs?.forEach((log: any) => {
      const bName = log.branch_name?.toString().trim().toUpperCase();
      const staffName = log.user_name?.toString().trim().toUpperCase();
      if (bName && staffName) {
        if (!activeStaffMap[bName]) activeStaffMap[bName] = [];
        if (!activeStaffMap[bName].some((s) => s.startsWith(staffName))) {
          const loginTime = new Date(log.created_at).toLocaleTimeString(
            'en-PH',
            {
              hour: 'numeric',
              minute: '2-digit',
              hour12: true,
              timeZone: 'Asia/Manila',
            }
          );
          activeStaffMap[bName].push(`${staffName} (${loginTime})`);
        }
      }
    });

    // 3. BRANCH STATS
    const branchStats: Record<string, any> = {};
    branches?.forEach((b) => {
      branchStats[b.id] = {
        generic: 0,
        branded: 0,
        total: 0,
        pendingOrders:
          allUncheckedOrders?.filter((o) => o.branch_id === b.id).length || 0,
        pendingDRs:
          allPendingReports?.filter((r) => r.branch_id === b.id).length || 0,
        pendingPOs:
          allPendingPOs?.filter((p) => p.branch_id === b.id).length || 0,
      };
    });

    todaySales?.forEach((order: any) => {
      const bId = order.branch_id;
      if (branchStats[bId]) {
        branchStats[bId].generic += Number(order.generic_amt || 0);
        branchStats[bId].branded += Number(order.branded_amt || 0);
        branchStats[bId].total += Number(order.total_amount || 0);
      }
    });

    const orgMap: Record<string, any> = {};
    orgs?.forEach((org) => {
      orgMap[org.id] = org;
    });

    const orgGroups: Record<string, any> = {};
    branches?.forEach((b: any) => {
      const org = orgMap[b.org_id];
      if (!org?.telegram_chat_id) return;

      if (!orgGroups[org.id]) {
        orgGroups[org.id] = {
          chatId: org.telegram_chat_id,
          name: org.name,
          orderingEmail: org.ordering_email, // ← NEW (for stock advisory email)
          branches: [],
        };
      }
      orgGroups[org.id].branches.push(b);
    });

    // 4. MESSAGE LOOP (Telegram only — skip for email-only types)
    if (type !== 'DAILY_EMAIL' && type !== 'WEEKLY_EMAIL' && type !== 'MONTHLY_EMAIL' && type !== 'DRUGSTORE_EMAIL' && type !== 'DRUGSTORE_EMAIL_WEEKLY' && type !== 'DRUGSTORE_EMAIL_MONTHLY' && type !== 'YEARLY_EMAIL') {
    for (const group of Object.values(orgGroups) as any[]) {
      let message = '';
      if (type === 'STOCK_ADVISORY') {
        console.log(
          '🚀 STOCK_ADVISORY → Telegram (per branch) + Email (consolidated)'
        );

        // MONDAY SNAPSHOT
        const todayDate = new Date(todayPHT);
        const isMonday = todayDate.getDay() === 1;

        if (isMonday) {
          console.log('📸 Monday snapshot running...');
          const { error: snapshotError } = await supabaseAdmin.rpc(
            'snapshot_monday_inventory',
            { p_today: todayPHT }
          );
          if (snapshotError)
            console.error('❌ Snapshot failed:', snapshotError);
          else console.log('✅ Monday snapshot completed');
        }

        let fullEmailHtml = `<h2>📦 TOP TO RESTOCK - ${group.name.toUpperCase()}</h2>`;
        fullEmailHtml += `<p><strong>Date:</strong> ${todayPHT}</p><hr>`;

        for (const b of group.branches) {
          const { data: branchInventory } = await supabaseAdmin
            .from('inventory')
            .select('*')
            .eq('branch_id', b.id)
            .order('sold_weekly', { ascending: false });

          // Filter — now type-aware (GENERIC: 2 weeks, BRANDED: 1 week)
          const meaningfulItems = (branchInventory || [])
            .filter((p: any) => {
              const stock = Number(p?.stock || 0);
              const soldWeekly = Number(p?.sold_weekly || 0);
              const snapshot = Number(p?.sold_weekly_snapshot || 0);
              const itemNameUpper = String(p?.item_name || '').toUpperCase();
              const isSyrup = /\b(SYRUP|SYR)\b/.test(itemNameUpper);

              const itemType = String(p?.item_type || '')
                .toUpperCase()
                .trim();
              const targetWeeks = itemType === 'BRANDED' ? 1 : 2;

              const lastRestockStr = p?.last_restock_date;
              const lastRestock = lastRestockStr
                ? new Date(lastRestockStr)
                : new Date('2020-01-01');
              const daysAgo = Math.floor(
                (new Date(todayPHT).getTime() - lastRestock.getTime()) /
                  86400000
              );

              let weeklyDemand =
                soldWeekly ||
                snapshot ||
                Number(p?.sold_monthly || 0) / 4.3 ||
                0;

              const hasSalesHistory = soldWeekly > 0 || snapshot > 0;

              // Type-specific threshold
              return (
                hasSalesHistory &&
                weeklyDemand > 0 &&
                stock < weeklyDemand * targetWeeks
              );
            })
            .sort((a: any, b: any) => {
              const soldA =
                Number(a?.sold_weekly || 0) ||
                Number(a?.sold_weekly_snapshot || 0);
              const soldB =
                Number(b?.sold_weekly || 0) ||
                Number(b?.sold_weekly_snapshot || 0);
              return soldB - soldA;
            });

          // Normal items first, SYRUP at the bottom
          const genericItems = [
            ...meaningfulItems
              .filter(
                (p) =>
                  String(p?.item_type || '')
                    .toUpperCase()
                    .trim() === 'GENERIC' &&
                  !/\b(SYRUP|SYR)\b/.test(
                    String(p?.item_name || '').toUpperCase()
                  )
              )
              .slice(0, 30),
            ...meaningfulItems
              .filter(
                (p) =>
                  String(p?.item_type || '')
                    .toUpperCase()
                    .trim() === 'GENERIC' &&
                  /\b(SYRUP|SYR)\b/.test(
                    String(p?.item_name || '').toUpperCase()
                  )
              )
              .slice(0, 10),
          ].slice(0, 40);

          const brandedItems = [
            ...meaningfulItems
              .filter(
                (p) =>
                  String(p?.item_type || '')
                    .toUpperCase()
                    .trim() === 'BRANDED' &&
                  !/\b(SYRUP|SYR)\b/.test(
                    String(p?.item_name || '').toUpperCase()
                  )
              )
              .slice(0, 15),
            ...meaningfulItems
              .filter(
                (p) =>
                  String(p?.item_type || '')
                    .toUpperCase()
                    .trim() === 'BRANDED' &&
                  /\b(SYRUP|SYR)\b/.test(
                    String(p?.item_name || '').toUpperCase()
                  )
              )
              .slice(0, 5),
          ].slice(0, 20);

          // ─────────────────────────────────────────────────────────────
          // BATCH SUGGESTION + SKIP ZERO-SUGGESTION ITEMS
          // ─────────────────────────────────────────────────────────────
          let totalEstimatedCost = 0;
          let telegramItems = '';
          let emailItemsHtml = '';

          const processItem = (p: any, isGeneric: boolean) => {
            const stock = Number(p?.stock || 0);
            let weekly = Number(p?.sold_weekly || 0);
            if (weekly === 0)
              weekly =
                Number(p?.sold_weekly_snapshot || 0) ||
                Number(p?.sold_monthly || 0) / 4.3 ||
                0;

            // Batch suggestion logic — now type-aware
            let suggested = 0;
            if (weekly > 0) {
              const targetWeeks = isGeneric ? 2 : 1;
              const target = weekly * targetWeeks;
              let delta = Math.max(0, target - stock);

              if (weekly < 5) {
                suggested = Math.ceil(delta);
              } else if (weekly < 100) {
                suggested = Math.ceil(delta / 10) * 10;
              } else {
                suggested = Math.ceil(delta / 100) * 100;
              }
            }

            // Skip if nothing needs to be ordered
            if (suggested <= 0) return;

            const buyCost = Number(p?.buy_cost || 0);
            const cost = suggested * buyCost;
            totalEstimatedCost += cost;

            // ALWAYS show in pcs now (no more boxes)
            const displayQty = `${Math.round(suggested)} pcs`;

            const itemNameUpper = String(p?.item_name || '').toUpperCase();
            const isSyrup = /\b(SYRUP|SYR)\b/.test(itemNameUpper);
            const lastRestockStr = p?.last_restock_date;
            const daysAgo = lastRestockStr
              ? Math.floor(
                  (new Date(todayPHT).getTime() -
                    new Date(lastRestockStr).getTime()) /
                    86400000
                )
              : 999;
            const restockText =
              daysAgo < 999 ? ` • restock ${daysAgo}d ago` : '';
            const demandText = weekly > 0 ? ` (~${weekly.toFixed(0)}/wk)` : '';
            const syrupTag = isSyrup ? ' [SYRUP]' : '';
            const icon = stock <= 0 ? '🚨' : '>';

            // Telegram line
            telegramItems += `${icon} ${
              p?.item_name
            }${syrupTag}: ${stock} left${demandText}${restockText} → ${displayQty} [₱${Math.round(
              cost
            ).toLocaleString()}]\n`;

            // EMAIL — colorful single line
            emailItemsHtml += `<p style="margin: 4px 0; line-height: 1.45; font-family: monospace; color: #1f2937;">
              ${icon} <strong style="color: ${
              isGeneric ? '#3b82f6' : '#a855f7'
            };">${p?.item_name}${syrupTag}</strong>: 
              <span style="color:#64748b;">${stock} left${demandText}${restockText}</span> → 
              <span style="color:#10b981; font-weight:700;">${displayQty} [₱${Math.round(
              cost
            ).toLocaleString()}]</span>
            </p>`;
          };

          // Generic section
          if (genericItems.length > 0) {
            telegramItems += `<b>🟦 GENERIC ITEMS</b>\n`;
            emailItemsHtml += `<p style="color:#3b82f6; font-weight:700; margin: 16px 0 6px 0; border-bottom: 2px solid #e0f2fe;">🟦 GENERIC ITEMS</p>`;
            genericItems.forEach((p) => processItem(p, true));
          } else {
            telegramItems += `✅ No generic items need restock\n`;
          }

          // Branded section
          if (brandedItems.length > 0) {
            telegramItems += `━━━━━━━━━━━━━━━━━━\n<b>🟪 BRANDED ITEMS</b>\n`;
            emailItemsHtml += `<p style="color:#a855f7; font-weight:700; margin: 16px 0 6px 0; border-bottom: 2px solid #f3e8ff;">━━━━━━━━━━━━━━━━━━<br>🟪 BRANDED ITEMS</p>`;
            brandedItems.forEach((p) => processItem(p, false));
          } else {
            telegramItems += `━━━━━━━━━━━━━━━━━━\n✅ No branded items need restock\n`;
          }

          // Build Telegram message
          let branchMessage = `<b>📦 TOP TO RESTOCK</b>\n`;
          branchMessage += `<b>🏢 ${group.name.toUpperCase()} • ${b.branch_name.toUpperCase()}</b>   💰 EST. TOTAL: ₱${Math.round(
            totalEstimatedCost
          ).toLocaleString()}\n`;
          branchMessage += `━━━━━━━━━━━━━━━━━━\n`;
          branchMessage += telegramItems;
          branchMessage += `━━━━━━━━━━━━━━━━━━\n`;

          // Send Telegram
          try {
            await fetch(
              `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  chat_id: group.chatId,
                  text: branchMessage,
                  parse_mode: 'HTML',
                }),
              }
            );
            console.log(`✅ Telegram sent → ${b.branch_name}`);
          } catch (err) {
            console.error(`❌ Telegram failed:`, err);
          }

          // Build Email HTML
          fullEmailHtml += `<h3>🏢 ${b.branch_name.toUpperCase()}</h3>`;
          fullEmailHtml +=
            emailItemsHtml ||
            '<p><em>No items need restocking at this time.</em></p>';
          fullEmailHtml += `<p><strong style="color:#10b981;">💰 ESTIMATED TOTAL TO RESTOCK: ₱${Math.round(
            totalEstimatedCost
          ).toLocaleString()}</strong></p><hr>`;
        }

        // Send consolidated email
        if (group.orderingEmail) {
          const emailList = group.orderingEmail
            .split(',')
            .map((e: string) => e.trim())
            .filter(Boolean);
          if (emailList.length > 0) {
            try {
              await resend.emails.send({
                from: 'Econo Stock Alert <stock@alerts.econo-pos.com>',
                to: emailList,
                subject: `📦 TOP TO RESTOCK - ${group.name.toUpperCase()}`,
                html: fullEmailHtml,
              });
              console.log(`✅ Consolidated email sent to ${group.name}`);
            } catch (err) {
              console.error(`❌ Email failed:`, err);
            }
          }
        }
      } else {
        // ← REGULAR REPORTS (LOGIN 12NN, UPDATE 5PM, EOD 11PM)
        // Only show DRUGSTORE branches (is_office_use = false / null)

        const drugstoreBranches = group.branches.filter(
          (b: any) => !b.is_office_use
        );

        if (drugstoreBranches.length === 0) {
          console.log(`⏭️ ${group.name} has no drugstore branches for ${type}`);
          continue; // skip this org if no drugstore branches
        }

        let header = '';
        switch (type) {
          case 'REPORT_CHECKER':
            header = '🚨 ALL-TIME REPORT CHECKER (6AM)';
            break;
          case 'LOGIN':
            header = '👥 STAFF LOGIN STATUS (12NN)';
            break;
          case 'UPDATE':
            header = '📊 SALES UPDATE (5PM)';
            break;
          default:
            header = '🏁 FINAL EOD REPORT (11PM)';
        }

        let message = `<b>${header}</b>\n🏢 <b>${group.name.toUpperCase()}</b>\n━━━━━━━━━━━━━━━━━━\n`;

        drugstoreBranches.forEach((b: any) => {
          const stats = branchStats[b.id];
          const bNameFull = b.branch_name?.toString().trim().toUpperCase();
          const staffList = activeStaffMap[bNameFull] || [];
          const hasPending =
            stats.pendingDRs > 0 ||
            stats.pendingOrders > 0 ||
            stats.pendingPOs > 0;

          let statusIcon =
            type === 'REPORT_CHECKER'
              ? hasPending
                ? '🚨'
                : '✅'
              : stats.total === 0 && staffList.length === 0
              ? '💤'
              : stats.total === 0
              ? '🛠️'
              : b.daily_generic_quota > 0 &&
                stats.generic >= b.daily_generic_quota
              ? '✅'
              : '🚨';

          message += `<b>📍 ${bNameFull} ${statusIcon}</b>\n`;

          if (type === 'REPORT_CHECKER') {
            message += `• Reports: ${stats.pendingDRs} | Orders: ${stats.pendingOrders}\n`;
            if (stats.pendingPOs > 0)
              message += `• PO Verification: ${stats.pendingPOs}\n`;
            if (!hasPending) message += `• <i>No pending tasks</i>\n`;
          } else {
            message += `👤 ${
              staffList.length > 0 ? staffList.join(', ') : 'OFFLINE'
            }\n`;
            message += `• Generic: ₱${stats.generic.toLocaleString()}\n`;
            message += `• Branded: ₱${stats.branded.toLocaleString()}\n`;
            message += `• Total: ₱${stats.total.toLocaleString()}\n`;
            if (b.daily_generic_quota > 0) {
              message += `• Progress: ${(
                (stats.generic / b.daily_generic_quota) *
                100
              ).toFixed(1)}%\n`;
            }
          }
          message += `━━━━━━━━━━━━━━━━━━\n`;
        });

        // Send Telegram (only drugstore report)
        await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: group.chatId,
            text: message,
            parse_mode: 'HTML',
          }),
        });
      } // end else (regular reports)
    } // end for loop
    } // end Telegram-only type guard

    if (type === 'DAILY_EMAIL') {
      console.log('📧 Starting Daily Email Report (8PM PHT) - Office Branches Only');

      const { data: orgsForEmail } = await supabaseAdmin
        .from('organizations')
        .select('id, name, owner_email')
        .not('owner_email', 'is', null);

      for (const org of orgsForEmail || []) {
        const rawEmail = org.owner_email?.trim();

        if (!rawEmail) {
          console.log(`⚠️ Skipping org "${org.name}" - no owner_email`);
          continue;
        }

        // Support multiple emails (comma separated)
        const emailList: string[] = rawEmail
          .split(',')
          .map((e) => e.trim())
          .filter((e) => e.includes('@'));

        if (emailList.length === 0) {
          console.log(`⚠️ Skipping org "${org.name}" - no valid emails`);
          continue;
        }

        const { data: officeBranchesRaw } = await supabaseAdmin
          .from('branches')
          .select('*')
          .eq('org_id', org.id)
          .eq('is_office_use', true);

        const officeBranches = (officeBranchesRaw || []).filter(
          (b: any) => b.test_env !== true
        );

        if (!officeBranches || officeBranches.length === 0) continue;

        for (const b of officeBranches) {
          const reportDate = todayPHT;

          const { data: report } = await supabaseAdmin
            .from('daily_reports')
            .select('*')
            .eq('branch_id', b.id)
            .eq('report_date', reportDate)
            .single();

          const { data: allPaymentsRaw, error: paymentsError } =
            await supabaseAdmin
              .from('daily_payments')
              .select(
                `*, orders (client_name, order_number, dr_number, delivery_date, created_date_pht, total_amount, agent, generic_amt, branded_amt, discount_total)`
              )
              .eq('branch_id', b.id)
              .eq('report_date', reportDate);

          if (paymentsError) {
            console.error(
              `⚠️ Payments Query Error for ${b.branch_name}:`,
              paymentsError
            );
          }
          const paymentInputBy = await buildPaymentInputByLookup(allPaymentsRaw || []);

          const { data: expenses } = await supabaseAdmin
            .from('daily_expenses')
            .select('*')
            .eq('branch_id', b.id)
            .eq('report_date', reportDate);

          const legacyPayments = (allPaymentsRaw || []).filter(
            (p: any) => !p.order_id
          );
          const regularPayments = (allPaymentsRaw || []).filter(
            (p: any) => p.order_id
          );

          // === Calculate Others (Office Accounts) ===
          const { data: dayOrders } = await supabaseAdmin
            .from('orders')
            .select('total_amount, client_name')
            .eq('branch_id', b.id)
            .eq('created_date_pht', reportDate);

          let othersTotal = 0;
          let officeSet = new Set<string>();

          // Build officeSet from ALL client names: today's orders + all payment order links
          // This ensures previous-day order payments (e.g. remittances) are also filtered correctly
          const allClientNames = new Set<string>([
            ...(dayOrders || []).map((o: any) => o.client_name).filter(Boolean),
            ...(allPaymentsRaw || [])
              .map((p: any) => p.orders?.client_name)
              .filter(Boolean),
          ]);

          if (allClientNames.size > 0) {
            const { data: clientsData } = await supabaseAdmin
              .from('clients')
              .select('client_name, is_office_account')
              .in('client_name', [...allClientNames]);

            officeSet = new Set(
              (clientsData || [])
                .filter((c) => c.is_office_account)
                .map((c) => c.client_name)
            );
          }

          if (dayOrders && dayOrders.length > 0) {
            othersTotal = dayOrders
              .filter((o: any) => officeSet.has(o.client_name))
              .reduce((sum, o: any) => sum + Number(o.total_amount || 0), 0);
          }

          // Helper: check if a payment belongs to an office account
          const isOfficePayment = (p: any) =>
            officeSet.has(p.orders?.client_name || '');
          // Post-dated cheque (PDC) = cheque dated AFTER today's report date. Never counted in totals;
          // still listed in the Daily Sales Table (tagged) so it stays visible.
          const isPostDatedCheque = (p: any) =>
            (p.payment_method || '').toUpperCase() === 'CHEQUE' && !!p.cheque_date && String(p.cheque_date).slice(0, 10) > reportDate;
          const pdcNotCountedTotal = (allPaymentsRaw || [])
            .filter((p: any) => isPostDatedCheque(p) && !isOfficePayment(p))
            .reduce((sum: number, p: any) => sum + Number(p.amount || 0), 0);

          // === DAILY SALES ===
          const gen = Number(report?.generic_sales || 0);
          const brd = Number(report?.branded_sales || 0);
          const disc = Number(report?.discount_total || 0);
          const dailySalesTotal = gen + brd - disc - othersTotal;

          // Same-day order payments = regularPayments whose order was created TODAY
          const sameDayPayments = regularPayments.filter(
            (p: any) => p.orders?.created_date_pht === reportDate
          );
          // Previous-day order payments = regularPayments whose order was created on a PAST date
          const prevDayPayments = regularPayments.filter(
            (p: any) =>
              p.orders?.created_date_pht &&
              p.orders.created_date_pht !== reportDate
          );

          // Daily Sales Cash/Online/Cheque — exclude office accounts
          const dailyCash = sameDayPayments
            .filter(
              (p: any) => p.payment_method === 'CASH' && !isOfficePayment(p)
            )
            .reduce((sum, p) => sum + Number(p.amount || 0), 0);

          const dailyOnline = sameDayPayments
            .filter(
              (p: any) => p.payment_method === 'ONLINE' && !isOfficePayment(p)
            )
            .reduce((sum, p) => sum + Number(p.amount || 0), 0);

          const dailyCheque = sameDayPayments
            .filter(
              (p: any) => p.payment_method === 'CHEQUE' && !isOfficePayment(p) && !isPostDatedCheque(p)
            )
            .reduce((sum, p) => sum + Number(p.amount || 0), 0);

          // Remittances = previous-day order payments + legacy payments, exclude office accounts
          const allRemittances = [...prevDayPayments, ...legacyPayments];

          const remCash = allRemittances
            .filter(
              (p: any) => p.payment_method === 'CASH' && !isOfficePayment(p)
            )
            .reduce((sum, p) => sum + Number(p.amount || 0), 0);

          const remOnline = allRemittances
            .filter(
              (p: any) => p.payment_method === 'ONLINE' && !isOfficePayment(p)
            )
            .reduce((sum, p) => sum + Number(p.amount || 0), 0);

          const remCheque = allRemittances
            .filter(
              (p: any) => p.payment_method === 'CHEQUE' && !isOfficePayment(p) && !isPostDatedCheque(p)
            )
            .reduce((sum, p) => sum + Number(p.amount || 0), 0);

          const remittancesTotal = remCash + remOnline + remCheque;

          // Total Payments
          const totalPaymentsCash = dailyCash + remCash;
          const totalPaymentsOnline = dailyOnline + remOnline;
          const totalPaymentsCheque = dailyCheque + remCheque;

          const totalPayments =
            totalPaymentsCash + totalPaymentsOnline + totalPaymentsCheque;

          const totalExpenses = (expenses || []).reduce(
            (sum, e) => sum + Number(e.amount || 0),
            0
          );
          const actualCash = totalPaymentsCash - totalExpenses;

          // === Sort tables by Client Name ===
          const sortedRegular = [...regularPayments].sort((a, b) => {
            const dateA = a.orders?.created_date_pht || '';
            const dateB = b.orders?.created_date_pht || '';

            if (dateA !== dateB) {
              const timeA = dateA ? new Date(dateA).getTime() : 0;
              const timeB = dateB ? new Date(dateB).getTime() : 0;

              // Prevent NaN from breaking the array sort
              const validTimeA = isNaN(timeA) ? 0 : timeA;
              const validTimeB = isNaN(timeB) ? 0 : timeB;

              return validTimeA - validTimeB;
            }

            // Fallback to sorting by Client Name
            const nameA = (
              a.orders?.client_name ||
              a.customer_name ||
              ''
            ).toLowerCase();
            const nameB = (
              b.orders?.client_name ||
              b.customer_name ||
              ''
            ).toLowerCase();
            return nameA.localeCompare(nameB);
          });

          const sortedLegacy = [...legacyPayments].sort((a, b) =>
            (a.customer_name || '')
              .toLowerCase()
              .localeCompare((b.customer_name || '').toLowerCase())
          );

          const sortedOnline = [
            ...(allPaymentsRaw || []).filter(
              (p: any) => p.payment_method === 'ONLINE'
            ),
          ].sort((a, b) => {
            const nameA = (
              a.customer_name ||
              a.orders?.client_name ||
              ''
            ).toLowerCase();
            const nameB = (
              b.customer_name ||
              b.orders?.client_name ||
              ''
            ).toLowerCase();
            return nameA.localeCompare(nameB);
          });

          // === AGENT QUOTA TODAY (office incentives, COLLECTION generic-net basis) ===
          // Same rules as the Weekly Report's Agent Quota Checker: only the generic-net part of each
          // payment counts (payment × (generic − discount) ÷ SO net; branded never counts, whole
          // discount treated as generic; no linked SO = doesn't count). CASH, ONLINE and DATED
          // cheques count; post-dated cheques (cheque_date after the collection date) don't.
          // Office accounts excluded. Daily quota = agent_weekly_quota ÷ 6 (Mon–Sat; no Sunday quota).
          const OFFICE_DAILY_INCENTIVE = 200;
          const isWorkingDayToday = new Date(reportDate + 'T00:00:00').getDay() !== 0;
          const { data: quotaProfiles } = await supabaseAdmin
            .from('profiles')
            .select('full_name, agent_weekly_quota')
            .not('agent_weekly_quota', 'is', null)
            .gt('agent_weekly_quota', 0);
          const dailyQuotaMap = new Map<string, { name: string; weekly: number }>();
          (quotaProfiles || []).forEach((pr: any) => {
            if (pr.full_name)
              dailyQuotaMap.set(pr.full_name.trim().toUpperCase(), { name: pr.full_name.trim(), weekly: Number(pr.agent_weekly_quota || 0) });
          });
          const isQuotaCountableToday = (p: any) => {
            const method = (p.payment_method || 'CASH').toUpperCase();
            if (method === 'CASH' || method === 'ONLINE') return true;
            if (method === 'CHEQUE') return !p.cheque_date || String(p.cheque_date).slice(0, 10) <= reportDate;
            return false;
          };
          // OFFICE (branch) quota counts CASH and ONLINE only — no cheques at all, dated or not.
          // (Agents above still count CASH, ONLINE and DATED cheques for their own incentive.)
          const isOfficeQuotaCountableToday = (p: any) => {
            const method = (p.payment_method || 'CASH').toUpperCase();
            return method === 'CASH' || method === 'ONLINE';
          };
          const genNetOfPayment = (p: any) => {
            const ord = p.orders || {};
            const oGen = Number(ord.generic_amt || 0);
            const oBrd = Number(ord.branded_amt || 0);
            const oDisc = Number(ord.discount_total || 0);
            const oNet = oGen + oBrd - oDisc;
            return p.orders && oNet > 0 ? Number(p.amount || 0) * ((oGen - oDisc) / oNet) : 0;
          };
          const agentTodayMap = new Map<string, { name: string; counted: number; officeCounted: number; pdc: number; pdcFull: number; collected: number; bd: CellBreakdown }>();
          const officeBdToday = emptyCellBreakdown(); // per-cell breakdown for the OFFICE row (all agents combined)
          (allPaymentsRaw || [])
            .filter((p: any) => !isOfficePayment(p))
            .forEach((p: any) => {
              const display = (p.orders?.agent || 'MAIN OFFICE').trim();
              const key = display.toUpperCase();
              if (!agentTodayMap.has(key))
                agentTodayMap.set(key, { name: dailyQuotaMap.get(key)?.name || display, counted: 0, officeCounted: 0, pdc: 0, pdcFull: 0, collected: 0, bd: emptyCellBreakdown() });
              const e = agentTodayMap.get(key)!;
              if (isPostDatedCheque(p)) {
                // PDC: not included in Collected or the quota — tracked separately
                e.pdcFull += Number(p.amount || 0);
                e.pdc += genNetOfPayment(p);
                return;
              }
              e.collected += Number(p.amount || 0);
              addToCellBreakdown(e.bd, p);
              addToCellBreakdown(officeBdToday, p);
              if (isQuotaCountableToday(p)) e.counted += genNetOfPayment(p);
              if (isOfficeQuotaCountableToday(p)) e.officeCounted += genNetOfPayment(p);
            });
          const agentQuotaTodayRows = Array.from(agentTodayMap.entries())
            .map(([key, v]) => {
              const dailyQuota = (dailyQuotaMap.get(key)?.weekly || 0) / 6;
              const hit = isWorkingDayToday && dailyQuota > 0 && v.counted >= dailyQuota;
              return { ...v, dailyQuota, hit, earned: hit ? OFFICE_DAILY_INCENTIVE : 0 };
            })
            .sort((a, b) => b.counted - a.counted);
          // Office (branch) quota: everyone's generic-net CASH + ONLINE collections combined vs the branch's
          // daily_generic_quota (cheques don't count for the office). Same ₱200/day incentive, Mon–Sat only.
          const officeDailyQuotaToday = Number(b.daily_generic_quota || 0);
          const officeCountedToday = agentQuotaTodayRows.reduce((s, r) => s + r.officeCounted, 0);
          const officeHitToday = isWorkingDayToday && officeDailyQuotaToday > 0 && officeCountedToday >= officeDailyQuotaToday;
          const officeQuotaToday = {
            name: '🏢 OFFICE (branch)',
            isOffice: true,
            counted: officeCountedToday,
            collected: agentQuotaTodayRows.reduce((s, r) => s + r.collected, 0),
            pdc: agentQuotaTodayRows.reduce((s, r) => s + r.pdc, 0),
            pdcFull: agentQuotaTodayRows.reduce((s, r) => s + r.pdcFull, 0),
            bd: officeBdToday,
            dailyQuota: officeDailyQuotaToday,
            hit: officeHitToday,
            earned: officeHitToday ? OFFICE_DAILY_INCENTIVE : 0,
          };
          const agentQuotaTodayTotal =
            agentQuotaTodayRows.reduce((s, r) => s + r.earned, 0) + officeQuotaToday.earned;

          // === DAILY RECEIVABLES (office daily report only) ===
          // Same rules as the StaffHub Daily Receivables table:
          //  • CASH + ONLINE = payments recorded today; CHEQUE = cheques whose CHEQUE DATE is today
          //    (even if input on an earlier day — those are flagged ⚠️)
          //  • Grouped by client. Today's returns (daily_returns) sit inside the client's group for
          //    reference only — NOT added to or subtracted from any total.
          //  • Office-account clients are listed separately under OTHERS — NOT in the totals.
          //  • Order Total / Balance come from the order itself (balance = current remaining_balance).
          // Built in its own try/catch so a problem here can never stop the rest of the report.
          let receivablesHtml = '';
          try {
            const recvOrderCols = 'orders (client_name, order_number, total_amount, remaining_balance)';
            const [
              { data: recvCashOnline, error: recvErr1 },
              { data: recvCheques, error: recvErr2 },
              { data: recvReturnsRaw, error: recvErr3 },
            ] = await Promise.all([
              supabaseAdmin
                .from('daily_payments')
                .select(`*, ${recvOrderCols}`)
                .eq('branch_id', b.id)
                .eq('report_date', reportDate)
                .in('payment_method', ['CASH', 'ONLINE']),
              supabaseAdmin
                .from('daily_payments')
                .select(`*, ${recvOrderCols}`)
                .eq('branch_id', b.id)
                .eq('payment_method', 'CHEQUE')
                .eq('cheque_date', reportDate),
              supabaseAdmin
                .from('daily_returns')
                .select('*')
                .eq('branch_id', b.id)
                .eq('report_date', reportDate),
            ]);
            if (recvErr1) console.error(`⚠️ Receivables (cash/online) error for ${b.branch_name}:`, recvErr1);
            if (recvErr2) console.error(`⚠️ Receivables (cheques) error for ${b.branch_name}:`, recvErr2);
            if (recvErr3) console.warn(`⚠️ Receivables (returns) warning for ${b.branch_name}:`, recvErr3);

            // Returns: use the linked order's client name so they group with that client's payments
            const recvRetOrderIds = [
              ...new Set((recvReturnsRaw || []).map((r: any) => r.order_id).filter(Boolean)),
            ] as string[];
            const recvRetOrderMap = new Map<string, any>();
            if (recvRetOrderIds.length > 0) {
              const { data: recvRetOrders } = await supabaseAdmin
                .from('orders')
                .select('id, client_name, order_number')
                .in('id', recvRetOrderIds);
              (recvRetOrders || []).forEach((o: any) => recvRetOrderMap.set(o.id, o));
            }
            const recvReturns = (recvReturnsRaw || []).map((r: any) => {
              const o = r.order_id ? recvRetOrderMap.get(r.order_id) : null;
              return {
                ...r,
                _kind: 'RETURN',
                payment_method: 'RETURN',
                orders: {
                  client_name: o?.client_name || r.customer_name || null,
                  order_number: o?.order_number || r.order_number || null,
                },
              };
            });
            const recvRows: any[] = [...(recvCashOnline || []), ...(recvCheques || []), ...recvReturns];

            const recvEsc = (s: any) =>
              String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            const recvPeso = (n: number) =>
              `₱${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
            const recvClientOf = (p: any) => String(p.orders?.client_name || p.customer_name || 'LEGACY PAYMENT');

            // Office-account clients (clients.is_office_account) → OTHERS, not in totals
            const recvOfficeSet = new Set<string>();
            const recvNames = [...new Set(recvRows.map(recvClientOf))];
            if (recvNames.length > 0) {
              const { data: recvClients } = await supabaseAdmin
                .from('clients')
                .select('client_name, is_office_account')
                .in('client_name', recvNames);
              (recvClients || []).forEach((c: any) => {
                if (c.is_office_account) recvOfficeSet.add(c.client_name);
              });
            }
            const recvIsOffice = (p: any) => recvOfficeSet.has(recvClientOf(p));
            const recvInputBy = await buildPaymentInputByLookup(recvRows);

            const recvMain = recvRows.filter((p: any) => !recvIsOffice(p));
            const recvOthers = recvRows.filter((p: any) => recvIsOffice(p));
            const recvSum = (rows: any[], method: string) =>
              rows
                .filter((p: any) => p.payment_method === method)
                .reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
            const recvCash = recvSum(recvMain, 'CASH');
            const recvOnline = recvSum(recvMain, 'ONLINE');
            const recvCheque = recvSum(recvMain, 'CHEQUE');

            // Cheques dated today but input on an earlier day
            const recvOldCheques = recvRows.filter(
              (p: any) =>
                p.payment_method === 'CHEQUE' && p.report_date && String(p.report_date).slice(0, 10) < reportDate
            );
            const recvOldChequeTotal = recvOldCheques.reduce((s: number, p: any) => s + Number(p.amount || 0), 0);

            const recvMethodRank: Record<string, number> = { CASH: 0, ONLINE: 1, CHEQUE: 2, RETURN: 3 };
            const recvMethodColor: Record<string, string> = {
              CASH: '#059669',
              ONLINE: '#0284c7',
              CHEQUE: '#7c3aed',
              RETURN: '#dc2626',
            };
            const recvRecorded = (p: any) =>
              String(p.report_date || '').slice(0, 10) === reportDate
                ? new Date(p.created_at).toLocaleTimeString('en-PH', {
                    hour: 'numeric',
                    minute: '2-digit',
                    hour12: true,
                    timeZone: 'Asia/Manila',
                  })
                : `<span style="color:#d97706;font-weight:700;">⚠️ ${recvEsc(p.report_date)}</span>`;

            // One header row per client (tally) + that client's payments/returns
            const recvGroupsHtml = (rows: any[]) => {
              const groups = new Map<string, any>();
              rows.forEach((p: any) => {
                const name = recvClientOf(p);
                const key = name.trim().toUpperCase();
                if (!groups.has(key))
                  groups.set(key, {
                    name,
                    rows: [] as any[],
                    paid: 0,
                    byMethod: {} as Record<string, number>,
                    paymentCount: 0,
                    returnsTotal: 0,
                    seenOrders: new Set<string>(),
                    ordersTotal: 0,
                    balanceTotal: 0,
                  });
                const g = groups.get(key);
                const amt = Number(p.amount || 0);
                g.rows.push(p);
                if (p._kind === 'RETURN') {
                  g.returnsTotal += amt; // reference only — not in totals
                  return;
                }
                g.paymentCount += 1;
                g.paid += amt;
                g.byMethod[p.payment_method] = (g.byMethod[p.payment_method] || 0) + amt;
                // Tally: each order counted once, even with 2 payments today
                if (p.order_id && !g.seenOrders.has(p.order_id)) {
                  g.seenOrders.add(p.order_id);
                  g.ordersTotal += Number(p.orders?.total_amount || 0);
                  g.balanceTotal += Number(p.orders?.remaining_balance || 0);
                }
              });
              return Array.from(groups.values())
                .sort((a: any, b2: any) => a.name.localeCompare(b2.name))
                .map((g: any) => {
                  const methodsText = ['CASH', 'ONLINE', 'CHEQUE']
                    .filter((m) => g.byMethod[m])
                    .map((m) => ` · ${m} ${recvPeso(g.byMethod[m])}`)
                    .join('');
                  const balanceCell = !g.seenOrders.size
                    ? '<span style="color:#94a3b8;">—</span>'
                    : g.balanceTotal <= 0.009
                    ? `<span style="color:#059669;font-weight:800;">✓ ${recvPeso(0)}</span>`
                    : `<span style="color:#d97706;font-weight:800;">⚠️ ${recvPeso(g.balanceTotal)}</span>`;
                  const headerRow = `
                            <tr style="background:#f1f5f9;border-top:2px solid #e2e8f0;">
                              <td colspan="7" style="padding:7px 5px;">
                                <span style="font-weight:800;color:#0f172a;text-transform:uppercase;">${recvEsc(g.name)}</span>
                                <span style="font-size:10px;color:#64748b;font-weight:600;"> ${g.paymentCount} payment${g.paymentCount !== 1 ? 's' : ''}${methodsText}</span>${
                                  g.returnsTotal > 0
                                    ? `<span style="font-size:10px;color:#dc2626;font-weight:700;"> · RETURN −${recvPeso(g.returnsTotal)}</span>`
                                    : ''
                                }
                              </td>
                              <td style="padding:7px 5px;text-align:right;color:#64748b;white-space:nowrap;">${g.seenOrders.size ? recvPeso(g.ordersTotal) : '—'}</td>
                              <td style="padding:7px 5px;text-align:right;color:#059669;font-weight:900;white-space:nowrap;">${recvPeso(g.paid)}</td>
                              <td style="padding:7px 5px;text-align:right;white-space:nowrap;">${balanceCell}</td>
                            </tr>`;
                  const itemRows = [...g.rows]
                    .sort(
                      (x: any, y: any) =>
                        (recvMethodRank[x.payment_method] ?? 9) - (recvMethodRank[y.payment_method] ?? 9) ||
                        String(x.created_at || '').localeCompare(String(y.created_at || ''))
                    )
                    .map((p: any) => {
                      const isReturn = p._kind === 'RETURN';
                      const amountCell = isReturn
                        ? `<span style="color:#dc2626;">(−${recvPeso(Number(p.amount || 0))})</span>`
                        : recvPeso(Number(p.amount || 0));
                      return `
                            <tr style="background:#ffffff;border-bottom:1px solid #f1f5f9;">
                              <td style="padding:6px 5px;font-weight:800;color:${recvMethodColor[p.payment_method] || '#374151'};">${recvEsc(p.payment_method)}</td>
                              <td style="padding:6px 5px;font-family:monospace;color:#6366f1;white-space:nowrap;">${recvEsc(p.orders?.order_number || '—')}</td>
                              <td style="padding:6px 5px;font-family:monospace;color:#d97706;white-space:nowrap;">${recvEsc(p.pr_number || '—')}</td>
                              <td style="padding:6px 5px;color:#475569;word-break:break-word;max-width:110px;">${recvEsc(p.notes || '—')}</td>
                              <td style="padding:6px 5px;color:#475569;font-size:11px;white-space:nowrap;">${recvEsc(recvInputBy(p))}</td>
                              <td style="padding:6px 5px;font-size:11px;white-space:nowrap;">${
                                p.checked_by
                                  ? `<span style="color:#059669;font-weight:700;">✓ ${recvEsc(p.checked_by)}</span>`
                                  : '<span style="color:#94a3b8;">—</span>'
                              }</td>
                              <td style="padding:6px 5px;color:#6b7280;white-space:nowrap;">${recvRecorded(p)}</td>
                              <td style="padding:6px 5px;text-align:right;color:#94a3b8;white-space:nowrap;">${
                                isReturn || p.orders?.total_amount == null ? '—' : recvPeso(Number(p.orders.total_amount))
                              }</td>
                              <td style="padding:6px 5px;text-align:right;font-weight:800;color:#059669;white-space:nowrap;">${amountCell}</td>
                              <td style="padding:6px 5px;text-align:right;color:#94a3b8;white-space:nowrap;">${
                                isReturn || p.orders?.remaining_balance == null ? '' : recvPeso(Number(p.orders.remaining_balance))
                              }</td>
                            </tr>`;
                    })
                    .join('');
                  return headerRow + itemRows;
                })
                .join('');
            };

            const recvTh = (label: string, right = false) =>
              `<th style="padding:8px 5px;font-weight:700;letter-spacing:0.5px;text-transform:uppercase;font-size:9px;${right ? 'text-align:right;' : ''}">${label}</th>`;

            receivablesHtml = `
                <!-- ===== DAILY RECEIVABLES ===== -->
                <div style="padding:28px 32px 0 32px;">
                  <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                    <div style="width:4px;height:20px;background:#10b981;border-radius:2px;"></div>
                    <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Daily Receivables</span>
                  </div>
                  <div style="display:flex;gap:10px;margin-bottom:14px;flex-wrap:wrap;">
                    <div style="flex:1;min-width:100px;border-left:3px solid #10b981;padding:8px 12px;background:#f8fafc;">
                      <div style="font-size:10px;color:#64748b;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Cash</div>
                      <div style="font-size:15px;font-weight:700;color:#111827;">${recvPeso(recvCash)}</div>
                    </div>
                    <div style="flex:1;min-width:100px;border-left:3px solid #38bdf8;padding:8px 12px;background:#f8fafc;">
                      <div style="font-size:10px;color:#64748b;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Online</div>
                      <div style="font-size:15px;font-weight:700;color:#111827;">${recvPeso(recvOnline)}</div>
                    </div>
                    <div style="flex:1;min-width:100px;border-left:3px solid #a78bfa;padding:8px 12px;background:#f8fafc;">
                      <div style="font-size:10px;color:#64748b;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Cheque (dated today)</div>
                      <div style="font-size:15px;font-weight:700;color:#111827;">${recvPeso(recvCheque)}</div>
                    </div>
                  </div>
                  ${
                    recvOldCheques.length > 0
                      ? `<div style="margin:0 0 12px 0;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:8px 12px;color:#b45309;font-size:11px;">⚠️ <strong>${recvOldCheques.length}</strong> cheque${recvOldCheques.length !== 1 ? 's' : ''} dated today ${recvOldCheques.length !== 1 ? 'were' : 'was'} input on a previous day (<strong>${recvPeso(recvOldChequeTotal)}</strong>) — marked ⚠️ in the Recorded column.</div>`
                      : ''
                  }
                  ${
                    recvRows.length === 0
                      ? `<div style="border:1px solid #e2e8f0;border-radius:10px;padding:16px;text-align:center;color:#94a3b8;font-size:12px;margin-bottom:28px;">No receivables today.</div>`
                      : `
                  <div style="overflow-x:auto;border-radius:10px;border:1px solid #e2e8f0;">
                    <table style="width:100%;border-collapse:collapse;font-size:10.5px;">
                      <thead>
                        <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                          ${recvTh('Method')}${recvTh('SO#')}${recvTh('PR#')}${recvTh('Ref/Notes')}${recvTh('Input By')}${recvTh('Checked')}${recvTh('Recorded')}${recvTh('Order', true)}${recvTh('Amount', true)}${recvTh('Balance', true)}
                        </tr>
                      </thead>
                      <tbody>
                        ${recvGroupsHtml(recvMain)}
                        ${
                          recvOthers.length > 0
                            ? `<tr style="background:#fef3c7;"><td colspan="10" style="padding:7px 5px;font-size:10px;font-weight:800;letter-spacing:2px;color:#92400e;text-transform:uppercase;">Others — office accounts (not in totals)</td></tr>${recvGroupsHtml(recvOthers)}`
                            : ''
                        }
                      </tbody>
                    </table>
                  </div>
                  <p style="margin:8px 2px 28px 2px;color:#94a3b8;font-size:10px;line-height:1.5;">Cash and online = payments recorded today; cheque = cheques whose cheque date is today (even if input earlier). Grouped by client: the client row shows Order Total · <strong>Paid</strong> · Balance (✓ = orders fully paid, ⚠️ = balance remaining). Each order is counted once per client. Returns are listed in red for reference only and are not added to or subtracted from any total. Office accounts are listed under Others and are not in the totals. Balance is the order's current remaining balance.</p>`
                  }
                </div>

                <!-- ===== DIVIDER ===== -->
                <div style="margin:0 32px;border-top:1px solid #e2e8f0;"></div>
`;
          } catch (recvErr: any) {
            console.error(`⚠️ Daily Receivables section failed for ${b.branch_name}:`, recvErr);
            receivablesHtml = '';
          }

          // === FULL HTML ===
          const reportNotes = report?.notes?.trim() || '';

          let emailHtml = `
            <!DOCTYPE html>
            <html lang="en">
            <head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
            <body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;">

              <div style="max-width:680px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.10);margin-top:24px;margin-bottom:24px;">

                <!-- ===== HEADER ===== -->
                <div style="background:linear-gradient(135deg,#0f172a 0%,#1e293b 60%,#0f4c75 100%);padding:36px 32px 28px 32px;text-align:center;">
                  <div style="display:inline-block;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.15);border-radius:8px;padding:6px 18px;margin-bottom:16px;">
                    <span style="color:#94a3b8;font-size:11px;font-weight:700;letter-spacing:3px;text-transform:uppercase;">END OF DAY REPORT</span>
                  </div>
                  <h1 style="margin:0 0 6px 0;color:#ffffff;font-size:26px;font-weight:800;letter-spacing:-0.5px;">${b.branch_name.toUpperCase()}</h1>
                  <p style="margin:0;color:#64748b;font-size:14px;font-weight:500;">${reportDate}</p>
                </div>

                <!-- ===== DAILY SALES SUMMARY CARDS ===== -->
                <div style="padding:28px 32px 0 32px;">
                  <div style="display:flex;align-items:center;gap:8px;margin-bottom:18px;">
                    <div style="width:4px;height:20px;background:#3b82f6;border-radius:2px;"></div>
                    <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Daily Sales</span>
                  </div>

                  <!-- 4 mini cards -->
                  <div style="display:flex;gap:10px;margin-bottom:16px;flex-wrap:wrap;">
                    <div style="flex:1;min-width:120px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:14px 16px;">
                      <div style="font-size:10px;font-weight:700;color:#3b82f6;letter-spacing:2px;text-transform:uppercase;margin-bottom:6px;">Generic</div>
                      <div style="font-size:18px;font-weight:800;color:#1e3a8a;">₱${gen.toLocaleString()}</div>
                    </div>
                    <div style="flex:1;min-width:120px;background:#faf5ff;border:1px solid #e9d5ff;border-radius:10px;padding:14px 16px;">
                      <div style="font-size:10px;font-weight:700;color:#9333ea;letter-spacing:2px;text-transform:uppercase;margin-bottom:6px;">Branded</div>
                      <div style="font-size:18px;font-weight:800;color:#581c87;">₱${brd.toLocaleString()}</div>
                    </div>
                    <div style="flex:1;min-width:120px;background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:14px 16px;">
                      <div style="font-size:10px;font-weight:700;color:#d97706;letter-spacing:2px;text-transform:uppercase;margin-bottom:6px;">Others</div>
                      <div style="font-size:18px;font-weight:800;color:#92400e;">₱${othersTotal.toLocaleString()}</div>
                    </div>
                    <div style="flex:1;min-width:120px;background:#fff1f2;border:1px solid #fecdd3;border-radius:10px;padding:14px 16px;">
                      <div style="font-size:10px;font-weight:700;color:#e11d48;letter-spacing:2px;text-transform:uppercase;margin-bottom:6px;">Discount</div>
                      <div style="font-size:18px;font-weight:800;color:#9f1239;">- ₱${disc.toLocaleString()}</div>
                    </div>
                  </div>

                  <!-- Total Sales NET -->
                  <div style="background:linear-gradient(135deg,#0f172a,#1e3a5f);border-radius:10px;padding:18px 20px;margin-bottom:24px;display:flex;justify-content:space-between;align-items:center;">
                    <span style="color:#94a3b8;font-size:12px;font-weight:700;letter-spacing:2px;text-transform:uppercase;">Total Sales (Net)</span>
                    <span style="color:#34d399;font-size:22px;font-weight:900;font-variant-numeric:tabular-nums;">₱${dailySalesTotal.toLocaleString()}</span>
                  </div>

                  <!-- Cash breakdown sub-row -->
                  <div style="display:flex;gap:10px;margin-bottom:28px;flex-wrap:wrap;">
                    <div style="flex:1;min-width:100px;border-left:3px solid #10b981;padding:8px 12px;background:#f8fafc;">
                      <div style="font-size:10px;color:#64748b;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Cash</div>
                      <div style="font-size:15px;font-weight:700;color:#111827;">₱${dailyCash.toLocaleString()}</div>
                    </div>
                    <div style="flex:1;min-width:100px;border-left:3px solid #38bdf8;padding:8px 12px;background:#f8fafc;">
                      <div style="font-size:10px;color:#64748b;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Online</div>
                      <div style="font-size:15px;font-weight:700;color:#111827;">₱${dailyOnline.toLocaleString()}</div>
                    </div>
                    <div style="flex:1;min-width:100px;border-left:3px solid #a78bfa;padding:8px 12px;background:#f8fafc;">
                      <div style="font-size:10px;color:#64748b;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Cheque</div>
                      <div style="font-size:15px;font-weight:700;color:#111827;">₱${dailyCheque.toLocaleString()}</div>
                    </div>
                  </div>
                </div>

                <!-- ===== DIVIDER ===== -->
                <div style="margin:0 32px;border-top:1px solid #e2e8f0;"></div>

                <!-- ===== REMITTANCES ===== -->
                <div style="padding:24px 32px 0 32px;">
                  <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                    <div style="width:4px;height:20px;background:#06b6d4;border-radius:2px;"></div>
                    <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Remittances</span>
                  </div>
                  <div style="background:#f0fdfa;border:1px solid #99f6e4;border-radius:10px;padding:16px 20px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;">
                    <span style="color:#0f766e;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:1px;">Total</span>
                    <span style="color:#0d9488;font-size:20px;font-weight:900;">₱${remittancesTotal.toLocaleString()}</span>
                  </div>
                  <div style="display:flex;gap:10px;margin-bottom:28px;flex-wrap:wrap;">
                    <div style="flex:1;min-width:100px;border-left:3px solid #10b981;padding:8px 12px;background:#f8fafc;">
                      <div style="font-size:10px;color:#64748b;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Cash</div>
                      <div style="font-size:15px;font-weight:700;color:#111827;">₱${remCash.toLocaleString()}</div>
                    </div>
                    <div style="flex:1;min-width:100px;border-left:3px solid #38bdf8;padding:8px 12px;background:#f8fafc;">
                      <div style="font-size:10px;color:#64748b;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Online</div>
                      <div style="font-size:15px;font-weight:700;color:#111827;">₱${remOnline.toLocaleString()}</div>
                    </div>
                    <div style="flex:1;min-width:100px;border-left:3px solid #a78bfa;padding:8px 12px;background:#f8fafc;">
                      <div style="font-size:10px;color:#64748b;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Cheque</div>
                      <div style="font-size:15px;font-weight:700;color:#111827;">₱${remCheque.toLocaleString()}</div>
                    </div>
                  </div>
                </div>

                <!-- ===== DIVIDER ===== -->
                <div style="margin:0 32px;border-top:1px solid #e2e8f0;"></div>

                <!-- ===== TOTAL PAYMENTS ===== -->
                <div style="padding:24px 32px 0 32px;">
                  <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                    <div style="width:4px;height:20px;background:#f59e0b;border-radius:2px;"></div>
                    <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Total Payments</span>
                  </div>
                  <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:16px 20px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;">
                    <span style="color:#92400e;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:1px;">Total</span>
                    <span style="color:#b45309;font-size:20px;font-weight:900;">₱${totalPayments.toLocaleString()}</span>
                  </div>
                  <div style="display:flex;gap:10px;margin-bottom:28px;flex-wrap:wrap;">
                    <div style="flex:1;min-width:100px;border-left:3px solid #10b981;padding:8px 12px;background:#f8fafc;">
                      <div style="font-size:10px;color:#64748b;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Cash</div>
                      <div style="font-size:15px;font-weight:700;color:#111827;">₱${totalPaymentsCash.toLocaleString()}</div>
                    </div>
                    <div style="flex:1;min-width:100px;border-left:3px solid #38bdf8;padding:8px 12px;background:#f8fafc;">
                      <div style="font-size:10px;color:#64748b;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Online</div>
                      <div style="font-size:15px;font-weight:700;color:#111827;">₱${totalPaymentsOnline.toLocaleString()}</div>
                    </div>
                    <div style="flex:1;min-width:100px;border-left:3px solid #a78bfa;padding:8px 12px;background:#f8fafc;">
                      <div style="font-size:10px;color:#64748b;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Cheque</div>
                      <div style="font-size:15px;font-weight:700;color:#111827;">₱${totalPaymentsCheque.toLocaleString()}</div>
                    </div>
                  </div>
                </div>

                ${
                  pdcNotCountedTotal > 0
                    ? `<div style="padding:0 32px;"><div style="margin:-16px 0 24px 0;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:8px 12px;color:#b45309;font-size:11px;">⏳ Post-dated cheques not counted in any total above: <strong>₱${pdcNotCountedTotal.toLocaleString()}</strong> — listed in the Daily Sales Table (tagged PDC).</div></div>`
                    : ''
                }

                <!-- ===== DIVIDER ===== -->
                <div style="margin:0 32px;border-top:1px solid #e2e8f0;"></div>

                <!-- ===== EXPENSES ===== -->
                <div style="padding:24px 32px 0 32px;">
                  <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                    <div style="width:4px;height:20px;background:#ef4444;border-radius:2px;"></div>
                    <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Expenses</span>
                  </div>
                  <table style="width:100%;border-collapse:collapse;margin-bottom:12px;font-size:13px;">
                    <tbody>
                      ${(expenses || [])
                        .map(
                          (e: any) => `
                        <tr style="border-bottom:1px solid #fee2e2;">
                          <td style="padding:9px 12px;color:#374151;">${
                            e.expense_name
                          }</td>
                          <td style="padding:9px 12px;text-align:right;color:#dc2626;font-weight:700;">₱${Number(
                            e.amount
                          ).toLocaleString()}</td>
                        </tr>
                      `
                        )
                        .join('')}
                      <tr style="background:#fef2f2;">
                        <td style="padding:11px 12px;font-weight:800;color:#991b1b;font-size:13px;">Total Expenses</td>
                        <td style="padding:11px 12px;text-align:right;font-weight:800;color:#dc2626;font-size:14px;">₱${totalExpenses.toLocaleString()}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <!-- ===== ACTUAL CASH (hero card) ===== -->
                <div style="padding:20px 32px 0 32px;">
                  <div style="background:linear-gradient(135deg,#064e3b,#065f46);border-radius:12px;padding:24px 28px;display:flex;justify-content:space-between;align-items:center;">
                    <div>
                      <div style="color:#6ee7b7;font-size:11px;font-weight:700;letter-spacing:3px;text-transform:uppercase;margin-bottom:6px;">Actual Cash</div>
                      <div style="color:#a7f3d0;font-size:12px;">Total Cash − Expenses</div>
                    </div>
                    <div style="color:#34d399;font-size:32px;font-weight:900;font-variant-numeric:tabular-nums;letter-spacing:-1px;">₱${actualCash.toLocaleString()}</div>
                  </div>
                </div>

                <!-- ===== NOTES / DISCREPANCIES (directly below actual cash) ===== -->
                ${
                  reportNotes
                    ? `
                <div style="padding:16px 32px 0 32px;">
                  <div style="background:#fefce8;border:1px solid #fde047;border-left:4px solid #eab308;border-radius:10px;padding:18px 20px;">
                    <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;">
                      <span style="font-size:16px;">📝</span>
                      <span style="font-size:11px;font-weight:800;letter-spacing:2px;color:#854d0e;text-transform:uppercase;">Notes / Discrepancies</span>
                    </div>
                    <p style="margin:0;color:#713f12;font-size:13px;line-height:1.7;white-space:pre-wrap;">${reportNotes}</p>
                  </div>
                </div>
                `
                    : ''
                }

                <!-- ===== AGENT QUOTA TODAY ===== -->
                ${
                  agentQuotaTodayRows.length > 0
                    ? `
                <div style="padding:28px 32px 0 32px;">
                  <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                    <div style="width:4px;height:20px;background:#0d9488;border-radius:2px;"></div>
                    <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Agent Quota Today (Collections, Generic Net)</span>
                  </div>
                  <div style="background:linear-gradient(135deg,#fef9c3,#fde68a);border:2px solid #facc15;border-radius:10px;padding:14px 18px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;">
                    <div>
                      <div style="color:#854d0e;font-size:11px;font-weight:800;letter-spacing:2px;text-transform:uppercase;">💵 Daily Incentive Earned Today</div>
                      <div style="color:#a16207;font-size:11px;margin-top:3px;">${
                        isWorkingDayToday
                          ? `${agentQuotaTodayRows.filter((r) => r.hit).length} agent(s) hit • office ${officeQuotaToday.hit ? 'hit ✓' : officeDailyQuotaToday > 0 ? 'not hit' : 'no quota set'} • ₱${OFFICE_DAILY_INCENTIVE} each • paid with the Saturday Weekly Report`
                          : 'Sunday — no daily quota (collections still count toward the week)'
                      }</div>
                    </div>
                    <div style="color:#854d0e;font-size:24px;font-weight:900;font-variant-numeric:tabular-nums;">₱${agentQuotaTodayTotal.toLocaleString()}</div>
                  </div>
                  <div style="overflow-x:auto;border-radius:10px;border:1px solid #e2e8f0;">
                    <table style="width:100%;border-collapse:collapse;font-size:12px;">
                      <thead>
                        <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                          <th style="padding:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;font-size:10px;">Agent</th>
                          <th style="padding:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;font-size:10px;text-align:right;">Collected</th>
                          <th style="padding:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;font-size:10px;text-align:right;">Generic Net (counted)</th>
                          <th style="padding:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;font-size:10px;text-align:center;">Status</th>
                          <th style="padding:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;font-size:10px;text-align:right;background:#713f12;color:#fde047;">Earned</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${[...agentQuotaTodayRows, officeQuotaToday]
                          .map((r: any, idx: number) => {
                            const rowBg = r.isOffice ? '#e0f2fe' : idx % 2 === 0 ? '#ffffff' : '#f8fafc';
                            const status = !isWorkingDayToday
                              ? '<span style="color:#94a3b8;font-weight:700;">SUNDAY</span>'
                              : r.dailyQuota <= 0
                              ? '<span style="color:#94a3b8;font-weight:700;">NO QUOTA</span>'
                              : r.hit
                              ? '<span style="color:#059669;font-weight:800;">✓ HIT</span>'
                              : `<span style="color:#dc2626;font-weight:700;">✗ short ₱${Math.max(0, r.dailyQuota - r.counted).toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>`;
                            return `
                            <tr style="background:${rowBg};border-bottom:1px solid #f1f5f9;">
                              <td style="padding:9px 10px;font-weight:700;color:#111827;">${r.name}<br><span style="font-weight:400;font-size:10px;color:#6b7280;">${r.dailyQuota > 0 ? `Daily quota ₱${r.dailyQuota.toLocaleString(undefined, { maximumFractionDigits: 2 })}` : 'No quota set'}</span></td>
                              <td style="padding:9px 10px;text-align:right;color:#6b7280;">₱${r.collected.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td>
                              <td style="padding:9px 10px;text-align:right;font-weight:800;color:#0f766e;">₱${r.counted.toLocaleString(undefined, { maximumFractionDigits: 2 })}<br>${cellBreakdownHtml(r.bd, !r.isOffice, (n: number) => `₱${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`, false)}${r.pdcFull > 0 ? `<br><span style="font-weight:400;font-size:10px;color:#d97706;">PDC not included: ₱${r.pdcFull.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>` : ''}</td>
                              <td style="padding:9px 10px;text-align:center;">${status}</td>
                              <td style="padding:9px 10px;text-align:right;font-weight:900;color:#854d0e;background:#fefce8;">${r.earned > 0 ? `₱${r.earned.toLocaleString()}` : '—'}</td>
                            </tr>`;
                          })
                          .join('')}
                        <tr style="background:#fef9c3;">
                          <td colspan="4" style="padding:10px;font-weight:800;color:#854d0e;font-size:12px;text-transform:uppercase;letter-spacing:1px;">Total to give today</td>
                          <td style="padding:10px;text-align:right;font-weight:900;color:#422006;background:#facc15;font-size:14px;">₱${agentQuotaTodayTotal.toLocaleString()}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  <p style="margin:8px 2px 0 2px;color:#94a3b8;font-size:10px;line-height:1.5;">Counts only the generic-net part of today's collections (generic − discount; branded never counts). Under each counted amount: its generic net by method (✓ counted, ✗ not) plus the branded part that was left out — the ✓ lines add up to the counted amount. Cash, online and dated cheques count; post-dated cheques don't. Office accounts and payments with no linked SO are excluded. Agent daily quota = weekly quota ÷ 6 (Mon–Sat). <strong>OFFICE</strong> row = everyone's generic-net <strong>cash + online</strong> collections combined vs the branch's daily generic quota (Mon–Sat) — cheques don't count for the office, only for agents. The ₱${OFFICE_DAILY_INCENTIVE} is paid out with the Saturday Weekly Report.</p>
                </div>
                `
                    : ''
                }

                ${receivablesHtml}
                <!-- ===== DAILY SALES TABLE ===== -->
                <div style="padding:28px 32px 0 32px;">
                  <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                    <div style="width:4px;height:20px;background:#6366f1;border-radius:2px;"></div>
                    <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Daily Sales Table</span>
                  </div>
                  <div style="overflow-x:auto;border-radius:10px;border:1px solid #e2e8f0;">
                    <table style="width:100%;border-collapse:collapse;font-size:11.5px;min-width:680px;">
                      <thead>
                        <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                          <th style="padding:10px 10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;font-size:10px;">Order Date</th>
                          <th style="padding:10px 10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;font-size:10px;">Client</th>
                          <th style="padding:10px 10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;font-size:10px;">SO#</th>
                          <th style="padding:10px 10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;font-size:10px;">DR#</th>
                          <th style="padding:10px 10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;font-size:10px;">PR#</th>
                          <th style="padding:10px 10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;font-size:10px;text-align:right;">Cash</th>
                          <th style="padding:10px 10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;font-size:10px;text-align:right;">Cheque</th>
                          <th style="padding:10px 10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;font-size:10px;">Chq Date</th>
                          <th style="padding:10px 10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;font-size:10px;">Del Date</th>
                          <th style="padding:10px 10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;font-size:10px;text-align:right;">Total</th>
                          <th style="padding:10px 10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;font-size:10px;">Input By</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${sortedRegular
                          .map((p: any, idx: number) => {
                            const order = p.orders || {};
                            const cashAmt =
                              p.payment_method === 'CASH' ||
                              p.payment_method === 'ONLINE'
                                ? Number(p.amount)
                                : 0;
                            const chequeAmt =
                              p.payment_method === 'CHEQUE'
                                ? Number(p.amount)
                                : 0;
                            const rowBg = idx % 2 === 0 ? '#ffffff' : '#f8fafc';
                            return `
                            <tr style="background:${rowBg};border-bottom:1px solid #f1f5f9;">
                              <td style="padding:9px 10px;color:#6b7280;">${
                                order.created_date_pht || '—'
                              }</td>
                              <td style="padding:9px 10px;font-weight:600;color:#111827;">${
                                order.client_name || p.customer_name || '—'
                              }</td>
                              <td style="padding:9px 10px;font-family:monospace;color:#6366f1;">${
                                order.order_number || '—'
                              }</td>
                              <td style="padding:9px 10px;font-family:monospace;color:#6b7280;">${
                                order.dr_number || '—'
                              }</td>
                              <td style="padding:9px 10px;font-family:monospace;color:#d97706;">${
                                p.pr_number || '—'
                              }</td>
                              <td style="padding:9px 10px;text-align:right;color:#059669;font-weight:600;">₱${cashAmt.toLocaleString()}</td>
                              <td style="padding:9px 10px;text-align:right;color:#7c3aed;font-weight:600;">₱${chequeAmt.toLocaleString()}${isPostDatedCheque(p) ? '<br><span style="display:inline-block;margin-top:2px;background:#fef3c7;color:#b45309;font-size:9px;font-weight:800;padding:1px 6px;border-radius:99px;white-space:nowrap;">PDC · not counted</span>' : ''}</td>
                              <td style="padding:9px 10px;color:#6b7280;">${
                                p.cheque_date || '—'
                              }</td>
                              <td style="padding:9px 10px;color:#6b7280;">${
                                order.delivery_date || '—'
                              }</td>
                              <td style="padding:9px 10px;text-align:right;font-weight:700;color:#111827;">₱${Number(
                                p.amount || 0
                              ).toLocaleString()}</td>
                              <td style="padding:9px 10px;color:#475569;font-size:11px;white-space:nowrap;">${paymentInputBy(p)}</td>
                            </tr>
                          `;
                          })
                          .join('')}
                      </tbody>
                    </table>
                  </div>
                </div>

                <!-- ===== LEGACY / STANDALONE PAYMENTS ===== -->
                ${
                  sortedLegacy.length > 0
                    ? `
                <div style="padding:24px 32px 0 32px;">
                  <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                    <div style="width:4px;height:20px;background:#f59e0b;border-radius:2px;"></div>
                    <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#92400e;text-transform:uppercase;">Legacy / Standalone Payments (Old POS)</span>
                  </div>
                  <div style="overflow-x:auto;border-radius:10px;border:1px solid #fde68a;">
                    <table style="width:100%;border-collapse:collapse;font-size:12px;">
                      <thead>
                        <tr style="background:#fef3c7;text-align:left;">
                          <th style="padding:9px 10px;font-weight:700;color:#92400e;font-size:10px;letter-spacing:1px;text-transform:uppercase;">Customer</th>
                          <th style="padding:9px 10px;font-weight:700;color:#92400e;font-size:10px;letter-spacing:1px;text-transform:uppercase;text-align:right;">Amount</th>
                          <th style="padding:9px 10px;font-weight:700;color:#92400e;font-size:10px;letter-spacing:1px;text-transform:uppercase;">Method</th>
                          <th style="padding:9px 10px;font-weight:700;color:#92400e;font-size:10px;letter-spacing:1px;text-transform:uppercase;">PR#</th>
                          <th style="padding:9px 10px;font-weight:700;color:#92400e;font-size:10px;letter-spacing:1px;text-transform:uppercase;">Notes</th>
                          <th style="padding:9px 10px;font-weight:700;color:#92400e;font-size:10px;letter-spacing:1px;text-transform:uppercase;">Input By</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${sortedLegacy
                          .map(
                            (p: any, idx: number) => `
                          <tr style="background:${
                            idx % 2 === 0 ? '#fffbeb' : '#ffffff'
                          };border-bottom:1px solid #fde68a;">
                            <td style="padding:9px 10px;font-weight:600;color:#111827;">${
                              p.customer_name
                            }</td>
                            <td style="padding:9px 10px;text-align:right;font-weight:700;color:#d97706;">₱${Number(
                              p.amount
                            ).toLocaleString()}</td>
                            <td style="padding:9px 10px;color:#374151;">${
                              p.payment_method
                            }</td>
                            <td style="padding:9px 10px;font-family:monospace;color:#d97706;">${
                              p.pr_number || '—'
                            }</td>
                            <td style="padding:9px 10px;color:#6b7280;">${
                              p.notes || '—'
                            }</td>
                            <td style="padding:9px 10px;color:#475569;font-size:11px;white-space:nowrap;">${paymentInputBy(p)}</td>
                          </tr>
                        `
                          )
                          .join('')}
                      </tbody>
                    </table>
                  </div>
                </div>
                `
                    : ''
                }

                <!-- ===== ONLINE PAYMENTS ===== -->
                ${
                  sortedOnline.length > 0
                    ? `
                <div style="padding:24px 32px 0 32px;">
                  <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                    <div style="width:4px;height:20px;background:#38bdf8;border-radius:2px;"></div>
                    <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#0369a1;text-transform:uppercase;">Online Payments</span>
                  </div>
                  <div style="overflow-x:auto;border-radius:10px;border:1px solid #bae6fd;">
                    <table style="width:100%;border-collapse:collapse;font-size:12px;">
                      <thead>
                        <tr style="background:#0ea5e9;text-align:left;">
                          <th style="padding:9px 10px;font-weight:700;color:#fff;font-size:10px;letter-spacing:1px;text-transform:uppercase;">Client</th>
                          <th style="padding:9px 10px;font-weight:700;color:#fff;font-size:10px;letter-spacing:1px;text-transform:uppercase;">SO#</th>
                          <th style="padding:9px 10px;font-weight:700;color:#fff;font-size:10px;letter-spacing:1px;text-transform:uppercase;">DR#</th>
                          <th style="padding:9px 10px;font-weight:700;color:#fff;font-size:10px;letter-spacing:1px;text-transform:uppercase;">PR#</th>
                          <th style="padding:9px 10px;font-weight:700;color:#fff;font-size:10px;letter-spacing:1px;text-transform:uppercase;text-align:right;">Amount</th>
                          <th style="padding:9px 10px;font-weight:700;color:#fff;font-size:10px;letter-spacing:1px;text-transform:uppercase;">Method</th>
                          <th style="padding:9px 10px;font-weight:700;color:#fff;font-size:10px;letter-spacing:1px;text-transform:uppercase;">Reference / Notes</th>
                          <th style="padding:9px 10px;font-weight:700;color:#fff;font-size:10px;letter-spacing:1px;text-transform:uppercase;">Input By</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${sortedOnline
                          .map((p: any, idx: number) => {
                            const order = p.orders || {};
                            return `
                            <tr style="background:${
                              idx % 2 === 0 ? '#f0f9ff' : '#ffffff'
                            };border-bottom:1px solid #bae6fd;">
                              <td style="padding:9px 10px;font-weight:600;color:#111827;">${
                                p.customer_name || order.client_name || '—'
                              }</td>
                              <td style="padding:9px 10px;font-family:monospace;color:#6366f1;">${
                                order.order_number || '—'
                              }</td>
                              <td style="padding:9px 10px;font-family:monospace;color:#6b7280;">${
                                order.dr_number || '—'
                              }</td>
                              <td style="padding:9px 10px;font-family:monospace;color:#d97706;">${
                                p.pr_number || '—'
                              }</td>
                              <td style="padding:9px 10px;text-align:right;font-weight:700;color:#0369a1;">₱${Number(
                                p.amount
                              ).toLocaleString()}</td>
                              <td style="padding:9px 10px;color:#0284c7;font-weight:600;">ONLINE</td>
                              <td style="padding:9px 10px;color:#475569;">${
                                p.notes || '—'
                              }</td>
                              <td style="padding:9px 10px;color:#475569;font-size:11px;white-space:nowrap;">${paymentInputBy(p)}</td>
                            </tr>
                          `;
                          })
                          .join('')}
                      </tbody>
                    </table>
                  </div>
                </div>
                `
                    : ''
                }

                <!-- ===== FOOTER ===== -->
                <div style="padding:28px 32px 32px 32px;margin-top:24px;text-align:center;border-top:1px solid #e2e8f0;">
                  <p style="margin:0 0 4px 0;color:#94a3b8;font-size:11px;font-weight:600;letter-spacing:1px;">ECONO PHARMA TRADING</p>
                  <p style="margin:0;color:#cbd5e1;font-size:10px;">Generated automatically • ${new Date().toLocaleString(
                    'en-PH',
                    { timeZone: 'Asia/Manila' }
                  )}</p>
                </div>

              </div>
            </body>
            </html>

        `;

          try {
            await resend.emails.send({
              from: 'Econo Drugstore <stock@alerts.econo-pos.com>',
              to: emailList, // ← Now supports multiple emails
              subject: `📊 Daily Report (End of Day) - ${reportDate} | ${b.branch_name}`,
              html: emailHtml,
            });
            console.log(`✅ Daily Report sent to: ${emailList.join(', ')}`);
          } catch (err: any) {
            console.error('Email failed:', err);
          }
        }
      }

      console.log('✅ Office branch emails done.');
      return NextResponse.json({ success: true, message: 'Office daily email sent' });
    }

    // ==================== DRUGSTORE EMAIL (11PM PHT) - NON-OFFICE BRANCHES ====================
    if (type === 'DRUGSTORE_EMAIL') {
      console.log('📧 Starting Drugstore Email Report (11PM PHT) - Non-Office Branches');

      const { data: orgsForEmail } = await supabaseAdmin
        .from('organizations')
        .select('id, name, owner_email')
        .not('owner_email', 'is', null);

      // ── NON-OFFICE BRANCHES — CONSOLIDATED DAILY EMAIL ──
      for (const org of orgsForEmail || []) {
        const rawEmail = org.owner_email?.trim();
        if (!rawEmail) continue;

        const emailList: string[] = rawEmail
          .split(',')
          .map((e: string) => e.trim())
          .filter((e: string) => e.includes('@'));
        if (emailList.length === 0) continue;

        const { data: nonOfficeBranchesRaw } = await supabaseAdmin
          .from('branches')
          .select('*')
          .eq('org_id', org.id)
          .eq('is_office_use', false);

        const nonOfficeBranches = (nonOfficeBranchesRaw || []).filter(
          (b: any) => b.test_env !== true && b.is_office_use === false
        );

        if (!nonOfficeBranches || nonOfficeBranches.length === 0) continue;

        const reportDate = todayPHT;

        const fmt = (n: number) => `₱${n.toLocaleString('en-PH', { minimumFractionDigits: 2 })}`;

        let consolidatedHtml = `
          <!DOCTYPE html>
          <html lang="en">
          <head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
          <body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;">
          <div style="max-width:1100px;margin:24px auto;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.10);">
            <div style="background:linear-gradient(135deg,#0f172a 0%,#1e293b 60%,#0f4c75 100%);padding:36px 32px 28px 32px;text-align:center;">
              <div style="display:inline-block;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.15);border-radius:8px;padding:6px 18px;margin-bottom:16px;">
                <span style="color:#94a3b8;font-size:11px;font-weight:700;letter-spacing:3px;text-transform:uppercase;">DAILY CONSOLIDATED REPORT</span>
              </div>
              <h1 style="margin:0 0 6px 0;color:#ffffff;font-size:26px;font-weight:800;">${org.name.toUpperCase()}</h1>
              <p style="margin:0;color:#64748b;font-size:14px;">${reportDate}</p>
            </div>

            <div style="padding:28px 32px;">
              <div style="overflow-x:auto;border-radius:10px;border:1px solid #e2e8f0;">
                <table style="width:100%;border-collapse:collapse;font-size:12px;min-width:900px;">
                  <thead>
                    <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                      <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Branch</th>
                      <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Generic</th>
                      <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Branded</th>
                      <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Discount</th>
                      <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Total Sales</th>
                      <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Expenses</th>
                      <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;background:#064e3b;color:#34d399;">Actual</th>
                      <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Generic Quota</th>
                      <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:center;">Generic %</th>
                      <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">User (Login)</th>
                    </tr>
                  </thead>
                  <tbody>
        `;

        // Accumulate totals across all branches
        let grandGen = 0, grandBrd = 0, grandDisc = 0, grandTotal = 0, grandExp = 0, grandActual = 0, grandQuota = 0;

        for (const b of nonOfficeBranches) {
          const { data: branchOrders } = await supabaseAdmin
            .from('orders')
            .select('id, total_amount, client_name, agent, order_number, dr_number')
            .eq('branch_id', b.id)
            .eq('created_date_pht', reportDate);

          const { data: branchReport } = await supabaseAdmin
            .from('daily_reports')
            .select('generic_sales, branded_sales, discount_total, expenses, reported_by')
            .eq('branch_id', b.id)
            .eq('report_date', reportDate)
            .single();

          const gen = Number(branchReport?.generic_sales || 0);
          const brd = Number(branchReport?.branded_sales || 0);
          const disc = Number(branchReport?.discount_total || 0);
          const totalSales = gen + brd - disc;
          const totalExp = Number(branchReport?.expenses || 0);
          const actual = totalSales - totalExp;
          const reportedBy = branchReport?.reported_by?.trim() || null;

          // Quota = branch daily_generic_quota from branches table
          const branchQuota = Number(b.daily_generic_quota || 0);
          // % = generic net (generic_sales - discount) vs generic quota
          const genericNet = gen - disc;
          const pct = branchQuota > 0 ? (genericNet / branchQuota) * 100 : 0;
          const pctColor = pct >= 100 ? '#16a34a' : pct >= 75 ? '#d97706' : '#dc2626';

          grandGen += gen; grandBrd += brd; grandDisc += disc;
          grandTotal += totalSales; grandExp += totalExp; grandActual += actual;
          grandQuota += branchQuota;

          const userCell = reportedBy
            ? `<span style="font-weight:600;color:#111827;">${reportedBy}</span>`
            : '<span style="color:#94a3b8;">—</span>';

          consolidatedHtml += `
                    <tr style="border-bottom:1px solid #f1f5f9;">
                      <td style="padding:10px 12px;font-weight:700;color:#1e293b;">${b.branch_name}</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;color:#3b82f6;">${fmt(gen)}</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;color:#9333ea;">${fmt(brd)}</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;color:#e11d48;">${disc > 0 ? '- ' + fmt(disc) : '—'}</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:700;color:#111827;">${fmt(totalSales)}</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;color:#dc2626;">${totalExp > 0 ? '- ' + fmt(totalExp) : '—'}</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:900;color:#16a34a;background:#f0fdf4;">${fmt(actual)}</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;color:#64748b;">${branchQuota > 0 ? fmt(branchQuota) : '—'}</td>
                      <td style="padding:10px 12px;text-align:center;font-weight:700;color:${branchQuota > 0 ? pctColor : '#94a3b8'};">${branchQuota > 0 ? pct.toFixed(1) + '%' : '—'}</td>
                      <td style="padding:10px 12px;">${userCell}</td>
                    </tr>
          `;
        } // end branch loop

        const grandGenericNet = grandGen - grandDisc;
        const grandPct = grandQuota > 0 ? (grandGenericNet / grandQuota) * 100 : 0;

        consolidatedHtml += `
                    <!-- GRAND TOTAL ROW -->
                    <tr style="background:#1e293b;border-top:2px solid #475569;">
                      <td style="padding:11px 12px;font-weight:900;color:#ffffff;font-size:11px;text-transform:uppercase;letter-spacing:1px;">TOTAL</td>
                      <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#93c5fd;">${fmt(grandGen)}</td>
                      <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#c4b5fd;">${fmt(grandBrd)}</td>
                      <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#fca5a5;">- ${fmt(grandDisc)}</td>
                      <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#ffffff;">${fmt(grandTotal)}</td>
                      <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#fca5a5;">${grandExp > 0 ? '- ' + fmt(grandExp) : '—'}</td>
                      <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:900;color:#34d399;background:#064e3b;">${fmt(grandActual)}</td>
                      <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#94a3b8;">${grandQuota > 0 ? fmt(grandQuota) : '—'}</td>
                      <td style="padding:11px 12px;text-align:center;font-weight:800;color:${grandQuota > 0 ? (grandPct >= 100 ? '#34d399' : grandPct >= 75 ? '#fcd34d' : '#fca5a5') : '#94a3b8'};">${grandQuota > 0 ? grandPct.toFixed(1) + '%' : '—'}</td>
                      <td></td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            <div style="padding:24px 32px;text-align:center;border-top:1px solid #e2e8f0;">
              <p style="margin:0 0 4px 0;color:#94a3b8;font-size:11px;font-weight:600;letter-spacing:1px;">ECONO PHARMA TRADING</p>
              <p style="margin:0;color:#cbd5e1;font-size:10px;">Generated automatically • ${new Date().toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}</p>
            </div>
          </div></body></html>
        `;



        try {
          await resend.emails.send({
            from: 'Econo Drugstore <stock@alerts.econo-pos.com>',
            to: emailList,
            subject: `📦 Daily Branch Report - ${reportDate} | ${org.name}`,
            html: consolidatedHtml,
          });
          console.log(`✅ Non-office consolidated email sent to ${emailList.join(', ')} (${org.name})`);
        } catch (err: any) {
          console.error(`❌ Non-office email failed for ${org.name}:`, err);
        }
      } // end non-office org loop

      return NextResponse.json({ success: true, message: 'Drugstore daily email sent' });
    }

    // ==================== DRUGSTORE WEEKLY EMAIL (11PM SAT PHT) - NON-OFFICE BRANCHES ====================
    if (type === 'DRUGSTORE_EMAIL_WEEKLY') {
      console.log('📧 Starting Drugstore Weekly Email (11PM SAT PHT) - Non-Office Branches');

      const { data: orgsW } = await supabaseAdmin
        .from('organizations')
        .select('id, name, owner_email')
        .not('owner_email', 'is', null);

      // Week range: Sunday–Saturday ending today (PHT)
      const todayW = new Date(todayPHT + 'T00:00:00+08:00');
      const sunday = new Date(todayW);
      sunday.setDate(todayW.getDate() - todayW.getDay());
      const weekDates: string[] = [];
      for (let i = 0; i < 7; i++) {
        const d = new Date(sunday);
        d.setDate(sunday.getDate() + i);
        weekDates.push(d.toISOString().split('T')[0]);
      }
      const weekStart = weekDates[0];
      const weekEnd = weekDates[6];
      const fmt = (n: number) => `₱${n.toLocaleString('en-PH', { minimumFractionDigits: 2 })}`;

      for (const org of orgsW || []) {
        if (!org.owner_email) continue;
        const emailList = org.owner_email.split(',').map((e: string) => e.trim()).filter((e: string) => e.includes('@'));
        if (emailList.length === 0) continue;

        const { data: nonOfficeBranchesRaw } = await supabaseAdmin
          .from('branches')
          .select('*')
          .eq('org_id', org.id)
          .eq('is_office_use', false);

        const nonOfficeBranches = (nonOfficeBranchesRaw || []).filter(
          (b: any) => b.test_env !== true && b.is_office_use === false
        );
        if (!nonOfficeBranches || nonOfficeBranches.length === 0) continue;

        // ── Per-branch data ──
        // For TABLE 1 (cash vs PO) and TABLE 2 (branch summary) and TABLE 3 (PO per branch per supplier)
        type BranchWeekData = {
          branch: any;
          gen: number; brd: number; disc: number; totalSales: number;
          totalExp: number; actual: number; quota: number;
          poTotal: number; poBrd: number;
          poBySupplier: Map<string, { generic: number; branded: number; total: number; count: number }>;
          users: string[];
          paRows: Array<{ pa: string; total: number; orders: number; pct: number }>;
        };

        const branchDataList: BranchWeekData[] = [];

        for (const b of nonOfficeBranches) {
          // Daily reports for the week — get expenses and reported_by directly from here
          const { data: reports } = await supabaseAdmin
            .from('daily_reports')
            .select('generic_sales, branded_sales, discount_total, expenses, reported_by')
            .eq('branch_id', b.id)
            .in('report_date', weekDates);

          const gen = (reports || []).reduce((s, r: any) => s + Number(r.generic_sales || 0), 0);
          const brd = (reports || []).reduce((s, r: any) => s + Number(r.branded_sales || 0), 0);
          const disc = (reports || []).reduce((s, r: any) => s + Number(r.discount_total || 0), 0);
          const totalSales = gen + brd - disc;

          const totalExp = (reports || []).reduce((s: number, r: any) => s + Number(r.expenses || 0), 0);
          const actual = totalSales - totalExp;

          // Purchase orders for the week
          const { data: posData } = await supabaseAdmin
            .from('purchase_orders')
            .select('supplier_name, total_amount, generic_amt, branded_amt, created_by')
            .eq('branch_id', b.id)
            .in('created_date_pht', weekDates);

          const poTotal = (posData || []).reduce((s: number, p: any) => s + Number(p.total_amount || 0), 0);
          const poBrd = (posData || []).reduce((s: number, p: any) => s + Number(p.branded_amt || 0), 0);

          // Group POs by supplier
          const poBySupplier = new Map<string, { generic: number; branded: number; total: number; count: number }>();
          (posData || []).forEach((p: any) => {
            const sup = p.supplier_name || 'UNKNOWN';
            const ex = poBySupplier.get(sup) || { generic: 0, branded: 0, total: 0, count: 0 };
            poBySupplier.set(sup, {
              generic: ex.generic + Number(p.generic_amt || 0),
              branded: ex.branded + Number(p.branded_amt || 0),
              total: ex.total + Number(p.total_amount || 0),
              count: ex.count + 1,
            });
          });

          // Unique users from reported_by across the week's daily_reports
          const uniqueUsers = [...new Set((reports || [])
            .map((r: any) => r.reported_by?.trim())
            .filter(Boolean)
          )];

          const quota = Number(b.daily_generic_quota || 0) * 7; // weekly quota = daily * 7 (open 7 days)

          // PA performance — group orders by created_by email, resolve to full_name from profiles
          const { data: weekOrders } = await supabaseAdmin
            .from('orders')
            .select('created_by, total_amount')
            .eq('branch_id', b.id)
            .in('created_date_pht', weekDates);

          // Collect unique emails and resolve to full_name via profiles.email
          const paEmails = [...new Set((weekOrders || []).map((o: any) => o.created_by).filter(Boolean))];
          const paNameMap = new Map<string, string>();
          if (paEmails.length > 0) {
            const { data: paProfiles } = await supabaseAdmin
              .from('profiles')
              .select('email, full_name')
              .in('email', paEmails);
            (paProfiles || []).forEach((p: any) => {
              if (p.email && p.full_name) paNameMap.set(p.email, p.full_name.trim());
            });
          }

          const paMap = new Map<string, { total: number; orders: number }>();
          (weekOrders || []).forEach((o: any) => {
            const pa = paNameMap.get(o.created_by) || o.created_by || 'UNASSIGNED';
            const ex = paMap.get(pa) || { total: 0, orders: 0 };
            paMap.set(pa, { total: ex.total + Number(o.total_amount || 0), orders: ex.orders + 1 });
          });
          const branchSalesTotal = Array.from(paMap.values()).reduce((s, v) => s + v.total, 0);
          const paRows = Array.from(paMap.entries())
            .map(([pa, v]) => ({ pa, total: v.total, orders: v.orders, pct: branchSalesTotal > 0 ? (v.total / branchSalesTotal) * 100 : 0 }))
            .sort((a, b) => b.total - a.total);

          branchDataList.push({ branch: b, gen, brd, disc, totalSales, totalExp, actual, quota, poTotal, poBrd, poBySupplier, users: uniqueUsers, paRows });
        } // end per-branch loop

        // ── Grand totals ──
        const grandGen = branchDataList.reduce((s, d) => s + d.gen, 0);
        const grandBrd = branchDataList.reduce((s, d) => s + d.brd, 0);
        const grandDisc = branchDataList.reduce((s, d) => s + d.disc, 0);
        const grandTotal = branchDataList.reduce((s, d) => s + d.totalSales, 0);
        const grandExp = branchDataList.reduce((s, d) => s + d.totalExp, 0);
        const grandActual = branchDataList.reduce((s, d) => s + d.actual, 0);
        const grandQuota = branchDataList.reduce((s, d) => s + d.quota, 0);
        const grandPO = branchDataList.reduce((s, d) => s + d.poTotal, 0);
        const grandPoBrd = branchDataList.reduce((s, d) => s + d.poBrd, 0);
        const grandNet = grandActual - grandPO;
        const grandNetNoBrd = grandActual - grandPoBrd;
        const grandGenNet = grandGen - grandDisc;
        const grandPct = grandQuota > 0 ? (grandGenNet / grandQuota) * 100 : 0;

        // ════════════════════════════════════
        // BUILD EMAIL HTML
        // ════════════════════════════════════
        let html = `
          <!DOCTYPE html>
          <html lang="en">
          <head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
          <body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;">
          <div style="max-width:1100px;margin:24px auto;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.10);">

            <!-- HEADER -->
            <div style="background:linear-gradient(135deg,#0f172a 0%,#1e293b 60%,#0f4c75 100%);padding:36px 32px 28px 32px;text-align:center;">
              <div style="display:inline-block;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.15);border-radius:8px;padding:6px 18px;margin-bottom:16px;">
                <span style="color:#94a3b8;font-size:11px;font-weight:700;letter-spacing:3px;text-transform:uppercase;">WEEKLY CONSOLIDATED REPORT</span>
              </div>
              <h1 style="margin:0 0 6px 0;color:#ffffff;font-size:26px;font-weight:800;">${org.name.toUpperCase()}</h1>
              <p style="margin:0;color:#64748b;font-size:14px;">${weekStart} — ${weekEnd}</p>
            </div>

            <div style="padding:28px 32px;">

              <!-- ══════ TABLE 1: CASH vs PURCHASE ORDERS ══════ -->
              <div style="margin-bottom:32px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                  <div style="width:4px;height:20px;background:#10b981;border-radius:2px;"></div>
                  <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Cash vs Stock Spending</span>
                </div>
                <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:16px;">
                  <div style="flex:1;min-width:140px;background:#f0fdf4;border:2px solid #86efac;border-radius:10px;padding:16px;text-align:center;">
                    <div style="font-size:10px;font-weight:700;color:#16a34a;letter-spacing:2px;text-transform:uppercase;margin-bottom:6px;">💰 Actual Cash</div>
                    <div style="font-size:22px;font-weight:900;color:#14532d;font-family:monospace;">${fmt(grandActual)}</div>
                    <div style="font-size:10px;color:#64748b;margin-top:4px;">Total Sales − Expenses</div>
                  </div>
                  <div style="flex:1;min-width:140px;background:#fef2f2;border:2px solid #fca5a5;border-radius:10px;padding:16px;text-align:center;">
                    <div style="font-size:10px;font-weight:700;color:#dc2626;letter-spacing:2px;text-transform:uppercase;margin-bottom:6px;">📦 Purchase Orders</div>
                    <div style="font-size:22px;font-weight:900;color:#991b1b;font-family:monospace;">${fmt(grandPO)}</div>
                    <div style="font-size:10px;color:#64748b;margin-top:4px;">Total Stock Spending</div>
                  </div>
                  <div style="flex:1;min-width:140px;background:${grandNet >= 0 ? '#f0fdf4' : '#fef2f2'};border:2px solid ${grandNet >= 0 ? '#10b981' : '#ef4444'};border-radius:10px;padding:16px;text-align:center;">
                    <div style="font-size:10px;font-weight:700;color:${grandNet >= 0 ? '#16a34a' : '#dc2626'};letter-spacing:2px;text-transform:uppercase;margin-bottom:6px;">📊 Net Position</div>
                    <div style="font-size:22px;font-weight:900;color:${grandNet >= 0 ? '#14532d' : '#991b1b'};font-family:monospace;">${fmt(grandNet)}</div>
                    <div style="font-size:10px;color:#64748b;margin-top:4px;">Cash − Stock Spending</div>
                  </div>
                  <div style="flex:1;min-width:140px;background:#eff6ff;border:2px solid #93c5fd;border-radius:10px;padding:16px;text-align:center;">
                    <div style="font-size:10px;font-weight:700;color:#2563eb;letter-spacing:2px;text-transform:uppercase;margin-bottom:6px;">💊 Net (w/o Generic)</div>
                    <div style="font-size:22px;font-weight:900;color:${grandNetNoBrd >= 0 ? '#1d4ed8' : '#991b1b'};font-family:monospace;">${fmt(grandNetNoBrd)}</div>
                    <div style="font-size:10px;color:#64748b;margin-top:4px;">Actual − Branded POs</div>
                  </div>
                </div>
                <!-- per-branch cash vs PO breakdown -->
                <div style="overflow-x:auto;border-radius:10px;border:1px solid #e2e8f0;">
                  <table style="width:100%;border-collapse:collapse;font-size:12px;">
                    <thead>
                      <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                        <th style="padding:9px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Branch</th>
                        <th style="padding:9px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;background:#064e3b;color:#34d399;">Actual Cash</th>
                        <th style="padding:9px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Purchase Orders</th>
                        <th style="padding:9px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Net</th>
                        <th style="padding:9px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;background:#1e3a5f;color:#93c5fd;">Branded POs</th>
                        <th style="padding:9px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;background:#1e3a5f;color:#93c5fd;">Net (w/o Generic)</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${branchDataList.map((d, i) => {
                        const net = d.actual - d.poTotal;
                        const netNoBrd = d.actual - d.poBrd;
                        const rowBg = i % 2 === 0 ? '#ffffff' : '#f8fafc';
                        return `<tr style="background:${rowBg};border-bottom:1px solid #f1f5f9;">
                          <td style="padding:9px 12px;font-weight:700;color:#1e293b;">${d.branch.branch_name}</td>
                          <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:800;color:#16a34a;background:#f0fdf4;">${fmt(d.actual)}</td>
                          <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#dc2626;">${d.poTotal > 0 ? fmt(d.poTotal) : '—'}</td>
                          <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:700;color:${net >= 0 ? '#16a34a' : '#dc2626'};">${fmt(net)}</td>
                          <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#93c5fd;">${d.poBrd > 0 ? fmt(d.poBrd) : '—'}</td>
                          <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:800;color:${netNoBrd >= 0 ? '#60a5fa' : '#dc2626'};background:#eff6ff;">${fmt(netNoBrd)}</td>
                        </tr>`;
                      }).join('')}
                      <tr style="background:#1e293b;">
                        <td style="padding:10px 12px;font-weight:900;color:#fff;font-size:11px;text-transform:uppercase;letter-spacing:1px;">TOTAL</td>
                        <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:900;color:#34d399;background:#064e3b;">${fmt(grandActual)}</td>
                        <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:800;color:#fca5a5;">${grandPO > 0 ? fmt(grandPO) : '—'}</td>
                        <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:900;color:${grandNet >= 0 ? '#34d399' : '#fca5a5'};">${fmt(grandNet)}</td>
                        <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:800;color:#93c5fd;">${grandPoBrd > 0 ? fmt(grandPoBrd) : '—'}</td>
                        <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:900;color:${grandNetNoBrd >= 0 ? '#60a5fa' : '#fca5a5'};background:#1e3a5f;">${fmt(grandNetNoBrd)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              <!-- ══════ TABLE 2: BRANCH WEEKLY SUMMARY ══════ -->
              <div style="margin-bottom:32px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                  <div style="width:4px;height:20px;background:#6366f1;border-radius:2px;"></div>
                  <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Weekly Branch Summary</span>
                </div>
                <div style="overflow-x:auto;border-radius:10px;border:1px solid #e2e8f0;">
                  <table style="width:100%;border-collapse:collapse;font-size:12px;min-width:900px;">
                    <thead>
                      <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Branch</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Generic</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Branded</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Discount</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Total Sales</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Expenses</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;background:#064e3b;color:#34d399;">Actual</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Generic Quota</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:center;">Generic %</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Users</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${branchDataList.map((d, i) => {
                        const genericNet = d.gen - d.disc;
                        const pct = d.quota > 0 ? (genericNet / d.quota) * 100 : 0;
                        const pctColor = pct >= 100 ? '#16a34a' : pct >= 75 ? '#d97706' : '#dc2626';
                        const rowBg = i % 2 === 0 ? '#ffffff' : '#f8fafc';
                        return `<tr style="background:${rowBg};border-bottom:1px solid #f1f5f9;">
                          <td style="padding:10px 12px;font-weight:700;color:#1e293b;">${d.branch.branch_name}</td>
                          <td style="padding:10px 12px;text-align:right;font-family:monospace;color:#3b82f6;">${fmt(d.gen)}</td>
                          <td style="padding:10px 12px;text-align:right;font-family:monospace;color:#9333ea;">${fmt(d.brd)}</td>
                          <td style="padding:10px 12px;text-align:right;font-family:monospace;color:#e11d48;">${d.disc > 0 ? '- ' + fmt(d.disc) : '—'}</td>
                          <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:700;color:#111827;">${fmt(d.totalSales)}</td>
                          <td style="padding:10px 12px;text-align:right;font-family:monospace;color:#dc2626;">${d.totalExp > 0 ? '- ' + fmt(d.totalExp) : '—'}</td>
                          <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:900;color:#16a34a;background:#f0fdf4;">${fmt(d.actual)}</td>
                          <td style="padding:10px 12px;text-align:right;font-family:monospace;color:#64748b;">${d.quota > 0 ? fmt(d.quota) : '—'}</td>
                          <td style="padding:10px 12px;text-align:center;font-weight:700;color:${d.quota > 0 ? pctColor : '#94a3b8'};">${d.quota > 0 ? pct.toFixed(1) + '%' : '—'}</td>
                          <td style="padding:10px 12px;color:#374151;font-size:11px;">${d.users.length > 0 ? d.users.join(', ') : '—'}</td>
                        </tr>`;
                      }).join('')}
                      <tr style="background:#1e293b;border-top:2px solid #475569;">
                        <td style="padding:11px 12px;font-weight:900;color:#fff;font-size:11px;text-transform:uppercase;letter-spacing:1px;">TOTAL</td>
                        <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#93c5fd;">${fmt(grandGen)}</td>
                        <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#c4b5fd;">${fmt(grandBrd)}</td>
                        <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#fca5a5;">${grandDisc > 0 ? '- ' + fmt(grandDisc) : '—'}</td>
                        <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#fff;">${fmt(grandTotal)}</td>
                        <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#fca5a5;">${grandExp > 0 ? '- ' + fmt(grandExp) : '—'}</td>
                        <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:900;color:#34d399;background:#064e3b;">${fmt(grandActual)}</td>
                        <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#94a3b8;">${grandQuota > 0 ? fmt(grandQuota) : '—'}</td>
                        <td style="padding:11px 12px;text-align:center;font-weight:800;color:${grandQuota > 0 ? (grandPct >= 100 ? '#34d399' : grandPct >= 75 ? '#fcd34d' : '#fca5a5') : '#94a3b8'};">${grandQuota > 0 ? grandPct.toFixed(1) + '%' : '—'}</td>
                        <td></td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              <!-- ══════ TABLE 3: PURCHASE ORDERS PER BRANCH PER SUPPLIER ══════ -->
              <div style="margin-bottom:16px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                  <div style="width:4px;height:20px;background:#f97316;border-radius:2px;"></div>
                  <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Purchase Orders by Branch & Supplier</span>
                </div>
                <div style="overflow-x:auto;border-radius:10px;border:1px solid #fed7aa;">
                  <table style="width:100%;border-collapse:collapse;font-size:12px;">
                    <thead>
                      <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Branch</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Supplier</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:center;"># POs</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Generic</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Branded</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${branchDataList.map((d) => {
                        if (d.poBySupplier.size === 0) return '';
                        const suppliers = Array.from(d.poBySupplier.entries())
                          .map(([sup, v]) => ({ sup, ...v }))
                          .sort((a, b) => b.total - a.total);
                        const branchPOTotal = suppliers.reduce((s, r) => s + r.total, 0);
                        return suppliers.map((s, i) => `
                          <tr style="background:${i % 2 === 0 ? '#fff7ed' : '#ffffff'};border-bottom:1px solid #fed7aa;">
                            <td style="padding:9px 12px;font-weight:${i === 0 ? '700' : '400'};color:${i === 0 ? '#1e293b' : '#94a3b8'};">${i === 0 ? d.branch.branch_name : ''}</td>
                            <td style="padding:9px 12px;font-weight:600;color:#111827;">${s.sup}</td>
                            <td style="padding:9px 12px;text-align:center;color:#64748b;">${s.count}</td>
                            <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#3b82f6;">${s.generic > 0 ? fmt(s.generic) : '—'}</td>
                            <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#9333ea;">${s.branded > 0 ? fmt(s.branded) : '—'}</td>
                            <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:700;color:#f97316;">${fmt(s.total)}</td>
                          </tr>
                        `).join('') + `
                          <tr style="background:#fff3e0;border-bottom:2px solid #fdba74;">
                            <td style="padding:8px 12px;font-weight:800;color:#ea580c;font-size:10px;text-transform:uppercase;" colspan="2">${d.branch.branch_name} — Subtotal</td>
                            <td style="padding:8px 12px;text-align:center;color:#64748b;font-weight:700;">${suppliers.reduce((s, r) => s + r.count, 0)}</td>
                            <td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:700;color:#3b82f6;">${fmt(suppliers.reduce((s, r) => s + r.generic, 0))}</td>
                            <td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:700;color:#9333ea;">${fmt(suppliers.reduce((s, r) => s + r.branded, 0))}</td>
                            <td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:800;color:#ea580c;">${fmt(branchPOTotal)}</td>
                          </tr>
                        `;
                      }).join('')}
                      <tr style="background:#1e293b;">
                        <td colspan="5" style="padding:10px 12px;font-weight:900;color:#fff;font-size:11px;text-transform:uppercase;letter-spacing:1px;">GRAND TOTAL</td>
                        <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:900;color:#fb923c;">${fmt(grandPO)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

            </div>

              <!-- ══════ TABLE 4: PHARMACY ASSISTANT PERFORMANCE ══════ -->
              <div style="margin-bottom:16px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                  <div style="width:4px;height:20px;background:#8b5cf6;border-radius:2px;"></div>
                  <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Pharmacy Assistant Performance</span>
                </div>
                <div style="overflow-x:auto;border-radius:10px;border:1px solid #e9d5ff;">
                  <table style="width:100%;border-collapse:collapse;font-size:12px;">
                    <thead>
                      <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Branch</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Pharmacy Assistant</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:center;"># Orders</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Total Sales</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:center;">% of Branch</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:center;">Rank</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${branchDataList.map((d) => {
                        if (!d.paRows || d.paRows.length === 0) return `
                          <tr style="background:#faf5ff;border-bottom:1px solid #e9d5ff;">
                            <td style="padding:9px 12px;font-weight:700;color:#1e293b;">${d.branch.branch_name}</td>
                            <td colspan="5" style="padding:9px 12px;color:#94a3b8;font-style:italic;">No orders recorded</td>
                          </tr>`;
                        return d.paRows.map((r, i) => {
                          const barPct = Math.min(r.pct, 100);
                          const rankEmoji = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `#${i + 1}`;
                          const rowBg = i % 2 === 0 ? '#faf5ff' : '#ffffff';
                          return `<tr style="background:${rowBg};border-bottom:1px solid #e9d5ff;">
                            <td style="padding:9px 12px;font-weight:${i === 0 ? '700' : '400'};color:${i === 0 ? '#1e293b' : '#94a3b8'};">${i === 0 ? d.branch.branch_name : ''}</td>
                            <td style="padding:9px 12px;font-weight:600;color:#111827;">${r.pa}</td>
                            <td style="padding:9px 12px;text-align:center;color:#64748b;">${r.orders}</td>
                            <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:700;color:#7c3aed;">${fmt(r.total)}</td>
                            <td style="padding:9px 12px;text-align:center;">
                              <div style="display:flex;align-items:center;gap:6px;">
                                <div style="flex:1;background:#ede9fe;border-radius:99px;height:6px;min-width:60px;">
                                  <div style="background:#7c3aed;height:6px;border-radius:99px;width:${barPct}%;"></div>
                                </div>
                                <span style="font-weight:700;color:#7c3aed;font-size:11px;white-space:nowrap;">${r.pct.toFixed(1)}%</span>
                              </div>
                            </td>
                            <td style="padding:9px 12px;text-align:center;font-size:14px;">${rankEmoji}</td>
                          </tr>`;
                        }).join('') + `
                          <tr style="background:#ede9fe;border-bottom:2px solid #c4b5fd;">
                            <td style="padding:8px 12px;font-weight:800;color:#6d28d9;font-size:10px;text-transform:uppercase;" colspan="2">${d.branch.branch_name} — Branch Total</td>
                            <td style="padding:8px 12px;text-align:center;font-weight:700;color:#6d28d9;">${d.paRows.reduce((s, r) => s + r.orders, 0)}</td>
                            <td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:800;color:#6d28d9;">${fmt(d.paRows.reduce((s, r) => s + r.total, 0))}</td>
                            <td style="padding:8px 12px;text-align:center;font-weight:700;color:#6d28d9;">100%</td>
                            <td></td>
                          </tr>`;
                      }).join('')}
                    </tbody>
                  </table>
                </div>
              </div>

            </div>

            <div style="padding:24px 32px;text-align:center;border-top:1px solid #e2e8f0;">
              <p style="margin:0 0 4px 0;color:#94a3b8;font-size:11px;font-weight:600;letter-spacing:1px;">ECONO PHARMA TRADING</p>
              <p style="margin:0;color:#cbd5e1;font-size:10px;">Generated automatically • ${new Date().toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}</p>
            </div>
          </div></body></html>
        `;

        try {
          await resend.emails.send({
            from: 'Econo Drugstore <stock@alerts.econo-pos.com>',
            to: emailList,
            subject: `📦 Weekly Branch Report - ${weekStart} to ${weekEnd} | ${org.name}`,
            html,
          });
          console.log(`✅ Drugstore weekly email sent to ${emailList.join(', ')} (${org.name})`);
        } catch (err: any) {
          console.error(`❌ Drugstore weekly email failed for ${org.name}:`, err);
        }
      } // end org loop

      return NextResponse.json({ success: true, message: `Drugstore weekly email sent for ${weekStart} to ${weekEnd}` });
    }

    // ==================== DRUGSTORE MONTHLY EMAIL (6AM 1ST PHT) - NON-OFFICE BRANCHES ====================
    if (type === 'DRUGSTORE_EMAIL_MONTHLY') {
      console.log('📧 Starting Drugstore Monthly Email (6AM 1st PHT) - Non-Office Branches');

      const { data: orgsDM } = await supabaseAdmin
        .from('organizations')
        .select('id, name, owner_email')
        .not('owner_email', 'is', null);

      // Month range: the full PREVIOUS calendar month (report fires on the 1st, wrapping up the month that just ended) — PHT
      const todayDM = new Date(todayPHT);
      let monthEndDate = new Date(todayDM.getFullYear(), todayDM.getMonth(), 0); // day 0 = last day of PREVIOUS month
      let monthStartDate = new Date(monthEndDate.getFullYear(), monthEndDate.getMonth(), 1);
      // Optional ?month=YYYY-MM override (same as the office MONTHLY_EMAIL) — rerun a specific past month.
      // A future month is ignored; the current month is clipped to today. No param = unchanged default above.
      if (monthParam && /^\d{4}-\d{2}$/.test(monthParam)) {
        const [yStr, mStr] = monthParam.split('-');
        const y = Number(yStr);
        const m = Number(mStr) - 1; // 0-indexed
        const requestedStart = new Date(y, m, 1);
        const todayCutoff = new Date(todayPHT + 'T00:00:00');
        if (m >= 0 && m <= 11 && !isNaN(requestedStart.getTime()) && requestedStart <= todayCutoff) {
          const requestedLastDay = new Date(y, m + 1, 0); // last calendar day of that month
          monthStartDate = requestedStart;
          monthEndDate = requestedLastDay > todayCutoff ? todayCutoff : requestedLastDay;
        }
      }
      const monthStart = monthStartDate.toISOString().split('T')[0];
      const monthEnd = monthEndDate.toISOString().split('T')[0];
      const monthLabel = monthStartDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      const monthDates: string[] = [];
      const cursor = new Date(monthStart + 'T00:00:00');
      const monthEndCursor = new Date(monthEnd + 'T00:00:00');
      while (cursor <= monthEndCursor) {
        monthDates.push(cursor.toISOString().split('T')[0]);
        cursor.setDate(cursor.getDate() + 1);
      }
      const fmt = (n: number) => `₱${n.toLocaleString('en-PH', { minimumFractionDigits: 2 })}`;
      // Compact date range for a week window, e.g. "Sep 1–6" or "Sep 1" for a single-day edge week.
      // Windows are already clipped to this report's month (see weekWindows below), so start/end
      // are always within monthLabel — never a previous/next-month date.
      const fmtWeekRange = (w: { start: string; end: string }) => {
        const s = new Date(w.start + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        if (w.start === w.end) return s;
        const e = new Date(w.end + 'T00:00:00').toLocaleDateString('en-US', { day: 'numeric' });
        return `${s}–${e}`;
      };

      // ── Incentive scheme (flat pesos) — confirm/adjust these ──
      const WEEKLY_INCENTIVE_AMOUNT = 500;      // per branch, per FULL Sun–Sat week (7 days) its generic-net sales meet that week's quota
      const EDGE_WEEK_INCENTIVE_AMOUNT = 250;    // per branch, for a PARTIAL week (Wk 1 or the last week, whichever is clipped by the month
                                                  // boundary) — the other half of that same real Sun–Sat week is credited in the adjacent
                                                  // month's report, so each half pays half (250+250) instead of double-paying a full 500 twice
      const MONTHLY_INCENTIVE_AMOUNT = 1000; // per branch, bonus for meeting the full month's generic-net quota
      const SNACKS_WEEKLY_BUDGET = 500;      // flat weekly food/snacks budget — not tied to sales, paid regardless
      const SHIFT_DAY_INCENTIVE_AMOUNT = 100; // per person, per day that month they hit their assigned AM/PM/Whole Day quota

      // Sunday–Saturday week windows overlapping this month, clipped to the month's own start/end
      // (edge weeks can be short, e.g. 1–2 days, if the month doesn't start/end on a Sunday — the
      // clipped start/end below is what's DISPLAYED for that week; realStart/realEnd is the full,
      // unclipped Sun–Sat range, used to judge the quota on the whole week, not just this month's slice)
      type WeekWindow = { start: string; end: string; days: number; realStart: string; realEnd: string };
      const weekWindows: WeekWindow[] = [];
      {
        let wkCursor = new Date(monthStart + 'T00:00:00');
        while (wkCursor <= monthEndCursor) {
          const dow = wkCursor.getDay(); // 0=Sun..6=Sat
          const windowStart = new Date(wkCursor);
          windowStart.setDate(wkCursor.getDate() - dow);
          const windowEnd = new Date(windowStart);
          windowEnd.setDate(windowStart.getDate() + 6);
          const clippedStart = windowStart < monthStartDate ? monthStartDate : windowStart;
          const clippedEnd = windowEnd > monthEndDate ? monthEndDate : windowEnd;
          const days = Math.round((clippedEnd.getTime() - clippedStart.getTime()) / 86400000) + 1;
          weekWindows.push({
            start: clippedStart.toISOString().split('T')[0],
            end: clippedEnd.toISOString().split('T')[0],
            days,
            realStart: windowStart.toISOString().split('T')[0],
            realEnd: windowEnd.toISOString().split('T')[0],
          });
          wkCursor = new Date(windowEnd);
          wkCursor.setDate(windowEnd.getDate() + 1);
        }
      }
      // Full span needed to fetch every edge week's complete Sun–Sat data, including the day or
      // two on either side that belong to the adjacent month.
      const weekRangeStart = weekWindows[0]?.realStart || monthStart;
      const weekRangeEnd = weekWindows[weekWindows.length - 1]?.realEnd || monthEnd;
      const snacksTotal = SNACKS_WEEKLY_BUDGET * weekWindows.length;

      for (const org of orgsDM || []) {
        if (!org.owner_email) continue;
        const emailList = org.owner_email.split(',').map((e: string) => e.trim()).filter((e: string) => e.includes('@'));
        if (emailList.length === 0) continue;

        const { data: nonOfficeBranchesRaw } = await supabaseAdmin
          .from('branches')
          .select('*')
          .eq('org_id', org.id)
          .eq('is_office_use', false);

        const nonOfficeBranches = (nonOfficeBranchesRaw || []).filter(
          (b: any) => b.test_env !== true && b.is_office_use === false
        );
        if (!nonOfficeBranches || nonOfficeBranches.length === 0) continue;

        // Shared shape for one AM/PM/Whole-Day bucket, used both per-week (in shiftBreakdown) and
        // for the monthly rollup (monthlyByType) further down.
        type ShiftBucketType = {
          total: number; quota: number; daysHit: number; daysTotal: number;
          entries: Array<{ date: string; email: string; name: string; timeIn: string; timeOut: string; amount: number; dayQuota: number; hit: boolean }>;
        };

        // ── Per-branch data ──
        // For TABLE 1 (cash vs PO) and TABLE 2 (branch summary) and TABLE 3 (PO per branch per supplier)
        type BranchMonthData = {
          branch: any;
          gen: number; brd: number; disc: number; totalSales: number;
          totalExp: number; actual: number; quota: number;
          poTotal: number; poBrd: number;
          poBySupplier: Map<string, { generic: number; branded: number; total: number; count: number }>;
          users: string[];
          paRows: Array<{ pa: string; total: number; orders: number; pct: number }>;
          discountRows: Array<{ user: string; orders: number; totalDiscount: number; totalSales: number; avgDiscount: number; flagged: boolean }>;
          weeklyHits: Array<WeekWindow & { actual: number; monthActual: number; quota: number; hit: boolean; dailyQuota: number; daysHit: number; amount: number }>;
          weeksHit: number;
          weeklyIncentiveTotal: number;
          monthlyIncentiveEarned: boolean;
          monthlyIncentiveAmount: number;
          totalIncentive: number;
          shiftBreakdown: Array<{ AM: ShiftBucketType; PM: ShiftBucketType; WHOLE: ShiftBucketType }>;
          monthlyByType: { AM: ShiftBucketType; PM: ShiftBucketType; WHOLE: ShiftBucketType };
          monthlyIncentiveByType: { AM: Array<{ email: string; name: string; hitDates: string[] }>; PM: Array<{ email: string; name: string; hitDates: string[] }>; WHOLE: Array<{ email: string; name: string; hitDates: string[] }> };
          hasAM: boolean; hasPM: boolean; hasWhole: boolean;
        };

        const branchDataList: BranchMonthData[] = [];
        // Org-wide day-level generic-net accumulator, used only to compute the Manager row's
        // per-week "days hit" count against the combined (all-branches) daily quota below.
        const orgDailyGenNetMap = new Map<string, number>();

        // Shift-visibility orders, fetched ONCE for every branch instead of once per branch inside
        // the loop below — with several branches, opening a fresh connection per branch per query
        // is exactly the kind of thing that exhausts Supabase's connection pool (PGRST003).
        const nonOfficeBranchIds = (nonOfficeBranches || []).map((b: any) => b.id);
        const shiftOrdersByBranch = new Map<string, any[]>();
        if (nonOfficeBranchIds.length > 0) {
          const { data: allShiftOrdersRaw } = await supabaseAdmin
            .from('orders')
            .select('branch_id, created_by, generic_amt, discount_total, created_at, created_date_pht')
            .in('branch_id', nonOfficeBranchIds)
            .gte('created_date_pht', weekRangeStart)
            .lte('created_date_pht', weekRangeEnd);
          (allShiftOrdersRaw || []).forEach((o: any) => {
            const arr = shiftOrdersByBranch.get(o.branch_id) || [];
            arr.push(o);
            shiftOrdersByBranch.set(o.branch_id, arr);
          });
        }
        // Emails needing a profiles lookup are collected across ALL branches during the loop, then
        // resolved in one batched query after the loop — see below the loop's closing brace.
        const allShiftEmails = new Set<string>();

        for (const b of nonOfficeBranches) {
          // Fetch the full week-range span (may reach a few days into the adjacent month for Wk 1 /
          // the last week) so edge-week quota checks can see their complete Sun–Sat window, then
          // derive the strictly-in-month 'reports' from it for all the monthly totals below.
          const { data: reportsWide } = await supabaseAdmin
            .from('daily_reports')
            .select('generic_sales, branded_sales, discount_total, expenses, reported_by, report_date')
            .eq('branch_id', b.id)
            .gte('report_date', weekRangeStart)
            .lte('report_date', weekRangeEnd);
          const reports = (reportsWide || []).filter(
            (r: any) => r.report_date >= monthStart && r.report_date <= monthEnd
          );

          // Accumulated from the WIDE set (not the in-month-only 'reports') so the Manager row's
          // edge-week days-hit test below can also see the adjacent-month portion of split weeks.
          (reportsWide || []).forEach((r: any) => {
            const dayNet = Number(r.generic_sales || 0) - Number(r.discount_total || 0);
            orgDailyGenNetMap.set(r.report_date, (orgDailyGenNetMap.get(r.report_date) || 0) + dayNet);
          });

          const gen = (reports || []).reduce((s, r: any) => s + Number(r.generic_sales || 0), 0);
          const brd = (reports || []).reduce((s, r: any) => s + Number(r.branded_sales || 0), 0);
          const disc = (reports || []).reduce((s, r: any) => s + Number(r.discount_total || 0), 0);
          const totalSales = gen + brd - disc;

          const totalExp = (reports || []).reduce((s: number, r: any) => s + Number(r.expenses || 0), 0);
          const actual = totalSales - totalExp;

          // Purchase orders for the month
          const { data: posData } = await supabaseAdmin
            .from('purchase_orders')
            .select('supplier_name, total_amount, generic_amt, branded_amt, created_by')
            .eq('branch_id', b.id)
            .in('created_date_pht', monthDates);

          const poTotal = (posData || []).reduce((s: number, p: any) => s + Number(p.total_amount || 0), 0);
          const poBrd = (posData || []).reduce((s: number, p: any) => s + Number(p.branded_amt || 0), 0);

          // Group POs by supplier
          const poBySupplier = new Map<string, { generic: number; branded: number; total: number; count: number }>();
          (posData || []).forEach((p: any) => {
            const sup = p.supplier_name || 'UNKNOWN';
            const ex = poBySupplier.get(sup) || { generic: 0, branded: 0, total: 0, count: 0 };
            poBySupplier.set(sup, {
              generic: ex.generic + Number(p.generic_amt || 0),
              branded: ex.branded + Number(p.branded_amt || 0),
              total: ex.total + Number(p.total_amount || 0),
              count: ex.count + 1,
            });
          });

          // Unique users from reported_by across the month's daily_reports
          const uniqueUsers = [...new Set((reports || [])
            .map((r: any) => r.reported_by?.trim())
            .filter(Boolean)
          )];

          const quota = Number(b.daily_generic_quota || 0) * monthDates.length; // monthly quota = daily * days in month

          // PA performance — group orders by created_by email, resolve to full_name from profiles
          const { data: monthOrders } = await supabaseAdmin
            .from('orders')
            .select('created_by, total_amount, discount_total, order_number')
            .eq('branch_id', b.id)
            .in('created_date_pht', monthDates);

          // Collect unique emails and resolve to full_name via profiles.email
          const paEmails = [...new Set((monthOrders || []).map((o: any) => o.created_by).filter(Boolean))];
          const paNameMap = new Map<string, string>();
          if (paEmails.length > 0) {
            const { data: paProfiles } = await supabaseAdmin
              .from('profiles')
              .select('email, full_name')
              .in('email', paEmails);
            (paProfiles || []).forEach((p: any) => {
              if (p.email && p.full_name) paNameMap.set(p.email, p.full_name.trim());
            });
          }

          const paMap = new Map<string, { total: number; orders: number }>();
          (monthOrders || []).forEach((o: any) => {
            const pa = paNameMap.get(o.created_by) || o.created_by || 'UNASSIGNED';
            const ex = paMap.get(pa) || { total: 0, orders: 0 };
            paMap.set(pa, { total: ex.total + Number(o.total_amount || 0), orders: ex.orders + 1 });
          });
          const branchSalesTotal = Array.from(paMap.values()).reduce((s, v) => s + v.total, 0);
          const paRows = Array.from(paMap.entries())
            .map(([pa, v]) => ({ pa, total: v.total, orders: v.orders, pct: branchSalesTotal > 0 ? (v.total / branchSalesTotal) * 100 : 0 }))
            .sort((a, b) => b.total - a.total);

          // Discounts by user — orders with discount_total > 0, grouped by who created the order.
          // Sorted by # of discounted orders (desc) so a user quietly splitting one big order
          // into many small discounted ones surfaces at the top of their branch's list.
          const DISCOUNT_BULK_THRESHOLD = 5; // discounted orders/month by one user — flag for review, tune as needed
          const discMap = new Map<string, { orders: number; totalDiscount: number; totalSales: number }>();
          (monthOrders || []).forEach((o: any) => {
            const d = Number(o.discount_total || 0);
            if (d <= 0) return;
            const userName = paNameMap.get(o.created_by) || o.created_by || 'UNASSIGNED';
            const ex = discMap.get(userName) || { orders: 0, totalDiscount: 0, totalSales: 0 };
            discMap.set(userName, {
              orders: ex.orders + 1,
              totalDiscount: ex.totalDiscount + d,
              totalSales: ex.totalSales + Number(o.total_amount || 0),
            });
          });
          const discountRows = Array.from(discMap.entries())
            .map(([user, v]) => ({
              user,
              orders: v.orders,
              totalDiscount: v.totalDiscount,
              totalSales: v.totalSales,
              avgDiscount: v.orders > 0 ? v.totalDiscount / v.orders : 0,
              flagged: v.orders >= DISCOUNT_BULK_THRESHOLD,
            }))
            .sort((a, b) => b.orders - a.orders || b.totalDiscount - a.totalDiscount);

          // Weekly incentive check — bucket this branch's daily_reports into the FULL real Sun–Sat
          // windows (realStart/realEnd), so an edge week is judged on its whole week, not just the
          // days that happen to fall in this month. reportsWide (not the in-month-only 'reports')
          // is what makes the adjacent-month day or two visible here.
          const dailyQuota = Number(b.daily_generic_quota || 0);
          const weeklyHits = weekWindows.map((w) => {
            const windowReports = (reportsWide || []).filter(
              (r: any) => r.report_date >= w.realStart && r.report_date <= w.realEnd
            );
            const wGen = windowReports.reduce((s: number, r: any) => s + Number(r.generic_sales || 0), 0);
            const wDisc = windowReports.reduce((s: number, r: any) => s + Number(r.discount_total || 0), 0);
            const wActual = wGen - wDisc;
            // Same total, but only the days that actually fall in THIS month's report — identical
            // to wActual for a full week, smaller for an edge week (Wk 1 / the last week).
            const monthReports = windowReports.filter((r: any) => r.report_date >= w.start && r.report_date <= w.end);
            const monthGen = monthReports.reduce((s: number, r: any) => s + Number(r.generic_sales || 0), 0);
            const monthDisc = monthReports.reduce((s: number, r: any) => s + Number(r.discount_total || 0), 0);
            const monthActual = monthGen - monthDisc;
            const wQuota = dailyQuota * 7; // always the full week's quota now, never prorated
            // Days hit is scoped to just THIS month's slice (out of w.days, not always 7) — the
            // point is showing how many of the days actually in this report hit the daily target,
            // same "this month's report" scope as monthActual above. The week's hit/quota test
            // above stays on the full real week; only this display count is rescoped.
            const daysHit = monthReports.filter(
              (r: any) => dailyQuota > 0 && (Number(r.generic_sales || 0) - Number(r.discount_total || 0)) >= dailyQuota
            ).length;
            // Payout tier still keyed on THIS MONTH's slice being partial (w.days < 7): the other
            // half of a split week's 500 is credited the same way in the adjacent month's report.
            const amount = w.days < 7 ? EDGE_WEEK_INCENTIVE_AMOUNT : WEEKLY_INCENTIVE_AMOUNT;
            return { ...w, actual: wActual, monthActual, quota: wQuota, hit: wQuota > 0 && wActual >= wQuota, dailyQuota, daysHit, amount };
          });
          const weeksHit = weeklyHits.filter((w) => w.hit).length;
          const weeklyIncentiveTotal = weeklyHits.reduce((s, w) => s + (w.hit ? w.amount : 0), 0);

          // Monthly incentive check — reuses the same quota/generic-net figures as the Quota Report table
          const monthlyIncentiveEarned = quota > 0 && (gen - disc) >= quota;
          const monthlyIncentiveAmount = monthlyIncentiveEarned ? MONTHLY_INCENTIVE_AMOUNT : 0;
          const totalIncentive = weeklyIncentiveTotal + monthlyIncentiveAmount;

          // ── Shift visibility (no per-shift quota exists yet — this is visibility only) ──
          // A "shift" is inferred, not stored anywhere: for this branch, any day where a given
          // created_by has MORE THAN ONE order is treated as that person having worked that day —
          // a single stray order (e.g. a manager covering one sale) is dropped, per your note. Time
          // in / time out = that person's first/last order timestamp that day, PHT; rolled up across
          // the month as an average, since there's no explicit shift roster to key off day-by-day.
          // ASSUMPTION: orders has a created_at timestamp (created_date_pht alone is date-only) — if
          // it's named differently this query needs that one field name swapped.
          const shiftOrdersRaw = shiftOrdersByBranch.get(b.id) || [];

          const shiftByUserDay = new Map<string, { user: string; day: string; genNet: number; times: Date[] }>();
          (shiftOrdersRaw || []).forEach((o: any) => {
            const user = o.created_by;
            const day = o.created_date_pht;
            if (!user || !day || !o.created_at) return;
            const key = `${user}__${day}`;
            const entry = shiftByUserDay.get(key) || { user, day, genNet: 0, times: [] };
            entry.genNet += Number(o.generic_amt || 0) - Number(o.discount_total || 0);
            entry.times.push(new Date(o.created_at));
            shiftByUserDay.set(key, entry);
          });

          const minutesPHT = (d: Date) => {
            const parts = d.toLocaleString('en-US', { timeZone: 'Asia/Manila', hour12: false, hour: '2-digit', minute: '2-digit' });
            const [h, m] = parts.split(':').map((x) => parseInt(x, 10));
            return h * 60 + m;
          };

          // A day with exactly 2 qualifying workers is treated as AM/PM split: earlier first-order
          // time = AM (40% of the branch's daily quota), later = PM (60%). Exactly 1 qualifying
          // worker that day = whole day, 100% of the daily quota. 3+ in one day has no defined
          // split formula, so those are left without a quota comparison rather than guessing one.
          type RawUserDay = { user: string; day: string; genNet: number; timeInMin: number; timeOutMin: number };
          const rawUserDay: RawUserDay[] = [];
          shiftByUserDay.forEach((e) => {
            if (e.times.length < 2) return; // single stray order — not treated as a worked shift
            const sorted = [...e.times].sort((a, b) => a.getTime() - b.getTime());
            rawUserDay.push({
              user: e.user, day: e.day, genNet: e.genNet,
              timeInMin: minutesPHT(sorted[0]), timeOutMin: minutesPHT(sorted[sorted.length - 1]),
            });
          });

          type UserDayRecord = RawUserDay & { shiftLabel: 'AM' | 'PM' | 'WHOLE' | 'UNSPLIT'; dayQuota: number; hit: boolean };
          const byDay = new Map<string, RawUserDay[]>();
          rawUserDay.forEach((r) => {
            const arr = byDay.get(r.day) || [];
            arr.push(r);
            byDay.set(r.day, arr);
          });

          const branchDailyQuota = Number(b.daily_generic_quota || 0);
          // Only branches explicitly flagged is_multi_shift = true get AM/PM split detection at
          // all. Without that flag, a branch always classifies as whole-day, no matter how many
          // distinct people happen to place orders there in a day (a manager or auditor stepping in
          // alongside the regular staff shouldn't look like a second shift).
          const branchIsMultiShift = b.is_multi_shift === true;
          const userDayRecords: UserDayRecord[] = [];
          byDay.forEach((entries) => {
            if (!branchIsMultiShift) {
              entries.forEach((r) => userDayRecords.push({ ...r, shiftLabel: 'WHOLE', dayQuota: branchDailyQuota, hit: branchDailyQuota > 0 && r.genNet >= branchDailyQuota }));
              return;
            }
            if (entries.length === 1) {
              const r = entries[0];
              userDayRecords.push({ ...r, shiftLabel: 'WHOLE', dayQuota: branchDailyQuota, hit: branchDailyQuota > 0 && r.genNet >= branchDailyQuota });
            } else if (entries.length === 2) {
              const [amEntry, pmEntry] = [...entries].sort((a, b) => a.timeInMin - b.timeInMin);
              const amQuota = branchDailyQuota * 0.4;
              const pmQuota = branchDailyQuota * 0.6;
              userDayRecords.push({ ...amEntry, shiftLabel: 'AM', dayQuota: amQuota, hit: amQuota > 0 && amEntry.genNet >= amQuota });
              userDayRecords.push({ ...pmEntry, shiftLabel: 'PM', dayQuota: pmQuota, hit: pmQuota > 0 && pmEntry.genNet >= pmQuota });
            } else {
              entries.forEach((r) => userDayRecords.push({ ...r, shiftLabel: 'UNSPLIT', dayQuota: 0, hit: false }));
            }
          });

          const fmtMinutes = (mins: number) => {
            const m = Math.round(mins) % 1440;
            const h24 = Math.floor(m / 60);
            const min = m % 60;
            const period = h24 >= 12 ? 'PM' : 'AM';
            const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
            return `${h12}:${String(min).padStart(2, '0')} ${period}`;
          };

          // Organized by week first (matching the Wk1-6 columns already in this table), then by
          // shift type within that week — AM / PM only exist for days that actually split that way;
          // Whole Day covers days with a single qualifying worker. UNSPLIT (3+ in one day) has no
          // defined quota, so those days are left out of this breakdown entirely.
          type ShiftEntry = { date: string; email: string; name: string; timeIn: string; timeOut: string; amount: number; dayQuota: number; hit: boolean };
          type ShiftBucket = { total: number; quota: number; daysHit: number; daysTotal: number; entries: ShiftEntry[] };
          const makeBucket = (): ShiftBucket => ({ total: 0, quota: 0, daysHit: 0, daysTotal: 0, entries: [] });
          const shiftBreakdown: Array<{ AM: ShiftBucket; PM: ShiftBucket; WHOLE: ShiftBucket }> =
            weekWindows.map(() => ({ AM: makeBucket(), PM: makeBucket(), WHOLE: makeBucket() }));
          const monthlyByType = { AM: makeBucket(), PM: makeBucket(), WHOLE: makeBucket() };
          // Per person, per shift type: which dates THIS MONTH they hit their assigned quota —
          // feeds the 100/day incentive shown in the shift row's Total Incentive column.
          const incentiveMaps = { AM: new Map<string, string[]>(), PM: new Map<string, string[]>(), WHOLE: new Map<string, string[]>() };

          userDayRecords.forEach((r) => {
            if (r.shiftLabel === 'UNSPLIT') return;
            const typeKey = r.shiftLabel as 'AM' | 'PM' | 'WHOLE';
            const entry: ShiftEntry = {
              date: r.day, email: r.user, name: r.user, // name resolved after the branch loop, batched
              timeIn: fmtMinutes(r.timeInMin), timeOut: fmtMinutes(r.timeOutMin),
              amount: r.genNet, dayQuota: r.dayQuota, hit: r.hit,
            };
            allShiftEmails.add(r.user);
            const wi = weekWindows.findIndex((w) => r.day >= w.realStart && r.day <= w.realEnd);
            if (wi >= 0) {
              const bucket = shiftBreakdown[wi][typeKey];
              bucket.total += r.genNet;
              bucket.quota += r.dayQuota;
              bucket.daysTotal += 1;
              if (r.hit) bucket.daysHit += 1;
              bucket.entries.push(entry);
            }
            if (r.day >= monthStart && r.day <= monthEnd) {
              const mBucket = monthlyByType[typeKey];
              mBucket.total += r.genNet;
              mBucket.quota += r.dayQuota;
              if (r.hit) {
                const dates = incentiveMaps[typeKey].get(r.user) || [];
                dates.push(r.day);
                incentiveMaps[typeKey].set(r.user, dates);
              }
            }
          });
          const monthlyIncentiveByType = {
            AM: Array.from(incentiveMaps.AM.entries()).map(([email, hitDates]) => ({ email, name: email, hitDates: [...hitDates].sort() })),
            PM: Array.from(incentiveMaps.PM.entries()).map(([email, hitDates]) => ({ email, name: email, hitDates: [...hitDates].sort() })),
            WHOLE: Array.from(incentiveMaps.WHOLE.entries()).map(([email, hitDates]) => ({ email, name: email, hitDates: [...hitDates].sort() })),
          };
          shiftBreakdown.forEach((week) => {
            (['AM', 'PM', 'WHOLE'] as const).forEach((k) => week[k].entries.sort((a, b) => a.date.localeCompare(b.date)));
          });
          const hasShiftType = (k: 'AM' | 'PM' | 'WHOLE') => shiftBreakdown.some((w) => w[k].entries.length > 0);

          branchDataList.push({
            branch: b, gen, brd, disc, totalSales, totalExp, actual, quota, poTotal, poBrd, poBySupplier,
            users: uniqueUsers, paRows, discountRows,
            weeklyHits, weeksHit, weeklyIncentiveTotal, monthlyIncentiveEarned, monthlyIncentiveAmount, totalIncentive,
            shiftBreakdown, monthlyByType, monthlyIncentiveByType, hasAM: hasShiftType('AM'), hasPM: hasShiftType('PM'), hasWhole: hasShiftType('WHOLE'),
          });
        } // end per-branch loop

        // One batched profiles lookup for every shift-user email across every branch at once,
        // instead of a separate query per branch — same connection-pool reasoning as batching the
        // shift orders fetch above.
        if (allShiftEmails.size > 0) {
          const { data: allShiftProfiles } = await supabaseAdmin
            .from('profiles')
            .select('email, full_name')
            .in('email', Array.from(allShiftEmails));
          const globalShiftNameMap = new Map<string, string>();
          (allShiftProfiles || []).forEach((p: any) => globalShiftNameMap.set(p.email, p.full_name));
          branchDataList.forEach((d) => {
            d.shiftBreakdown.forEach((week) => {
              (['AM', 'PM', 'WHOLE'] as const).forEach((k) => {
                week[k].entries.forEach((en) => {
                  en.name = globalShiftNameMap.get(en.email) || en.email;
                });
              });
            });
            (['AM', 'PM', 'WHOLE'] as const).forEach((k) => {
              d.monthlyIncentiveByType[k].forEach((p) => {
                p.name = globalShiftNameMap.get(p.email) || p.email;
              });
            });
          });
        }

        // ── Grand totals ──
        const grandGen = branchDataList.reduce((s, d) => s + d.gen, 0);
        const grandBrd = branchDataList.reduce((s, d) => s + d.brd, 0);
        const grandDisc = branchDataList.reduce((s, d) => s + d.disc, 0);
        const grandTotal = branchDataList.reduce((s, d) => s + d.totalSales, 0);
        const grandExp = branchDataList.reduce((s, d) => s + d.totalExp, 0);
        const grandActual = branchDataList.reduce((s, d) => s + d.actual, 0);
        const grandQuota = branchDataList.reduce((s, d) => s + d.quota, 0);
        const grandPO = branchDataList.reduce((s, d) => s + d.poTotal, 0);
        const grandPoBrd = branchDataList.reduce((s, d) => s + d.poBrd, 0);
        const grandNet = grandActual - grandPO;
        const grandNetNoBrd = grandActual - grandPoBrd;
        const grandGenNet = grandGen - grandDisc;
        const grandPct = grandQuota > 0 ? (grandGenNet / grandQuota) * 100 : 0;
        // Manager/Marvin — evaluated the same way as branches but on AGGREGATE (whole-operation)
        // figures, consistent with the Quota Report's "quota as a whole" treatment of this row.
        // This is independent of individual branches' hit/miss — e.g. one branch missing its own
        // week can still be covered if others overshoot enough that the combined total clears.
        const combinedDailyQuota = nonOfficeBranches.reduce((s: number, b: any) => s + Number(b.daily_generic_quota || 0), 0);
        const managerWeeklyHits = weekWindows.map((w, i) => {
          const wActual = branchDataList.reduce((s, d) => s + (d.weeklyHits[i]?.actual || 0), 0);
          const wMonthActual = branchDataList.reduce((s, d) => s + (d.weeklyHits[i]?.monthActual || 0), 0);
          const wQuota = branchDataList.reduce((s, d) => s + (d.weeklyHits[i]?.quota || 0), 0);
          // Days hit is scoped to just THIS month's slice (w.start to w.end, out of w.days) — same
          // "this month's report" scope as wMonthActual above, not the full 7-day real week.
          const windowDates: string[] = [];
          {
            const cur = new Date(w.start + 'T00:00:00');
            const end = new Date(w.end + 'T00:00:00');
            while (cur <= end) {
              windowDates.push(cur.toISOString().split('T')[0]);
              cur.setDate(cur.getDate() + 1);
            }
          }
          const daysHit = windowDates.filter(
            (ds) => combinedDailyQuota > 0 && (orgDailyGenNetMap.get(ds) || 0) >= combinedDailyQuota
          ).length;
          const amount = w.days < 7 ? EDGE_WEEK_INCENTIVE_AMOUNT : WEEKLY_INCENTIVE_AMOUNT;
          return { ...w, actual: wActual, monthActual: wMonthActual, quota: wQuota, hit: wQuota > 0 && wActual >= wQuota, dailyQuota: combinedDailyQuota, daysHit, amount };
        });
        const managerWeeksHit = managerWeeklyHits.filter((w) => w.hit).length;
        const managerWeeklyIncentiveTotal = managerWeeklyHits.reduce((s, w) => s + (w.hit ? w.amount : 0), 0);
        const managerMonthlyEarned = grandQuota > 0 && grandGenNet >= grandQuota;
        const managerMonthlyAmount = managerMonthlyEarned ? MONTHLY_INCENTIVE_AMOUNT : 0;
        const managerTotalIncentive = managerWeeklyIncentiveTotal + managerMonthlyAmount;

        const grandIncentive = branchDataList.reduce((s, d) => s + d.totalIncentive, 0);
        const grandIncentiveWithSnacks = grandIncentive + snacksTotal + managerTotalIncentive;

        // ════════════════════════════════════
        // BUILD EMAIL HTML
        // ════════════════════════════════════
        let html = `
          <!DOCTYPE html>
          <html lang="en">
          <head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
          <body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;">
          <div style="max-width:1100px;margin:24px auto;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.10);">

            <!-- HEADER -->
            <div style="background:linear-gradient(135deg,#0f172a 0%,#1e293b 60%,#0f4c75 100%);padding:36px 32px 28px 32px;text-align:center;">
              <div style="display:inline-block;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.15);border-radius:8px;padding:6px 18px;margin-bottom:16px;">
                <span style="color:#94a3b8;font-size:11px;font-weight:700;letter-spacing:3px;text-transform:uppercase;">MONTHLY CONSOLIDATED REPORT</span>
              </div>
              <h1 style="margin:0 0 6px 0;color:#ffffff;font-size:26px;font-weight:800;">${org.name.toUpperCase()}</h1>
              <p style="margin:0;color:#64748b;font-size:14px;">${monthLabel} • ${monthStart} — ${monthEnd}</p>
            </div>

            <div style="padding:28px 32px;">

              <!-- ══════ TABLE 1: CASH vs PURCHASE ORDERS ══════ -->
              <div style="margin-bottom:32px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                  <div style="width:4px;height:20px;background:#10b981;border-radius:2px;"></div>
                  <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Cash vs Stock Spending</span>
                </div>
                <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:16px;">
                  <div style="flex:1;min-width:140px;background:#f0fdf4;border:2px solid #86efac;border-radius:10px;padding:16px;text-align:center;">
                    <div style="font-size:10px;font-weight:700;color:#16a34a;letter-spacing:2px;text-transform:uppercase;margin-bottom:6px;">💰 Actual Cash</div>
                    <div style="font-size:22px;font-weight:900;color:#14532d;font-family:monospace;">${fmt(grandActual)}</div>
                    <div style="font-size:10px;color:#64748b;margin-top:4px;">Total Sales − Expenses</div>
                  </div>
                  <div style="flex:1;min-width:140px;background:#fef2f2;border:2px solid #fca5a5;border-radius:10px;padding:16px;text-align:center;">
                    <div style="font-size:10px;font-weight:700;color:#dc2626;letter-spacing:2px;text-transform:uppercase;margin-bottom:6px;">📦 Purchase Orders</div>
                    <div style="font-size:22px;font-weight:900;color:#991b1b;font-family:monospace;">${fmt(grandPO)}</div>
                    <div style="font-size:10px;color:#64748b;margin-top:4px;">Total Stock Spending</div>
                  </div>
                  <div style="flex:1;min-width:140px;background:${grandNet >= 0 ? '#f0fdf4' : '#fef2f2'};border:2px solid ${grandNet >= 0 ? '#10b981' : '#ef4444'};border-radius:10px;padding:16px;text-align:center;">
                    <div style="font-size:10px;font-weight:700;color:${grandNet >= 0 ? '#16a34a' : '#dc2626'};letter-spacing:2px;text-transform:uppercase;margin-bottom:6px;">📊 Net Position</div>
                    <div style="font-size:22px;font-weight:900;color:${grandNet >= 0 ? '#14532d' : '#991b1b'};font-family:monospace;">${fmt(grandNet)}</div>
                    <div style="font-size:10px;color:#64748b;margin-top:4px;">Cash − Stock Spending</div>
                  </div>
                  <div style="flex:1;min-width:140px;background:#eff6ff;border:2px solid #93c5fd;border-radius:10px;padding:16px;text-align:center;">
                    <div style="font-size:10px;font-weight:700;color:#2563eb;letter-spacing:2px;text-transform:uppercase;margin-bottom:6px;">💊 Net (w/o Generic)</div>
                    <div style="font-size:22px;font-weight:900;color:${grandNetNoBrd >= 0 ? '#1d4ed8' : '#991b1b'};font-family:monospace;">${fmt(grandNetNoBrd)}</div>
                    <div style="font-size:10px;color:#64748b;margin-top:4px;">Actual − Branded POs</div>
                  </div>
                </div>
                <!-- per-branch cash vs PO breakdown -->
                <div style="overflow-x:auto;border-radius:10px;border:1px solid #e2e8f0;">
                  <table style="width:100%;border-collapse:collapse;font-size:12px;">
                    <thead>
                      <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                        <th style="padding:9px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Branch</th>
                        <th style="padding:9px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;background:#064e3b;color:#34d399;">Actual Cash</th>
                        <th style="padding:9px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Purchase Orders</th>
                        <th style="padding:9px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Net</th>
                        <th style="padding:9px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;background:#1e3a5f;color:#93c5fd;">Branded POs</th>
                        <th style="padding:9px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;background:#1e3a5f;color:#93c5fd;">Net (w/o Generic)</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${branchDataList.map((d, i) => {
                        const net = d.actual - d.poTotal;
                        const netNoBrd = d.actual - d.poBrd;
                        const rowBg = i % 2 === 0 ? '#ffffff' : '#f8fafc';
                        return `<tr style="background:${rowBg};border-bottom:1px solid #f1f5f9;">
                          <td style="padding:9px 12px;font-weight:700;color:#1e293b;">${d.branch.branch_name}</td>
                          <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:800;color:#16a34a;background:#f0fdf4;">${fmt(d.actual)}</td>
                          <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#dc2626;">${d.poTotal > 0 ? fmt(d.poTotal) : '—'}</td>
                          <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:700;color:${net >= 0 ? '#16a34a' : '#dc2626'};">${fmt(net)}</td>
                          <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#93c5fd;">${d.poBrd > 0 ? fmt(d.poBrd) : '—'}</td>
                          <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:800;color:${netNoBrd >= 0 ? '#60a5fa' : '#dc2626'};background:#eff6ff;">${fmt(netNoBrd)}</td>
                        </tr>`;
                      }).join('')}
                      <tr style="background:#1e293b;">
                        <td style="padding:10px 12px;font-weight:900;color:#fff;font-size:11px;text-transform:uppercase;letter-spacing:1px;">TOTAL</td>
                        <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:900;color:#34d399;background:#064e3b;">${fmt(grandActual)}</td>
                        <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:800;color:#fca5a5;">${grandPO > 0 ? fmt(grandPO) : '—'}</td>
                        <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:900;color:${grandNet >= 0 ? '#34d399' : '#fca5a5'};">${fmt(grandNet)}</td>
                        <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:800;color:#93c5fd;">${grandPoBrd > 0 ? fmt(grandPoBrd) : '—'}</td>
                        <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:900;color:${grandNetNoBrd >= 0 ? '#60a5fa' : '#fca5a5'};background:#1e3a5f;">${fmt(grandNetNoBrd)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              <!-- ══════ TABLE 2: BRANCH MONTHLY SUMMARY ══════ -->
              <div style="margin-bottom:32px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                  <div style="width:4px;height:20px;background:#6366f1;border-radius:2px;"></div>
                  <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Monthly Branch Summary</span>
                </div>
                <div style="overflow-x:auto;border-radius:10px;border:1px solid #e2e8f0;">
                  <table style="width:100%;border-collapse:collapse;font-size:12px;min-width:900px;">
                    <thead>
                      <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Branch</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Generic</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Branded</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Discount</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Total Sales</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Expenses</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;background:#064e3b;color:#34d399;">Actual</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Generic Quota</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:center;">Generic %</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Users</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${branchDataList.map((d, i) => {
                        const genericNet = d.gen - d.disc;
                        const pct = d.quota > 0 ? (genericNet / d.quota) * 100 : 0;
                        const pctColor = pct >= 100 ? '#16a34a' : pct >= 75 ? '#d97706' : '#dc2626';
                        const rowBg = i % 2 === 0 ? '#ffffff' : '#f8fafc';
                        return `<tr style="background:${rowBg};border-bottom:1px solid #f1f5f9;">
                          <td style="padding:10px 12px;font-weight:700;color:#1e293b;">${d.branch.branch_name}</td>
                          <td style="padding:10px 12px;text-align:right;font-family:monospace;color:#3b82f6;">${fmt(d.gen)}</td>
                          <td style="padding:10px 12px;text-align:right;font-family:monospace;color:#9333ea;">${fmt(d.brd)}</td>
                          <td style="padding:10px 12px;text-align:right;font-family:monospace;color:#e11d48;">${d.disc > 0 ? '- ' + fmt(d.disc) : '—'}</td>
                          <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:700;color:#111827;">${fmt(d.totalSales)}</td>
                          <td style="padding:10px 12px;text-align:right;font-family:monospace;color:#dc2626;">${d.totalExp > 0 ? '- ' + fmt(d.totalExp) : '—'}</td>
                          <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:900;color:#16a34a;background:#f0fdf4;">${fmt(d.actual)}</td>
                          <td style="padding:10px 12px;text-align:right;font-family:monospace;color:#64748b;">${d.quota > 0 ? fmt(d.quota) : '—'}</td>
                          <td style="padding:10px 12px;text-align:center;font-weight:700;color:${d.quota > 0 ? pctColor : '#94a3b8'};">${d.quota > 0 ? pct.toFixed(1) + '%' : '—'}</td>
                          <td style="padding:10px 12px;color:#374151;font-size:11px;">${d.users.length > 0 ? d.users.join(', ') : '—'}</td>
                        </tr>`;
                      }).join('')}
                      <tr style="background:#1e293b;border-top:2px solid #475569;">
                        <td style="padding:11px 12px;font-weight:900;color:#fff;font-size:11px;text-transform:uppercase;letter-spacing:1px;">TOTAL</td>
                        <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#93c5fd;">${fmt(grandGen)}</td>
                        <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#c4b5fd;">${fmt(grandBrd)}</td>
                        <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#fca5a5;">${grandDisc > 0 ? '- ' + fmt(grandDisc) : '—'}</td>
                        <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#fff;">${fmt(grandTotal)}</td>
                        <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#fca5a5;">${grandExp > 0 ? '- ' + fmt(grandExp) : '—'}</td>
                        <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:900;color:#34d399;background:#064e3b;">${fmt(grandActual)}</td>
                        <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#94a3b8;">${grandQuota > 0 ? fmt(grandQuota) : '—'}</td>
                        <td style="padding:11px 12px;text-align:center;font-weight:800;color:${grandQuota > 0 ? (grandPct >= 100 ? '#34d399' : grandPct >= 75 ? '#fcd34d' : '#fca5a5') : '#94a3b8'};">${grandQuota > 0 ? grandPct.toFixed(1) + '%' : '—'}</td>
                        <td></td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              <!-- ══════ TABLE 3: PURCHASE ORDERS PER BRANCH PER SUPPLIER ══════ -->
              <div style="margin-bottom:16px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                  <div style="width:4px;height:20px;background:#f97316;border-radius:2px;"></div>
                  <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Purchase Orders by Branch & Supplier</span>
                </div>
                <div style="overflow-x:auto;border-radius:10px;border:1px solid #fed7aa;">
                  <table style="width:100%;border-collapse:collapse;font-size:12px;">
                    <thead>
                      <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Branch</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Supplier</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:center;"># POs</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Generic</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Branded</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${branchDataList.map((d) => {
                        if (d.poBySupplier.size === 0) return '';
                        const suppliers = Array.from(d.poBySupplier.entries())
                          .map(([sup, v]) => ({ sup, ...v }))
                          .sort((a, b) => b.total - a.total);
                        const branchPOTotal = suppliers.reduce((s, r) => s + r.total, 0);
                        return suppliers.map((s, i) => `
                          <tr style="background:${i % 2 === 0 ? '#fff7ed' : '#ffffff'};border-bottom:1px solid #fed7aa;">
                            <td style="padding:9px 12px;font-weight:${i === 0 ? '700' : '400'};color:${i === 0 ? '#1e293b' : '#94a3b8'};">${i === 0 ? d.branch.branch_name : ''}</td>
                            <td style="padding:9px 12px;font-weight:600;color:#111827;">${s.sup}</td>
                            <td style="padding:9px 12px;text-align:center;color:#64748b;">${s.count}</td>
                            <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#3b82f6;">${s.generic > 0 ? fmt(s.generic) : '—'}</td>
                            <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#9333ea;">${s.branded > 0 ? fmt(s.branded) : '—'}</td>
                            <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:700;color:#f97316;">${fmt(s.total)}</td>
                          </tr>
                        `).join('') + `
                          <tr style="background:#fff3e0;border-bottom:2px solid #fdba74;">
                            <td style="padding:8px 12px;font-weight:800;color:#ea580c;font-size:10px;text-transform:uppercase;" colspan="2">${d.branch.branch_name} — Subtotal</td>
                            <td style="padding:8px 12px;text-align:center;color:#64748b;font-weight:700;">${suppliers.reduce((s, r) => s + r.count, 0)}</td>
                            <td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:700;color:#3b82f6;">${fmt(suppliers.reduce((s, r) => s + r.generic, 0))}</td>
                            <td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:700;color:#9333ea;">${fmt(suppliers.reduce((s, r) => s + r.branded, 0))}</td>
                            <td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:800;color:#ea580c;">${fmt(branchPOTotal)}</td>
                          </tr>
                        `;
                      }).join('')}
                      <tr style="background:#1e293b;">
                        <td colspan="5" style="padding:10px 12px;font-weight:900;color:#fff;font-size:11px;text-transform:uppercase;letter-spacing:1px;">GRAND TOTAL</td>
                        <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:900;color:#fb923c;">${fmt(grandPO)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

            </div>

              <!-- ══════ TABLE 4: PHARMACY ASSISTANT PERFORMANCE ══════ -->
              <div style="margin-bottom:16px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                  <div style="width:4px;height:20px;background:#8b5cf6;border-radius:2px;"></div>
                  <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Pharmacy Assistant Performance</span>
                </div>
                <div style="overflow-x:auto;border-radius:10px;border:1px solid #e9d5ff;">
                  <table style="width:100%;border-collapse:collapse;font-size:12px;">
                    <thead>
                      <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Branch</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Pharmacy Assistant</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:center;"># Orders</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Total Sales</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:center;">% of Branch</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:center;">Rank</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${branchDataList.map((d) => {
                        if (!d.paRows || d.paRows.length === 0) return `
                          <tr style="background:#faf5ff;border-bottom:1px solid #e9d5ff;">
                            <td style="padding:9px 12px;font-weight:700;color:#1e293b;">${d.branch.branch_name}</td>
                            <td colspan="5" style="padding:9px 12px;color:#94a3b8;font-style:italic;">No orders recorded</td>
                          </tr>`;
                        return d.paRows.map((r, i) => {
                          const barPct = Math.min(r.pct, 100);
                          const rankEmoji = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `#${i + 1}`;
                          const rowBg = i % 2 === 0 ? '#faf5ff' : '#ffffff';
                          return `<tr style="background:${rowBg};border-bottom:1px solid #e9d5ff;">
                            <td style="padding:9px 12px;font-weight:${i === 0 ? '700' : '400'};color:${i === 0 ? '#1e293b' : '#94a3b8'};">${i === 0 ? d.branch.branch_name : ''}</td>
                            <td style="padding:9px 12px;font-weight:600;color:#111827;">${r.pa}</td>
                            <td style="padding:9px 12px;text-align:center;color:#64748b;">${r.orders}</td>
                            <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:700;color:#7c3aed;">${fmt(r.total)}</td>
                            <td style="padding:9px 12px;text-align:center;">
                              <div style="display:flex;align-items:center;gap:6px;">
                                <div style="flex:1;background:#ede9fe;border-radius:99px;height:6px;min-width:60px;">
                                  <div style="background:#7c3aed;height:6px;border-radius:99px;width:${barPct}%;"></div>
                                </div>
                                <span style="font-weight:700;color:#7c3aed;font-size:11px;white-space:nowrap;">${r.pct.toFixed(1)}%</span>
                              </div>
                            </td>
                            <td style="padding:9px 12px;text-align:center;font-size:14px;">${rankEmoji}</td>
                          </tr>`;
                        }).join('') + `
                          <tr style="background:#ede9fe;border-bottom:2px solid #c4b5fd;">
                            <td style="padding:8px 12px;font-weight:800;color:#6d28d9;font-size:10px;text-transform:uppercase;" colspan="2">${d.branch.branch_name} — Branch Total</td>
                            <td style="padding:8px 12px;text-align:center;font-weight:700;color:#6d28d9;">${d.paRows.reduce((s, r) => s + r.orders, 0)}</td>
                            <td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:800;color:#6d28d9;">${fmt(d.paRows.reduce((s, r) => s + r.total, 0))}</td>
                            <td style="padding:8px 12px;text-align:center;font-weight:700;color:#6d28d9;">100%</td>
                            <td></td>
                          </tr>`;
                      }).join('')}
                    </tbody>
                  </table>
                </div>
              </div>

              <!-- ══════ TABLE 5: DISCOUNTS BY BRANCH & USER (BULK DISCOUNT WATCH) ══════ -->
              <div style="margin-bottom:16px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                  <div style="width:4px;height:20px;background:#e11d48;border-radius:2px;"></div>
                  <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Discounts by Branch & User</span>
                </div>
                <div style="overflow-x:auto;border-radius:10px;border:1px solid #fecdd3;">
                  <table style="width:100%;border-collapse:collapse;font-size:12px;">
                    <thead>
                      <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Branch</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">User</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:center;"># Discounted Orders</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Total Discount</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Avg / Order</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:center;">Flag</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${branchDataList.map((d) => {
                        if (!d.discountRows || d.discountRows.length === 0) return `
                          <tr style="background:#fff1f2;border-bottom:1px solid #fecdd3;">
                            <td style="padding:9px 12px;font-weight:700;color:#1e293b;">${d.branch.branch_name}</td>
                            <td colspan="5" style="padding:9px 12px;color:#94a3b8;font-style:italic;">No discounted orders</td>
                          </tr>`;
                        return d.discountRows.map((r, i) => {
                          const rowBg = r.flagged ? '#fee2e2' : (i % 2 === 0 ? '#fff1f2' : '#ffffff');
                          return `<tr style="background:${rowBg};border-bottom:1px solid #fecdd3;">
                            <td style="padding:9px 12px;font-weight:${i === 0 ? '700' : '400'};color:${i === 0 ? '#1e293b' : '#94a3b8'};">${i === 0 ? d.branch.branch_name : ''}</td>
                            <td style="padding:9px 12px;font-weight:600;color:#111827;">${r.user}</td>
                            <td style="padding:9px 12px;text-align:center;font-weight:${r.flagged ? '800' : '400'};color:${r.flagged ? '#dc2626' : '#64748b'};">${r.orders}</td>
                            <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:700;color:#e11d48;">${fmt(r.totalDiscount)}</td>
                            <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#64748b;">${fmt(r.avgDiscount)}</td>
                            <td style="padding:9px 12px;text-align:center;font-size:12px;">${r.flagged ? '⚠️ Review' : ''}</td>
                          </tr>`;
                        }).join('') + `
                          <tr style="background:#fecaca;border-bottom:2px solid #fca5a5;">
                            <td style="padding:8px 12px;font-weight:800;color:#991b1b;font-size:10px;text-transform:uppercase;" colspan="2">${d.branch.branch_name} — Branch Total</td>
                            <td style="padding:8px 12px;text-align:center;font-weight:700;color:#991b1b;">${d.discountRows.reduce((s, r) => s + r.orders, 0)}</td>
                            <td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:800;color:#991b1b;">${fmt(d.discountRows.reduce((s, r) => s + r.totalDiscount, 0))}</td>
                            <td></td>
                            <td></td>
                          </tr>`;
                      }).join('')}
                    </tbody>
                  </table>
                </div>
                <p style="margin:8px 2px 0 2px;color:#94a3b8;font-size:10px;line-height:1.5;">⚠️ <strong>Review</strong> = 5+ discounted orders by one user at one branch this month — check for order-splitting to unlock discount thresholds. Figures here come from each order's own <code>discount_total</code>, which may differ from the "Discount" total in the Branch Summary table above (that one is manually entered per day by whoever files the daily report).</p>
              </div>

              <!-- ══════ TABLE 6: QUOTA REPORT ══════ -->
              <div style="margin-bottom:16px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                  <div style="width:4px;height:20px;background:#f59e0b;border-radius:2px;"></div>
                  <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Quota Report</span>
                </div>
                <div style="overflow-x:auto;border-radius:10px;border:1px solid #fde68a;">
                  <table style="width:100%;border-collapse:collapse;font-size:12px;">
                    <thead>
                      <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Branch</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Quota</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Monthly Sales</th>
                        <th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:center;">% of Quota</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${branchDataList.map((d, i) => {
                        const genNet = d.gen - d.disc;
                        const pct = d.quota > 0 ? (genNet / d.quota) * 100 : 0;
                        const barPct = Math.min(Math.max(pct, 0), 100);
                        const barColor = pct >= 100 ? '#16a34a' : pct >= 75 ? '#d97706' : '#dc2626';
                        const rowBg = i % 2 === 0 ? '#ffffff' : '#f8fafc';
                        return `<tr style="background:${rowBg};border-bottom:1px solid #f1f5f9;">
                          <td style="padding:10px 12px;font-weight:700;color:#1e293b;">${d.branch.branch_name}</td>
                          <td style="padding:10px 12px;text-align:right;font-family:monospace;color:#64748b;">${d.quota > 0 ? fmt(d.quota) : '—'}</td>
                          <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:700;color:#111827;">${fmt(genNet)}</td>
                          <td style="padding:10px 12px;text-align:center;">
                            <div style="display:flex;align-items:center;gap:6px;">
                              <div style="flex:1;background:#fef3c7;border-radius:99px;height:6px;min-width:60px;">
                                <div style="background:${barColor};height:6px;border-radius:99px;width:${barPct}%;"></div>
                              </div>
                              <span style="font-weight:700;color:${barColor};font-size:11px;white-space:nowrap;">${d.quota > 0 ? pct.toFixed(1) + '%' : '—'}</span>
                            </div>
                          </td>
                        </tr>`;
                      }).join('')}
                      <tr style="background:#fef3c7;border-top:2px solid #f59e0b;border-bottom:2px solid #f59e0b;">
                        <td style="padding:11px 12px;font-weight:900;color:#92400e;font-size:11px;text-transform:uppercase;letter-spacing:1px;">👔 Manager</td>
                        <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#92400e;">${grandQuota > 0 ? fmt(grandQuota) : '—'}</td>
                        <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:900;color:#92400e;">${fmt(grandGenNet)}</td>
                        <td style="padding:11px 12px;text-align:center;font-weight:900;color:${grandQuota > 0 ? (grandPct >= 100 ? '#16a34a' : grandPct >= 75 ? '#d97706' : '#dc2626') : '#94a3b8'};">${grandQuota > 0 ? grandPct.toFixed(1) + '%' : '—'}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p style="margin:8px 2px 0 2px;color:#94a3b8;font-size:10px;line-height:1.5;">Quota = daily generic quota × ${monthDates.length} days in ${monthLabel}. Monthly Sales = generic sales net of discount, same basis as the Branch Summary table above. <strong>Manager</strong> is the combined total across all non-office branches — Marvin's overall target for the month.</p>
              </div>

              <!-- ══════ TABLE 7: INCENTIVE TRACKER ══════ -->
              <div style="margin-bottom:16px;">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;">
                  <div style="width:4px;height:20px;background:#14b8a6;border-radius:2px;"></div>
                  <span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">Incentive Tracker</span>
                </div>
                <div style="overflow-x:auto;border-radius:10px;border:1px solid #99f6e4;">
                  <table style="width:100%;border-collapse:collapse;font-size:12px;">
                    <thead>
                      <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                        <th style="padding:10px 8px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">Branch</th>
                        <th style="padding:10px 8px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Daily Quota</th>
                        <th style="padding:10px 8px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;">Wk Quota</th>
                        ${Array.from({ length: 6 }).map((_, wi) => {
                          const w = weekWindows[wi];
                          if (!w) return `<th style="padding:8px 5px;font-size:9px;font-weight:700;letter-spacing:0.5px;text-transform:uppercase;text-align:center;color:#475569;">—</th>`;
                          return `<th style="padding:8px 5px;font-size:9px;font-weight:700;letter-spacing:0.5px;text-transform:uppercase;text-align:center;">Wk ${wi + 1}<br><span style="font-weight:500;text-transform:none;letter-spacing:0;font-size:8px;color:#94a3b8;">${fmtWeekRange(w)}</span></th>`;
                        }).join('')}
                        <th style="padding:10px 8px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:center;">Monthly (Actual vs Quota)</th>
                        <th style="padding:10px 8px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:right;background:#134e4a;color:#5eead4;">Total Incentive</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${branchDataList.map((d, i) => {
                        const rowBg = i % 2 === 0 ? '#ffffff' : '#f8fafc';
                        const weeklyQuotaRef = Number(d.branch.daily_generic_quota || 0) * 7;
                        const weekCells = Array.from({ length: 6 }).map((_, wi) => {
                          const w = d.weeklyHits[wi];
                          if (!w) return `<td style="padding:8px 5px;text-align:center;background:#f8fafc;color:#cbd5e1;font-family:monospace;font-size:10px;">—</td>`;
                          const bg = w.hit ? '#dcfce7' : '#ffffff';
                          const txt = w.hit ? '#166534' : '#64748b';
                          // Both of these are edge-week-only: a full week's days-included is always
                          // 7/7 (not worth stating) and its whole-week total always equals the first
                          // number anyway, so a full week renders as just the amount + hit line.
                          const includedSuffix = w.days < 7
                            ? ` <span style="font-size:8px;font-weight:400;color:${txt};">(${w.days}/7)</span>`
                            : '';
                          const wholeWeekLine = w.days < 7
                            ? `<br><span style="font-size:8px;font-weight:500;color:${txt};">${fmt(w.actual)} wk total</span>`
                            : '';
                          return `<td style="padding:8px 5px;text-align:center;background:${bg};color:${txt};font-family:monospace;font-size:10px;font-weight:${w.hit ? '800' : '400'};" title="Full week ${w.realStart} to ${w.realEnd} — quota ${fmt(w.quota)} — +${fmt(w.amount)} if hit">${fmt(w.monthActual)}${includedSuffix}${wholeWeekLine}<br><span style="font-size:8px;font-weight:500;color:${w.hit ? '#166534' : '#94a3b8'};">${w.daysHit}/${w.days} hit</span></td>`;
                        }).join('');
                        const genNet = d.gen - d.disc;
                        const monthColor = d.monthlyIncentiveEarned ? '#16a34a' : '#dc2626';
                        return `<tr style="background:${rowBg};border-bottom:1px solid #f1f5f9;">
                          <td style="padding:10px 8px;font-weight:700;color:#1e293b;">${d.branch.branch_name}</td>
                          <td style="padding:10px 8px;text-align:right;font-family:monospace;color:#64748b;font-size:11px;">${fmt(Number(d.branch.daily_generic_quota || 0))}</td>
                          <td style="padding:10px 8px;text-align:right;font-family:monospace;color:#64748b;font-size:11px;">${fmt(weeklyQuotaRef)}</td>
                          ${weekCells}
                          <td style="padding:10px 8px;text-align:center;font-size:11px;font-weight:700;color:${monthColor};white-space:nowrap;">${fmt(genNet)} / ${fmt(d.quota)}</td>
                          <td style="padding:10px 8px;text-align:right;font-family:monospace;font-weight:900;color:#0f766e;background:#f0fdfa;">${fmt(d.totalIncentive)}</td>
                        </tr>${(['AM', 'PM', 'WHOLE'] as const).filter((k) => (k === 'AM' && d.hasAM) || (k === 'PM' && d.hasPM) || (k === 'WHOLE' && d.hasWhole)).map((typeKey) => {
                          const fmtShort = (n: number) => n.toLocaleString('en-PH', { maximumFractionDigits: 0 });
                          const label = typeKey === 'WHOLE' ? 'Whole Day' : typeKey;
                          const weekTds = Array.from({ length: 6 }).map((_, wi) => {
                            const bucket = d.shiftBreakdown[wi]?.[typeKey];
                            if (!bucket || bucket.entries.length === 0) return `<td style="padding:5px;text-align:center;background:#f8fafc;color:#cbd5e1;font-family:monospace;font-size:9px;">—</td>`;
                            const weekHit = bucket.quota > 0 && bucket.total >= bucket.quota;
                            const bg = bucket.quota > 0 ? (weekHit ? '#dcfce7' : '#ffffff') : '#f8fafc';
                            const totalColor = bucket.quota > 0 ? (weekHit ? '#166534' : '#64748b') : '#64748b';
                            const entryList = bucket.entries.map((en) => {
                              const shortDate = new Date(en.date + 'T00:00:00').toLocaleDateString('en-US', { month: 'numeric', day: 'numeric' });
                              const mark = en.dayQuota > 0 ? (en.hit ? ' ✓' : ' ✗') : '';
                              const lineColor = en.dayQuota > 0 ? (en.hit ? '#16a34a' : '#94a3b8') : '#94a3b8';
                              return `<div style="color:${lineColor};text-align:left;">${shortDate} ${en.name} ${en.timeIn}–${en.timeOut}: ${fmtShort(en.amount)}${mark}</div>`;
                            }).join('');
                            return `<td style="padding:5px;text-align:center;background:${bg};font-family:monospace;font-size:9px;"><strong style="color:${totalColor};">${fmt(bucket.total)}</strong><div style="font-size:7px;color:#94a3b8;">${bucket.daysHit}/${bucket.daysTotal} hit</div><div style="margin-top:2px;font-size:8px;line-height:1.4;">${entryList}</div></td>`;
                          }).join('');
                          const mo = d.monthlyByType[typeKey];
                          const moHit = mo.quota > 0 && mo.total >= mo.quota;
                          const moColor = mo.quota > 0 ? (moHit ? '#16a34a' : '#dc2626') : '#64748b';
                          const incentiveList = (d.monthlyIncentiveByType[typeKey] || []).map((p) => {
                            const dates = p.hitDates.map((dt) => new Date(dt + 'T00:00:00').toLocaleDateString('en-US', { month: 'numeric', day: 'numeric' })).join(', ');
                            return `<div>${p.name}: ${fmt(p.hitDates.length * SHIFT_DAY_INCENTIVE_AMOUNT)}<br><span style="color:#5eead4;">(${dates})</span></div>`;
                          }).join('');
                          return `<tr style="background:#f8fafc;border-bottom:1px solid #f1f5f9;">
                            <td style="padding:5px 8px 5px 20px;color:#64748b;font-size:10px;font-style:italic;">↳ ${label}</td>
                            <td style="padding:5px 8px;text-align:right;color:#cbd5e1;font-size:10px;">—</td>
                            <td style="padding:5px 8px;text-align:right;color:#cbd5e1;font-size:10px;">—</td>
                            ${weekTds}
                            <td style="padding:5px 8px;text-align:center;font-family:monospace;font-size:10px;font-weight:${mo.quota > 0 ? '700' : '400'};color:${moColor};white-space:nowrap;">${fmt(mo.total)}${mo.quota > 0 ? ' / ' + fmt(mo.quota) : ''}</td>
                            <td style="padding:5px 8px;text-align:left;font-size:9px;color:#0f766e;background:#f0fdfa;">${incentiveList || '—'}</td>
                          </tr>`;
                        }).join('')}`;
                      }).join('')}
                      <tr style="background:#fef3c7;border-top:2px solid #f59e0b;border-bottom:2px solid #f59e0b;">
                        <td style="padding:11px 8px;font-weight:900;color:#92400e;font-size:11px;text-transform:uppercase;letter-spacing:1px;">👔 Manager</td>
                        <td style="padding:11px 8px;text-align:right;font-family:monospace;font-weight:700;color:#92400e;font-size:11px;">${fmt(combinedDailyQuota)}</td>
                        <td style="padding:11px 8px;text-align:right;font-family:monospace;font-weight:700;color:#92400e;font-size:11px;">${fmt(branchDataList.reduce((s, d) => s + Number(d.branch.daily_generic_quota || 0) * 7, 0))}</td>
                        ${Array.from({ length: 6 }).map((_, wi) => {
                          const w = managerWeeklyHits[wi];
                          if (!w) return `<td style="padding:8px 5px;text-align:center;background:#fffbeb;color:#fde68a;font-family:monospace;font-size:10px;">—</td>`;
                          const bg = w.hit ? '#fde68a' : '#fffbeb';
                          const txt = w.hit ? '#92400e' : '#a16207';
                          const includedSuffix = w.days < 7
                            ? ` <span style="font-size:8px;font-weight:400;color:${txt};">(${w.days}/7)</span>`
                            : '';
                          const wholeWeekLine = w.days < 7
                            ? `<br><span style="font-size:8px;font-weight:500;color:${txt};">${fmt(w.actual)} wk total</span>`
                            : '';
                          return `<td style="padding:8px 5px;text-align:center;background:${bg};color:${txt};font-family:monospace;font-size:10px;font-weight:${w.hit ? '800' : '400'};" title="Full week ${w.realStart} to ${w.realEnd} — quota ${fmt(w.quota)} — +${fmt(w.amount)} if hit">${fmt(w.monthActual)}${includedSuffix}${wholeWeekLine}<br><span style="font-size:8px;font-weight:500;color:${w.hit ? '#92400e' : '#a16207'};">${w.daysHit}/${w.days} hit</span></td>`;
                        }).join('')}
                        <td style="padding:11px 8px;text-align:center;font-size:11px;font-weight:800;color:${managerMonthlyEarned ? '#166534' : '#dc2626'};white-space:nowrap;">${fmt(grandGenNet)} / ${fmt(grandQuota)}</td>
                        <td style="padding:11px 8px;text-align:right;font-family:monospace;font-weight:900;color:#92400e;background:#fde68a;">${fmt(managerTotalIncentive)}</td>
                      </tr>
                      <tr style="background:#fef9c3;border-top:2px solid #eab308;border-bottom:1px solid #eab308;">
                        <td style="padding:10px 8px;font-weight:800;color:#854d0e;">🍿 Snacks Budget</td>
                        <td colspan="9" style="padding:10px 8px;color:#a16207;font-size:11px;">Flat ₱${SNACKS_WEEKLY_BUDGET}/week × ${weekWindows.length} weeks — not performance-based</td>
                        <td style="padding:10px 8px;text-align:right;font-family:monospace;font-weight:900;color:#854d0e;background:#fef08a;">${fmt(snacksTotal)}</td>
                      </tr>
                      <tr style="background:#1e293b;">
                        <td colspan="10" style="padding:12px;font-weight:900;color:#fff;font-size:12px;text-transform:uppercase;letter-spacing:1px;">💵 Total To Give Out</td>
                        <td style="padding:12px;text-align:right;font-family:monospace;font-weight:900;font-size:14px;color:#5eead4;background:#134e4a;">${fmt(grandIncentiveWithSnacks)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p style="margin:8px 2px 0 2px;color:#94a3b8;font-size:10px;line-height:1.5;">Daily Quota = each branch's own daily generic-net target. Wk Quota column = the standard 7-day reference (daily quota × 7). Every week — including Wk 1 or the last week when the month doesn't start/end on a Sun/Sat — is checked against its FULL real Sun–Sat week's sales, even the day or two that spill into the adjacent month (hover a cell for the exact range); only the date shown under each week's label stays clipped to ${monthLabel}, so the label itself never shows a previous/next-month date even though the underlying check does look at those days. Green cell = that week's generic-net sales met its (always full, never prorated) quota → +₱${WEEKLY_INCENTIVE_AMOUNT} for a full 7-day week, or +₱${EDGE_WEEK_INCENTIVE_AMOUNT} for a partial edge week (Wk 1 or the last week, whichever this month only shows part of) — its other half is that same real week's remaining days, credited the same way in the adjacent month's report, so a fully-hit split week still nets a full ₱${WEEKLY_INCENTIVE_AMOUNT} across both reports (hover a cell for its exact payout). Each week cell shows the generic-net sales for just the days that fall in this month's report; for a split week (Wk 1 or the last week, whichever this month only shows part of), a "(x/7)" next to it says how many of that real week's 7 days that is, plus a "wk total" line below with the full real week's total. A full week shows neither — it's trivially all 7 days already. Every cell ends with "x hit" out of however many days this month's report actually shows for that week (3 of 3, not 3 of 7, for a week that's only in this report for 3 days) — it's about this month's own days, same scope as the amount above it, not the full real week used for the quota/payout check. Quota itself isn't repeated per cell — see the Daily Quota / Wk Quota columns for that. Monthly (Actual vs Quota) uses the same figures as the Quota Report table; green text = the month's quota was met → +₱${MONTHLY_INCENTIVE_AMOUNT}. Snacks is a flat ₱${SNACKS_WEEKLY_BUDGET}/week budget regardless of performance. <strong>Manager</strong> uses combined totals across every branch — including its own days-hit, tested against the combined daily quota — same "whole operation" logic as the Quota Report's Manager row. <strong>The peso amounts are constants near the top of this report block</strong> — adjust them there if they're not right. <em>Italic ↳ rows</em> under a branch break down AM / PM / Whole Day shifts (only whichever ones actually happened at that branch this month). AM/PM splitting only applies to branches with "is_multi_shift" set to true on the branches table — everything else always classifies as Whole Day regardless of how many people place orders there in a day, so a manager or auditor stepping in alongside the regular staff doesn't get mistaken for a second shift. For a multi-shift branch, a day with exactly 2 qualifying people (more than one order that day) splits into earlier-starting = AM (40% of that branch's daily quota) and later-starting = PM (60%); exactly 1 qualifying person = Whole Day (100%); 3+ in one day has no defined split, so it's left out of the quota totals entirely rather than guessing. Each entry shows that person's actual first/last order time for that specific day, not an average. Total Incentive on a shift row is +₱${SHIFT_DAY_INCENTIVE_AMOUNT} per person per day THIS MONTH they hit their assigned quota — listed per person with the exact dates, separate from the branch's own weekly/monthly incentive above it.</p>
              </div>

            </div>

            <div style="padding:24px 32px;text-align:center;border-top:1px solid #e2e8f0;">
              <p style="margin:0 0 4px 0;color:#94a3b8;font-size:11px;font-weight:600;letter-spacing:1px;">ECONO PHARMA TRADING</p>
              <p style="margin:0;color:#cbd5e1;font-size:10px;">Generated automatically • ${new Date().toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}</p>
            </div>
          </div></body></html>
        `;

        try {
          await resend.emails.send({
            from: 'Econo Drugstore <stock@alerts.econo-pos.com>',
            to: emailList,
            subject: `📦 Monthly Branch Report - ${monthLabel} | ${org.name}`,
            html,
          });
          console.log(`✅ Drugstore monthly email sent to ${emailList.join(', ')} (${org.name})`);
        } catch (err: any) {
          console.error(`❌ Drugstore monthly email failed for ${org.name}:`, err);
        }
      } // end org loop

      return NextResponse.json({ success: true, message: `Drugstore monthly email sent for ${monthLabel}` });
    }

    // ==================== WEEKLY EMAIL REPORT (8:30PM SAT) - OFFICE BRANCHES ====================
    if (type === 'WEEKLY_EMAIL') {
      console.log(
        '📧 Starting Weekly Email Report (8:30PM SAT) - Office Branches Only'
      );

      const { data: weeklyOrgs } = await supabaseAdmin
        .from('organizations')
        .select('id, name, owner_email')
        .not('owner_email', 'is', null);

      // Compute the week range: Sunday → Saturday ending today (PHT)
      const todayDate = new Date(todayPHT);
      const dayOfWeek = todayDate.getDay(); // 6 = Saturday
      const saturdayDate = new Date(todayDate);
      const sundayDate = new Date(todayDate);
      sundayDate.setDate(todayDate.getDate() - dayOfWeek);
      const weekDates: string[] = [];
      for (let i = 0; i < 7; i++) {
        const d = new Date(sundayDate);
        d.setDate(sundayDate.getDate() + i);
        weekDates.push(d.toISOString().split('T')[0]);
      }
      const weekStart = weekDates[0];
      const weekEnd = weekDates[6];

      for (const org of weeklyOrgs || []) {
        if (!org.owner_email) continue;

        // Only office branches, exclude test environments
        const { data: officeBranchesRaw } = await supabaseAdmin
          .from('branches')
          .select('*')
          .eq('org_id', org.id)
          .eq('is_office_use', true);

        const officeBranches = (officeBranchesRaw || []).filter(
          (b: any) => b.test_env !== true
        );

        if (!officeBranches || officeBranches.length === 0) {
          console.log(
            `⏭️ ${org.name} has no office branches, skipping weekly email`
          );
          continue;
        }

        let emailHtml = `
          <div style="font-family: Arial, sans-serif; max-width: 1000px; margin: 0 auto; padding: 30px; background: #0f172a; color: #e2e8f0;">
            <h1 style="color: #a855f7; text-align: center; margin-bottom: 4px;">📅 Weekly Report</h1>
            <p style="text-align:center; color:#64748b; margin:0 0 4px 0; font-size:16px;">${org.name}</p>
            <p style="text-align:center; color:#94a3b8; margin:0 0 24px 0; font-size:14px;">${weekStart} — ${weekEnd}</p>
            <hr style="border: 1px solid #334155; margin-bottom: 30px;">
        `;

        for (const b of officeBranches) {
          // ── Fetch all data for this branch for the week ──
          const [
            { data: reportsData },
            { data: ordersData },
            { data: paymentsData },
            { data: expensesData },
            { data: profilesData },
            { data: purchaseOrdersData },
          ] = await Promise.all([
            supabaseAdmin
              .from('daily_reports')
              .select('*')
              .eq('branch_id', b.id)
              .in('report_date', weekDates),

            supabaseAdmin
              .from('orders')
              .select(
                'id, total_amount, generic_amt, branded_amt, discount_total, client_name, created_date_pht, agent, order_number, dr_number'
              )
              .eq('branch_id', b.id)
              .in('created_date_pht', weekDates),

            supabaseAdmin
              .from('daily_payments')
              .select(
                // * = every payment column (incl. created_by for "Input By") without failing if a column is renamed
                `
                *,
                orders ( id, order_number, dr_number, client_name, agent, generic_amt, branded_amt, discount_total, total_amount )
              `
              )
              .eq('branch_id', b.id)
              .in('report_date', weekDates),

            supabaseAdmin
              .from('daily_expenses')
              .select('amount, report_date')
              .eq('branch_id', b.id)
              .in('report_date', weekDates),

            supabaseAdmin
              .from('profiles')
              .select('full_name, agent_weekly_quota')
              .not('agent_weekly_quota', 'is', null)
              .gt('agent_weekly_quota', 0),

            supabaseAdmin
              .from('purchase_orders')
              .select('id, supplier_name, po_number, invoice_id, total_amount, generic_amt, branded_amt, created_date_pht, status, is_checked, notes, created_by')
              .eq('branch_id', b.id)
              .in('created_date_pht', weekDates)
              .order('created_date_pht', { ascending: true }),
          ]);

          // ── Office account lookup ──
          // Includes clients from this week's PAYMENTS too, so a payment on an older office-account
          // order (an "Others" order from a previous week) is still recognised and excluded.
          const clientNames = [
            ...new Set([
              ...(ordersData || []).map((o: any) => o.client_name).filter(Boolean),
              ...(paymentsData || [])
                .map((p: any) => (p.orders as any)?.client_name || p.customer_name)
                .filter(Boolean),
            ]),
          ];
          let officeMap: Record<string, boolean> = {};
          if (clientNames.length > 0) {
            const { data: clientsData } = await supabaseAdmin
              .from('clients')
              .select('client_name, is_office_account')
              .in('client_name', clientNames);
            (clientsData || []).forEach((c: any) => {
              officeMap[c.client_name] = c.is_office_account === true;
            });
          }

          const isOfficeOrder = (o: any) => officeMap[o.client_name] || false;
          const isOfficePayment = (p: any) =>
            officeMap[
              (p.orders as any)?.client_name || p.customer_name || ''
            ] || false;
          // Post-dated cheque (PDC) = cheque whose cheque_date is AFTER the day it was collected.
          // PDCs are never counted in any total in this report (cheque, collections, client paid).
          const isPostDatedCheque = (p: any) =>
            (p.payment_method || '').toUpperCase() === 'CHEQUE' && !!p.cheque_date && String(p.cheque_date).slice(0, 10) > p.report_date;
          const pdcNotCounted = (paymentsData || []).filter((p: any) => isPostDatedCheque(p) && !isOfficePayment(p));
          const pdcNotCountedTotal = pdcNotCounted.reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
          const paymentsCounted = (paymentsData || []).filter((p: any) => !isPostDatedCheque(p));

          // ── Report map ──
          const reportMap: Record<string, any> = {};
          (reportsData || []).forEach((r: any) => {
            reportMap[r.report_date] = r;
          });

          // ── Totals ──
          const totalExpenses = (expensesData || []).reduce(
            (s: number, e: any) => s + Number(e.amount || 0),
            0
          );

          let weekGen = 0,
            weekBrd = 0,
            weekDisc = 0,
            weekOthers = 0;
          let weekCash = 0,
            weekCheque = 0,
            weekOnline = 0;

          const dayRows: Array<{
            dateStr: string;
            gen: number;
            brd: number;
            disc: number;
            others: number;
            netTotal: number;
            cash: number;
            cheque: number;
            online: number;
            hasReport: boolean;
            isChecked: boolean;
          }> = weekDates.map((dateStr) => {
            const report = reportMap[dateStr];
            const dayOrders = (ordersData || []).filter(
              (o: any) => o.created_date_pht === dateStr
            );
            const others = dayOrders
              .filter(isOfficeOrder)
              .reduce(
                (s: number, o: any) => s + Number(o.total_amount || 0),
                0
              );
            const gen = Number(report?.generic_sales || 0);
            const brd = Number(report?.branded_sales || 0);
            const disc = Number(report?.discount_total || 0);
            const netTotal = gen + brd - disc - others;

            const dayPay = paymentsCounted.filter(
              (p: any) => p.report_date === dateStr
            );
            const cash = dayPay
              .filter(
                (p: any) => p.payment_method === 'CASH' && !isOfficePayment(p)
              )
              .reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
            const cheque = dayPay
              .filter(
                (p: any) => p.payment_method === 'CHEQUE' && !isOfficePayment(p)
              )
              .reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
            const online = dayPay
              .filter(
                (p: any) => p.payment_method === 'ONLINE' && !isOfficePayment(p)
              )
              .reduce((s: number, p: any) => s + Number(p.amount || 0), 0);

            weekGen += gen;
            weekBrd += brd;
            weekDisc += disc;
            weekOthers += others;
            weekCash += cash;
            weekCheque += cheque;
            weekOnline += online;

            return {
              dateStr,
              gen,
              brd,
              disc,
              others,
              netTotal,
              cash,
              cheque,
              online,
              hasReport: !!report,
              isChecked: report?.is_checked || false,
            };
          });

          const weekNetTotal = weekGen + weekBrd - weekDisc - weekOthers;
          const weekActualCash = weekCash - totalExpenses;

          // ── Purchase Orders ──
          const poTotal = (purchaseOrdersData || []).reduce((s: number, p: any) => s + Number(p.total_amount || 0), 0);
          const poGenTotal = (purchaseOrdersData || []).reduce((s: number, p: any) => s + Number(p.generic_amt || 0), 0);
          const poBrdTotal = (purchaseOrdersData || []).reduce((s: number, p: any) => s + Number(p.branded_amt || 0), 0);

          // Resolve created_by UUIDs to full names
          const poUserIds = [...new Set((purchaseOrdersData || []).map((p: any) => p.created_by).filter(Boolean))];
          const poUserNameMap: Record<string, string> = {};
          if (poUserIds.length > 0) {
            const { data: poProfiles } = await supabaseAdmin
              .from('profiles')
              .select('id, full_name')
              .in('id', poUserIds);
            (poProfiles || []).forEach((pr: any) => {
              if (pr.id && pr.full_name) poUserNameMap[pr.id] = pr.full_name.trim();
            });
          }

          // Group POs by supplier, sorted by total desc
          const poBySupplier = new Map<string, { generic: number; branded: number; total: number; count: number; allChecked: boolean; hasReceived: boolean; inputBy: Set<string> }>();
          (purchaseOrdersData || []).forEach((p: any) => {
            const supplier = p.supplier_name || 'UNKNOWN';
            const ex = poBySupplier.get(supplier) || { generic: 0, branded: 0, total: 0, count: 0, allChecked: true, hasReceived: false, inputBy: new Set<string>() };
            const inputName = poUserNameMap[p.created_by] || p.created_by || 'UNKNOWN';
            ex.inputBy.add(inputName);
            poBySupplier.set(supplier, {
              generic: ex.generic + Number(p.generic_amt || 0),
              branded: ex.branded + Number(p.branded_amt || 0),
              total: ex.total + Number(p.total_amount || 0),
              count: ex.count + 1,
              allChecked: ex.allChecked && !!p.is_checked,
              hasReceived: ex.hasReceived || p.status === 'RECEIVED',
              inputBy: ex.inputBy,
            });
          });
          const poRows = Array.from(poBySupplier.entries())
            .map(([supplier, v]) => ({ supplier, ...v, inputBy: Array.from(v.inputBy).join(', ') || '—' }))
            .sort((a, b) => b.total - a.total);

          // ── Agent sales + quota ──
          const quotaMap = new Map<string, number>();
          (profilesData || []).forEach((p: any) => {
            if (p.full_name)
              quotaMap.set(
                p.full_name.trim().toUpperCase(),
                Number(p.agent_weekly_quota || 0)
              );
          });

          const agentSalesMap = new Map<
            string,
            { total: number; generic: number; branded: number; discount: number; displayName: string }
          >();
          (profilesData || []).forEach((p: any) => {
            if (p.full_name) {
              const key = p.full_name.trim().toUpperCase();
              agentSalesMap.set(key, {
                total: 0,
                generic: 0,
                branded: 0,
                discount: 0,
                displayName: p.full_name.trim(),
              });
            }
          });
          (ordersData || [])
            .filter((o: any) => !isOfficeOrder(o))
            .forEach((o: any) => {
              const display = (o.agent || 'MAIN OFFICE').trim();
              const key = display.toUpperCase();
              const ex = agentSalesMap.get(key);
              agentSalesMap.set(key, {
                total: (ex?.total || 0) + Number(o.total_amount || 0),
                generic: (ex?.generic || 0) + Number(o.generic_amt || 0),
                branded: (ex?.branded || 0) + Number(o.branded_amt || 0),
                discount: (ex?.discount || 0) + Number(o.discount_total || 0),
                displayName: ex?.displayName || display,
              });
            });

          const agentSalesRows = Array.from(agentSalesMap.entries())
            .map(([key, v]) => ({
              agent: v.displayName,
              total: v.total,
              generic: v.generic,
              branded: v.branded,
              discount: v.discount,
              // Quota basis = GENERIC NET (generic − discount). Branded is excluded from quota;
              // the whole discount_total is treated as generic discount.
              genNet: v.generic - v.discount,
              quota: quotaMap.get(key) || 0,
            }))
            .filter((r) => r.total > 0)
            .sort((a, b) => b.total - a.total);

          // ── Agent quota checker (office incentives, COLLECTION generic-net basis) ──
          // Incentives are based on what the agent COLLECTED (daily_payments by report_date), not
          // on sales. Only the generic-net part of each payment counts: payment × (generic −
          // discount) ÷ SO net, so branded never raises it (whole discount treated as generic).
          // Payments with no linked SO can't be split, so they don't count toward the quota.
          // Daily quota = agent_weekly_quota ÷ 6 (Mon–Sat; Sunday has no daily quota, but
          // Sunday collections still count toward the week). All three incentives stack.
          const OFFICE_DAILY_INCENTIVE = 200; // per agent, per Mon–Sat day generic-net collected ≥ daily quota
          const OFFICE_WEEKLY_INCENTIVE = 500; // per agent, if the week's generic-net collected ≥ weekly quota
          // CASH, ONLINE and DATED cheques count toward the quota. A cheque counts when its cheque_date
          // is on/before the day it was collected (report_date) — post-dated cheques (PDC) don't.
          // A cheque with no cheque_date on file is treated as dated.
          const isQuotaCountable = (p: any) => {
            const method = (p.payment_method || 'CASH').toUpperCase();
            if (method === 'CASH' || method === 'ONLINE') return true;
            if (method === 'CHEQUE') return !p.cheque_date || String(p.cheque_date).slice(0, 10) <= p.report_date;
            return false;
          };
          const rawGenNet = (p: any) => {
            const ord = p.orders as any;
            const oGen = Number(ord?.generic_amt || 0);
            const oBrd = Number(ord?.branded_amt || 0);
            const oDisc = Number(ord?.discount_total || 0);
            const oNet = oGen + oBrd - oDisc;
            return ord && oNet > 0 ? Number(p.amount || 0) * ((oGen - oDisc) / oNet) : 0;
          };
          const collGenNet = (p: any) => (isQuotaCountable(p) ? rawGenNet(p) : 0);
          const isPdc = (p: any) =>
            (p.payment_method || '').toUpperCase() === 'CHEQUE' && !!p.cheque_date && String(p.cheque_date).slice(0, 10) > p.report_date;
          const agentDayNetMap = new Map<string, { displayName: string; days: number[]; pdc: number; pdcFull: number }>();
          (paymentsData || [])
            .filter((p: any) => !isOfficePayment(p))
            .forEach((p: any) => {
              const display = ((p.orders as any)?.agent || 'MAIN OFFICE').trim();
              const key = display.toUpperCase();
              const di = weekDates.indexOf(p.report_date);
              if (di < 0) return;
              if (!agentDayNetMap.has(key))
                agentDayNetMap.set(key, {
                  displayName: agentSalesMap.get(key)?.displayName || display,
                  days: weekDates.map(() => 0),
                  pdc: 0,
                  pdcFull: 0,
                });
              const entry = agentDayNetMap.get(key)!;
              entry.days[di] += collGenNet(p);
              if (isPdc(p)) { entry.pdc += rawGenNet(p); entry.pdcFull += Number(p.amount || 0); }
            });
          const isWorkingDay = (dateStr: string) =>
            new Date(dateStr + 'T00:00:00').getDay() !== 0;
          const quotaCheckRows = Array.from(agentDayNetMap.entries())
            .map(([key, v]) => {
              const weeklyQuota = quotaMap.get(key) || 0;
              const dailyQuota = weeklyQuota / 6;
              const dayHits = v.days.map(
                (net, di) =>
                  dailyQuota > 0 && isWorkingDay(weekDates[di]) && net >= dailyQuota
              );
              const daysHit = dayHits.filter(Boolean).length;
              const weekNet = v.days.reduce((s, n) => s + n, 0);
              const weekHit = weeklyQuota > 0 && weekNet >= weeklyQuota;
              const dailyPay = daysHit * OFFICE_DAILY_INCENTIVE;
              const weeklyPay = weekHit ? OFFICE_WEEKLY_INCENTIVE : 0;
              return {
                key,
                agent: v.displayName,
                isOffice: false,
                days: v.days,
                dayHits,
                dailyQuota,
                weeklyQuota,
                daysHit,
                weekNet,
                weekHit,
                dailyPay,
                weeklyPay,
                totalPay: dailyPay + weeklyPay,
                excludedPdc: v.pdc,
                excludedPdcFull: v.pdcFull,
              };
            })
            .sort((a, b) => b.weekNet - a.weekNet);

          // Office (branch) quota: everyone's generic-net CASH + ONLINE collections combined vs the branch's
          // daily_generic_quota — cheques (dated or not) don't count for the office, only for agents.
          // Weekly quota = daily × 6 (Mon–Sat). Same ₱200/day + ₱500/week.
          const officeDailyQuota = Number(b.daily_generic_quota || 0);
          const officeWeeklyQuota = officeDailyQuota * 6;
          const isOfficeQuotaCountable = (p: any) => {
            const method = (p.payment_method || 'CASH').toUpperCase();
            return method === 'CASH' || method === 'ONLINE';
          };
          const officeDays = weekDates.map((ds) =>
            (paymentsData || [])
              .filter((p: any) => !isOfficePayment(p) && p.report_date === ds && isOfficeQuotaCountable(p))
              .reduce((s: number, p: any) => s + rawGenNet(p), 0)
          );
          const officeDayHits = officeDays.map(
            (net, di) => officeDailyQuota > 0 && isWorkingDay(weekDates[di]) && net >= officeDailyQuota
          );
          const officeDaysHit = officeDayHits.filter(Boolean).length;
          const officeWeekNet = officeDays.reduce((s, n) => s + n, 0);
          const officeWeekHit = officeWeeklyQuota > 0 && officeWeekNet >= officeWeeklyQuota;
          const officeQuotaRow = {
            key: 'OFFICE_ROW',
            agent: '🏢 OFFICE',
            isOffice: true,
            days: officeDays,
            dayHits: officeDayHits,
            dailyQuota: officeDailyQuota,
            weeklyQuota: officeWeeklyQuota,
            daysHit: officeDaysHit,
            weekNet: officeWeekNet,
            weekHit: officeWeekHit,
            dailyPay: officeDaysHit * OFFICE_DAILY_INCENTIVE,
            weeklyPay: officeWeekHit ? OFFICE_WEEKLY_INCENTIVE : 0,
            totalPay: officeDaysHit * OFFICE_DAILY_INCENTIVE + (officeWeekHit ? OFFICE_WEEKLY_INCENTIVE : 0),
            excludedPdc: quotaCheckRows.reduce((s, r) => s + r.excludedPdc, 0),
            excludedPdcFull: quotaCheckRows.reduce((s, r) => s + r.excludedPdcFull, 0),
          };
          // Everything that gets paid: each agent + the office
          const quotaPayRows = [...quotaCheckRows, officeQuotaRow];

          // ── Quota breakdown by payment method (generic net) — the "Breakdown" column in the checker ──
          // Splits each row's generic-net collections into Cash / Online / Cheque (dated) / PDC so it's clear
          // what was counted: ✓ = counted toward that row's quota, ✗ = not counted.
          //   Agents (incl. MAIN OFFICE): cash ✓ online ✓ dated cheque ✓ PDC ✗
          //   🏢 OFFICE row:              cash ✓ online ✓ cheque ✗       PDC ✗
          // Cash + Online (+ Cheque for agents) = the row's Counted figure.
          type MethodBreakdown = { cash: number; online: number; cheque: number; pdc: number; other: number };
          const emptyBreakdown = (): MethodBreakdown => ({ cash: 0, online: 0, cheque: 0, pdc: 0, other: 0 });
          const addToBreakdown = (bd: MethodBreakdown, p: any) => {
            const g = rawGenNet(p);
            const method = (p.payment_method || 'CASH').toUpperCase();
            if (isPdc(p)) bd.pdc += g;
            else if (method === 'CASH') bd.cash += g;
            else if (method === 'ONLINE') bd.online += g;
            else if (method === 'CHEQUE') bd.cheque += g;
            else bd.other += g; // any other method: never counted
          };
          const breakdownByKey = new Map<string, MethodBreakdown>();
          const officeBreakdown = emptyBreakdown();
          (paymentsData || [])
            .filter((p: any) => !isOfficePayment(p) && weekDates.includes(p.report_date))
            .forEach((p: any) => {
              const k = ((p.orders as any)?.agent || 'MAIN OFFICE').trim().toUpperCase();
              if (!breakdownByKey.has(k)) breakdownByKey.set(k, emptyBreakdown());
              addToBreakdown(breakdownByKey.get(k)!, p);
              addToBreakdown(officeBreakdown, p);
            });
          breakdownByKey.set('OFFICE_ROW', officeBreakdown);

          // Per-cell breakdown for each day cell (non-PDC payments; OFFICE_ROW = everyone combined)
          const cellBdW = new Map<string, CellBreakdown>();
          (paymentsData || [])
            .filter((p: any) => !isOfficePayment(p) && !isPdc(p) && weekDates.includes(p.report_date))
            .forEach((p: any) => {
              const k = ((p.orders as any)?.agent || 'MAIN OFFICE').trim().toUpperCase();
              for (const ck of [`${k}|${p.report_date}`, `OFFICE_ROW|${p.report_date}`]) {
                if (!cellBdW.has(ck)) cellBdW.set(ck, emptyCellBreakdown());
                addToCellBreakdown(cellBdW.get(ck)!, p);
              }
            });
          // marks=false (TOTAL row): amounts only, since cheques count for some rows and not others
          const breakdownCellHtml = (key: string, chequeCounts: boolean, marks = true) => {
            const bd = breakdownByKey.get(key) || emptyBreakdown();
            const line = (label: string, amt: number, counted: boolean) => {
              const amtColor = amt === 0 ? '#475569' : !marks || counted ? '#e2e8f0' : '#64748b';
              const strike = marks && !counted && amt !== 0 ? 'text-decoration:line-through;' : '';
              const mark = !marks ? '' : counted ? ' <span style="color:#10b981;">✓</span>' : ' <span style="color:#ef4444;">✗</span>';
              return `<div style="white-space:nowrap;"><span style="color:#64748b;">${label}</span> <span style="color:${amtColor};${strike}">${amt !== 0 ? fmt(amt) : '—'}</span>${mark}</div>`;
            };
            return `<td style="padding:6px 10px; text-align:right; font-family:monospace; font-size:10px; line-height:1.55; border-left:1px solid #1e293b;">${line('Cash', bd.cash, true)}${line('Online', bd.online, true)}${line('Cheque', bd.cheque, chequeCounts)}${line('PDC', bd.pdc, false)}${bd.other !== 0 ? line('Other', bd.other, false) : ''}</td>`;
          };

          // ── Agent collections ──
          // Generic / Branded / Discount split of a collection is allocated pro-rata from the
          // linked SO's own mix (payment ÷ SO net), so the three always net back to the amount
          // collected. Payments with no linked SO (legacy / standalone) can't be split — they
          // stay in the Total and are counted in `unallocated` instead.
          const agentCollMap = new Map<
            string,
            { cash: number; cheque: number; online: number; generic: number; branded: number; discount: number; unallocated: number; quotaGenNet: number; pdc: number }
          >();
          paymentsCounted
            .filter((p: any) => !isOfficePayment(p))
            .forEach((p: any) => {
              const agent = ((p.orders as any)?.agent || 'MAIN OFFICE').trim();
              const key = agent.toUpperCase();
              if (!agentCollMap.has(key))
                agentCollMap.set(key, { cash: 0, cheque: 0, online: 0, generic: 0, branded: 0, discount: 0, unallocated: 0, quotaGenNet: 0, pdc: 0 });
              const entry = agentCollMap.get(key)!;
              const method = (p.payment_method || 'CASH').toUpperCase();
              const amt = Number(p.amount || 0);
              if (method === 'CASH') entry.cash += amt;
              else if (method === 'CHEQUE') entry.cheque += amt;
              else entry.online += amt;
              const ord = p.orders as any;
              const oGen = Number(ord?.generic_amt || 0);
              const oBrd = Number(ord?.branded_amt || 0);
              const oDisc = Number(ord?.discount_total || 0);
              const oNet = oGen + oBrd - oDisc;
              if (ord && oNet > 0) {
                const share = amt / oNet;
                entry.generic += oGen * share;
                entry.branded += oBrd * share;
                entry.discount += oDisc * share;
                // quota basis: cash + online + dated cheques (no PDC)
                if (method === 'CASH' || method === 'ONLINE' || (method === 'CHEQUE' && (!p.cheque_date || String(p.cheque_date).slice(0, 10) <= p.report_date)))
                  entry.quotaGenNet += (oGen - oDisc) * share;
              } else {
                entry.unallocated += amt;
              }
            });
          // Post-dated cheques: NOT included in any column above, shown separately in the PDC column.
          pdcNotCounted.forEach((p: any) => {
            const key = ((p.orders as any)?.agent || 'MAIN OFFICE').trim().toUpperCase();
            if (!agentCollMap.has(key))
              agentCollMap.set(key, { cash: 0, cheque: 0, online: 0, generic: 0, branded: 0, discount: 0, unallocated: 0, quotaGenNet: 0, pdc: 0 });
            agentCollMap.get(key)!.pdc += Number(p.amount || 0);
          });
          const agentCollRows = Array.from(agentCollMap.entries())
            .map(([key, v]) => ({
              agent: key.charAt(0) + key.slice(1).toLowerCase(),
              cash: v.cash,
              cheque: v.cheque,
              online: v.online,
              generic: v.generic,
              branded: v.branded,
              discount: v.discount,
              unallocated: v.unallocated,
              quotaGenNet: v.quotaGenNet,
              pdc: v.pdc,
              total: v.cash + v.cheque + v.online,
            }))
            .sort((a, b) => b.total - a.total);

          // ── Online payments ──
          const onlinePayments = (paymentsData || [])
            .filter((p: any) => p.payment_method === 'ONLINE')
            .sort((a: any, b: any) =>
              (
                (a.orders as any)?.client_name ||
                a.customer_name ||
                ''
              ).localeCompare(
                (b.orders as any)?.client_name || b.customer_name || ''
              )
            );
          const paymentInputByW = await buildPaymentInputByLookup(onlinePayments);

          // ── Client rows ──
          const clientSalesMap = new Map<
            string,
            { total: number; agent: string }
          >();
          (ordersData || [])
            .filter((o: any) => !isOfficeOrder(o))
            .forEach((o: any) => {
              const client = o.client_name || 'WALK-IN';
              const ex = clientSalesMap.get(client);
              clientSalesMap.set(client, {
                total: (ex?.total || 0) + Number(o.total_amount || 0),
                agent: ex?.agent || o.agent || 'MAIN OFFICE',
              });
            });
          const clientPayMap = new Map<
            string,
            { cash: number; cheque: number; online: number }
          >();
          paymentsCounted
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
          const allClientKeys = [
            ...new Set([...clientSalesMap.keys(), ...clientPayMap.keys()]),
          ];
          const clientRows = allClientKeys
            .map((client) => {
              const sd = clientSalesMap.get(client);
              const pay = clientPayMap.get(client) || {
                cash: 0,
                cheque: 0,
                online: 0,
              };
              const totalPaid = pay.cash + pay.cheque + pay.online;
              return {
                client,
                agent: sd?.agent || '—',
                sales: sd?.total || 0,
                cash: pay.cash,
                cheque: pay.cheque,
                online: pay.online,
                totalPaid,
                balance: (sd?.total || 0) - totalPaid,
              };
            })
            .sort((a, b) => b.sales - a.sales);

          // ── KEY CLIENTS (top 10 per agent this week) ──
          // Open SOs of any date feed the "Still Owed" column (same filter as the Monthly Receivables table).
          let keyClientsHtmlW = '';
          try {
            const { data: keyOpenOrdersW } = await supabaseAdmin
              .from('orders')
              .select('client_name, agent, remaining_balance, status')
              .eq('branch_id', b.id)
              .or('status.neq.completed,status.is.null')
              .gt('remaining_balance', 0);
            keyClientsHtmlW = buildKeyClientsHtml({
              orders: ordersData || [],
              payments: paymentsData || [],
              openOrders: keyOpenOrdersW || [],
              isOfficeOrder,
              isOfficePayment,
              isPdc: isPostDatedCheque,
              periodWord: 'week',
            });
          } catch (kcErrW: any) {
            console.error(`⚠️ Weekly Key Clients failed for ${b.branch_name}:`, kcErrW);
          }

          // ────────────────────────────────────────────
          // BUILD HTML FOR THIS BRANCH
          // ────────────────────────────────────────────
          const fmt = (n: number) =>
            `₱${n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
          const pct = (val: number, quota: number) =>
            quota > 0 ? `${((val / quota) * 100).toFixed(1)}%` : '—';

          const tdR = `style="padding:8px 12px; text-align:right; font-family:monospace;"`;
          const tdL = `style="padding:8px 12px; text-align:left;"`;
          const thR = `style="padding:10px 12px; text-align:right; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;"`;
          const thL = `style="padding:10px 12px; text-align:left; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;"`;
          const trAlt = `style="background:#1e293b;"`;
          const trNorm = `style="background:#0f172a;"`;

          emailHtml += `
            <div style="background:#1e293b; border-radius:16px; padding:24px; margin-bottom:32px; border:1px solid #334155;">
              <h2 style="color:#a78bfa; margin:0 0 20px 0; font-size:20px;">🏢 ${b.branch_name.toUpperCase()}</h2>

              <!-- WEEKLY TOTALS CARDS -->
              <table style="width:100%; border-collapse:collapse; margin-bottom:24px;">
                <tr>
                  <td style="padding:4px;">
                    <div style="background:#0f172a; border:1px solid #059669; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#10b981; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">GENERIC</div>
                      <div style="color:#fff; font-size:20px; font-weight:900; font-family:monospace;">${fmt(
                        weekGen
                      )}</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:#0f172a; border:1px solid #7c3aed; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#a855f7; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">BRANDED</div>
                      <div style="color:#fff; font-size:20px; font-weight:900; font-family:monospace;">${fmt(
                        weekBrd
                      )}</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:#0f172a; border:1px solid #d97706; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#f59e0b; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">OTHERS</div>
                      <div style="color:#f59e0b; font-size:20px; font-weight:900; font-family:monospace;">${fmt(
                        weekOthers
                      )}</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:#0f172a; border:1px solid #ea580c; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#f97316; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">DISCOUNT</div>
                      <div style="color:#f97316; font-size:20px; font-weight:900; font-family:monospace;">${fmt(
                        weekDisc
                      )}</div>
                    </div>
                  </td>
                </tr>
                <tr>
                  <td style="padding:4px;">
                    <div style="background:#064e3b; border:2px solid #10b981; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#10b981; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">NET SALES</div>
                      <div style="color:#10b981; font-size:22px; font-weight:900; font-family:monospace;">${fmt(
                        weekNetTotal
                      )}</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:#0f172a; border:1px solid #2563eb; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#60a5fa; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">CASH</div>
                      <div style="color:#fff; font-size:20px; font-weight:900; font-family:monospace;">${fmt(
                        weekCash
                      )}</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:#0f172a; border:1px solid #0284c7; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#38bdf8; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">CHEQUE</div>
                      <div style="color:#fff; font-size:20px; font-weight:900; font-family:monospace;">${fmt(
                        weekCheque
                      )}</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:#0f172a; border:1px solid #dc2626; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#f87171; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">EXPENSES</div>
                      <div style="color:#f87171; font-size:20px; font-weight:900; font-family:monospace;">${fmt(
                        totalExpenses
                      )}</div>
                    </div>
                  </td>
                </tr>
              </table>
              <div style="background:#064e3b; border:2px solid #10b981; border-radius:12px; padding:20px; text-align:center; margin-bottom:28px;">
                <div style="color:#10b981; font-size:12px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">ACTUAL CASH (COLLECTED − EXPENSES)</div>
                <div style="color:#10b981; font-size:28px; font-weight:900; font-family:monospace;">${fmt(
                  weekActualCash
                )}</div>
              </div>

              ${pdcNotCountedTotal > 0 ? `<div style="margin:-14px 0 24px 0; background:#422006; border:1px solid #b45309; border-radius:10px; padding:10px 14px; color:#fbbf24; font-size:12px;">⏳ Post-dated cheques not counted in any total in this report: <strong style="font-family:monospace;">${fmt(pdcNotCountedTotal)}</strong> <span style="color:#d6b25e; font-size:11px;">(${pdcNotCounted.length} cheque${pdcNotCounted.length === 1 ? '' : 's'} dated after the day collected — excluded from Cheque, Collections and Client Paid)</span></div>` : ''}

              <!-- CASH vs STOCKS SUMMARY -->
              <table style="width:100%; border-collapse:collapse; margin-bottom:28px;">
                <tr>
                  <td style="padding:4px;">
                    <div style="background:#064e3b; border:1px solid #10b981; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#10b981; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">💰 MONEY COMING IN</div>
                      <div style="color:#10b981; font-size:22px; font-weight:900; font-family:monospace;">${fmt(weekActualCash)}</div>
                      <div style="color:#64748b; font-size:10px; margin-top:4px;">Net Cash − Expenses</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:#450a0a; border:1px solid #ef4444; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#f87171; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">📦 MONEY FOR STOCKS</div>
                      <div style="color:#f87171; font-size:22px; font-weight:900; font-family:monospace;">${fmt(poTotal)}</div>
                      <div style="color:#64748b; font-size:10px; margin-top:4px;">Total Purchase Orders</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:${weekActualCash - poTotal >= 0 ? '#064e3b' : '#450a0a'}; border:2px solid ${weekActualCash - poTotal >= 0 ? '#10b981' : '#ef4444'}; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:${weekActualCash - poTotal >= 0 ? '#10b981' : '#f87171'}; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">📊 NET POSITION</div>
                      <div style="color:${weekActualCash - poTotal >= 0 ? '#10b981' : '#f87171'}; font-size:22px; font-weight:900; font-family:monospace;">${fmt(weekActualCash - poTotal)}</div>
                      <div style="color:#64748b; font-size:10px; margin-top:4px;">Cash − Stock Spending</div>
                    </div>
                  </td>
                </tr>
              </table>

              ${poRows.length > 0 ? `
              <!-- PURCHASE ORDERS -->
              <h3 style="color:#f97316; font-size:12px; font-weight:700; letter-spacing:2px; text-transform:uppercase; margin:0 0 12px 0;">🧾 Purchase Orders This Week</h3>
              <div style="overflow-x:auto; margin-bottom:28px;">
                <table style="width:100%; border-collapse:collapse; font-size:13px;">
                  <thead>
                    <tr>
                      <th ${thL}>Supplier</th>
                      <th style="padding:10px 12px; text-align:center; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;"># POs</th>
                      <th ${thR}>Generic</th>
                      <th ${thR}>Branded</th>
                      <th ${thR}>Total</th>
                      <th ${thL}>Input By</th>
                      <th style="padding:10px 12px; text-align:center; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${poRows.map((p: any, i: number) => {
                      const row = i % 2 === 0 ? trNorm : trAlt;
                      const status = p.allChecked
                        ? '<span style="color:#10b981;font-size:10px;font-weight:700;">✓ ALL CHECKED</span>'
                        : p.hasReceived
                        ? '<span style="color:#60a5fa;font-size:10px;font-weight:700;">RECEIVED</span>'
                        : '<span style="color:#f97316;font-size:10px;font-weight:700;">PENDING</span>';
                      return `<tr ${row}>
                        <td ${tdL} style="padding:8px 12px; font-weight:700; color:#e2e8f0;">${p.supplier}</td>
                        <td style="padding:8px 12px; text-align:center; font-family:monospace; color:#94a3b8;">${p.count}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#6ee7b7;">${p.generic > 0 ? fmt(p.generic) : '—'}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#c4b5fd;">${p.branded > 0 ? fmt(p.branded) : '—'}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#f97316; font-weight:900;">${fmt(p.total)}</td>
                        <td ${tdL} style="padding:8px 12px; color:#94a3b8; font-size:11px;">${p.inputBy}</td>
                        <td style="padding:8px 12px; text-align:center;">${status}</td>
                      </tr>`;
                    }).join('')}
                    <tr style="background:#1e293b; border-top:2px solid #475569;">
                      <td ${tdL} style="padding:10px 12px; font-weight:900; color:#f97316; font-size:11px; text-transform:uppercase; letter-spacing:1px;">TOTAL</td>
                      <td style="padding:10px 12px; text-align:center; font-family:monospace; color:#94a3b8; font-weight:900;">${poRows.reduce((s: number, r: any) => s + r.count, 0)}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(poGenTotal)}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(poBrdTotal)}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#f97316; font-weight:900;">${fmt(poTotal)}</td>
                      <td></td><td></td>
                    </tr>
                  </tbody>
                </table>
              </div>` : ''}

              <!-- DAY BY DAY BREAKDOWN -->
              <h3 style="color:#94a3b8; font-size:12px; font-weight:700; letter-spacing:2px; text-transform:uppercase; margin:0 0 12px 0;">Day-by-Day Breakdown</h3>
              <div style="overflow-x:auto; margin-bottom:28px;">
                <table style="width:100%; border-collapse:collapse; font-size:13px;">
                  <thead>
                    <tr>
                      <th ${thL}>Day</th>
                      <th ${thR}>Generic</th>
                      <th ${thR}>Branded</th>
                      <th ${thR}>Others</th>
                      <th ${thR}>Disc</th>
                      <th ${thR}>Net Sales</th>
                      <th ${thR}>Cash</th>
                      <th ${thR}>Online</th>
                      <th ${thR}>Cheque</th>
                      <th style="padding:10px 12px; text-align:center; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${dayRows
                      .map((d, i) => {
                        const date = new Date(d.dateStr + 'T00:00:00');
                        const dayLabel = date.toLocaleDateString('en-US', {
                          weekday: 'short',
                          month: 'short',
                          day: 'numeric',
                        });
                        const isToday = d.dateStr === todayPHT;
                        const isFuture = date > new Date(todayPHT);
                        const status = isFuture
                          ? '<span style="color:#475569;font-size:10px;font-weight:700;">FUTURE</span>'
                          : !d.hasReport
                          ? '<span style="color:#ef4444;font-size:10px;font-weight:700;">MISSING</span>'
                          : d.isChecked
                          ? '<span style="color:#10b981;font-size:10px;font-weight:700;">✓ CHECKED</span>'
                          : '<span style="color:#f97316;font-size:10px;font-weight:700;">PENDING</span>';
                        const row = i % 2 === 0 ? trNorm : trAlt;
                        return `<tr ${row}>
                        <td ${tdL} style="padding:8px 12px; font-weight:700; color:${
                          isToday ? '#10b981' : '#e2e8f0'
                        };">${dayLabel}${
                          isToday
                            ? ' <span style="background:#10b981;color:#000;font-size:9px;font-weight:900;padding:1px 6px;border-radius:99px;">TODAY</span>'
                            : ''
                        }</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#6ee7b7;">${
                          d.hasReport ? fmt(d.gen) : '—'
                        }</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#c4b5fd;">${
                          d.hasReport ? fmt(d.brd) : '—'
                        }</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#fcd34d;">${
                          d.hasReport ? fmt(d.others) : '—'
                        }</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#fdba74;">${
                          d.hasReport ? fmt(d.disc) : '—'
                        }</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#10b981; font-weight:900;">${
                          d.hasReport ? fmt(d.netTotal) : '—'
                        }</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#93c5fd;">${fmt(
                          d.cash
                        )}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#c4b5fd;">${fmt(
                          d.online
                        )}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#7dd3fc;">${fmt(
                          d.cheque
                        )}</td>
                        <td style="padding:8px 12px; text-align:center;">${status}</td>
                      </tr>`;
                      })
                      .join('')}
                    <tr style="background:#1e293b; border-top:2px solid #475569;">
                      <td ${tdL} style="padding:10px 12px; font-weight:900; color:#fff; font-size:12px; text-transform:uppercase; letter-spacing:1px;">WEEKLY TOTAL</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(
            weekGen
          )}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(
            weekBrd
          )}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#fcd34d; font-weight:900;">${fmt(
            weekOthers
          )}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#fdba74; font-weight:900;">${fmt(
            weekDisc
          )}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#10b981; font-weight:900;">${fmt(
            weekNetTotal
          )}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#93c5fd; font-weight:900;">${fmt(
            weekCash
          )}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(
            weekOnline
          )}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#7dd3fc; font-weight:900;">${fmt(
            weekCheque
          )}</td>
                      <td></td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <!-- AGENT SALES + QUOTA -->
              <h3 style="color:#94a3b8; font-size:12px; font-weight:700; letter-spacing:2px; text-transform:uppercase; margin:0 0 12px 0;">📦 Weekly Sales by Agent <span style="font-size:9px; letter-spacing:1px; color:#64748b; font-weight:400;">— reference only, no incentive</span></h3>
              <div style="overflow-x:auto; margin-bottom:28px;">
                <table style="width:100%; border-collapse:collapse; font-size:13px;">
                  <thead>
                    <tr>
                      <th ${thL}>Agent</th>
                      <th ${thR}>Generic</th>
                      <th ${thR}>Branded</th>
                      <th ${thR}>Discount</th>
                      <th ${thR}>Sales</th>
                      <th ${thR}>Generic Net</th>
                      <th ${thR}>Quota</th>
                      <th ${thR}>% Achieved</th>
                      <th style="padding:10px 12px; text-align:left; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px; width:160px;">Progress</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${agentSalesRows
                      .map((r, i) => {
                        const rawPct =
                          r.quota > 0 ? (r.genNet / r.quota) * 100 : 0;
                        const barPct = Math.min(rawPct, 100);
                        const barColor =
                          rawPct >= 100
                            ? '#94a3b8'
                            : rawPct >= 75
                            ? '#7c8ba1'
                            : rawPct >= 50
                            ? '#64748b'
                            : '#475569';
                        const pctColor =
                          rawPct >= 100
                            ? '#94a3b8'
                            : rawPct >= 75
                            ? '#7c8ba1'
                            : '#475569';
                        const metBadge =
                          rawPct >= 100
                            ? ' <span style="background:#334155;color:#cbd5e1;font-size:9px;font-weight:900;padding:1px 6px;border-radius:99px;">✓ MET</span>'
                            : '';
                        const row = i % 2 === 0 ? trNorm : trAlt;
                        return `<tr ${row}>
                        <td ${tdL} style="padding:8px 12px; font-weight:700; color:#e2e8f0;">${
                          r.agent
                        }</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#6ee7b7;">${fmt(
                          r.generic
                        )}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#c4b5fd;">${fmt(
                          r.branded
                        )}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#fdba74;">${fmt(
                          r.discount
                        )}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#94a3b8; font-weight:900;">${fmt(
                          r.total
                        )}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#cbd5e1; font-weight:900;">${fmt(
                          r.genNet
                        )}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#64748b;">${
                          r.quota > 0 ? fmt(r.quota) : '—'
                        }</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:${pctColor}; font-weight:700;">${
                          r.quota > 0 ? rawPct.toFixed(1) + '%' : '—'
                        }${metBadge}</td>
                        <td style="padding:8px 12px;">
                          ${
                            r.quota > 0
                              ? `
                            <div style="background:#1e293b; border-radius:99px; height:8px; overflow:hidden; width:140px;">
                              <div style="background:${barColor}; height:8px; width:${barPct}%; border-radius:99px;"></div>
                            </div>`
                              : '<span style="color:#334155;font-size:11px;">—</span>'
                          }
                        </td>
                      </tr>`;
                      })
                      .join('')}
                    <tr style="background:#1e293b; border-top:2px solid #475569;">
                      <td ${tdL} style="padding:10px 12px; font-weight:900; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;">TOTAL</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(
            agentSalesRows.reduce((s, r) => s + r.generic, 0)
          )}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(
            agentSalesRows.reduce((s, r) => s + r.branded, 0)
          )}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#fdba74; font-weight:900;">${fmt(
            agentSalesRows.reduce((s, r) => s + r.discount, 0)
          )}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#94a3b8; font-weight:900;">${fmt(
            agentSalesRows.reduce((s, r) => s + r.total, 0)
          )}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#cbd5e1; font-weight:900;">${fmt(
            agentSalesRows.reduce((s, r) => s + r.genNet, 0)
          )}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#64748b; font-weight:900;">${fmt(
            agentSalesRows.reduce((s, r) => s + r.quota, 0)
          )}</td>
                      <td></td><td></td>
                    </tr>
                  </tbody>
                </table>
              </div>

              ${quotaCheckRows.length > 0 ? `
              <!-- AGENT QUOTA CHECKER (WEEKLY INCENTIVES) -->
              <h3 style="color:#2dd4bf; font-size:12px; font-weight:700; letter-spacing:2px; text-transform:uppercase; margin:0 0 12px 0;">🎯 Agent Quota Checker — Collections, Generic Net (Weekly Payout)</h3>
              ${(() => {
                const tPay = quotaPayRows.reduce((s, r) => s + r.totalPay, 0);
                const tDaily = quotaPayRows.reduce((s, r) => s + r.dailyPay, 0);
                const tWeekly = quotaPayRows.reduce((s, r) => s + r.weeklyPay, 0);
                const earners = quotaCheckRows.filter((r) => r.totalPay > 0).length;
                const officeEarned = officeQuotaRow.totalPay;
                return `<div style="background:linear-gradient(135deg,#422006,#713f12); border:2px solid #facc15; border-radius:12px; padding:18px 20px; margin-bottom:14px;">
                  <table style="width:100%; border-collapse:collapse;"><tr>
                    <td style="vertical-align:middle;">
                      <div style="color:#fde047; font-size:11px; font-weight:800; letter-spacing:2px; text-transform:uppercase;">💵 Total Incentive to Give This Week</div>
                      <div style="color:#fef9c3; font-size:11px; margin-top:4px;">${earners} agent${earners === 1 ? '' : 's'} earned • Office ${officeEarned > 0 ? fmt(officeEarned) : '₱0'} • Daily ${fmt(tDaily)} + Weekly ${fmt(tWeekly)}</div>
                    </td>
                    <td style="text-align:right; vertical-align:middle; color:#facc15; font-size:30px; font-weight:900; font-family:monospace; white-space:nowrap;">${fmt(tPay)}</td>
                  </tr></table>
                </div>`;
              })()}
              <div style="overflow-x:auto; margin-bottom:10px;">
                <table style="width:100%; border-collapse:collapse; font-size:12px;">
                  <thead>
                    <tr>
                      <th ${thL}>Agent</th>
                      ${weekDates.map((ds) => {
                        const d = new Date(ds + 'T00:00:00');
                        const lbl = d.toLocaleDateString('en-US', { weekday: 'short' });
                        const sub = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
                        return `<th style="padding:8px 6px; text-align:center; background:#1e293b; color:${isWorkingDay(ds) ? '#94a3b8' : '#475569'}; font-size:9px; text-transform:uppercase; letter-spacing:0.5px;">${lbl}<br><span style="font-weight:400; text-transform:none; letter-spacing:0; font-size:8px; color:#64748b;">${sub}</span></th>`;
                      }).join('')}
                      <th style="padding:10px 8px; text-align:center; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;">Days Hit</th>
                      <th ${thR}>Daily ₱</th>
                      <th style="padding:10px 8px; text-align:center; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;">Week (Counted / Quota)</th>
                      <th style="padding:10px 8px; text-align:right; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;">Breakdown<br><span style="font-weight:400; text-transform:none; letter-spacing:0; font-size:8px; color:#64748b;">generic net · ✓ counted ✗ not</span></th>
                      <th ${thR}>Weekly ₱</th>
                      <th style="padding:10px 12px; text-align:right; background:#713f12; color:#fde047; font-size:11px; text-transform:uppercase; letter-spacing:1px; border-left:2px solid #facc15;">💵 Total Payout</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${quotaPayRows.map((r, i) => {
                      const row = r.isOffice ? 'style="background:#082f49; border-top:2px solid #0ea5e9;"' : i % 2 === 0 ? trNorm : trAlt;
                      const hasQuota = r.weeklyQuota > 0;
                      const dayCells = r.days.map((net, di) => {
                        const working = isWorkingDay(weekDates[di]);
                        const color = !hasQuota || !working ? '#64748b' : r.dayHits[di] ? '#10b981' : net !== 0 ? '#ef4444' : '#475569';
                        const txt = net !== 0 ? fmt(net) : '—';
                        return `<td style="padding:6px; text-align:center; font-family:monospace; font-size:10px; font-weight:${r.dayHits[di] ? '800' : '400'}; color:${color};">${txt}${r.dayHits[di] ? ' ✓' : ''}${net !== 0 || cellBdW.has(`${r.key}|${weekDates[di]}`) ? `<br>${cellBreakdownHtml(cellBdW.get(`${r.key}|${weekDates[di]}`) || emptyCellBreakdown(), !r.isOffice, fmt)}` : ''}</td>`;
                      }).join('');
                      const weekColor = !hasQuota ? '#64748b' : r.weekHit ? '#10b981' : '#ef4444';
                      return `<tr ${row}>
                        <td style="padding:8px 12px; text-align:left; font-weight:700; color:#e2e8f0; white-space:nowrap;">${r.agent}<br><span style="font-weight:400; font-size:10px; color:#94a3b8; font-family:monospace;">${hasQuota ? `Daily ${fmt(r.dailyQuota)}<br>Wk ${fmt(r.weeklyQuota)}` : 'No quota set'}</span></td>
                        ${dayCells}
                        <td style="padding:8px; text-align:center; font-family:monospace; font-weight:700; color:${r.daysHit > 0 ? '#10b981' : '#64748b'};">${hasQuota ? r.daysHit + ' / 6' : '—'}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#6ee7b7;">${r.dailyPay > 0 ? fmt(r.dailyPay) : '—'}</td>
                        <td style="padding:8px; text-align:center; font-family:monospace; font-size:11px; font-weight:700; color:${weekColor};">${fmt(r.weekNet)}${r.weekHit ? ' ✓' : ''}<br><span style="font-size:9px; font-weight:400; color:#64748b;">quota ${hasQuota ? fmt(r.weeklyQuota) : '—'}</span>${r.excludedPdcFull > 0 ? `<br><span style="font-size:9px; font-weight:400; color:#f59e0b;">PDC not included: ${fmt(r.excludedPdcFull)}</span>` : ''}</td>
                        ${breakdownCellHtml(r.key, !r.isOffice)}
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#6ee7b7;">${r.weeklyPay > 0 ? fmt(r.weeklyPay) : '—'}</td>
                        <td style="padding:8px 12px; text-align:right; font-family:monospace; color:#fde047; font-weight:900; font-size:14px; background:#422006; border-left:2px solid #facc15;">${fmt(r.totalPay)}</td>
                      </tr>`;
                    }).join('')}
                    <tr style="background:#1e293b; border-top:2px solid #475569;">
                      <td ${tdL} style="padding:10px 12px; font-weight:900; color:#2dd4bf; font-size:11px; text-transform:uppercase; letter-spacing:1px;">TOTAL</td>
                      ${weekDates.map(() => `<td></td>`).join('')}
                      <td style="padding:10px 8px; text-align:center; font-family:monospace; color:#10b981; font-weight:900;">${quotaPayRows.reduce((s, r) => s + r.daysHit, 0)}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(quotaPayRows.reduce((s, r) => s + r.dailyPay, 0))}</td>
                      <td style="padding:10px 8px; text-align:center; font-family:monospace; color:#e2e8f0; font-weight:900;">${fmt(quotaCheckRows.reduce((s, r) => s + r.weekNet, 0))}</td>
                      ${breakdownCellHtml('OFFICE_ROW', true, false)}
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(quotaPayRows.reduce((s, r) => s + r.weeklyPay, 0))}</td>
                      <td style="padding:10px 12px; text-align:right; font-family:monospace; color:#422006; font-weight:900; font-size:15px; background:#facc15;">${fmt(quotaPayRows.reduce((s, r) => s + r.totalPay, 0))}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p style="margin:-2px 2px 28px 2px; color:#64748b; font-size:10px; line-height:1.5;">Quota basis = <strong>COLLECTIONS</strong>, generic net only: each payment counts only for its generic − discount share of the linked SO (branded never counts, the whole discount is treated as generic discount; payments with no linked SO don't count). <strong>CASH, ONLINE and DATED cheques count</strong> — a cheque counts when its cheque date is on/before the day it was collected; post-dated cheques (PDC) don't count and are listed in amber as "not counted". Collections are dated by report date. Office accounts are excluded. Sales are not used for incentives. Agent daily quota = agent_weekly_quota ÷ 6 working days (Mon–Sat). <strong>Breakdown</strong> = each row's generic-net collections by method (✓ counted, ✗ not counted); the ✓ lines add up to its Counted figure — agents count cash, online and dated cheques, the OFFICE row cash and online only. Each day/week cell also shows its own breakdown, including the <strong>branded</strong> part of those payments, which never counts. <strong>OFFICE</strong> row = everyone's generic-net <strong>cash + online</strong> collections combined vs the branch's daily generic quota (weekly = daily × 6) — cheques don't count for the office, only for agents — same ₱200/day and ₱500/week. Sunday has no daily quota, but Sunday collections still count toward the week. Payout: +₱${OFFICE_DAILY_INCENTIVE} for each Mon–Sat day hit (green ✓), +₱${OFFICE_WEEKLY_INCENTIVE} if the week's generic-net collections meet the weekly quota. They stack, and the ₱1,000 monthly bonus is checked in the Monthly Report. "—" = no quota set for that agent.</p>
              ` : ''}

              <!-- AGENT COLLECTIONS -->
              <h3 style="color:#a855f7; font-size:12px; font-weight:700; letter-spacing:2px; text-transform:uppercase; margin:0 0 12px 0;">💰 Weekly Collections by Agent</h3>
              <div style="overflow-x:auto; margin-bottom:28px;">
                <table style="width:100%; border-collapse:collapse; font-size:11.5px; white-space:nowrap;">
                  <thead>
                    <tr>
                      <th style="padding:9px 7px; text-align:left; background:#1e293b; color:#94a3b8; font-size:10px; text-transform:uppercase; letter-spacing:0.5px;">Agent</th>
                      <th style="padding:9px 7px; text-align:right; background:#1e293b; color:#94a3b8; font-size:10px; text-transform:uppercase; letter-spacing:0.5px;">Generic</th>
                      <th style="padding:9px 7px; text-align:right; background:#1e293b; color:#94a3b8; font-size:10px; text-transform:uppercase; letter-spacing:0.5px;">Branded</th>
                      <th style="padding:9px 7px; text-align:right; background:#1e293b; color:#94a3b8; font-size:10px; text-transform:uppercase; letter-spacing:0.5px;">Discount</th>
                      <th style="padding:9px 7px; text-align:right; background:#134e4a; color:#5eead4; font-size:11px; text-transform:uppercase; letter-spacing:1px;">Generic Net<br><span style="font-size:8px; letter-spacing:0; text-transform:none; color:#99f6e4;">quota basis · cash, online, dated chq</span></th>
                      <th style="padding:9px 7px; text-align:right; background:#1e293b; color:#94a3b8; font-size:10px; text-transform:uppercase; letter-spacing:0.5px;">Cash</th>
                      <th style="padding:9px 7px; text-align:right; background:#1e293b; color:#94a3b8; font-size:10px; text-transform:uppercase; letter-spacing:0.5px;">Cheque<br><span style="font-size:8px; letter-spacing:0; text-transform:none; color:#64748b;">dated</span></th>
                      <th style="padding:9px 7px; text-align:right; background:#1e293b; color:#94a3b8; font-size:10px; text-transform:uppercase; letter-spacing:0.5px;">Online</th>
                      <th style="padding:9px 7px; text-align:right; background:#1e293b; color:#94a3b8; font-size:10px; text-transform:uppercase; letter-spacing:0.5px;">Total</th>
                      <th style="padding:9px 7px; text-align:right; background:#422006; color:#fbbf24; font-size:11px; text-transform:uppercase; letter-spacing:1px;">PDC<br><span style="font-size:8px; letter-spacing:0; text-transform:none; color:#fcd34d;">not included</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${agentCollRows
                      .map((r, i) => {
                        const row = i % 2 === 0 ? trNorm : trAlt;
                        return `<tr ${row}>
                        <td style="text-align:left; padding:7px 7px; font-weight:700; color:#e2e8f0;">${
                          r.agent
                        }</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#6ee7b7;">${fmt(
                          r.generic
                        )}</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#c4b5fd;">${fmt(
                          r.branded
                        )}</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#fdba74;">${fmt(
                          r.discount
                        )}</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#2dd4bf; font-weight:900; background:#042f2e;">${fmt(
                          r.quotaGenNet
                        )}</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#6ee7b7;">${
                          r.cash > 0
                            ? fmt(r.cash)
                            : '<span style="color:#1e293b;">—</span>'
                        }</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#fcd34d;">${
                          r.cheque > 0
                            ? fmt(r.cheque)
                            : '<span style="color:#1e293b;">—</span>'
                        }</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#7dd3fc;">${
                          r.online > 0
                            ? fmt(r.online)
                            : '<span style="color:#1e293b;">—</span>'
                        }</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(
                          r.total
                        )}</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#fbbf24; background:#1c1203; font-weight:700;">${r.pdc > 0 ? fmt(r.pdc) : '—'}</td>
                      </tr>`;
                      })
                      .join('')}
                    ${(() => {
                      const tc = agentCollRows.reduce((s, r) => s + r.cash, 0);
                      const tch = agentCollRows.reduce(
                        (s, r) => s + r.cheque,
                        0
                      );
                      const to = agentCollRows.reduce(
                        (s, r) => s + r.online,
                        0
                      );
                      const tg = agentCollRows.reduce((s, r) => s + r.generic, 0);
                      const tb = agentCollRows.reduce((s, r) => s + r.branded, 0);
                      const tdisc = agentCollRows.reduce((s, r) => s + r.discount, 0);
                      return `<tr style="background:#1e293b; border-top:2px solid #475569;">
                        <td style="text-align:left; padding:9px 7px; font-weight:900; color:#a855f7; font-size:11px; text-transform:uppercase; letter-spacing:1px;">TOTAL</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(
                        tg
                      )}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(
                        tb
                      )}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#fdba74; font-weight:900;">${fmt(
                        tdisc
                      )}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#2dd4bf; font-weight:900; background:#042f2e;">${fmt(
                        agentCollRows.reduce((s, r) => s + r.quotaGenNet, 0)
                      )}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(
                        tc
                      )}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#fcd34d; font-weight:900;">${fmt(
                        tch
                      )}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#7dd3fc; font-weight:900;">${fmt(
                        to
                      )}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(
                        tc + tch + to
                      )}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#fbbf24; background:#1c1203; font-weight:900;">${fmt(agentCollRows.reduce((s, r) => s + r.pdc, 0))}</td>
                      </tr>
                      <tr style="background:#082f49; border-top:1px solid #0ea5e9;">
                        <td style="text-align:left; padding:9px 7px; font-weight:900; color:#7dd3fc; font-size:11px; text-transform:uppercase; letter-spacing:1px;">🏢 OFFICE<br><span style="font-weight:400; font-size:9px; text-transform:none; letter-spacing:0; color:#94a3b8;">quota basis · cash + online only</span></td>
                        <td colspan="3" style="padding:9px 7px; text-align:right; font-size:10px; color:#64748b;">cheques don't count for the office</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#7dd3fc; font-weight:900; background:#042f2e;">${fmt(officeBreakdown.cash + officeBreakdown.online)}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(tc)}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#64748b; text-decoration:line-through;">${fmt(tch)}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#7dd3fc; font-weight:900;">${fmt(to)}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(tc + to)}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#64748b; text-decoration:line-through;">${fmt(agentCollRows.reduce((s, r) => s + r.pdc, 0))}</td>
                      </tr>`;
                    })()}
                  </tbody>
                </table>
              </div>
              ${(() => {
                const ua = agentCollRows.reduce((s, r) => s + r.unallocated, 0);
                return `<p style="margin:-20px 2px 28px 2px; color:#64748b; font-size:10px; line-height:1.5;">Generic / Branded / Discount on collections are split pro-rata from each payment's linked SO. <strong>Generic Net (generic − discount) is what the Agent Quota Checker uses</strong>, counting CASH, ONLINE and DATED cheques (cheque date on/before the collection date). Post-dated cheques are NOT included in Cheque, Total or the quota — their full amount is shown on its own in the amber PDC column so you can see what's pending. Branded never raises the quota. The <strong>🏢 OFFICE</strong> row under TOTAL is the branch quota's basis: cash + online only (generic net) — cheques and PDCs are crossed out because they don't count for the office; it matches the OFFICE row's Counted figure in the Agent Quota Checker.${ua > 0 ? ` ${fmt(ua)} came from payments with no linked SO (legacy / standalone), so it's in the Total but not in the split, and doesn't count toward the quota.` : ''}</p>`;
              })()}

              ${keyClientsHtmlW}

              ${
                onlinePayments.length > 0
                  ? `
              <!-- ONLINE PAYMENTS -->
              <h3 style="color:#38bdf8; font-size:12px; font-weight:700; letter-spacing:2px; text-transform:uppercase; margin:0 0 12px 0;">🌐 Online Payments This Week</h3>
              <div style="overflow-x:auto; margin-bottom:28px;">
                <table style="width:100%; border-collapse:collapse; font-size:13px;">
                  <thead>
                    <tr>
                      <th ${thL}>Date</th>
                      <th ${thL}>Client</th>
                      <th ${thL}>SO#</th>
                      <th ${thL}>DR#</th>
                      <th ${thL}>PR#</th>
                      <th ${thR}>Amount</th>
                      <th ${thL}>Reference / Notes</th>
                      <th ${thL}>Input By</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${onlinePayments
                      .map((p: any, i: number) => {
                        const order = p.orders || {};
                        const row = i % 2 === 0 ? trNorm : trAlt;
                        return `<tr ${row}>
                        <td ${tdL} style="padding:8px 12px; font-family:monospace; color:#64748b; font-size:11px;">${
                          p.report_date
                        }</td>
                        <td ${tdL} style="padding:8px 12px; font-weight:700; color:#e2e8f0;">${
                          p.customer_name || order.client_name || '—'
                        }</td>
                        <td ${tdL} style="padding:8px 12px; font-family:monospace; color:#94a3b8;">${
                          order.order_number || '—'
                        }</td>
                        <td ${tdL} style="padding:8px 12px; font-family:monospace; color:#94a3b8;">${
                          order.dr_number || '—'
                        }</td>
                        <td ${tdL} style="padding:8px 12px; font-family:monospace; color:#fcd34d;">${
                          p.pr_number || order.pr_number || '—'
                        }</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#38bdf8; font-weight:900;">${fmt(
                          Number(p.amount || 0)
                        )}</td>
                        <td ${tdL} style="padding:8px 12px; color:#7dd3fc; font-size:12px;">${
                          p.notes?.trim() || '—'
                        }</td>
                        <td ${tdL} style="padding:8px 12px; color:#cbd5e1; font-size:12px; white-space:nowrap;">${paymentInputByW(p)}</td>
                      </tr>`;
                      })
                      .join('')}
                    <tr style="background:#1e293b; border-top:2px solid #475569;">
                      <td colspan="5" ${tdL} style="padding:10px 12px; font-weight:900; color:#38bdf8; font-size:11px; text-transform:uppercase; letter-spacing:1px;">TOTAL ONLINE</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#38bdf8; font-weight:900;">${fmt(
                      onlinePayments.reduce(
                        (s: number, p: any) => s + Number(p.amount || 0),
                        0
                      )
                    )}</td>
                      <td></td>
                      <td></td>
                    </tr>
                  </tbody>
                </table>
              </div>`
                  : ''
              }

              <!-- CLIENT SALES & PAYMENTS -->
              <h3 style="color:#f59e0b; font-size:12px; font-weight:700; letter-spacing:2px; text-transform:uppercase; margin:0 0 12px 0;">👤 Sales & Payments by Client</h3>
              <div style="overflow-x:auto; margin-bottom:8px;">
                <table style="width:100%; border-collapse:collapse; font-size:13px;">
                  <thead>
                    <tr>
                      <th ${thL}>Client</th>
                      <th ${thL}>Agent</th>
                      <th ${thR}>Total Sales</th>
                      <th ${thR}>Cash Paid</th>
                      <th ${thR}>Cheque Paid</th>
                      <th ${thR}>Online Paid</th>
                      <th ${thR}>Total Paid</th>
                      <th ${thR}>Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${clientRows
                      .map((r, i) => {
                        const balColor =
                          r.balance > 0
                            ? '#ef4444'
                            : r.balance < 0
                            ? '#38bdf8'
                            : '#475569';
                        const balText =
                          r.balance !== 0
                            ? fmt(Math.abs(r.balance)) +
                              (r.balance < 0 ? ' (over)' : '')
                            : '—';
                        const row = i % 2 === 0 ? trNorm : trAlt;
                        return `<tr ${row}>
                        <td ${tdL} style="padding:8px 12px; font-weight:700; color:#e2e8f0;">${
                          r.client
                        }</td>
                        <td ${tdL} style="padding:8px 12px; color:#64748b; font-size:11px;">${
                          r.agent
                        }</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#6ee7b7;">${
                          r.sales > 0 ? fmt(r.sales) : '—'
                        }</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#93c5fd;">${
                          r.cash > 0 ? fmt(r.cash) : '—'
                        }</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#fcd34d;">${
                          r.cheque > 0 ? fmt(r.cheque) : '—'
                        }</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#7dd3fc;">${
                          r.online > 0 ? fmt(r.online) : '—'
                        }</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${
                          r.totalPaid > 0 ? fmt(r.totalPaid) : '—'
                        }</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:${balColor}; font-weight:700;">${balText}</td>
                      </tr>`;
                      })
                      .join('')}
                    ${(() => {
                      const ts = clientRows.reduce((s, r) => s + r.sales, 0);
                      const tc = clientRows.reduce((s, r) => s + r.cash, 0);
                      const tch = clientRows.reduce((s, r) => s + r.cheque, 0);
                      const to = clientRows.reduce((s, r) => s + r.online, 0);
                      const tp = tc + tch + to;
                      return `<tr style="background:#1e293b; border-top:2px solid #475569;">
                        <td colspan="2" ${tdL} style="padding:10px 12px; font-weight:900; color:#f59e0b; font-size:11px; text-transform:uppercase; letter-spacing:1px;">TOTAL</td>
                        <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(
                        ts
                      )}</td>
                        <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#93c5fd; font-weight:900;">${fmt(
                        tc
                      )}</td>
                        <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#fcd34d; font-weight:900;">${fmt(
                        tch
                      )}</td>
                        <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#7dd3fc; font-weight:900;">${fmt(
                        to
                      )}</td>
                        <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(
                        tp
                      )}</td>
                        <td></td>
                      </tr>`;
                    })()}
                  </tbody>
                </table>
              </div>

            </div>
          `;
        } // end branch loop

        emailHtml += `
          <p style="text-align:center; color:#475569; font-size:12px; margin-top:32px;">
            Generated by EconoPOS • Weekly Report • ${weekStart} to ${weekEnd}
          </p>
        </div>`;

        const emailList = org.owner_email
          .split(',')
          .map((e: string) => e.trim())
          .filter(Boolean);
        if (emailList.length > 0) {
          try {
            await resend.emails.send({
              from: 'Econo Drugstore <stock@alerts.econo-pos.com>',
              to: emailList,
              subject: `📅 Weekly Report — ${weekStart} to ${weekEnd} | ${org.name}`,
              html: emailHtml,
            });
            console.log(
              `✅ Weekly email sent to ${org.owner_email} (${org.name})`
            );
          } catch (err) {
            console.error(`❌ Weekly email failed for ${org.name}:`, err);
          }
        }
      } // end org loop

      return NextResponse.json({
        success: true,
        message: `Weekly email reports sent for ${weekStart} to ${weekEnd}`,
      });
    }
    // ==================== MONTHLY EMAIL REPORT (LAST DAY OF MONTH) - OFFICE BRANCHES ====================
    if (type === 'MONTHLY_EMAIL') {
      console.log('📧 Starting Monthly Email Report - Office Branches Only');

      const { data: monthlyOrgs } = await supabaseAdmin
        .from('organizations')
        .select('id, name, owner_email')
        .not('owner_email', 'is', null);

      // Compute the full month range: first day → last day of current month (PHT)
      const todayDateM = new Date(todayPHT);
      let monthStart = new Date(todayDateM.getFullYear(), todayDateM.getMonth(), 1)
        .toISOString().split('T')[0];
      let monthEnd = todayPHT; // last day of month (cron fires on last day)
      let monthLabel = todayDateM.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

      // Optional ?month=YYYY-MM override — lets this be triggered for a specific past month
      // instead of only "current month up to today". Any missing/malformed value is ignored
      // and falls straight back to the default above, so the existing no-param cron call is
      // completely unaffected.
      if (monthParam && /^\d{4}-\d{2}$/.test(monthParam)) {
        const [yStr, mStr] = monthParam.split('-');
        const y = Number(yStr);
        const m = Number(mStr) - 1; // 0-indexed
        const requestedStart = new Date(y, m, 1);
        const todayCutoff = new Date(todayPHT + 'T00:00:00');
        if (!isNaN(requestedStart.getTime()) && requestedStart <= todayCutoff) {
          const requestedLastDay = new Date(y, m + 1, 0); // last calendar day of that month
          const clippedEnd = requestedLastDay > todayCutoff ? todayCutoff : requestedLastDay;
          monthStart = requestedStart.toISOString().split('T')[0];
          monthEnd = clippedEnd.toISOString().split('T')[0];
          monthLabel = requestedStart.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
        }
      }

      // Build array of all dates in the month
      const monthDates: string[] = [];
      const cursor = new Date(monthStart + 'T00:00:00');
      const endDate = new Date(monthEnd + 'T00:00:00');
      while (cursor <= endDate) {
        monthDates.push(cursor.toISOString().split('T')[0]);
        cursor.setDate(cursor.getDate() + 1);
      }

      // Sunday–Saturday week windows overlapping this month, clipped to the month's own
      // start/end — same approach as the Drugstore Monthly Incentive Tracker, used below for
      // the new Agent Collection Quota table. realStart/realEnd is the full, unclipped week,
      // used to judge a week's quota fairly even when this month's slice of it is short.
      type WeekWindow = { start: string; end: string; days: number; realStart: string; realEnd: string };
      const weekWindows: WeekWindow[] = [];
      {
        const monthStartDateObj = new Date(monthStart + 'T00:00:00');
        const monthEndDateObj = new Date(monthEnd + 'T00:00:00');
        let wkCursor = new Date(monthStartDateObj);
        while (wkCursor <= monthEndDateObj) {
          const dow = wkCursor.getDay(); // 0=Sun..6=Sat
          const windowStart = new Date(wkCursor);
          windowStart.setDate(wkCursor.getDate() - dow);
          const windowEnd = new Date(windowStart);
          windowEnd.setDate(windowStart.getDate() + 6);
          const clippedStart = windowStart < monthStartDateObj ? monthStartDateObj : windowStart;
          const clippedEnd = windowEnd > monthEndDateObj ? monthEndDateObj : windowEnd;
          const days = Math.round((clippedEnd.getTime() - clippedStart.getTime()) / 86400000) + 1;
          weekWindows.push({
            start: clippedStart.toISOString().split('T')[0],
            end: clippedEnd.toISOString().split('T')[0],
            days,
            realStart: windowStart.toISOString().split('T')[0],
            realEnd: windowEnd.toISOString().split('T')[0],
          });
          wkCursor = new Date(windowEnd);
          wkCursor.setDate(windowEnd.getDate() + 1);
        }
      }
      // Full span needed to fetch every edge week's complete Sun–Sat data, including the day
      // or two on either side that belong to the adjacent month.
      const weekRangeStart = weekWindows[0]?.realStart || monthStart;
      const weekRangeEnd = weekWindows[weekWindows.length - 1]?.realEnd || monthEnd;
      const fmtWeekRange = (w: { start: string; end: string }) => {
        const s = new Date(w.start + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        if (w.start === w.end) return s;
        const e = new Date(w.end + 'T00:00:00').toLocaleDateString('en-US', { day: 'numeric' });
        return `${s}–${e}`;
      };

      for (const org of monthlyOrgs || []) {
        if (!org.owner_email) continue;

        const { data: officeBranchesRaw } = await supabaseAdmin
          .from('branches')
          .select('*')
          .eq('org_id', org.id)
          .eq('is_office_use', true);

        const officeBranches = (officeBranchesRaw || []).filter(
          (b: any) => b.test_env !== true
        );

        if (!officeBranches || officeBranches.length === 0) {
          console.log(`⏭️ ${org.name} has no office branches, skipping monthly email`);
          continue;
        }

        let emailHtml = `
          <div style="font-family: Arial, sans-serif; max-width: 1000px; margin: 0 auto; padding: 30px; background: #0f172a; color: #e2e8f0;">
            <h1 style="color: #f59e0b; text-align: center; margin-bottom: 4px;">📆 Monthly Report</h1>
            <p style="text-align:center; color:#64748b; margin:0 0 4px 0; font-size:16px;">${org.name}</p>
            <p style="text-align:center; color:#94a3b8; margin:0 0 24px 0; font-size:14px;">${monthLabel} • ${monthStart} — ${monthEnd}</p>
            <hr style="border: 1px solid #334155; margin-bottom: 30px;">
        `;

        for (const b of officeBranches) {
          const [
            { data: reportsData },
            { data: ordersData },
            { data: paymentsData },
            { data: expensesData },
            { data: profilesData },
            { data: purchaseOrdersData },
            { data: paymentsDataWide },
          ] = await Promise.all([
            supabaseAdmin
              .from('daily_reports')
              .select('*')
              .eq('branch_id', b.id)
              .in('report_date', monthDates),

            supabaseAdmin
              .from('orders')
              .select('id, total_amount, generic_amt, branded_amt, discount_total, client_name, created_date_pht, agent, order_number, dr_number')
              .eq('branch_id', b.id)
              .in('created_date_pht', monthDates),

            supabaseAdmin
              .from('daily_payments')
              .select(`
                *,
                orders ( id, order_number, dr_number, client_name, agent, generic_amt, branded_amt, discount_total, total_amount )
              `) // * = every payment column (incl. created_by for "Input By") without failing if a column is renamed
              .eq('branch_id', b.id)
              .in('report_date', monthDates),

            supabaseAdmin
              .from('daily_expenses')
              .select('amount, report_date')
              .eq('branch_id', b.id)
              .in('report_date', monthDates),

            supabaseAdmin
              .from('profiles')
              .select('full_name, agent_weekly_quota')
              .not('agent_weekly_quota', 'is', null)
              .gt('agent_weekly_quota', 0),

            supabaseAdmin
              .from('purchase_orders')
              .select('id, supplier_name, po_number, invoice_id, total_amount, generic_amt, branded_amt, created_date_pht, status, is_checked, notes, created_by')
              .eq('branch_id', b.id)
              .in('created_date_pht', monthDates)
              .order('created_date_pht', { ascending: true }),

            supabaseAdmin
              .from('daily_payments')
              .select(`
                id, amount, payment_method, report_date, order_id, cheque_date,
                customer_name, pr_number, notes,
                orders ( id, order_number, dr_number, client_name, agent, generic_amt, branded_amt, discount_total, total_amount )
              `)
              .eq('branch_id', b.id)
              .gte('report_date', weekRangeStart)
              .lte('report_date', weekRangeEnd),
          ]);

          // ── Office account lookup ──
          const clientNames = [
            ...new Set((ordersData || []).map((o: any) => o.client_name).filter(Boolean)),
            ...new Set((paymentsDataWide || []).map((p: any) => (p.orders as any)?.client_name || p.customer_name).filter(Boolean)),
          ];
          let officeMap: Record<string, boolean> = {};
          if (clientNames.length > 0) {
            const { data: clientsData } = await supabaseAdmin
              .from('clients')
              .select('client_name, is_office_account')
              .in('client_name', clientNames);
            (clientsData || []).forEach((c: any) => {
              officeMap[c.client_name] = c.is_office_account === true;
            });
          }

          const isOfficeOrder = (o: any) => officeMap[o.client_name] || false;
          const isOfficePayment = (p: any) =>
            officeMap[(p.orders as any)?.client_name || p.customer_name || ''] || false;
          // Post-dated cheque (PDC) = cheque whose cheque_date is AFTER the day it was collected.
          // PDCs are never counted in any total in this report (cheque, collections, client paid).
          const isPostDatedCheque = (p: any) =>
            (p.payment_method || '').toUpperCase() === 'CHEQUE' && !!p.cheque_date && String(p.cheque_date).slice(0, 10) > p.report_date;
          const pdcNotCounted = (paymentsData || []).filter((p: any) => isPostDatedCheque(p) && !isOfficePayment(p));
          const pdcNotCountedTotal = pdcNotCounted.reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
          const paymentsCounted = (paymentsData || []).filter((p: any) => !isPostDatedCheque(p));

          // ── Report map ──
          const reportMap: Record<string, any> = {};
          (reportsData || []).forEach((r: any) => { reportMap[r.report_date] = r; });

          // ── Totals ──
          const totalExpenses = (expensesData || []).reduce(
            (s: number, e: any) => s + Number(e.amount || 0), 0
          );

          let monthGenTotal = 0, monthBrdTotal = 0, monthDiscTotal = 0, monthOthersTotal = 0;
          let monthCashTotal = 0, monthChequeTotal = 0, monthOnlineTotal = 0;

          const dayRows: Array<{
            dateStr: string;
            gen: number; brd: number; disc: number; others: number; netTotal: number;
            cash: number; cheque: number; online: number;
            hasReport: boolean; isChecked: boolean;
          }> = monthDates.map((dateStr) => {
            const report = reportMap[dateStr];
            const dayOrders = (ordersData || []).filter((o: any) => o.created_date_pht === dateStr);
            const others = dayOrders.filter(isOfficeOrder)
              .reduce((s: number, o: any) => s + Number(o.total_amount || 0), 0);
            const gen = Number(report?.generic_sales || 0);
            const brd = Number(report?.branded_sales || 0);
            const disc = Number(report?.discount_total || 0);
            const netTotal = gen + brd - disc - others;

            const dayPay = paymentsCounted.filter((p: any) => p.report_date === dateStr);
            const cash = dayPay.filter((p: any) => p.payment_method === 'CASH' && !isOfficePayment(p))
              .reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
            const cheque = dayPay.filter((p: any) => p.payment_method === 'CHEQUE' && !isOfficePayment(p))
              .reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
            const online = dayPay.filter((p: any) => p.payment_method === 'ONLINE' && !isOfficePayment(p))
              .reduce((s: number, p: any) => s + Number(p.amount || 0), 0);

            monthGenTotal += gen; monthBrdTotal += brd; monthDiscTotal += disc; monthOthersTotal += others;
            monthCashTotal += cash; monthChequeTotal += cheque; monthOnlineTotal += online;

            return { dateStr, gen, brd, disc, others, netTotal, cash, cheque, online, hasReport: !!report, isChecked: report?.is_checked || false };
          });

          const monthNetTotal = monthGenTotal + monthBrdTotal - monthDiscTotal - monthOthersTotal;
          const monthActualCash = monthCashTotal - totalExpenses;
          // Cash + cheque together, net of expenses — cheques are still real collected money, this
          // is "what we actually have" beyond just the physical cash-on-hand figure above.
          const monthActualCashCheque = monthCashTotal + monthChequeTotal - totalExpenses;

          // ── Purchase Orders ──
          const poTotal = (purchaseOrdersData || []).reduce((s: number, p: any) => s + Number(p.total_amount || 0), 0);
          const poGenTotal = (purchaseOrdersData || []).reduce((s: number, p: any) => s + Number(p.generic_amt || 0), 0);
          const poBrdTotal = (purchaseOrdersData || []).reduce((s: number, p: any) => s + Number(p.branded_amt || 0), 0);

          // Resolve created_by UUIDs to full names
          const poUserIds = [...new Set((purchaseOrdersData || []).map((p: any) => p.created_by).filter(Boolean))];
          const poUserNameMap: Record<string, string> = {};
          if (poUserIds.length > 0) {
            const { data: poProfiles } = await supabaseAdmin
              .from('profiles')
              .select('id, full_name')
              .in('id', poUserIds);
            (poProfiles || []).forEach((pr: any) => {
              if (pr.id && pr.full_name) poUserNameMap[pr.id] = pr.full_name.trim();
            });
          }

          // Group POs by supplier, sorted by total desc
          const poBySupplier = new Map<string, { generic: number; branded: number; total: number; count: number; allChecked: boolean; hasReceived: boolean; inputBy: Set<string> }>();
          (purchaseOrdersData || []).forEach((p: any) => {
            const supplier = p.supplier_name || 'UNKNOWN';
            const ex = poBySupplier.get(supplier) || { generic: 0, branded: 0, total: 0, count: 0, allChecked: true, hasReceived: false, inputBy: new Set<string>() };
            const inputName = poUserNameMap[p.created_by] || p.created_by || 'UNKNOWN';
            ex.inputBy.add(inputName);
            poBySupplier.set(supplier, {
              generic: ex.generic + Number(p.generic_amt || 0),
              branded: ex.branded + Number(p.branded_amt || 0),
              total: ex.total + Number(p.total_amount || 0),
              count: ex.count + 1,
              allChecked: ex.allChecked && !!p.is_checked,
              hasReceived: ex.hasReceived || p.status === 'RECEIVED',
              inputBy: ex.inputBy,
            });
          });
          const poRows = Array.from(poBySupplier.entries())
            .map(([supplier, v]) => ({ supplier, ...v, inputBy: Array.from(v.inputBy).join(', ') || '—' }))
            .sort((a, b) => b.total - a.total);

          // ── Agent sales + quota ──
          // Daily quota = weekly_quota / 6 (Mon–Sat, Sunday is non-working)
          // Monthly quota = daily_quota × number of Mon–Sat days in the month
          const workingDaysInMonth = (() => {
            // Derived from monthStart (not todayDateM) so this stays correct when ?month=
            // overrides the report to a past month — todayDateM is always the ACTUAL
            // current month, which is only the right month to use here by default.
            const reportMonthDate = new Date(monthStart + 'T00:00:00');
            let count = 0;
            const d = new Date(reportMonthDate.getFullYear(), reportMonthDate.getMonth(), 1);
            const lastDay = new Date(reportMonthDate.getFullYear(), reportMonthDate.getMonth() + 1, 0).getDate();
            for (let day = 1; day <= lastDay; day++) {
              d.setDate(day);
              const dow = d.getDay(); // 0 = Sun, 6 = Sat
              if (dow !== 0) count++; // Mon–Sat
            }
            return count;
          })();
          const quotaMap = new Map<string, number>();
          (profilesData || []).forEach((p: any) => {
            if (p.full_name) {
              const dailyQuota = Number(p.agent_weekly_quota || 0) / 6;
              const monthlyQuota = dailyQuota * workingDaysInMonth;
              quotaMap.set(p.full_name.trim().toUpperCase(), monthlyQuota);
            }
          });

          const agentSalesMap = new Map<string, { total: number; generic: number; branded: number; discount: number; displayName: string }>();
          (profilesData || []).forEach((p: any) => {
            if (p.full_name) {
              const key = p.full_name.trim().toUpperCase();
              agentSalesMap.set(key, { total: 0, generic: 0, branded: 0, discount: 0, displayName: p.full_name.trim() });
            }
          });
          (ordersData || []).filter((o: any) => !isOfficeOrder(o)).forEach((o: any) => {
            const display = (o.agent || 'MAIN OFFICE').trim();
            const key = display.toUpperCase();
            const ex = agentSalesMap.get(key);
            agentSalesMap.set(key, {
              total: (ex?.total || 0) + Number(o.total_amount || 0),
              generic: (ex?.generic || 0) + Number(o.generic_amt || 0),
              branded: (ex?.branded || 0) + Number(o.branded_amt || 0),
              discount: (ex?.discount || 0) + Number(o.discount_total || 0),
              displayName: ex?.displayName || display,
            });
          });

          const agentSalesRows = Array.from(agentSalesMap.entries())
            // Quota basis = GENERIC NET (generic − discount); branded excluded, whole discount_total treated as generic.
            .map(([key, v]) => ({ agent: v.displayName, total: v.total, generic: v.generic, branded: v.branded, discount: v.discount, genNet: v.generic - v.discount, quota: quotaMap.get(key) || 0 }))
            .filter(r => r.total > 0)
            .sort((a, b) => b.total - a.total);

          // ── Agent collections ──
          // Generic / Branded / Discount split of a collection is allocated pro-rata from the
          // linked SO's own mix (payment ÷ SO net), so the three always net back to the amount
          // collected. Payments with no linked SO (legacy / standalone) can't be split — they
          // stay in the Total and are counted in `unallocated` instead.
          const agentCollMap = new Map<string, { cash: number; cheque: number; online: number; generic: number; branded: number; discount: number; unallocated: number; quotaGenNet: number; pdc: number }>();
          paymentsCounted.filter((p: any) => !isOfficePayment(p)).forEach((p: any) => {
            const agent = ((p.orders as any)?.agent || 'MAIN OFFICE').trim();
            const key = agent.toUpperCase();
            if (!agentCollMap.has(key)) agentCollMap.set(key, { cash: 0, cheque: 0, online: 0, generic: 0, branded: 0, discount: 0, unallocated: 0, quotaGenNet: 0, pdc: 0 });
            const entry = agentCollMap.get(key)!;
            const method = (p.payment_method || 'CASH').toUpperCase();
            const amt = Number(p.amount || 0);
            if (method === 'CASH') entry.cash += amt;
            else if (method === 'CHEQUE') entry.cheque += amt;
            else entry.online += amt;
            const ord = p.orders as any;
            const oGen = Number(ord?.generic_amt || 0);
            const oBrd = Number(ord?.branded_amt || 0);
            const oDisc = Number(ord?.discount_total || 0);
            const oNet = oGen + oBrd - oDisc;
            if (ord && oNet > 0) {
              const share = amt / oNet;
              entry.generic += oGen * share;
              entry.branded += oBrd * share;
              entry.discount += oDisc * share;
              // quota basis: cash + online + dated cheques (no PDC)
              if (method === 'CASH' || method === 'ONLINE' || (method === 'CHEQUE' && (!p.cheque_date || String(p.cheque_date).slice(0, 10) <= p.report_date)))
                entry.quotaGenNet += (oGen - oDisc) * share;
            } else {
              entry.unallocated += amt;
            }
          });
          // Post-dated cheques: NOT included in any column above, shown separately in the PDC column.
          pdcNotCounted.forEach((p: any) => {
            const key = ((p.orders as any)?.agent || 'MAIN OFFICE').trim().toUpperCase();
            if (!agentCollMap.has(key))
              agentCollMap.set(key, { cash: 0, cheque: 0, online: 0, generic: 0, branded: 0, discount: 0, unallocated: 0, quotaGenNet: 0, pdc: 0 });
            agentCollMap.get(key)!.pdc += Number(p.amount || 0);
          });
          const agentCollRows = Array.from(agentCollMap.entries())
            .map(([key, v]) => ({
              agent: key.charAt(0) + key.slice(1).toLowerCase(),
              cash: v.cash, cheque: v.cheque, online: v.online,
              generic: v.generic, branded: v.branded, discount: v.discount, unallocated: v.unallocated, quotaGenNet: v.quotaGenNet, pdc: v.pdc,
              total: v.cash + v.cheque + v.online,
            }))
            .sort((a, b) => b.total - a.total);

          // ── Agent quota checker (office incentives, COLLECTION generic-net basis) ──
          // Same rules as the Weekly Report's checker: daily quota = agent_weekly_quota ÷ 6 (Mon–Sat),
          // ₱200 per day hit, ₱500 per week hit, plus ₱1,000 if the month's generic net meets the
          // monthly quota. All stack. Daily/weekly figures here cover the weeks whose Saturday falls
          // in this month — exactly the weeks paid out by this month's Saturday Weekly Reports — and
          // each is judged on its full real Sun–Sat week. A week ending next month is paid next month.
          const OFFICE_DAILY_INCENTIVE = 200;
          const OFFICE_WEEKLY_INCENTIVE = 500;
          const OFFICE_MONTHLY_INCENTIVE = 1000;
          const datesBetween = (from: string, to: string) => {
            const out: string[] = [];
            const c = new Date(from + 'T00:00:00');
            const e = new Date(to + 'T00:00:00');
            while (c <= e) {
              out.push(c.toISOString().split('T')[0]);
              c.setDate(c.getDate() + 1);
            }
            return out;
          };
          const isWorkingDayM = (ds: string) => new Date(ds + 'T00:00:00').getDay() !== 0;
          const weeklyQuotaMap = new Map<string, number>();
          (profilesData || []).forEach((p: any) => {
            if (p.full_name) weeklyQuotaMap.set(p.full_name.trim().toUpperCase(), Number(p.agent_weekly_quota || 0));
          });
          // COLLECTION basis: generic-net part of each payment (payment × (generic − discount) ÷ SO
          // net), by report_date. Branded never counts; payments with no linked SO don't count.
          // CASH, ONLINE and DATED cheques count toward the quota. A cheque counts when its cheque_date
          // is on/before the day it was collected (report_date) — post-dated cheques (PDC) don't.
          // A cheque with no cheque_date on file is treated as dated.
          const isQuotaCountable = (p: any) => {
            const method = (p.payment_method || 'CASH').toUpperCase();
            if (method === 'CASH' || method === 'ONLINE') return true;
            if (method === 'CHEQUE') return !p.cheque_date || String(p.cheque_date).slice(0, 10) <= p.report_date;
            return false;
          };
          const rawGenNet = (p: any) => {
            const ord = p.orders as any;
            const oGen = Number(ord?.generic_amt || 0);
            const oBrd = Number(ord?.branded_amt || 0);
            const oDisc = Number(ord?.discount_total || 0);
            const oNet = oGen + oBrd - oDisc;
            return ord && oNet > 0 ? Number(p.amount || 0) * ((oGen - oDisc) / oNet) : 0;
          };
          const collGenNet = (p: any) => (isQuotaCountable(p) ? rawGenNet(p) : 0);
          const isPdc = (p: any) =>
            (p.payment_method || '').toUpperCase() === 'CHEQUE' && !!p.cheque_date && String(p.cheque_date).slice(0, 10) > p.report_date;
          const agentNetByDate = new Map<string, { displayName: string; byDate: Map<string, number>; pdc: number; pdcFull: number }>();
          (paymentsDataWide || []).filter((p: any) => !isOfficePayment(p)).forEach((p: any) => {
            const display = ((p.orders as any)?.agent || 'MAIN OFFICE').trim();
            const key = display.toUpperCase();
            if (!agentNetByDate.has(key)) {
              agentNetByDate.set(key, { displayName: agentSalesMap.get(key)?.displayName || display, byDate: new Map(), pdc: 0, pdcFull: 0 });
            }
            const entry = agentNetByDate.get(key)!;
            const m = entry.byDate;
            m.set(p.report_date, (m.get(p.report_date) || 0) + collGenNet(p));
            if (p.report_date >= monthStart && p.report_date <= monthEnd) {
              if (isPdc(p)) { entry.pdc += rawGenNet(p); entry.pdcFull += Number(p.amount || 0); }
            }
          });
          const monthlyQuotaCheckRows = Array.from(agentNetByDate.entries())
            .map(([key, v]) => {
              const weeklyQuota = weeklyQuotaMap.get(key) || 0;
              const dailyQuota = weeklyQuota / 6;
              const netOn = (ds: string) => v.byDate.get(ds) || 0;
              const weeks = weekWindows.map((w) => {
                const realDates = datesBetween(w.realStart, w.realEnd);
                const weekNet = realDates.reduce((s, ds) => s + netOn(ds), 0);
                const monthSliceNet = datesBetween(w.start, w.end).reduce((s, ds) => s + netOn(ds), 0);
                const daysHit = realDates.filter((ds) => dailyQuota > 0 && isWorkingDayM(ds) && netOn(ds) >= dailyQuota).length;
                const weekHit = weeklyQuota > 0 && weekNet >= weeklyQuota;
                const paidThisMonth = w.realEnd >= monthStart && w.realEnd <= monthEnd;
                return { weekNet, monthSliceNet, daysHit, weekHit, paidThisMonth };
              });
              const paidWeeks = weeks.filter((w) => w.paidThisMonth);
              const daysHit = paidWeeks.reduce((s, w) => s + w.daysHit, 0);
              const weeksHit = paidWeeks.filter((w) => w.weekHit).length;
              const monthNet = monthDates.reduce((s, ds) => s + netOn(ds), 0);
              const monthlyQuota = dailyQuota * workingDaysInMonth;
              const monthHit = monthlyQuota > 0 && monthNet >= monthlyQuota;
              const dailyPay = daysHit * OFFICE_DAILY_INCENTIVE;
              const weeklyPay = weeksHit * OFFICE_WEEKLY_INCENTIVE;
              const monthlyPay = monthHit ? OFFICE_MONTHLY_INCENTIVE : 0;
              return {
                key, agent: v.displayName, isOffice: false, dailyQuota, weeklyQuota, weeks, daysHit, weeksHit,
                monthNet, monthlyQuota, monthHit, dailyPay, weeklyPay, monthlyPay,
                totalPay: dailyPay + weeklyPay + monthlyPay,
                excludedPdc: v.pdc,
                excludedPdcFull: v.pdcFull,
              };
            })
            .filter((r) => r.monthNet !== 0 || r.weeks.some((w) => w.weekNet !== 0) || r.excludedPdcFull > 0)
            .sort((a, b) => b.monthNet - a.monthNet);

          // Office (branch) quota: everyone's generic-net CASH + ONLINE collections combined vs the branch's
          // daily_generic_quota — cheques (dated or not) don't count for the office, only for agents.
          // Weekly = daily × 6, monthly = daily × Mon–Sat days. ₱200 / ₱500 / ₱1,000.
          const isOfficeQuotaCountable = (p: any) => {
            const method = (p.payment_method || 'CASH').toUpperCase();
            return method === 'CASH' || method === 'ONLINE';
          };
          const officeByDate = new Map<string, number>();
          (paymentsDataWide || [])
            .filter((p: any) => !isOfficePayment(p) && isOfficeQuotaCountable(p))
            .forEach((p: any) => officeByDate.set(p.report_date, (officeByDate.get(p.report_date) || 0) + rawGenNet(p)));
          let officePdc = 0;
          let officePdcFull = 0;
          agentNetByDate.forEach((v) => {
            officePdc += v.pdc;
            officePdcFull += v.pdcFull;
          });
          const oDailyQuota = Number(b.daily_generic_quota || 0);
          const oWeeklyQuota = oDailyQuota * 6;
          const oNetOn = (ds: string) => officeByDate.get(ds) || 0;
          const oWeeks = weekWindows.map((w) => {
            const realDates = datesBetween(w.realStart, w.realEnd);
            const weekNet = realDates.reduce((s, ds) => s + oNetOn(ds), 0);
            const monthSliceNet = datesBetween(w.start, w.end).reduce((s, ds) => s + oNetOn(ds), 0);
            const daysHit = realDates.filter((ds) => oDailyQuota > 0 && isWorkingDayM(ds) && oNetOn(ds) >= oDailyQuota).length;
            const weekHit = oWeeklyQuota > 0 && weekNet >= oWeeklyQuota;
            const paidThisMonth = w.realEnd >= monthStart && w.realEnd <= monthEnd;
            return { weekNet, monthSliceNet, daysHit, weekHit, paidThisMonth };
          });
          const oPaidWeeks = oWeeks.filter((w) => w.paidThisMonth);
          const oDaysHit = oPaidWeeks.reduce((s, w) => s + w.daysHit, 0);
          const oWeeksHit = oPaidWeeks.filter((w) => w.weekHit).length;
          const oMonthNet = monthDates.reduce((s, ds) => s + oNetOn(ds), 0);
          const oMonthlyQuota = oDailyQuota * workingDaysInMonth;
          const oMonthHit = oMonthlyQuota > 0 && oMonthNet >= oMonthlyQuota;
          const officeMonthlyRow = {
            key: 'OFFICE_ROW',
            agent: '🏢 OFFICE',
            isOffice: true,
            dailyQuota: oDailyQuota,
            weeklyQuota: oWeeklyQuota,
            weeks: oWeeks,
            daysHit: oDaysHit,
            weeksHit: oWeeksHit,
            monthNet: oMonthNet,
            monthlyQuota: oMonthlyQuota,
            monthHit: oMonthHit,
            dailyPay: oDaysHit * OFFICE_DAILY_INCENTIVE,
            weeklyPay: oWeeksHit * OFFICE_WEEKLY_INCENTIVE,
            monthlyPay: oMonthHit ? OFFICE_MONTHLY_INCENTIVE : 0,
            totalPay: oDaysHit * OFFICE_DAILY_INCENTIVE + oWeeksHit * OFFICE_WEEKLY_INCENTIVE + (oMonthHit ? OFFICE_MONTHLY_INCENTIVE : 0),
            excludedPdc: officePdc,
            excludedPdcFull: officePdcFull,
          };
          // Everything that gets paid: each agent + the office
          const monthlyPayRows = [...monthlyQuotaCheckRows, officeMonthlyRow];

          // ── Quota breakdown by payment method (generic net) — the "Breakdown" column in the checker ──
          // Splits each row's generic-net collections into Cash / Online / Cheque (dated) / PDC so it's clear
          // what was counted: ✓ = counted toward that row's quota, ✗ = not counted.
          //   Agents (incl. MAIN OFFICE): cash ✓ online ✓ dated cheque ✓ PDC ✗
          //   🏢 OFFICE row:              cash ✓ online ✓ cheque ✗       PDC ✗
          // Cash + Online (+ Cheque for agents) = the row's Counted figure.
          type MethodBreakdown = { cash: number; online: number; cheque: number; pdc: number; other: number };
          const emptyBreakdown = (): MethodBreakdown => ({ cash: 0, online: 0, cheque: 0, pdc: 0, other: 0 });
          const addToBreakdown = (bd: MethodBreakdown, p: any) => {
            const g = rawGenNet(p);
            const method = (p.payment_method || 'CASH').toUpperCase();
            if (isPdc(p)) bd.pdc += g;
            else if (method === 'CASH') bd.cash += g;
            else if (method === 'ONLINE') bd.online += g;
            else if (method === 'CHEQUE') bd.cheque += g;
            else bd.other += g; // any other method: never counted
          };
          const breakdownByKey = new Map<string, MethodBreakdown>();
          const officeBreakdown = emptyBreakdown();
          (paymentsDataWide || [])
            .filter((p: any) => !isOfficePayment(p) && p.report_date >= monthStart && p.report_date <= monthEnd)
            .forEach((p: any) => {
              const k = ((p.orders as any)?.agent || 'MAIN OFFICE').trim().toUpperCase();
              if (!breakdownByKey.has(k)) breakdownByKey.set(k, emptyBreakdown());
              addToBreakdown(breakdownByKey.get(k)!, p);
              addToBreakdown(officeBreakdown, p);
            });
          breakdownByKey.set('OFFICE_ROW', officeBreakdown);

          // Per-cell breakdown for each week cell = this month's slice of that week (non-PDC payments;
          // OFFICE_ROW = everyone combined), matching the cell's figure
          const cellBdM = new Map<string, CellBreakdown>();
          (paymentsDataWide || [])
            .filter((p: any) => !isOfficePayment(p) && !isPdc(p) && p.report_date >= monthStart && p.report_date <= monthEnd)
            .forEach((p: any) => {
              const wi = weekWindows.findIndex((w) => p.report_date >= w.start && p.report_date <= w.end);
              if (wi < 0) return;
              const k = ((p.orders as any)?.agent || 'MAIN OFFICE').trim().toUpperCase();
              for (const ck of [`${k}|${wi}`, `OFFICE_ROW|${wi}`]) {
                if (!cellBdM.has(ck)) cellBdM.set(ck, emptyCellBreakdown());
                addToCellBreakdown(cellBdM.get(ck)!, p);
              }
            });
          // marks=false (TOTAL row): amounts only, since cheques count for some rows and not others
          const breakdownCellHtml = (key: string, chequeCounts: boolean, marks = true) => {
            const bd = breakdownByKey.get(key) || emptyBreakdown();
            const line = (label: string, amt: number, counted: boolean) => {
              const amtColor = amt === 0 ? '#475569' : !marks || counted ? '#e2e8f0' : '#64748b';
              const strike = marks && !counted && amt !== 0 ? 'text-decoration:line-through;' : '';
              const mark = !marks ? '' : counted ? ' <span style="color:#10b981;">✓</span>' : ' <span style="color:#ef4444;">✗</span>';
              return `<div style="white-space:nowrap;"><span style="color:#64748b;">${label}</span> <span style="color:${amtColor};${strike}">${amt !== 0 ? fmt(amt) : '—'}</span>${mark}</div>`;
            };
            return `<td style="padding:6px 10px; text-align:right; font-family:monospace; font-size:10px; line-height:1.55; border-left:1px solid #1e293b;">${line('Cash', bd.cash, true)}${line('Online', bd.online, true)}${line('Cheque', bd.cheque, chequeCounts)}${line('PDC', bd.pdc, false)}${bd.other !== 0 ? line('Other', bd.other, false) : ''}</td>`;
          };

          // ── Online payments ──
          const onlinePayments = (paymentsData || [])
            .filter((p: any) => p.payment_method === 'ONLINE')
            .sort((a: any, b: any) =>
              ((a.orders as any)?.client_name || a.customer_name || '').localeCompare(
                (b.orders as any)?.client_name || b.customer_name || ''
              )
            );
          const paymentInputByM = await buildPaymentInputByLookup(onlinePayments);

          // ── Client rows ──
          const clientSalesMap = new Map<string, { total: number; agent: string }>();
          (ordersData || []).filter((o: any) => !isOfficeOrder(o)).forEach((o: any) => {
            const client = o.client_name || 'WALK-IN';
            const ex = clientSalesMap.get(client);
            clientSalesMap.set(client, {
              total: (ex?.total || 0) + Number(o.total_amount || 0),
              agent: ex?.agent || o.agent || 'MAIN OFFICE',
            });
          });
          const clientPayMap = new Map<string, { cash: number; cheque: number; online: number }>();
          paymentsCounted.filter((p: any) => !isOfficePayment(p)).forEach((p: any) => {
            const client = (p.orders as any)?.client_name || p.customer_name || 'WALK-IN';
            if (!clientPayMap.has(client)) clientPayMap.set(client, { cash: 0, cheque: 0, online: 0 });
            const entry = clientPayMap.get(client)!;
            const method = (p.payment_method || 'CASH').toUpperCase();
            const amt = Number(p.amount || 0);
            if (method === 'CASH') entry.cash += amt;
            else if (method === 'CHEQUE') entry.cheque += amt;
            else entry.online += amt;
          });
          const allClientKeys = [...new Set([...clientSalesMap.keys(), ...clientPayMap.keys()])];
          const clientRows = allClientKeys.map((client) => {
            const sd = clientSalesMap.get(client);
            const pay = clientPayMap.get(client) || { cash: 0, cheque: 0, online: 0 };
            const totalPaid = pay.cash + pay.cheque + pay.online;
            return {
              client, agent: sd?.agent || '—', sales: sd?.total || 0,
              cash: pay.cash, cheque: pay.cheque, online: pay.online,
              totalPaid, balance: (sd?.total || 0) - totalPaid,
            };
          }).sort((a, b) => b.sales - a.sales);

          // ── Receivables ──
          // Every order for this branch with a balance still owed, regardless of which month it was
          // placed in — a receivable doesn't stop being outstanding just because the calendar page
          // turned, so this intentionally is NOT scoped to monthDates like the rest of this report.
          // due_date is nullable ("not applicable" per branch's own note). status != 'completed' is
          // done with an explicit OR for null so an order that's never had its status set doesn't
          // silently vanish from the list (plain .neq() would exclude nulls under SQL's 3-valued logic).
          const { data: receivableOrdersRaw } = await supabaseAdmin
            .from('orders')
            .select('id, order_number, client_name, agent, total_amount, generic_amt, branded_amt, discount_total, created_date_pht, due_date, status, remaining_balance, notes')
            .eq('branch_id', b.id)
            .or('status.neq.completed,status.is.null')
            .gt('remaining_balance', 0);

          type ReceivableRow = {
            soNumber: string; client: string; agent: string;
            generic: number; branded: number; discount: number; total: number;
            orderDate: string; dueDate: string | null; status: string; notes: string;
            remainingBalance: number; isOverdue: boolean;
          };
          const receivableRows: ReceivableRow[] = (receivableOrdersRaw || []).map((o: any) => ({
            soNumber: o.order_number || '—',
            client: o.client_name || 'WALK-IN',
            agent: o.agent || '—',
            generic: Number(o.generic_amt || 0),
            branded: Number(o.branded_amt || 0),
            discount: Number(o.discount_total || 0),
            total: Number(o.total_amount || 0),
            orderDate: o.created_date_pht,
            dueDate: o.due_date || null,
            status: o.status || '—',
            notes: o.notes?.trim() || '—',
            remainingBalance: Number(o.remaining_balance || 0),
            isOverdue: !!o.due_date && o.due_date < todayPHT,
          }));

          // Group client → due date → SO# rows, each level subtotaled; no-due-date bucket sorts last
          const receivablesByClient = new Map<string, ReceivableRow[]>();
          receivableRows.forEach((r) => {
            const arr = receivablesByClient.get(r.client) || [];
            arr.push(r);
            receivablesByClient.set(r.client, arr);
          });
          const receivableClientGroups = Array.from(receivablesByClient.entries())
            .map(([client, rows]) => {
              const byDueDate = new Map<string, ReceivableRow[]>();
              rows.forEach((r) => {
                const key = r.dueDate || 'NO_DUE_DATE';
                const arr = byDueDate.get(key) || [];
                arr.push(r);
                byDueDate.set(key, arr);
              });
              const dueDateGroups = Array.from(byDueDate.entries())
                .map(([key, dRows]) => ({
                  dueDate: key === 'NO_DUE_DATE' ? null : key,
                  rows: dRows,
                  subtotal: dRows.reduce((s, r) => s + r.remainingBalance, 0),
                }))
                .sort((a, b) => {
                  if (!a.dueDate && !b.dueDate) return 0;
                  if (!a.dueDate) return 1;
                  if (!b.dueDate) return -1;
                  return a.dueDate.localeCompare(b.dueDate);
                });
              return { client, clientTotal: rows.reduce((s, r) => s + r.remainingBalance, 0), dueDateGroups };
            })
            .sort((a, b) => b.clientTotal - a.clientTotal);

          const totalReceivables = receivableRows.reduce((s, r) => s + r.remainingBalance, 0);
          const overdueReceivables = receivableRows.filter((r) => r.isOverdue).reduce((s, r) => s + r.remainingBalance, 0);
          const notYetDueReceivables = receivableRows.filter((r) => !r.isOverdue && r.dueDate).reduce((s, r) => s + r.remainingBalance, 0);
          const noDueDateReceivables = receivableRows.filter((r) => !r.dueDate).reduce((s, r) => s + r.remainingBalance, 0);

          // ── KEY CLIENTS (top 10 per agent this month) ──
          // "Still Owed" reuses receivableOrdersRaw above (open SOs of any date) — read only.
          const keyClientsHtmlM = buildKeyClientsHtml({
            orders: ordersData || [],
            payments: paymentsData || [],
            openOrders: receivableOrdersRaw || [],
            isOfficeOrder,
            isOfficePayment,
            isPdc: isPostDatedCheque,
            periodWord: 'month',
          });

          // ── HTML helpers ──
          const fmt = (n: number) => `₱${n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
          const tdR = `style="padding:8px 12px; text-align:right; font-family:monospace;"`;
          const tdL = `style="padding:8px 12px; text-align:left;"`;
          const thR = `style="padding:10px 12px; text-align:right; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;"`;
          const thL = `style="padding:10px 12px; text-align:left; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;"`;
          const trAlt = `style="background:#1e293b;"`;
          const trNorm = `style="background:#0f172a;"`;

          emailHtml += `
            <div style="background:#1e293b; border-radius:16px; padding:24px; margin-bottom:32px; border:1px solid #334155;">
              <h2 style="color:#fbbf24; margin:0 0 20px 0; font-size:20px;">🏢 ${b.branch_name.toUpperCase()}</h2>

              <!-- MONTHLY TOTALS CARDS -->
              <table style="width:100%; border-collapse:collapse; margin-bottom:24px;">
                <tr>
                  <td style="padding:4px;">
                    <div style="background:#0f172a; border:1px solid #059669; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#10b981; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">GENERIC</div>
                      <div style="color:#fff; font-size:20px; font-weight:900; font-family:monospace;">${fmt(monthGenTotal)}</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:#0f172a; border:1px solid #7c3aed; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#a855f7; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">BRANDED</div>
                      <div style="color:#fff; font-size:20px; font-weight:900; font-family:monospace;">${fmt(monthBrdTotal)}</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:#0f172a; border:1px solid #d97706; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#f59e0b; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">OTHERS</div>
                      <div style="color:#f59e0b; font-size:20px; font-weight:900; font-family:monospace;">${fmt(monthOthersTotal)}</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:#0f172a; border:1px solid #ea580c; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#f97316; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">DISCOUNT</div>
                      <div style="color:#f97316; font-size:20px; font-weight:900; font-family:monospace;">${fmt(monthDiscTotal)}</div>
                    </div>
                  </td>
                </tr>
                <tr>
                  <td style="padding:4px;">
                    <div style="background:#064e3b; border:2px solid #10b981; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#10b981; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">NET SALES</div>
                      <div style="color:#10b981; font-size:22px; font-weight:900; font-family:monospace;">${fmt(monthNetTotal)}</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:#0f172a; border:1px solid #2563eb; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#60a5fa; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">CASH</div>
                      <div style="color:#fff; font-size:20px; font-weight:900; font-family:monospace;">${fmt(monthCashTotal)}</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:#0f172a; border:1px solid #0284c7; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#38bdf8; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">CHEQUE</div>
                      <div style="color:#fff; font-size:20px; font-weight:900; font-family:monospace;">${fmt(monthChequeTotal)}</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:#0f172a; border:1px solid #dc2626; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#f87171; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">EXPENSES</div>
                      <div style="color:#f87171; font-size:20px; font-weight:900; font-family:monospace;">${fmt(totalExpenses)}</div>
                    </div>
                  </td>
                </tr>
              </table>
              <div style="background:#064e3b; border:2px solid #10b981; border-radius:12px; padding:20px; text-align:center; margin-bottom:16px;">
                <div style="color:#10b981; font-size:12px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">ACTUAL CASH (COLLECTED − EXPENSES)</div>
                <div style="color:#10b981; font-size:28px; font-weight:900; font-family:monospace;">${fmt(monthActualCash)}</div>
              </div>
              <div style="background:#0c4a6e; border:2px solid #0ea5e9; border-radius:12px; padding:20px; text-align:center; margin-bottom:28px;">
                <div style="color:#38bdf8; font-size:12px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">ACTUAL CASH + CHEQUE (COLLECTED − EXPENSES)</div>
                <div style="color:#38bdf8; font-size:28px; font-weight:900; font-family:monospace;">${fmt(monthActualCashCheque)}</div>
                <div style="color:#64748b; font-size:10px; margin-top:4px;">What we actually have — cash and cheque together, net of expenses</div>
              </div>

              ${pdcNotCountedTotal > 0 ? `<div style="margin:-14px 0 24px 0; background:#422006; border:1px solid #b45309; border-radius:10px; padding:10px 14px; color:#fbbf24; font-size:12px;">⏳ Post-dated cheques not counted in any total in this report: <strong style="font-family:monospace;">${fmt(pdcNotCountedTotal)}</strong> <span style="color:#d6b25e; font-size:11px;">(${pdcNotCounted.length} cheque${pdcNotCounted.length === 1 ? '' : 's'} dated after the day collected — excluded from Cheque, Collections and Client Paid)</span></div>` : ''}

              <!-- CASH vs STOCKS SUMMARY -->
              <table style="width:100%; border-collapse:collapse; margin-bottom:28px;">
                <tr>
                  <td style="padding:4px;">
                    <div style="background:#064e3b; border:1px solid #10b981; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#10b981; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">💰 MONEY COMING IN</div>
                      <div style="color:#10b981; font-size:22px; font-weight:900; font-family:monospace;">${fmt(monthActualCash)}</div>
                      <div style="color:#64748b; font-size:10px; margin-top:4px;">Net Cash − Expenses</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:#450a0a; border:1px solid #ef4444; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:#f87171; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">📦 MONEY FOR STOCKS</div>
                      <div style="color:#f87171; font-size:22px; font-weight:900; font-family:monospace;">${fmt(poTotal)}</div>
                      <div style="color:#64748b; font-size:10px; margin-top:4px;">Total Purchase Orders</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:${monthActualCash - poTotal >= 0 ? '#064e3b' : '#450a0a'}; border:2px solid ${monthActualCash - poTotal >= 0 ? '#10b981' : '#ef4444'}; border-radius:12px; padding:16px; text-align:center;">
                      <div style="color:${monthActualCash - poTotal >= 0 ? '#10b981' : '#f87171'}; font-size:11px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">📊 NET POSITION</div>
                      <div style="color:${monthActualCash - poTotal >= 0 ? '#10b981' : '#f87171'}; font-size:22px; font-weight:900; font-family:monospace;">${fmt(monthActualCash - poTotal)}</div>
                      <div style="color:#64748b; font-size:10px; margin-top:4px;">Cash − Stock Spending</div>
                    </div>
                  </td>
                </tr>
              </table>

              ${poRows.length > 0 ? `
              <!-- PURCHASE ORDERS -->
              <h3 style="color:#f97316; font-size:12px; font-weight:700; letter-spacing:2px; text-transform:uppercase; margin:0 0 12px 0;">🧾 Purchase Orders This Month</h3>
              <div style="overflow-x:auto; margin-bottom:28px;">
                <table style="width:100%; border-collapse:collapse; font-size:13px;">
                  <thead>
                    <tr>
                      <th ${thL}>Supplier</th>
                      <th style="padding:10px 12px; text-align:center; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;"># POs</th>
                      <th ${thR}>Generic</th>
                      <th ${thR}>Branded</th>
                      <th ${thR}>Total</th>
                      <th ${thL}>Input By</th>
                      <th style="padding:10px 12px; text-align:center; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${poRows.map((p: any, i: number) => {
                      const row = i % 2 === 0 ? trNorm : trAlt;
                      const status = p.allChecked
                        ? '<span style="color:#10b981;font-size:10px;font-weight:700;">✓ ALL CHECKED</span>'
                        : p.hasReceived
                        ? '<span style="color:#60a5fa;font-size:10px;font-weight:700;">RECEIVED</span>'
                        : '<span style="color:#f97316;font-size:10px;font-weight:700;">PENDING</span>';
                      return `<tr ${row}>
                        <td ${tdL} style="padding:8px 12px; font-weight:700; color:#e2e8f0;">${p.supplier}</td>
                        <td style="padding:8px 12px; text-align:center; font-family:monospace; color:#94a3b8;">${p.count}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#6ee7b7;">${p.generic > 0 ? fmt(p.generic) : '—'}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#c4b5fd;">${p.branded > 0 ? fmt(p.branded) : '—'}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#f97316; font-weight:900;">${fmt(p.total)}</td>
                        <td ${tdL} style="padding:8px 12px; color:#94a3b8; font-size:11px;">${p.inputBy}</td>
                        <td style="padding:8px 12px; text-align:center;">${status}</td>
                      </tr>`;
                    }).join('')}
                    <tr style="background:#1e293b; border-top:2px solid #475569;">
                      <td ${tdL} style="padding:10px 12px; font-weight:900; color:#f97316; font-size:11px; text-transform:uppercase; letter-spacing:1px;">TOTAL</td>
                      <td style="padding:10px 12px; text-align:center; font-family:monospace; color:#94a3b8; font-weight:900;">${poRows.reduce((s: number, r: any) => s + r.count, 0)}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(poGenTotal)}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(poBrdTotal)}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#f97316; font-weight:900;">${fmt(poTotal)}</td>
                      <td></td><td></td>
                    </tr>
                  </tbody>
                </table>
              </div>` : ''}

              <!-- DAY BY DAY BREAKDOWN -->
              <h3 style="color:#94a3b8; font-size:12px; font-weight:700; letter-spacing:2px; text-transform:uppercase; margin:0 0 12px 0;">Day-by-Day Breakdown</h3>
              <div style="overflow-x:auto; margin-bottom:28px;">
                <table style="width:100%; border-collapse:collapse; font-size:13px;">
                  <thead>
                    <tr>
                      <th ${thL}>Day</th>
                      <th ${thR}>Generic</th>
                      <th ${thR}>Branded</th>
                      <th ${thR}>Others</th>
                      <th ${thR}>Disc</th>
                      <th ${thR}>Net Sales</th>
                      <th ${thR}>Cash</th>
                      <th ${thR}>Online</th>
                      <th ${thR}>Cheque</th>
                      <th style="padding:10px 12px; text-align:center; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${dayRows.map((d, i) => {
                      const date = new Date(d.dateStr + 'T00:00:00');
                      const dayLabel = date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
                      const isToday = d.dateStr === todayPHT;
                      const isFuture = date > new Date(todayPHT);
                      const status = isFuture
                        ? '<span style="color:#475569;font-size:10px;font-weight:700;">FUTURE</span>'
                        : !d.hasReport
                        ? '<span style="color:#ef4444;font-size:10px;font-weight:700;">MISSING</span>'
                        : d.isChecked
                        ? '<span style="color:#10b981;font-size:10px;font-weight:700;">✓ CHECKED</span>'
                        : '<span style="color:#f97316;font-size:10px;font-weight:700;">PENDING</span>';
                      const row = i % 2 === 0 ? trNorm : trAlt;
                      return `<tr ${row}>
                        <td ${tdL} style="padding:8px 12px; font-weight:700; color:${isToday ? '#10b981' : '#e2e8f0'};">${dayLabel}${isToday ? ' <span style="background:#10b981;color:#000;font-size:9px;font-weight:900;padding:1px 6px;border-radius:99px;">TODAY</span>' : ''}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#6ee7b7;">${d.hasReport ? fmt(d.gen) : '—'}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#c4b5fd;">${d.hasReport ? fmt(d.brd) : '—'}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#fcd34d;">${d.hasReport ? fmt(d.others) : '—'}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#fdba74;">${d.hasReport ? fmt(d.disc) : '—'}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#10b981; font-weight:900;">${d.hasReport ? fmt(d.netTotal) : '—'}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#93c5fd;">${fmt(d.cash)}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#c4b5fd;">${fmt(d.online)}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#7dd3fc;">${fmt(d.cheque)}</td>
                        <td style="padding:8px 12px; text-align:center;">${status}</td>
                      </tr>`;
                    }).join('')}
                    <tr style="background:#1e293b; border-top:2px solid #475569;">
                      <td ${tdL} style="padding:10px 12px; font-weight:900; color:#fff; font-size:12px; text-transform:uppercase; letter-spacing:1px;">MONTHLY TOTAL</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(monthGenTotal)}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(monthBrdTotal)}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#fcd34d; font-weight:900;">${fmt(monthOthersTotal)}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#fdba74; font-weight:900;">${fmt(monthDiscTotal)}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#10b981; font-weight:900;">${fmt(monthNetTotal)}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#93c5fd; font-weight:900;">${fmt(monthCashTotal)}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(monthOnlineTotal)}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#7dd3fc; font-weight:900;">${fmt(monthChequeTotal)}</td>
                      <td></td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <!-- AGENT SALES + QUOTA -->
              <h3 style="color:#94a3b8; font-size:12px; font-weight:700; letter-spacing:2px; text-transform:uppercase; margin:0 0 12px 0;">📦 Monthly Sales by Agent <span style="font-size:9px; letter-spacing:1px; color:#64748b; font-weight:400;">— reference only, no incentive</span></h3>
              <div style="overflow-x:auto; margin-bottom:28px;">
                <table style="width:100%; border-collapse:collapse; font-size:13px;">
                  <thead>
                    <tr>
                      <th ${thL}>Agent</th>
                      <th ${thR}>Generic</th>
                      <th ${thR}>Branded</th>
                      <th ${thR}>Discount</th>
                      <th ${thR}>Sales</th>
                      <th ${thR}>Generic Net</th>
                      <th ${thR}>Monthly Quota</th>
                      <th ${thR}>% Achieved</th>
                      <th style="padding:10px 12px; text-align:left; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px; width:160px;">Progress</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${agentSalesRows.map((r, i) => {
                      const rawPct = r.quota > 0 ? (r.genNet / r.quota) * 100 : 0;
                      const barPct = Math.min(rawPct, 100);
                      const barColor = rawPct >= 100 ? '#94a3b8' : rawPct >= 75 ? '#7c8ba1' : rawPct >= 50 ? '#64748b' : '#475569';
                      const pctColor = rawPct >= 100 ? '#94a3b8' : rawPct >= 75 ? '#7c8ba1' : '#475569';
                      const metBadge = rawPct >= 100 ? ' <span style="background:#334155;color:#cbd5e1;font-size:9px;font-weight:900;padding:1px 6px;border-radius:99px;">✓ MET</span>' : '';
                      const row = i % 2 === 0 ? trNorm : trAlt;
                      return `<tr ${row}>
                        <td ${tdL} style="padding:8px 12px; font-weight:700; color:#e2e8f0;">${r.agent}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#6ee7b7;">${fmt(r.generic)}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#c4b5fd;">${fmt(r.branded)}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#fdba74;">${fmt(r.discount)}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#94a3b8; font-weight:900;">${fmt(r.total)}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#cbd5e1; font-weight:900;">${fmt(r.genNet)}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#64748b;">${r.quota > 0 ? fmt(r.quota) : '—'}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:${pctColor}; font-weight:700;">${r.quota > 0 ? rawPct.toFixed(1) + '%' : '—'}${metBadge}</td>
                        <td style="padding:8px 12px;">
                          ${r.quota > 0 ? `
                            <div style="background:#1e293b; border-radius:99px; height:8px; overflow:hidden; width:140px;">
                              <div style="background:${barColor}; height:8px; width:${barPct}%; border-radius:99px;"></div>
                            </div>` : '<span style="color:#334155;font-size:11px;">—</span>'}
                        </td>
                      </tr>`;
                    }).join('')}
                    <tr style="background:#1e293b; border-top:2px solid #475569;">
                      <td ${tdL} style="padding:10px 12px; font-weight:900; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;">TOTAL</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(agentSalesRows.reduce((s, r) => s + r.generic, 0))}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(agentSalesRows.reduce((s, r) => s + r.branded, 0))}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#fdba74; font-weight:900;">${fmt(agentSalesRows.reduce((s, r) => s + r.discount, 0))}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#94a3b8; font-weight:900;">${fmt(agentSalesRows.reduce((s, r) => s + r.total, 0))}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#cbd5e1; font-weight:900;">${fmt(agentSalesRows.reduce((s, r) => s + r.genNet, 0))}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#64748b; font-weight:900;">${fmt(agentSalesRows.reduce((s, r) => s + r.quota, 0))}</td>
                      <td></td><td></td>
                    </tr>
                  </tbody>
                </table>
              </div>

              ${monthlyQuotaCheckRows.length > 0 ? `
              <!-- AGENT QUOTA CHECKER (MONTHLY INCENTIVES) -->
              <h3 style="color:#2dd4bf; font-size:12px; font-weight:700; letter-spacing:2px; text-transform:uppercase; margin:0 0 12px 0;">🎯 Agent Quota Checker — Collections, Generic Net (Monthly)</h3>
              ${(() => {
                const tMonthly = monthlyPayRows.reduce((s, r) => s + r.monthlyPay, 0);
                const tDaily = monthlyPayRows.reduce((s, r) => s + r.dailyPay, 0);
                const tWeekly = monthlyPayRows.reduce((s, r) => s + r.weeklyPay, 0);
                const tAll = tMonthly + tDaily + tWeekly;
                const earners = monthlyQuotaCheckRows.filter((r) => r.monthlyPay > 0).length;
                const officeMonthHit = officeMonthlyRow.monthHit;
                return `<div style="background:linear-gradient(135deg,#422006,#713f12); border:2px solid #facc15; border-radius:12px; padding:18px 20px; margin-bottom:14px;">
                  <table style="width:100%; border-collapse:collapse;"><tr>
                    <td style="vertical-align:middle;">
                      <div style="color:#fde047; font-size:11px; font-weight:800; letter-spacing:2px; text-transform:uppercase;">💵 Monthly Bonus to Give Now</div>
                      <div style="color:#fef9c3; font-size:11px; margin-top:4px;">${earners} agent${earners === 1 ? '' : 's'} hit the month • office ${officeMonthHit ? 'hit ✓' : oDailyQuota > 0 ? 'not hit' : 'no quota set'} • ₱${OFFICE_MONTHLY_INCENTIVE.toLocaleString()} each</div>
                    </td>
                    <td style="text-align:right; vertical-align:middle; color:#facc15; font-size:30px; font-weight:900; font-family:monospace; white-space:nowrap;">${fmt(tMonthly)}</td>
                  </tr></table>
                  <div style="border-top:1px solid #a16207; margin-top:12px; padding-top:10px; color:#fef9c3; font-size:11px;">
                    Month total incl. weekly payouts already given: <strong style="color:#fde047; font-family:monospace;">${fmt(tAll)}</strong>
                    <span style="color:#d6b25e;">(Daily ${fmt(tDaily)} + Weekly ${fmt(tWeekly)} paid in the Saturday reports + Monthly ${fmt(tMonthly)})</span>
                  </div>
                </div>`;
              })()}
              <div style="overflow-x:auto; margin-bottom:10px;">
                <table style="width:100%; border-collapse:collapse; font-size:12px;">
                  <thead>
                    <tr>
                      <th ${thL}>Agent</th>
                      ${weekWindows.map((w, wi) => {
                        return `<th style="padding:8px 6px; text-align:center; background:#1e293b; color:#94a3b8; font-size:9px; text-transform:uppercase; letter-spacing:0.5px;">Wk ${wi + 1}<br><span style="font-weight:400; text-transform:none; letter-spacing:0; font-size:8px; color:#64748b;">${fmtWeekRange(w)}</span></th>`;
                      }).join('')}
                      <th style="padding:10px 8px; text-align:center; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;">Month (Counted / Quota)</th>
                      <th style="padding:10px 8px; text-align:right; background:#1e293b; color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:1px;">Breakdown<br><span style="font-weight:400; text-transform:none; letter-spacing:0; font-size:8px; color:#64748b;">generic net · ✓ counted ✗ not</span></th>
                      <th ${thR}>Daily ₱</th>
                      <th ${thR}>Weekly ₱</th>
                      <th ${thR}>Monthly ₱</th>
                      <th style="padding:10px 12px; text-align:right; background:#713f12; color:#fde047; font-size:11px; text-transform:uppercase; letter-spacing:1px; border-left:2px solid #facc15;">💵 Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${monthlyPayRows.map((r, i) => {
                      const row = r.isOffice ? 'style="background:#082f49; border-top:2px solid #0ea5e9;"' : i % 2 === 0 ? trNorm : trAlt;
                      const hasQuota = r.weeklyQuota > 0;
                      const weekCells = weekWindows.map((_, wi) => {
                        const w = r.weeks[wi];
                        if (!w) return `<td style="padding:6px; text-align:center; font-family:monospace; font-size:10px; color:#334155;">—</td>`;
                        const color = !hasQuota ? '#64748b' : !w.paidThisMonth ? '#94a3b8' : w.weekHit ? '#10b981' : '#ef4444';
                        const tag = !w.paidThisMonth
                          ? '<br><span style="font-size:8px;color:#64748b;">paid next month</span>'
                          : `<br><span style="font-size:8px;color:${color};">${w.daysHit} day${w.daysHit === 1 ? '' : 's'} hit${w.weekHit ? ' • wk ✓' : ''}</span>`;
                        const days = weekWindows[wi].days;
                        const wkTotal = days < 7 ? `<br><span style="font-size:8px;color:#64748b;">wk total ${fmt(w.weekNet)}</span>` : '';
                        return `<td style="padding:6px; text-align:center; font-family:monospace; font-size:10px; font-weight:${w.weekHit && w.paidThisMonth ? '800' : '400'}; color:${color};" title="Full week ${weekWindows[wi].realStart} to ${weekWindows[wi].realEnd}">${fmt(w.monthSliceNet)}${days < 7 ? ` <span style="font-size:8px;">(${days}/7)</span>` : ''}${wkTotal}${tag}${cellBdM.has(`${r.key}|${wi}`) ? `<br>${cellBreakdownHtml(cellBdM.get(`${r.key}|${wi}`)!, !r.isOffice, fmt)}` : ''}</td>`;
                      }).join('');
                      const monthColor = !hasQuota ? '#64748b' : r.monthHit ? '#10b981' : '#ef4444';
                      return `<tr ${row}>
                        <td style="padding:8px 12px; text-align:left; font-weight:700; color:#e2e8f0; white-space:nowrap;">${r.agent}<br><span style="font-weight:400; font-size:10px; color:#94a3b8; font-family:monospace;">${hasQuota ? `Daily ${fmt(r.dailyQuota)}<br>Wk ${fmt(r.weeklyQuota)}<br>Month ${fmt(r.monthlyQuota)}` : 'No quota set'}</span></td>
                        ${weekCells}
                        <td style="padding:8px; text-align:center; font-family:monospace; font-size:11px; font-weight:700; color:${monthColor};">${fmt(r.monthNet)}${r.monthHit ? ' ✓' : ''}<br><span style="font-size:9px; font-weight:400; color:#64748b;">quota ${hasQuota ? fmt(r.monthlyQuota) : '—'}</span>${r.excludedPdcFull > 0 ? `<br><span style="font-size:9px; font-weight:400; color:#f59e0b;">PDC not included: ${fmt(r.excludedPdcFull)}</span>` : ''}</td>
                        ${breakdownCellHtml(r.key, !r.isOffice)}
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#6ee7b7;">${r.dailyPay > 0 ? fmt(r.dailyPay) : '—'}<br><span style="font-size:9px;color:#64748b;">${hasQuota ? r.daysHit + ' day' + (r.daysHit === 1 ? '' : 's') : ''}</span></td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#6ee7b7;">${r.weeklyPay > 0 ? fmt(r.weeklyPay) : '—'}<br><span style="font-size:9px;color:#64748b;">${hasQuota ? r.weeksHit + ' wk' + (r.weeksHit === 1 ? '' : 's') : ''}</span></td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#fbbf24; font-weight:700;">${r.monthlyPay > 0 ? fmt(r.monthlyPay) : '—'}</td>
                        <td style="padding:8px 12px; text-align:right; font-family:monospace; color:#fde047; font-weight:900; font-size:14px; background:#422006; border-left:2px solid #facc15;">${fmt(r.totalPay)}</td>
                      </tr>`;
                    }).join('')}
                    <tr style="background:#1e293b; border-top:2px solid #475569;">
                      <td ${tdL} style="padding:10px 12px; font-weight:900; color:#2dd4bf; font-size:11px; text-transform:uppercase; letter-spacing:1px;">TOTAL</td>
                      ${weekWindows.map(() => `<td></td>`).join('')}
                      <td style="padding:10px 8px; text-align:center; font-family:monospace; color:#e2e8f0; font-weight:900;">${fmt(monthlyQuotaCheckRows.reduce((s, r) => s + r.monthNet, 0))}</td>
                      ${breakdownCellHtml('OFFICE_ROW', true, false)}
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(monthlyPayRows.reduce((s, r) => s + r.dailyPay, 0))}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(monthlyPayRows.reduce((s, r) => s + r.weeklyPay, 0))}</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#fbbf24; font-weight:900;">${fmt(monthlyPayRows.reduce((s, r) => s + r.monthlyPay, 0))}</td>
                      <td style="padding:10px 12px; text-align:right; font-family:monospace; color:#422006; font-weight:900; font-size:15px; background:#facc15;">${fmt(monthlyPayRows.reduce((s, r) => s + r.totalPay, 0))}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p style="margin:-2px 2px 28px 2px; color:#64748b; font-size:10px; line-height:1.5;">Quota basis = <strong>COLLECTIONS</strong>, generic net only: each payment counts only for its generic − discount share of the linked SO (branded never counts, the whole discount is treated as generic discount; payments with no linked SO don't count). <strong>CASH, ONLINE and DATED cheques count</strong> — a cheque counts when its cheque date is on/before the day it was collected; post-dated cheques (PDC) don't count and are listed in amber as "not counted". Collections are dated by report date, office accounts excluded. Sales are not used for incentives. Agent daily quota = agent_weekly_quota ÷ 6 (Mon–Sat). <strong>Breakdown</strong> = each row's generic-net collections for the month by method (✓ counted, ✗ not counted); the ✓ lines add up to its Counted figure — agents count cash, online and dated cheques, the OFFICE row cash and online only. Each day/week cell also shows its own breakdown, including the <strong>branded</strong> part of those payments, which never counts. Monthly quota = daily quota × ${workingDaysInMonth} working days. <strong>OFFICE</strong> row = everyone's generic-net <strong>cash + online</strong> collections combined vs the branch's daily generic quota (weekly = daily × 6, monthly = daily × ${workingDaysInMonth}) — cheques don't count for the office, only for agents — same ₱200 / ₱500 / ₱1,000. Payout: +₱${OFFICE_DAILY_INCENTIVE} per Mon–Sat day hit, +₱${OFFICE_WEEKLY_INCENTIVE} per week hit, +₱${OFFICE_MONTHLY_INCENTIVE} if the month is hit. They all stack. <strong>Daily ₱ and Weekly ₱ were already listed in this month's Saturday Weekly Reports</strong> (weeks whose Saturday falls in ${monthLabel}, each judged on its full Sun–Sat week); only <strong>Monthly ₱</strong> is new here. A week ending next month shows "paid next month" and is counted there. Each week cell shows this month's slice of generic-net collections, with "(x/7)" and the full-week total for a split week.</p>
              ` : ''}

              <!-- AGENT COLLECTIONS -->
              <h3 style="color:#a855f7; font-size:12px; font-weight:700; letter-spacing:2px; text-transform:uppercase; margin:0 0 12px 0;">💰 Monthly Collections by Agent</h3>
              <div style="overflow-x:auto; margin-bottom:28px;">
                <table style="width:100%; border-collapse:collapse; font-size:11.5px; white-space:nowrap;">
                  <thead>
                    <tr>
                      <th style="padding:9px 7px; text-align:left; background:#1e293b; color:#94a3b8; font-size:10px; text-transform:uppercase; letter-spacing:0.5px;">Agent</th>
                      <th style="padding:9px 7px; text-align:right; background:#1e293b; color:#94a3b8; font-size:10px; text-transform:uppercase; letter-spacing:0.5px;">Generic</th>
                      <th style="padding:9px 7px; text-align:right; background:#1e293b; color:#94a3b8; font-size:10px; text-transform:uppercase; letter-spacing:0.5px;">Branded</th>
                      <th style="padding:9px 7px; text-align:right; background:#1e293b; color:#94a3b8; font-size:10px; text-transform:uppercase; letter-spacing:0.5px;">Discount</th>
                      <th style="padding:9px 7px; text-align:right; background:#134e4a; color:#5eead4; font-size:11px; text-transform:uppercase; letter-spacing:1px;">Generic Net<br><span style="font-size:8px; letter-spacing:0; text-transform:none; color:#99f6e4;">quota basis · cash, online, dated chq</span></th>
                      <th style="padding:9px 7px; text-align:right; background:#1e293b; color:#94a3b8; font-size:10px; text-transform:uppercase; letter-spacing:0.5px;">Cash</th>
                      <th style="padding:9px 7px; text-align:right; background:#1e293b; color:#94a3b8; font-size:10px; text-transform:uppercase; letter-spacing:0.5px;">Cheque<br><span style="font-size:8px; letter-spacing:0; text-transform:none; color:#64748b;">dated</span></th>
                      <th style="padding:9px 7px; text-align:right; background:#1e293b; color:#94a3b8; font-size:10px; text-transform:uppercase; letter-spacing:0.5px;">Online</th>
                      <th style="padding:9px 7px; text-align:right; background:#1e293b; color:#94a3b8; font-size:10px; text-transform:uppercase; letter-spacing:0.5px;">Total</th>
                      <th style="padding:9px 7px; text-align:right; background:#422006; color:#fbbf24; font-size:11px; text-transform:uppercase; letter-spacing:1px;">PDC<br><span style="font-size:8px; letter-spacing:0; text-transform:none; color:#fcd34d;">not included</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${agentCollRows.map((r, i) => {
                      const row = i % 2 === 0 ? trNorm : trAlt;
                      return `<tr ${row}>
                        <td style="text-align:left; padding:7px 7px; font-weight:700; color:#e2e8f0;">${r.agent}</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#6ee7b7;">${fmt(r.generic)}</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#c4b5fd;">${fmt(r.branded)}</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#fdba74;">${fmt(r.discount)}</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#2dd4bf; font-weight:900; background:#042f2e;">${fmt(r.quotaGenNet)}</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#6ee7b7;">${r.cash > 0 ? fmt(r.cash) : '<span style="color:#1e293b;">—</span>'}</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#fcd34d;">${r.cheque > 0 ? fmt(r.cheque) : '<span style="color:#1e293b;">—</span>'}</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#7dd3fc;">${r.online > 0 ? fmt(r.online) : '<span style="color:#1e293b;">—</span>'}</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(r.total)}</td>
                        <td style="padding:7px 7px; text-align:right; font-family:monospace; color:#fbbf24; background:#1c1203; font-weight:700;">${r.pdc > 0 ? fmt(r.pdc) : '—'}</td>
                      </tr>`;
                    }).join('')}
                    ${(() => {
                      const tc = agentCollRows.reduce((s, r) => s + r.cash, 0);
                      const tch = agentCollRows.reduce((s, r) => s + r.cheque, 0);
                      const to = agentCollRows.reduce((s, r) => s + r.online, 0);
                      const tg = agentCollRows.reduce((s, r) => s + r.generic, 0);
                      const tb = agentCollRows.reduce((s, r) => s + r.branded, 0);
                      const tdisc = agentCollRows.reduce((s, r) => s + r.discount, 0);
                      return `<tr style="background:#1e293b; border-top:2px solid #475569;">
                        <td style="text-align:left; padding:9px 7px; font-weight:900; color:#a855f7; font-size:11px; text-transform:uppercase; letter-spacing:1px;">TOTAL</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(tg)}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(tb)}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#fdba74; font-weight:900;">${fmt(tdisc)}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#2dd4bf; font-weight:900; background:#042f2e;">${fmt(agentCollRows.reduce((s, r) => s + r.quotaGenNet, 0))}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(tc)}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#fcd34d; font-weight:900;">${fmt(tch)}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#7dd3fc; font-weight:900;">${fmt(to)}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(tc + tch + to)}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#fbbf24; background:#1c1203; font-weight:900;">${fmt(agentCollRows.reduce((s, r) => s + r.pdc, 0))}</td>
                      </tr>
                      <tr style="background:#082f49; border-top:1px solid #0ea5e9;">
                        <td style="text-align:left; padding:9px 7px; font-weight:900; color:#7dd3fc; font-size:11px; text-transform:uppercase; letter-spacing:1px;">🏢 OFFICE<br><span style="font-weight:400; font-size:9px; text-transform:none; letter-spacing:0; color:#94a3b8;">quota basis · cash + online only</span></td>
                        <td colspan="3" style="padding:9px 7px; text-align:right; font-size:10px; color:#64748b;">cheques don't count for the office</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#7dd3fc; font-weight:900; background:#042f2e;">${fmt(officeBreakdown.cash + officeBreakdown.online)}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(tc)}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#64748b; text-decoration:line-through;">${fmt(tch)}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#7dd3fc; font-weight:900;">${fmt(to)}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(tc + to)}</td>
                        <td style="padding:9px 7px; text-align:right; font-family:monospace; color:#64748b; text-decoration:line-through;">${fmt(agentCollRows.reduce((s, r) => s + r.pdc, 0))}</td>
                      </tr>`;
                    })()}
                  </tbody>
                </table>
              </div>
              ${(() => {
                const ua = agentCollRows.reduce((s, r) => s + r.unallocated, 0);
                return `<p style="margin:-20px 2px 28px 2px; color:#64748b; font-size:10px; line-height:1.5;">Generic / Branded / Discount on collections are split pro-rata from each payment's linked SO. <strong>Generic Net (generic − discount) is what the Agent Quota Checker uses</strong>, counting CASH, ONLINE and DATED cheques (cheque date on/before the collection date). Post-dated cheques are NOT included in Cheque, Total or the quota — their full amount is shown on its own in the amber PDC column so you can see what's pending. Branded never raises the quota. The <strong>🏢 OFFICE</strong> row under TOTAL is the branch quota's basis: cash + online only (generic net) — cheques and PDCs are crossed out because they don't count for the office; it matches the OFFICE row's Counted figure in the Agent Quota Checker.${ua > 0 ? ` ${fmt(ua)} came from payments with no linked SO (legacy / standalone), so it's in the Total but not in the split, and doesn't count toward the quota.` : ''}</p>`;
              })()}

              ${keyClientsHtmlM}

              ${onlinePayments.length > 0 ? `
              <!-- ONLINE PAYMENTS -->
              <h3 style="color:#38bdf8; font-size:12px; font-weight:700; letter-spacing:2px; text-transform:uppercase; margin:0 0 12px 0;">🌐 Online Payments This Month</h3>
              <div style="overflow-x:auto; margin-bottom:28px;">
                <table style="width:100%; border-collapse:collapse; font-size:13px;">
                  <thead>
                    <tr>
                      <th ${thL}>Date</th>
                      <th ${thL}>Client</th>
                      <th ${thL}>SO#</th>
                      <th ${thL}>DR#</th>
                      <th ${thL}>PR#</th>
                      <th ${thR}>Amount</th>
                      <th ${thL}>Reference / Notes</th>
                      <th ${thL}>Input By</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${onlinePayments.map((p: any, i: number) => {
                      const order = p.orders || {};
                      const row = i % 2 === 0 ? trNorm : trAlt;
                      return `<tr ${row}>
                        <td ${tdL} style="padding:8px 12px; font-family:monospace; color:#64748b; font-size:11px;">${p.report_date}</td>
                        <td ${tdL} style="padding:8px 12px; font-weight:700; color:#e2e8f0;">${p.customer_name || order.client_name || '—'}</td>
                        <td ${tdL} style="padding:8px 12px; font-family:monospace; color:#94a3b8;">${order.order_number || '—'}</td>
                        <td ${tdL} style="padding:8px 12px; font-family:monospace; color:#94a3b8;">${order.dr_number || '—'}</td>
                        <td ${tdL} style="padding:8px 12px; font-family:monospace; color:#fcd34d;">${p.pr_number || order.pr_number || '—'}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#38bdf8; font-weight:900;">${fmt(Number(p.amount || 0))}</td>
                        <td ${tdL} style="padding:8px 12px; color:#7dd3fc; font-size:12px;">${p.notes?.trim() || '—'}</td>
                        <td ${tdL} style="padding:8px 12px; color:#cbd5e1; font-size:12px; white-space:nowrap;">${paymentInputByM(p)}</td>
                      </tr>`;
                    }).join('')}
                    <tr style="background:#1e293b; border-top:2px solid #475569;">
                      <td colspan="5" ${tdL} style="padding:10px 12px; font-weight:900; color:#38bdf8; font-size:11px; text-transform:uppercase; letter-spacing:1px;">TOTAL ONLINE</td>
                      <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#38bdf8; font-weight:900;">${fmt(onlinePayments.reduce((s: number, p: any) => s + Number(p.amount || 0), 0))}</td>
                      <td></td>
                      <td></td>
                    </tr>
                  </tbody>
                </table>
              </div>` : ''}

              ${receivableRows.length > 0 ? `
              <!-- RECEIVABLES -->
              <h3 style="color:#ef4444; font-size:12px; font-weight:700; letter-spacing:2px; text-transform:uppercase; margin:0 0 12px 0;">📋 Receivables (Outstanding Balance)</h3>
              <table style="width:100%; border-collapse:collapse; margin-bottom:16px;">
                <tr>
                  <td style="padding:4px;">
                    <div style="background:#1e293b; border:1px solid #475569; border-radius:12px; padding:14px; text-align:center;">
                      <div style="color:#94a3b8; font-size:10px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">TOTAL RECEIVABLES</div>
                      <div style="color:#fff; font-size:20px; font-weight:900; font-family:monospace;">${fmt(totalReceivables)}</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:#450a0a; border:1px solid #ef4444; border-radius:12px; padding:14px; text-align:center;">
                      <div style="color:#f87171; font-size:10px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">⚠️ OVERDUE</div>
                      <div style="color:#f87171; font-size:20px; font-weight:900; font-family:monospace;">${fmt(overdueReceivables)}</div>
                    </div>
                  </td>
                  <td style="padding:4px;">
                    <div style="background:#0c4a6e; border:1px solid #0ea5e9; border-radius:12px; padding:14px; text-align:center;">
                      <div style="color:#38bdf8; font-size:10px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">NOT YET DUE</div>
                      <div style="color:#38bdf8; font-size:20px; font-weight:900; font-family:monospace;">${fmt(notYetDueReceivables)}</div>
                    </div>
                  </td>
                  ${noDueDateReceivables > 0 ? `
                  <td style="padding:4px;">
                    <div style="background:#1e293b; border:1px solid #64748b; border-radius:12px; padding:14px; text-align:center;">
                      <div style="color:#94a3b8; font-size:10px; font-weight:700; letter-spacing:2px; margin-bottom:6px;">NO DUE DATE</div>
                      <div style="color:#cbd5e1; font-size:20px; font-weight:900; font-family:monospace;">${fmt(noDueDateReceivables)}</div>
                    </div>
                  </td>` : ''}
                </tr>
              </table>
              <div style="overflow-x:auto; margin-bottom:28px;">
                <table style="width:100%; border-collapse:collapse; font-size:12px;">
                  <thead>
                    <tr>
                      <th ${thL}>Client</th>
                      <th ${thL}>SO#</th>
                      <th ${thL}>Order Date</th>
                      <th ${thL}>Due Date</th>
                      <th ${thR}>Generic</th>
                      <th ${thR}>Branded</th>
                      <th ${thR}>Discount</th>
                      <th ${thR}>Total</th>
                      <th ${thL}>Agent</th>
                      <th ${thL}>Status</th>
                      <th ${thR}>Balance</th>
                      <th ${thL}>Notes</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${receivableClientGroups.map((cg) => `
                    <tr style="background:#1e293b; border-top:2px solid #475569;">
                      <td colspan="10" ${tdL} style="padding:8px 12px; font-weight:900; color:#fbbf24; font-size:11px; text-transform:uppercase; letter-spacing:1px;">${cg.client}</td>
                      <td ${tdR} style="padding:8px 12px; font-weight:900; color:#fbbf24;">${fmt(cg.clientTotal)}</td>
                      <td></td>
                    </tr>
                    ${cg.dueDateGroups.map((dg) => {
                      const dueLabel = dg.dueDate || 'No due date';
                      const overdue = !!dg.dueDate && dg.dueDate < todayPHT;
                      const dueColor = !dg.dueDate ? '#94a3b8' : overdue ? '#ef4444' : '#38bdf8';
                      return `${dg.rows.map((r, i) => {
                        const row = i % 2 === 0 ? trNorm : trAlt;
                        return `<tr ${row}>
                          <td ${tdL} style="padding:6px 12px;"></td>
                          <td ${tdL} style="padding:6px 12px; font-family:monospace; color:#e2e8f0;">${r.soNumber}</td>
                          <td ${tdL} style="padding:6px 12px; font-family:monospace; color:#94a3b8; font-size:11px;">${r.orderDate}</td>
                          <td ${tdL} style="padding:6px 12px; font-family:monospace; color:${dueColor}; font-size:11px;">${dueLabel}${overdue ? ' ⚠️' : ''}</td>
                          <td ${tdR} style="padding:6px 12px; font-family:monospace; color:#6ee7b7;">${fmt(r.generic)}</td>
                          <td ${tdR} style="padding:6px 12px; font-family:monospace; color:#c4b5fd;">${fmt(r.branded)}</td>
                          <td ${tdR} style="padding:6px 12px; font-family:monospace; color:#f97316;">${fmt(r.discount)}</td>
                          <td ${tdR} style="padding:6px 12px; font-family:monospace; color:#e2e8f0;">${fmt(r.total)}</td>
                          <td ${tdL} style="padding:6px 12px; color:#94a3b8; font-size:11px;">${r.agent}</td>
                          <td ${tdL} style="padding:6px 12px; color:#cbd5e1; font-size:11px; text-transform:capitalize;">${r.status}</td>
                          <td ${tdR} style="padding:6px 12px; font-family:monospace; color:${dueColor}; font-weight:700;">${fmt(r.remainingBalance)}</td>
                          <td ${tdL} style="padding:6px 12px; color:#7dd3fc; font-size:11px;">${r.notes}</td>
                        </tr>`;
                      }).join('')}
                      <tr style="background:#0f172a; border-bottom:1px solid #334155;">
                        <td colspan="10" ${tdL} style="padding:6px 12px; color:#64748b; font-size:10px; text-transform:uppercase; letter-spacing:1px;">Total for ${dueLabel}${overdue ? ' (overdue)' : ''}</td>
                        <td ${tdR} style="padding:6px 12px; font-family:monospace; font-weight:700; color:${dueColor};">${fmt(dg.subtotal)}</td>
                        <td></td>
                      </tr>`;
                    }).join('')}
                    `).join('')}
                  </tbody>
                </table>
              </div>
              <p style="margin:-20px 2px 20px 2px;color:#94a3b8;font-size:10px;line-height:1.5;">Balance is orders.remaining_balance directly. Filtered to status not equal to "completed" (orders with no status set are included too, not excluded) and balance still &gt; 0. If due_date is blank, that order has no due date on file. Sorted by client (largest outstanding first), then by due date within each client.</p>
              ` : ''}

              <!-- CLIENT SALES & PAYMENTS -->
              <h3 style="color:#f59e0b; font-size:12px; font-weight:700; letter-spacing:2px; text-transform:uppercase; margin:0 0 12px 0;">👤 Sales & Payments by Client</h3>
              <div style="overflow-x:auto; margin-bottom:8px;">
                <table style="width:100%; border-collapse:collapse; font-size:13px;">
                  <thead>
                    <tr>
                      <th ${thL}>Client</th>
                      <th ${thL}>Agent</th>
                      <th ${thR}>Total Sales</th>
                      <th ${thR}>Cash Paid</th>
                      <th ${thR}>Cheque Paid</th>
                      <th ${thR}>Online Paid</th>
                      <th ${thR}>Total Paid</th>
                      <th ${thR}>Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${clientRows.map((r, i) => {
                      const balColor = r.balance > 0 ? '#ef4444' : r.balance < 0 ? '#38bdf8' : '#475569';
                      const balText = r.balance !== 0 ? fmt(Math.abs(r.balance)) + (r.balance < 0 ? ' (over)' : '') : '—';
                      const row = i % 2 === 0 ? trNorm : trAlt;
                      return `<tr ${row}>
                        <td ${tdL} style="padding:8px 12px; font-weight:700; color:#e2e8f0;">${r.client}</td>
                        <td ${tdL} style="padding:8px 12px; color:#64748b; font-size:11px;">${r.agent}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#6ee7b7;">${r.sales > 0 ? fmt(r.sales) : '—'}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#93c5fd;">${r.cash > 0 ? fmt(r.cash) : '—'}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#fcd34d;">${r.cheque > 0 ? fmt(r.cheque) : '—'}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#7dd3fc;">${r.online > 0 ? fmt(r.online) : '—'}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${r.totalPaid > 0 ? fmt(r.totalPaid) : '—'}</td>
                        <td ${tdR} style="padding:8px 12px; text-align:right; font-family:monospace; color:${balColor}; font-weight:700;">${balText}</td>
                      </tr>`;
                    }).join('')}
                    ${(() => {
                      const ts = clientRows.reduce((s, r) => s + r.sales, 0);
                      const tc = clientRows.reduce((s, r) => s + r.cash, 0);
                      const tch = clientRows.reduce((s, r) => s + r.cheque, 0);
                      const to = clientRows.reduce((s, r) => s + r.online, 0);
                      const tp = tc + tch + to;
                      return `<tr style="background:#1e293b; border-top:2px solid #475569;">
                        <td colspan="2" ${tdL} style="padding:10px 12px; font-weight:900; color:#f59e0b; font-size:11px; text-transform:uppercase; letter-spacing:1px;">TOTAL</td>
                        <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#6ee7b7; font-weight:900;">${fmt(ts)}</td>
                        <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#93c5fd; font-weight:900;">${fmt(tc)}</td>
                        <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#fcd34d; font-weight:900;">${fmt(tch)}</td>
                        <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#7dd3fc; font-weight:900;">${fmt(to)}</td>
                        <td ${tdR} style="padding:10px 12px; text-align:right; font-family:monospace; color:#c4b5fd; font-weight:900;">${fmt(tp)}</td>
                        <td></td>
                      </tr>`;
                    })()}
                  </tbody>
                </table>
              </div>

            </div>
          `;
        } // end branch loop

        emailHtml += `
          <p style="text-align:center; color:#475569; font-size:12px; margin-top:32px;">
            Generated by EconoPOS • Monthly Report • ${monthLabel}
          </p>
        </div>`;

        const emailList = org.owner_email.split(',').map((e: string) => e.trim()).filter(Boolean);
        if (emailList.length > 0) {
          try {
            await resend.emails.send({
              from: 'Econo Drugstore <stock@alerts.econo-pos.com>',
              to: emailList,
              subject: `📆 Monthly Report — ${monthLabel} | ${org.name}`,
              html: emailHtml,
            });
            console.log(`✅ Monthly email sent to ${org.owner_email} (${org.name})`);
          } catch (err) {
            console.error(`❌ Monthly email failed for ${org.name}:`, err);
          }
        }
      } // end org loop

      return NextResponse.json({
        success: true,
        message: `Monthly email reports sent for ${monthLabel}`,
      });
    }

    // ==================== YEARLY EMAIL (6AM JAN 1 PHT) - ALL BRANCHES ====================
    // One email per org, three sections:
    //   1. All Branches Performance — every office + drugstore branch's year in one table, down to net income
    //   2. Office Awards — Top Agent (by collections, sales shown too) + Top 10 Clients per Agent
    //   3. Drugstore Awards — drugstore branches taken as a whole: combined totals, Top Branch, Top PA
    // Default = the full PREVIOUS calendar year (cron fires Jan 1). ?year=YYYY reruns any past year;
    // asking for the current year gives year-to-date (up to today).
    if (type === 'YEARLY_EMAIL') {
      console.log('📧 Starting Yearly Report - All Branches');

      const currentYearY = Number(String(todayPHT).slice(0, 4));
      const yearParam = searchParams.get('year');
      let reportYear = currentYearY - 1;
      if (yearParam && /^\d{4}$/.test(yearParam) && Number(yearParam) <= currentYearY) {
        reportYear = Number(yearParam);
      }
      const isYearToDate = reportYear === currentYearY;
      const yearStart = `${reportYear}-01-01`;
      const yearEnd = isYearToDate ? String(todayPHT) : `${reportYear}-12-31`;
      const yearLabel = isYearToDate ? `${reportYear} (Year to Date)` : `${reportYear}`;

      const fmt = (n: number) => `₱${n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const pctOf = (part: number, whole: number) => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : '—');
      const medal = (i: number) => (i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `#${i + 1}`);

      // Supabase returns at most 1,000 rows per request, and a year of orders/payments is far more
      // than that — so every yearly query pages through with .range() until a short page comes back.
      // Ordered by id so pages never overlap or skip rows. A failed page THROWS (→ 500 from the outer
      // catch) instead of sending an email whose totals would be silently short.
      const fetchAllRows = async (label: string, build: (from: number, to: number) => any): Promise<any[]> => {
        const PAGE = 1000;
        const rows: any[] = [];
        for (let from = 0; ; from += PAGE) {
          const { data, error } = await build(from, from + PAGE - 1);
          if (error) {
            console.error(`❌ Yearly fetch failed (${label}):`, error);
            throw new Error(`Yearly report: ${label} query failed — ${error.message}`);
          }
          rows.push(...(data || []));
          if (!data || data.length < PAGE) break;
        }
        return rows;
      };

      // Office accounts (internal "Others" clients) — excluded from office Actual Sales, agent sales,
      // collections and client rankings, same as the Weekly/Monthly office reports.
      const { data: officeAccountRowsY } = await supabaseAdmin
        .from('clients')
        .select('client_name')
        .eq('is_office_account', true);
      const officeAccountSetY = new Set<string>((officeAccountRowsY || []).map((c: any) => c.client_name));

      const { data: orgsY } = await supabaseAdmin
        .from('organizations')
        .select('id, name, owner_email')
        .not('owner_email', 'is', null);

      for (const org of orgsY || []) {
        const emailList: string[] = String(org.owner_email || '')
          .split(',')
          .map((e: string) => e.trim())
          .filter((e: string) => e.includes('@'));
        if (emailList.length === 0) continue;

        const { data: branchesRawY } = await supabaseAdmin
          .from('branches')
          .select('*')
          .eq('org_id', org.id);
        const liveBranchesY = (branchesRawY || []).filter((b: any) => b.test_env !== true);
        const byName = (a: any, b: any) => String(a.branch_name || '').localeCompare(String(b.branch_name || ''));
        const officeBranchesY = liveBranchesY.filter((b: any) => b.is_office_use === true).sort(byName);
        const drugstoreBranchesY = liveBranchesY.filter((b: any) => b.is_office_use === false).sort(byName);
        if (officeBranchesY.length === 0 && drugstoreBranchesY.length === 0) {
          console.log(`⏭️ ${org.name} has no branches, skipping yearly email`);
          continue;
        }

        const officeIdsY = officeBranchesY.map((b: any) => b.id);
        const drugIdsY = drugstoreBranchesY.map((b: any) => b.id);
        const allIdsY = [...officeIdsY, ...drugIdsY];
        const officeIdSetY = new Set(officeIdsY);
        const drugIdSetY = new Set(drugIdsY);

        // ── One batched (paged) fetch per table for the whole org, instead of per branch ──
        const [reportsY, ordersY, posY, expensesY, paymentsY] = await Promise.all([
          fetchAllRows('daily_reports', (from, to) =>
            supabaseAdmin
              .from('daily_reports')
              .select('id, branch_id, report_date, generic_sales, branded_sales, discount_total, expenses')
              .in('branch_id', allIdsY)
              .gte('report_date', yearStart)
              .lte('report_date', yearEnd)
              .order('id', { ascending: true })
              .range(from, to)
          ),
          fetchAllRows('orders', (from, to) =>
            supabaseAdmin
              .from('orders')
              .select('id, branch_id, created_date_pht, total_amount, generic_amt, branded_amt, discount_total, client_name, agent, created_by, status, remaining_balance, created_at')
              .in('branch_id', allIdsY)
              .gte('created_date_pht', yearStart)
              .lte('created_date_pht', yearEnd)
              .order('id', { ascending: true })
              .range(from, to)
          ),
          fetchAllRows('purchase_orders', (from, to) =>
            supabaseAdmin
              .from('purchase_orders')
              .select('id, branch_id, generic_amt, branded_amt, total_amount')
              .in('branch_id', allIdsY)
              .gte('created_date_pht', yearStart)
              .lte('created_date_pht', yearEnd)
              .order('id', { ascending: true })
              .range(from, to)
          ),
          // Office branches keep expenses in daily_expenses (drugstores use daily_reports.expenses)
          officeIdsY.length > 0
            ? fetchAllRows('daily_expenses', (from, to) =>
                supabaseAdmin
                  .from('daily_expenses')
                  .select('id, branch_id, amount')
                  .in('branch_id', officeIdsY)
                  .gte('report_date', yearStart)
                  .lte('report_date', yearEnd)
                  .order('id', { ascending: true })
                  .range(from, to)
              )
            : Promise.resolve([] as any[]),
          // Collections — office only (Top Agent + client "paid" figures)
          officeIdsY.length > 0
            ? fetchAllRows('daily_payments', (from, to) =>
                supabaseAdmin
                  .from('daily_payments')
                  .select(`id, branch_id, amount, payment_method, report_date, cheque_date, customer_name,
                    orders ( client_name, agent, generic_amt, branded_amt, discount_total )`)
                  .in('branch_id', officeIdsY)
                  .gte('report_date', yearStart)
                  .lte('report_date', yearEnd)
                  .order('id', { ascending: true })
                  .range(from, to)
              )
            : Promise.resolve([] as any[]),
        ]);

        // ════════════════════════════════════
        // SECTION 1 — ALL BRANCHES PERFORMANCE
        // ════════════════════════════════════
        type YearBranchRow = {
          branch: any;
          gen: number; brd: number; disc: number; others: number;
          actualSales: number; expenses: number;
          poGen: number; poBrd: number; poTotal: number;
          netIncome: number;
        };
        const buildBranchRow = (b: any, isOffice: boolean): YearBranchRow => {
          const reps = reportsY.filter((r: any) => r.branch_id === b.id);
          const gen = reps.reduce((s: number, r: any) => s + Number(r.generic_sales || 0), 0);
          const brd = reps.reduce((s: number, r: any) => s + Number(r.branded_sales || 0), 0);
          const disc = reps.reduce((s: number, r: any) => s + Number(r.discount_total || 0), 0);
          // Office only: office-account ("Others") orders come off Actual Sales, same as Weekly/Monthly
          const others = isOffice
            ? ordersY
                .filter((o: any) => o.branch_id === b.id && officeAccountSetY.has(o.client_name))
                .reduce((s: number, o: any) => s + Number(o.total_amount || 0), 0)
            : 0;
          const actualSales = gen + brd - disc - others;
          const expenses = isOffice
            ? expensesY.filter((e: any) => e.branch_id === b.id).reduce((s: number, e: any) => s + Number(e.amount || 0), 0)
            : reps.reduce((s: number, r: any) => s + Number(r.expenses || 0), 0);
          const pos = posY.filter((p: any) => p.branch_id === b.id);
          const poGen = pos.reduce((s: number, p: any) => s + Number(p.generic_amt || 0), 0);
          const poBrd = pos.reduce((s: number, p: any) => s + Number(p.branded_amt || 0), 0);
          const poTotal = pos.reduce((s: number, p: any) => s + Number(p.total_amount || 0), 0);
          // Net Income = Actual Sales − Expenses − all Purchase Orders (PO total_amount, same as the
          // weekly/monthly "Net Position"). Cash basis: stock bought this year, not cost of goods sold.
          const netIncome = actualSales - expenses - poTotal;
          return { branch: b, gen, brd, disc, others, actualSales, expenses, poGen, poBrd, poTotal, netIncome };
        };
        const officeRowsY = officeBranchesY.map((b: any) => buildBranchRow(b, true));
        const drugRowsY = drugstoreBranchesY.map((b: any) => buildBranchRow(b, false));

        const sumRows = (rows: YearBranchRow[]) => ({
          gen: rows.reduce((s, r) => s + r.gen, 0),
          brd: rows.reduce((s, r) => s + r.brd, 0),
          disc: rows.reduce((s, r) => s + r.disc, 0),
          others: rows.reduce((s, r) => s + r.others, 0),
          actualSales: rows.reduce((s, r) => s + r.actualSales, 0),
          expenses: rows.reduce((s, r) => s + r.expenses, 0),
          poGen: rows.reduce((s, r) => s + r.poGen, 0),
          poBrd: rows.reduce((s, r) => s + r.poBrd, 0),
          poTotal: rows.reduce((s, r) => s + r.poTotal, 0),
          netIncome: rows.reduce((s, r) => s + r.netIncome, 0),
        });
        const officeTotY = sumRows(officeRowsY);
        const drugTotY = sumRows(drugRowsY);
        const grandTotY = sumRows([...officeRowsY, ...drugRowsY]);
        // PO total_amount that isn't split into generic/branded (so the PO columns don't add up to it)
        const poUnsplit = grandTotY.poTotal - grandTotY.poGen - grandTotY.poBrd;

        // ════════════════════════════════════
        // SECTION 2 — OFFICE AWARDS
        // ════════════════════════════════════
        // Same collection rules as the Weekly/Monthly Agent Quota Checker: only the generic-net share
        // of each payment counts (payment × (generic − discount) ÷ SO net; branded never counts; no
        // linked SO = doesn't count). CASH, ONLINE and DATED cheques count; post-dated cheques don't.
        // Office accounts excluded. Sales = this year's SOs (orders.total_amount), office accounts excluded.
        const isPdcY = (p: any) =>
          (p.payment_method || '').toUpperCase() === 'CHEQUE' && !!p.cheque_date && String(p.cheque_date).slice(0, 10) > p.report_date;
        const payClientY = (p: any) => (p.orders as any)?.client_name || p.customer_name || 'WALK-IN';
        const payAgentKeyY = (p: any) => ((p.orders as any)?.agent || 'MAIN OFFICE').trim().toUpperCase();
        const genNetShareY = (p: any) => {
          const ord = p.orders as any;
          const oGen = Number(ord?.generic_amt || 0);
          const oBrd = Number(ord?.branded_amt || 0);
          const oDisc = Number(ord?.discount_total || 0);
          const oNet = oGen + oBrd - oDisc;
          return ord && oNet > 0 ? Number(p.amount || 0) * ((oGen - oDisc) / oNet) : 0;
        };

        type AgentYear = {
          name: string; collGenNet: number; collected: number; pdc: number;
          bd: CellBreakdown; // collected (non-PDC) split by method + branded, for the Collected cell
          sales: number; salesGenNet: number; soCount: number;
          firstDate: string | null; // first SO or payment this year — the agent's quota starts counting here
          dailyColl: Map<string, number>; // report_date → counted generic-net collections that day (for Days Hit)
          clients: Map<string, { sales: number; soCount: number; paid: number; owed: number }>;
        };
        const agentMapY = new Map<string, AgentYear>();
        const getAgentY = (key: string, display: string) => {
          if (!agentMapY.has(key))
            agentMapY.set(key, { name: display, collGenNet: 0, collected: 0, pdc: 0, bd: emptyCellBreakdown(), sales: 0, salesGenNet: 0, soCount: 0, firstDate: null, dailyColl: new Map(), clients: new Map() });
          return agentMapY.get(key)!;
        };
        const markActiveY = (a: AgentYear, day: string | null | undefined) => {
          if (day && (!a.firstDate || day < a.firstDate)) a.firstDate = day;
        };
        const getClientY = (a: AgentYear, client: string) => {
          if (!a.clients.has(client)) a.clients.set(client, { sales: 0, soCount: 0, paid: 0, owed: 0 });
          return a.clients.get(client)!;
        };

        // Sales side
        ordersY
          .filter((o: any) => officeIdSetY.has(o.branch_id) && !officeAccountSetY.has(o.client_name))
          .forEach((o: any) => {
            const display = (o.agent || 'MAIN OFFICE').trim();
            const a = getAgentY(display.toUpperCase(), display);
            const amt = Number(o.total_amount || 0);
            a.sales += amt;
            a.salesGenNet += Number(o.generic_amt || 0) - Number(o.discount_total || 0);
            a.soCount += 1;
            markActiveY(a, o.created_date_pht);
            const c = getClientY(a, o.client_name || 'WALK-IN');
            c.sales += amt;
            c.soCount += 1;
            // Still owed on this year's SOs, as of today (same basis as the Monthly Receivables table)
            if (o.status !== 'completed' && Number(o.remaining_balance || 0) > 0) c.owed += Number(o.remaining_balance || 0);
          });

        // Collections side
        paymentsY
          .filter((p: any) => !officeAccountSetY.has(payClientY(p)))
          .forEach((p: any) => {
            const key = payAgentKeyY(p);
            const a = getAgentY(key, ((p.orders as any)?.agent || 'MAIN OFFICE').trim());
            const amt = Number(p.amount || 0);
            markActiveY(a, p.report_date);
            if (isPdcY(p)) {
              a.pdc += amt;
              return;
            }
            a.collected += amt;
            addToCellBreakdown(a.bd, p);
            const method = (p.payment_method || 'CASH').toUpperCase();
            if (method === 'CASH' || method === 'ONLINE' || method === 'CHEQUE') {
              const share = genNetShareY(p);
              a.collGenNet += share;
              a.dailyColl.set(p.report_date, (a.dailyColl.get(p.report_date) || 0) + share);
            }
            getClientY(a, payClientY(p)).paid += amt;
          });

        // MAIN OFFICE = SOs/payments with no agent on file — listed, but not eligible for an award
        const isHouseKey = (k: string) => k === 'MAIN OFFICE';
        const agentRowsY = Array.from(agentMapY.entries())
          .filter(([, a]) => a.collGenNet !== 0 || a.collected !== 0 || a.sales !== 0 || a.pdc !== 0)
          .sort(([ka, a], [kb, b]) => Number(isHouseKey(ka)) - Number(isHouseKey(kb)) || b.collGenNet - a.collGenNet);
        const agentTotY = {
          collGenNet: agentRowsY.reduce((s, [, a]) => s + a.collGenNet, 0),
          collected: agentRowsY.reduce((s, [, a]) => s + a.collected, 0),
          pdc: agentRowsY.reduce((s, [, a]) => s + a.pdc, 0),
          sales: agentRowsY.reduce((s, [, a]) => s + a.sales, 0),
          soCount: agentRowsY.reduce((s, [, a]) => s + a.soCount, 0),
        };

        // ── Agent yearly quota ──
        // Same daily quota as the Agent Quota Checker: agent_weekly_quota ÷ 6 per working day (Mon–Sat,
        // no Sunday quota). The POS only started this year, so instead of a full-year figure the daily
        // quota is multiplied by the Mon–Sat days from the agent's FIRST activity this year (first SO or
        // payment) to the end of the period — a new hire isn't measured against months before they started.
        // Quota is generic-net, so both comparisons are generic-net: Collected (generic net) and Sales
        // (generic − discount of this year's SOs).
        const { data: agentQuotaProfilesY } = await supabaseAdmin
          .from('profiles')
          .select('full_name, agent_weekly_quota')
          .not('agent_weekly_quota', 'is', null)
          .gt('agent_weekly_quota', 0);
        const agentWeeklyQuotaY = new Map<string, number>();
        (agentQuotaProfilesY || []).forEach((pr: any) => {
          if (pr.full_name) agentWeeklyQuotaY.set(pr.full_name.trim().toUpperCase(), Number(pr.agent_weekly_quota || 0));
        });
        const countMonSatDaysY = (from: string, to: string) => {
          let n = 0;
          const d = new Date(from + 'T00:00:00Z');
          const end = new Date(to + 'T00:00:00Z');
          while (d <= end) {
            if (d.getUTCDay() !== 0) n += 1;
            d.setUTCDate(d.getUTCDate() + 1);
          }
          return n;
        };
        // Days Hit = Mon–Sat days (from the agent's first activity) where that day's counted generic-net
        // collections reached the daily quota — the same check as the daily Agent Quota / ₱200 incentive.
        // Sunday collections still count toward the yearly total, but Sunday has no daily quota.
        const agentQuotaY = new Map<string, { daily: number; days: number; quota: number; daysHit: number }>();
        agentRowsY.forEach(([key, a]) => {
          const weekly = agentWeeklyQuotaY.get(key) || 0;
          if (isHouseKey(key) || weekly <= 0 || !a.firstDate) {
            agentQuotaY.set(key, { daily: 0, days: 0, quota: 0, daysHit: 0 });
            return;
          }
          const daily = weekly / 6;
          const days = countMonSatDaysY(a.firstDate, yearEnd);
          let daysHit = 0;
          a.dailyColl.forEach((amt, day) => {
            if (day < a.firstDate! || day > yearEnd) return;
            if (new Date(day + 'T00:00:00Z').getUTCDay() === 0) return; // Sunday — no daily quota
            if (amt >= daily) daysHit += 1;
          });
          agentQuotaY.set(key, { daily, days, quota: daily * days, daysHit });
        });
        // Totals vs quota only over agents that HAVE a quota (so no-quota agents don't inflate the %)
        const agentsWithQuotaY = agentRowsY.filter(([k]) => (agentQuotaY.get(k)?.quota || 0) > 0);
        const agentQuotaTotY = {
          quota: agentsWithQuotaY.reduce((s, [k]) => s + (agentQuotaY.get(k)?.quota || 0), 0),
          collGenNet: agentsWithQuotaY.reduce((s, [, a]) => s + a.collGenNet, 0),
          salesGenNet: agentsWithQuotaY.reduce((s, [, a]) => s + a.salesGenNet, 0),
          days: agentsWithQuotaY.reduce((s, [k]) => s + (agentQuotaY.get(k)?.days || 0), 0),
          daysHit: agentsWithQuotaY.reduce((s, [k]) => s + (agentQuotaY.get(k)?.daysHit || 0), 0),
        };

        // ── Ranking rule for BOTH the agent and PA tables (the trophy goes to #1) ──
        //  Tier 1: 150+ days with a quota → highest hit rate (days hit ÷ quota days); ties → more days hit
        //  Tier 2: under 150 quota days   → most days hit; ties → higher hit rate
        //  Tier 3: no quota at all         → by collections (agents) / sales (PAs)
        //  House rows (MAIN OFFICE / UNASSIGNED) always last and never ranked.
        // Remaining ties fall back to collections (agents) / sales (PAs).
        const RANK_MIN_QUOTA_DAYS = 150;
        type RankKeyY = { house: boolean; hit: number; of: number; tie: number };
        const compareConsistencyY = (x: RankKeyY, y: RankKeyY) => {
          if (x.house !== y.house) return x.house ? 1 : -1;
          const tier = (r: RankKeyY) => (r.of <= 0 ? 3 : r.of >= RANK_MIN_QUOTA_DAYS ? 1 : 2);
          const tx = tier(x);
          const ty = tier(y);
          if (tx !== ty) return tx - ty;
          const rx = x.of > 0 ? x.hit / x.of : 0;
          const ry = y.of > 0 ? y.hit / y.of : 0;
          if (tx === 1) {
            if (ry !== rx) return ry - rx;
            if (y.hit !== x.hit) return y.hit - x.hit;
          } else if (tx === 2) {
            if (y.hit !== x.hit) return y.hit - x.hit;
            if (ry !== rx) return ry - rx;
          }
          return y.tie - x.tie;
        };
        const agentRankKeyY = (key: string, a: AgentYear): RankKeyY => ({
          house: isHouseKey(key),
          hit: agentQuotaY.get(key)?.daysHit || 0,
          of: agentQuotaY.get(key)?.days || 0,
          tie: a.collGenNet,
        });
        agentRowsY.sort(([ka, a], [kb, b]) => compareConsistencyY(agentRankKeyY(ka, a), agentRankKeyY(kb, b)));
        const rankedAgentsY = agentRowsY.filter(([k]) => !isHouseKey(k));
        const topAgentY = rankedAgentsY[0]?.[1];

        // Top 10 clients per agent, ranked by sales (agents in the same order as the Top Agent table)
        const agentClientGroupsY = agentRowsY
          .map(([key, a]) => {
            const all = Array.from(a.clients.entries())
              .map(([client, v]) => ({ client, ...v }))
              .filter((c) => c.sales > 0)
              .sort((x, y) => y.sales - x.sales);
            const top = all.slice(0, 10);
            return {
              key, name: a.name, isHouse: isHouseKey(key),
              top,
              allCount: all.length,
              allSales: all.reduce((s, c) => s + c.sales, 0),
              topSales: top.reduce((s, c) => s + c.sales, 0),
              topPaid: top.reduce((s, c) => s + c.paid, 0),
              topOwed: top.reduce((s, c) => s + c.owed, 0),
              topSoCount: top.reduce((s, c) => s + c.soCount, 0),
            };
          })
          .filter((g) => g.top.length > 0);

        // ════════════════════════════════════
        // SECTION 3 — DRUGSTORE AWARDS (as a whole)
        // ════════════════════════════════════
        const topBranchesY = [...drugRowsY].sort((a, b) => b.actualSales - a.actualSales);

        // Top PA — orders across EVERY drugstore branch, grouped by who created them (same
        // created_by → profiles.email → full_name lookup as the Monthly PA table), so a PA who
        // covered several branches gets credit for all of them combined.
        const drugOrdersY = ordersY.filter((o: any) => drugIdSetY.has(o.branch_id));
        const paEmailsY = [...new Set(drugOrdersY.map((o: any) => o.created_by).filter(Boolean))] as string[];
        const paNameMapY = new Map<string, string>();
        for (let i = 0; i < paEmailsY.length; i += 200) {
          const { data: paProfilesY } = await supabaseAdmin
            .from('profiles')
            .select('email, full_name')
            .in('email', paEmailsY.slice(i, i + 200));
          (paProfilesY || []).forEach((p: any) => {
            if (p.email && p.full_name) paNameMapY.set(p.email, p.full_name.trim());
          });
        }
        const branchNameByIdY = new Map<string, string>(drugstoreBranchesY.map((b: any) => [b.id, b.branch_name]));
        const paMapY = new Map<string, { name: string; sales: number; orders: number; branches: Map<string, number> }>();
        drugOrdersY.forEach((o: any) => {
          const key = o.created_by || 'UNASSIGNED';
          const name = paNameMapY.get(o.created_by) || o.created_by || 'UNASSIGNED';
          if (!paMapY.has(key)) paMapY.set(key, { name, sales: 0, orders: 0, branches: new Map() });
          const pa = paMapY.get(key)!;
          const amt = Number(o.total_amount || 0);
          pa.sales += amt;
          pa.orders += 1;
          const bn = branchNameByIdY.get(o.branch_id) || '—';
          pa.branches.set(bn, (pa.branches.get(bn) || 0) + amt);
        });
        const paRowsY = Array.from(paMapY.entries())
          .sort(([ka, a], [kb, b]) => Number(ka === 'UNASSIGNED') - Number(kb === 'UNASSIGNED') || b.sales - a.sales);
        const paSalesTotalY = paRowsY.reduce((s, [, p]) => s + p.sales, 0);
        const paOrdersTotalY = paRowsY.reduce((s, [, p]) => s + p.orders, 0);

        // ── PA yearly quota ──
        // Same rules as the Monthly drugstore shift table, applied to every day of the year:
        //  • a PA "worked" a day at a branch if they created 2+ orders there that day (a single stray
        //    order isn't a shift); amounts are generic net (generic − discount)
        //  • normal branch → that day's quota = the branch's daily_generic_quota (whole day)
        //  • is_multi_shift branch with exactly 2 PAs that day → earlier first order = AM (40% of the
        //    daily quota), later = PM (60%); 1 PA = whole day; 3+ PAs = no defined split → no quota that day
        // The PA's yearly quota = the sum of those daily quotas, so it only counts days they actually
        // worked (the POS started this year; PAs move between branches). Uses each branch's CURRENT
        // daily quota for every day.
        const drugBranchByIdY = new Map<string, any>(drugstoreBranchesY.map((b: any) => [b.id, b]));
        type PaDayY = { branchId: string; user: string; day: string; genNet: number; orders: number; firstAt: number };
        const paDayMapY = new Map<string, PaDayY>();
        drugOrdersY.forEach((o: any) => {
          if (!o.created_by || !o.created_date_pht || !o.created_at) return;
          const k = `${o.branch_id}__${o.created_by}__${o.created_date_pht}`;
          const e = paDayMapY.get(k) || { branchId: o.branch_id, user: o.created_by, day: o.created_date_pht, genNet: 0, orders: 0, firstAt: Infinity };
          e.genNet += Number(o.generic_amt || 0) - Number(o.discount_total || 0);
          e.orders += 1;
          const t = new Date(o.created_at).getTime();
          if (!isNaN(t) && t < e.firstAt) e.firstAt = t;
          paDayMapY.set(k, e);
        });
        const workersByBranchDayY = new Map<string, PaDayY[]>();
        paDayMapY.forEach((e) => {
          if (e.orders < 2) return;
          const k = `${e.branchId}__${e.day}`;
          const arr = workersByBranchDayY.get(k) || [];
          arr.push(e);
          workersByBranchDayY.set(k, arr);
        });
        const paQuotaY = new Map<string, { daysWorked: number; quotaDays: number; quota: number; quotaGenNet: number; daysHit: number }>();
        const getPaQuotaY = (user: string) => {
          if (!paQuotaY.has(user)) paQuotaY.set(user, { daysWorked: 0, quotaDays: 0, quota: 0, quotaGenNet: 0, daysHit: 0 });
          return paQuotaY.get(user)!;
        };
        const creditPaDayY = (e: PaDayY, dayQuota: number | null) => {
          const q = getPaQuotaY(e.user);
          q.daysWorked += 1;
          if (dayQuota === null || dayQuota <= 0) return; // worked, but no quota that day
          q.quotaDays += 1;
          q.quota += dayQuota;
          q.quotaGenNet += e.genNet;
          if (e.genNet >= dayQuota) q.daysHit += 1;
        };
        workersByBranchDayY.forEach((entries) => {
          const b = drugBranchByIdY.get(entries[0].branchId);
          const dq = Number(b?.daily_generic_quota || 0);
          if (b?.is_multi_shift !== true || entries.length === 1) {
            entries.forEach((e) => creditPaDayY(e, dq));
          } else if (entries.length === 2) {
            const [am, pm] = [...entries].sort((x, y) => x.firstAt - y.firstAt);
            creditPaDayY(am, dq * 0.4);
            creditPaDayY(pm, dq * 0.6);
          } else {
            entries.forEach((e) => creditPaDayY(e, null));
          }
        });
        const paQuotaTotY = Array.from(paQuotaY.values()).reduce(
          (t, q) => ({ daysWorked: t.daysWorked + q.daysWorked, quota: t.quota + q.quota, quotaGenNet: t.quotaGenNet + q.quotaGenNet, daysHit: t.daysHit + q.daysHit, quotaDays: t.quotaDays + q.quotaDays }),
          { daysWorked: 0, quota: 0, quotaGenNet: 0, daysHit: 0, quotaDays: 0 }
        );
        // Same ranking rule as the agents (150+ quota days → hit rate, else days hit, then sales)
        paRowsY.sort(([ka, a], [kb, b]) =>
          compareConsistencyY(
            { house: ka === 'UNASSIGNED', hit: paQuotaY.get(ka)?.daysHit || 0, of: paQuotaY.get(ka)?.quotaDays || 0, tie: a.sales },
            { house: kb === 'UNASSIGNED', hit: paQuotaY.get(kb)?.daysHit || 0, of: paQuotaY.get(kb)?.quotaDays || 0, tie: b.sales }
          )
        );
        const topPaY = paRowsY.find(([k]) => k !== 'UNASSIGNED')?.[1];

        // ════════════════════════════════════
        // BUILD EMAIL HTML
        // ════════════════════════════════════
        const th = (label: string, align: 'left' | 'right' | 'center' = 'left', extra = '') =>
          `<th style="padding:10px 12px;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;text-align:${align};${extra}">${label}</th>`;
        const sectionTitle = (title: string, color: string) =>
          `<div style="display:flex;align-items:center;gap:8px;margin-bottom:14px;"><div style="width:4px;height:20px;background:${color};border-radius:2px;"></div><span style="font-size:11px;font-weight:800;letter-spacing:3px;color:#64748b;text-transform:uppercase;">${title}</span></div>`;
        const bigHeader = (title: string, sub: string, color: string) =>
          `<div style="margin:36px 0 18px 0;padding:14px 18px;border-radius:10px;background:${color};"><div style="color:#ffffff;font-size:16px;font-weight:900;letter-spacing:2px;text-transform:uppercase;">${title}</div><div style="color:rgba(255,255,255,0.75);font-size:11px;margin-top:2px;">${sub}</div></div>`;
        const card = (label: string, value: string, sub: string, bg: string, border: string, color: string) =>
          `<div style="flex:1;min-width:140px;background:${bg};border:2px solid ${border};border-radius:10px;padding:16px;text-align:center;"><div style="font-size:10px;font-weight:700;color:${color};letter-spacing:2px;text-transform:uppercase;margin-bottom:6px;">${label}</div><div style="font-size:20px;font-weight:900;color:${color};font-family:monospace;">${value}</div><div style="font-size:10px;color:#64748b;margin-top:4px;">${sub}</div></div>`;
        const netColor = (n: number) => (n >= 0 ? '#16a34a' : '#dc2626');
        // % of quota, shown INSIDE the Yearly Quota cell: green ≥100, amber ≥75, red below
        // (same thresholds as the Quota Report tables)
        const quotaPctInline = (actual: number, quota: number, label: string) => {
          if (quota <= 0) return '';
          const pct = (actual / quota) * 100;
          const c = pct >= 100 ? '#16a34a' : pct >= 75 ? '#d97706' : '#dc2626';
          return `<span style="font-size:10px;color:#64748b;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;">${label} </span><span style="font-weight:800;color:${c};">${pct.toFixed(1)}%${pct >= 100 ? ' ✓' : ''}</span>`;
        };
        // "31 / 254" + hit-rate bar (green 75%+, amber 50%+, red below) — used by the agent and PA tables
        const daysHitCell = (hit: number, of: number) => {
          if (of <= 0) return `<td style="padding:9px 12px;text-align:center;color:#94a3b8;background:#f8fafc;">—</td>`;
          const rate = (hit / of) * 100;
          const c = rate >= 75 ? '#16a34a' : rate >= 50 ? '#d97706' : '#dc2626';
          return `<td style="padding:9px 12px;text-align:center;background:#f8fafc;white-space:nowrap;"><span style="font-size:16px;font-weight:900;color:${c};">${hit}</span><span style="font-size:11px;color:#64748b;"> / ${of}</span>
                        <div style="display:flex;align-items:center;gap:6px;margin-top:4px;">
                          <div style="flex:1;background:#e2e8f0;border-radius:99px;height:5px;min-width:50px;"><div style="background:${c};height:5px;border-radius:99px;width:${Math.min(Math.max(rate, 0), 100)}%;"></div></div>
                          <span style="font-weight:700;color:${c};font-size:10px;">${rate.toFixed(0)}%</span>
                        </div></td>`;
        };
        const quotaPctTotal = (actual: number, quota: number) => {
          if (quota <= 0) return '—';
          const pct = (actual / quota) * 100;
          return `<span style="color:${pct >= 100 ? '#34d399' : pct >= 75 ? '#fcd34d' : '#fca5a5'};">${pct.toFixed(1)}%</span>`;
        };
        const trophy = (label: string, name: string, line: string) =>
          `<div style="background:linear-gradient(135deg,#fef9c3,#fde68a);border:2px solid #facc15;border-radius:12px;padding:18px 20px;margin-bottom:14px;text-align:center;"><div style="color:#854d0e;font-size:11px;font-weight:800;letter-spacing:3px;text-transform:uppercase;">🏆 ${label}</div><div style="color:#422006;font-size:24px;font-weight:900;margin:6px 0 4px 0;">${name}</div><div style="color:#a16207;font-size:12px;">${line}</div></div>`;

        // Section 1 rows
        // PO Other = PO total_amount not split into generic/branded, so PO Generic + PO Branded + PO Other
        // always equals what Net Income subtracts. (Negative only if a PO's split exceeds its total.)
        const poOtherText = (n: number) => (Math.abs(n) < 0.01 ? '—' : n > 0 ? '- ' + fmt(n) : '+ ' + fmt(-n));
        const perfCells = (d: { gen: number; brd: number; disc: number; actualSales: number; expenses: number; poGen: number; poBrd: number; poTotal: number; netIncome: number }, bold: boolean) => `
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#3b82f6;${bold ? 'font-weight:800;' : ''}">${fmt(d.gen)}</td>
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#9333ea;${bold ? 'font-weight:800;' : ''}">${fmt(d.brd)}</td>
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#e11d48;${bold ? 'font-weight:800;' : ''}">${d.disc > 0 ? '- ' + fmt(d.disc) : '—'}</td>
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:800;color:#111827;">${fmt(d.actualSales)}</td>
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#dc2626;${bold ? 'font-weight:800;' : ''}">${d.expenses > 0 ? '- ' + fmt(d.expenses) : '—'}</td>
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#3b82f6;${bold ? 'font-weight:800;' : ''}">${d.poGen > 0 ? '- ' + fmt(d.poGen) : '—'}</td>
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#9333ea;${bold ? 'font-weight:800;' : ''}">${d.poBrd > 0 ? '- ' + fmt(d.poBrd) : '—'}</td>
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#d97706;${bold ? 'font-weight:800;' : ''}">${poOtherText(d.poTotal - d.poGen - d.poBrd)}</td>
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:900;color:${netColor(d.netIncome)};background:${d.netIncome >= 0 ? '#f0fdf4' : '#fef2f2'};">${fmt(d.netIncome)}</td>`;
        const perfBranchRows = (rows: YearBranchRow[]) =>
          rows
            .map(
              (d, i) => `
                    <tr style="background:${i % 2 === 0 ? '#ffffff' : '#f8fafc'};border-bottom:1px solid #f1f5f9;">
                      <td style="padding:9px 12px;font-weight:700;color:#1e293b;">${d.branch.branch_name}</td>${perfCells(d, false)}
                    </tr>`
            )
            .join('');
        const perfGroupHeader = (label: string) =>
          `<tr style="background:#e2e8f0;"><td colspan="10" style="padding:8px 12px;font-weight:900;color:#334155;font-size:11px;letter-spacing:2px;text-transform:uppercase;">${label}</td></tr>`;
        const perfSubtotal = (label: string, t: ReturnType<typeof sumRows>) =>
          `<tr style="background:#f1f5f9;border-top:2px solid #cbd5e1;border-bottom:2px solid #cbd5e1;"><td style="padding:9px 12px;font-weight:900;color:#334155;font-size:11px;text-transform:uppercase;letter-spacing:1px;">${label}</td>${perfCells(t, true)}</tr>`;

        let html = `
          <!DOCTYPE html>
          <html lang="en">
          <head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
          <body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;">
          <div style="max-width:1100px;margin:24px auto;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.10);">

            <!-- HEADER -->
            <div style="background:linear-gradient(135deg,#0f172a 0%,#1e293b 60%,#713f12 100%);padding:36px 32px 28px 32px;text-align:center;">
              <div style="display:inline-block;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.15);border-radius:8px;padding:6px 18px;margin-bottom:16px;">
                <span style="color:#fde68a;font-size:11px;font-weight:700;letter-spacing:3px;text-transform:uppercase;">🏆 YEARLY REPORT ${yearLabel}</span>
              </div>
              <h1 style="margin:0 0 6px 0;color:#ffffff;font-size:26px;font-weight:800;">${org.name.toUpperCase()}</h1>
              <p style="margin:0;color:#94a3b8;font-size:14px;">${yearStart} — ${yearEnd}</p>
            </div>

            <div style="padding:28px 32px;">

              <!-- ══════ SECTION 1: ALL BRANCHES PERFORMANCE ══════ -->
              ${sectionTitle(`All Branches Performance — ${yearLabel}`, '#10b981')}
              <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:16px;">
                ${card('💰 Actual Sales', fmt(grandTotY.actualSales), 'Generic + Branded − Discount', '#f0fdf4', '#86efac', '#14532d')}
                ${card('🧾 Expenses', fmt(grandTotY.expenses), 'All branches', '#fef2f2', '#fca5a5', '#991b1b')}
                ${card('📦 Purchase Orders', fmt(grandTotY.poTotal), 'Stock bought this year', '#fff7ed', '#fdba74', '#9a3412')}
                ${card('📊 Net Income', fmt(grandTotY.netIncome), 'Sales − Expenses − POs', grandTotY.netIncome >= 0 ? '#f0fdf4' : '#fef2f2', grandTotY.netIncome >= 0 ? '#10b981' : '#ef4444', grandTotY.netIncome >= 0 ? '#14532d' : '#991b1b')}
              </div>
              <div style="overflow-x:auto;border-radius:10px;border:1px solid #e2e8f0;margin-bottom:8px;">
                <table style="width:100%;border-collapse:collapse;font-size:12px;min-width:1080px;white-space:nowrap;">
                  <thead>
                    <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                      ${th('Branch')}
                      ${th('Generic', 'right')}
                      ${th('Branded', 'right')}
                      ${th('Discount', 'right')}
                      ${th('Actual Sales', 'right')}
                      ${th('Expenses', 'right')}
                      ${th('PO Generic', 'right')}
                      ${th('PO Branded', 'right')}
                      ${th('PO Other', 'right')}
                      ${th('Net Income', 'right', 'background:#064e3b;color:#34d399;')}
                    </tr>
                  </thead>
                  <tbody>
                    ${officeRowsY.length > 0 ? perfGroupHeader('🏢 Office') + perfBranchRows(officeRowsY) + perfSubtotal('Office Total', officeTotY) : ''}
                    ${drugRowsY.length > 0 ? perfGroupHeader('💊 Drugstore') + perfBranchRows(drugRowsY) + perfSubtotal('Drugstore Total', drugTotY) : ''}
                    <tr style="background:#1e293b;border-top:2px solid #475569;">
                      <td style="padding:11px 12px;font-weight:900;color:#ffffff;font-size:11px;text-transform:uppercase;letter-spacing:1px;">GRAND TOTAL</td>
                      <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#93c5fd;">${fmt(grandTotY.gen)}</td>
                      <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#c4b5fd;">${fmt(grandTotY.brd)}</td>
                      <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#fca5a5;">${grandTotY.disc > 0 ? '- ' + fmt(grandTotY.disc) : '—'}</td>
                      <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:900;color:#ffffff;">${fmt(grandTotY.actualSales)}</td>
                      <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#fca5a5;">${grandTotY.expenses > 0 ? '- ' + fmt(grandTotY.expenses) : '—'}</td>
                      <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#93c5fd;">${grandTotY.poGen > 0 ? '- ' + fmt(grandTotY.poGen) : '—'}</td>
                      <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#c4b5fd;">${grandTotY.poBrd > 0 ? '- ' + fmt(grandTotY.poBrd) : '—'}</td>
                      <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:800;color:#fcd34d;">${poOtherText(grandTotY.poTotal - grandTotY.poGen - grandTotY.poBrd)}</td>
                      <td style="padding:11px 12px;text-align:right;font-family:monospace;font-weight:900;color:${grandTotY.netIncome >= 0 ? '#34d399' : '#fca5a5'};background:#064e3b;">${fmt(grandTotY.netIncome)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p style="margin:8px 2px 0 2px;color:#94a3b8;font-size:10px;line-height:1.5;">Generic / Branded / Discount = the year's daily reports. <strong>Actual Sales</strong> = Generic + Branded − Discount${officeTotY.others > 0 ? `; office branches also exclude office-account ("Others") orders — ${fmt(officeTotY.others)} this year` : ''}. Expenses: office branches from daily expenses, drugstores from the daily report's expenses. <strong>Net Income</strong> = Actual Sales − Expenses − Purchase Orders. It's cash-basis: POs are stock <em>bought</em> this year, not the cost of what was sold, so a year of heavy restocking reads lower than the true margin.${Math.abs(poUnsplit) >= 0.01 ? ` <strong>PO Other</strong> = PO amounts not split into generic/branded (${fmt(poUnsplit)} this year) — PO Generic + PO Branded + PO Other = the full PO total Net Income subtracts.` : ''}</p>

              ${officeBranchesY.length > 0 ? `
              <!-- ══════ SECTION 2: OFFICE AWARDS ══════ -->
              ${bigHeader('🏢 Office Awards', `${officeBranchesY.map((b: any) => b.branch_name).join(', ')} • ${yearLabel}`, '#0f4c75')}

              ${sectionTitle('Top Agent — by Days Hit Quota', '#0d9488')}
              ${topAgentY
                ? trophy(`Top Agent of ${yearLabel}`, topAgentY.name, `${(() => {
                    const q = agentQuotaY.get(rankedAgentsY[0][0]);
                    return q && q.days > 0 ? `Hit quota ${q.daysHit} of ${q.days} days (${pctOf(q.daysHit, q.days)}) • ` : '';
                  })()}${fmt(topAgentY.collGenNet)} collected (generic net) • ${fmt(topAgentY.sales)} sales${(agentQuotaY.get(rankedAgentsY[0][0])?.quota || 0) > 0 ? ` • ${pctOf(topAgentY.collGenNet, agentQuotaY.get(rankedAgentsY[0][0])!.quota)} of yearly quota` : ''}`)
                : '<p style="color:#94a3b8;font-style:italic;font-size:12px;">No agent collections recorded this year.</p>'}
              ${agentRowsY.length > 0 ? `
              <div style="overflow-x:auto;border-radius:10px;border:1px solid #99f6e4;margin-bottom:8px;">
                <table style="width:100%;border-collapse:collapse;font-size:12px;min-width:1000px;">
                  <thead>
                    <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                      ${th('Rank', 'center')}
                      ${th('Agent')}
                      ${th('Days Hit Quota<br><span style="font-size:8px;text-transform:none;letter-spacing:0;">hit / Mon–Sat days</span>', 'center', 'background:#334155;color:#e2e8f0;')}
                      ${th('Collected<br><span style="font-size:8px;text-transform:none;letter-spacing:0;">generic net</span>', 'right', 'background:#134e4a;color:#5eead4;')}
                      ${th('Total Collected', 'right')}
                      ${th('PDC<br><span style="font-size:8px;text-transform:none;letter-spacing:0;">not included</span>', 'right')}
                      ${th('Sales', 'right')}
                      ${th('# SOs', 'center')}
                      ${th('Yearly Quota<br><span style="font-size:8px;text-transform:none;letter-spacing:0;">collections · daily × Mon–Sat days</span>', 'right', 'background:#334155;color:#e2e8f0;')}
                    </tr>
                  </thead>
                  <tbody>
                    ${agentRowsY
                      .map(([key, a], i) => {
                        const rank = isHouseKey(key) ? '—' : medal(i);
                        const rowBg = i === 0 && !isHouseKey(key) ? '#fefce8' : i % 2 === 0 ? '#ffffff' : '#f8fafc';
                        return `<tr style="background:${rowBg};border-bottom:1px solid #f1f5f9;">
                      <td style="padding:9px 12px;text-align:center;font-size:14px;">${rank}</td>
                      <td style="padding:9px 12px;font-weight:700;color:#111827;">${a.name}${isHouseKey(key) ? '<br><span style="font-weight:400;font-size:10px;color:#94a3b8;">no agent on SO — not ranked</span>' : ''}</td>
                      ${daysHitCell(agentQuotaY.get(key)?.daysHit || 0, agentQuotaY.get(key)?.days || 0)}
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:900;color:#0f766e;background:#f0fdfa;">${fmt(a.collGenNet)}<br>${cellBreakdownHtml(a.bd, true, fmt, false)}</td>
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#334155;">${fmt(a.collected)}</td>
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#d97706;">${a.pdc > 0 ? fmt(a.pdc) : '—'}</td>
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:700;color:#7c3aed;">${fmt(a.sales)}</td>
                      <td style="padding:9px 12px;text-align:center;color:#64748b;">${a.soCount}</td>
                      ${(() => {
                        const q = agentQuotaY.get(key) || { daily: 0, days: 0, quota: 0 };
                        return q.quota > 0
                          ? `<td style="padding:9px 12px;text-align:right;font-family:monospace;color:#334155;background:#f8fafc;white-space:nowrap;"><span style="font-weight:700;">${fmt(q.quota)}</span><br><span style="font-size:10px;color:#94a3b8;">${fmt(q.daily)}/day × ${q.days} days</span><br>${quotaPctInline(a.collGenNet, q.quota, 'Collected')}<br>${quotaPctInline(a.salesGenNet, q.quota, 'Sales')}</td>`
                          : `<td style="padding:9px 12px;text-align:right;color:#94a3b8;background:#f8fafc;font-size:11px;">${isHouseKey(key) ? '—' : 'No quota set'}</td>`;
                      })()}
                    </tr>`;
                      })
                      .join('')}
                    <tr style="background:#1e293b;">
                      <td colspan="2" style="padding:10px 12px;font-weight:900;color:#fff;font-size:11px;text-transform:uppercase;letter-spacing:1px;">TOTAL</td>
                      <td style="padding:10px 12px;text-align:center;font-weight:800;color:#e2e8f0;background:#334155;white-space:nowrap;">${agentQuotaTotY.days > 0 ? `${agentQuotaTotY.daysHit} / ${agentQuotaTotY.days} (${((agentQuotaTotY.daysHit / agentQuotaTotY.days) * 100).toFixed(0)}%)` : '—'}</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:900;color:#5eead4;background:#134e4a;">${fmt(agentTotY.collGenNet)}</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:800;color:#e2e8f0;">${fmt(agentTotY.collected)}</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:800;color:#fbbf24;">${agentTotY.pdc > 0 ? fmt(agentTotY.pdc) : '—'}</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:800;color:#c4b5fd;">${fmt(agentTotY.sales)}</td>
                      <td style="padding:10px 12px;text-align:center;font-weight:800;color:#94a3b8;">${agentTotY.soCount}</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:800;color:#e2e8f0;background:#334155;white-space:nowrap;">${agentQuotaTotY.quota > 0 ? `${fmt(agentQuotaTotY.quota)}<br><span style="font-size:10px;font-weight:600;color:#94a3b8;">Collected</span> ${quotaPctTotal(agentQuotaTotY.collGenNet, agentQuotaTotY.quota)}<br><span style="font-size:10px;font-weight:600;color:#94a3b8;">Sales</span> ${quotaPctTotal(agentQuotaTotY.salesGenNet, agentQuotaTotY.quota)}` : '—'}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p style="margin:8px 2px 24px 2px;color:#94a3b8;font-size:10px;line-height:1.5;"><strong>Ranking</strong> (the trophy goes to #1): agents with ${RANK_MIN_QUOTA_DAYS}+ quota days are ranked first, by highest hit rate (days hit ÷ quota days); agents under ${RANK_MIN_QUOTA_DAYS} days follow, by most days hit; agents with no quota are last, by collections. <strong>Collected (generic net)</strong> — same rules as the Agent Quota Checker: only the generic − discount share of each payment counts (branded never counts; payments with no linked SO don't count). Cash, online and dated cheques count; post-dated cheques don't and are shown separately. Under each Collected amount: its generic net by method (✓) plus the branded part of those payments (✗ never counts). Total Collected = everything collected this year except PDCs. Sales = this year's SOs. Office accounts excluded throughout. <strong>Yearly Quota</strong> = the agent's daily quota (weekly quota ÷ 6) × the Mon–Sat days from their first SO or payment this year to ${yearEnd} — the POS started this year, so nobody is measured against days before they were on it. The quota is a <strong>collection</strong> quota (generic net). Under the amount: <strong>Collected %</strong> = Collected (generic net) vs the quota — the real quota measure; <strong>Sales %</strong> = generic − discount of their SOs vs the same quota, for reference. <strong>Days Hit Quota</strong> = Mon–Sat days their counted generic-net collections that day reached the daily quota — the same check as the daily ₱200 incentive (Sunday collections count toward the year but have no daily quota). Totals cover agents with a quota only.</p>
              ` : ''}

              ${sectionTitle('Top 10 Clients per Agent — by Sales', '#f59e0b')}
              ${agentClientGroupsY.length > 0 ? `
              <div style="overflow-x:auto;border-radius:10px;border:1px solid #fde68a;margin-bottom:8px;">
                <table style="width:100%;border-collapse:collapse;font-size:12px;min-width:700px;">
                  <thead>
                    <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                      ${th('#', 'center')}
                      ${th('Client')}
                      ${th('# SOs', 'center')}
                      ${th('Sales', 'right')}
                      ${th(`Paid in ${reportYear}`, 'right')}
                      ${th('Still Owed', 'right')}
                    </tr>
                  </thead>
                  <tbody>
                    ${agentClientGroupsY
                      .map(
                        (g) => `
                    <tr style="background:#fef3c7;border-top:2px solid #f59e0b;">
                      <td colspan="3" style="padding:9px 12px;font-weight:900;color:#92400e;font-size:12px;text-transform:uppercase;letter-spacing:1px;">👤 ${g.name}${g.isHouse ? ' <span style="font-weight:400;font-size:10px;text-transform:none;letter-spacing:0;color:#a16207;">(no agent on SO)</span>' : ''}</td>
                      <td colspan="3" style="padding:9px 12px;text-align:right;font-size:11px;color:#a16207;">${g.allCount} client${g.allCount === 1 ? '' : 's'} • ${fmt(g.allSales)} total sales</td>
                    </tr>
                    ${g.top
                      .map(
                        (c, i) => `
                    <tr style="background:${i % 2 === 0 ? '#ffffff' : '#fffbeb'};border-bottom:1px solid #fef3c7;">
                      <td style="padding:8px 12px;text-align:center;color:#64748b;">${i + 1}</td>
                      <td style="padding:8px 12px;font-weight:600;color:#111827;">${c.client}</td>
                      <td style="padding:8px 12px;text-align:center;color:#64748b;">${c.soCount}</td>
                      <td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:700;color:#7c3aed;">${fmt(c.sales)}</td>
                      <td style="padding:8px 12px;text-align:right;font-family:monospace;color:#16a34a;">${c.paid > 0 ? fmt(c.paid) : '—'}</td>
                      <td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:${c.owed > 0 ? '700' : '400'};color:${c.owed > 0 ? '#dc2626' : '#94a3b8'};">${c.owed > 0 ? fmt(c.owed) : '—'}</td>
                    </tr>`
                      )
                      .join('')}
                    <tr style="background:#fde68a;border-bottom:2px solid #f59e0b;">
                      <td colspan="2" style="padding:8px 12px;font-weight:800;color:#78350f;font-size:10px;text-transform:uppercase;">Top ${g.top.length} total — ${pctOf(g.topSales, g.allSales)} of ${g.name}'s sales</td>
                      <td style="padding:8px 12px;text-align:center;font-weight:700;color:#78350f;">${g.topSoCount}</td>
                      <td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:900;color:#78350f;">${fmt(g.topSales)}</td>
                      <td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:800;color:#78350f;">${fmt(g.topPaid)}</td>
                      <td style="padding:8px 12px;text-align:right;font-family:monospace;font-weight:800;color:${g.topOwed > 0 ? '#b91c1c' : '#78350f'};">${g.topOwed > 0 ? fmt(g.topOwed) : '—'}</td>
                    </tr>`
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>
              <p style="margin:8px 2px 0 2px;color:#94a3b8;font-size:10px;line-height:1.5;">Each agent's 10 biggest clients by this year's sales (SOs created in ${reportYear}, office accounts excluded). The share of each agent's total sales that sits in those 10 shows how much depends on keeping them. <strong>Paid in ${reportYear}</strong> = payments collected this year from that client on that agent's SOs (can include payments on older SOs; PDCs excluded). <strong>Still Owed</strong> = remaining balance today on this year's SOs that aren't completed — red = chase, mostly paid = maintain.</p>
              ` : '<p style="color:#94a3b8;font-style:italic;font-size:12px;">No client sales recorded this year.</p>'}
              ` : ''}

              ${drugstoreBranchesY.length > 0 ? `
              <!-- ══════ SECTION 3: DRUGSTORE AWARDS ══════ -->
              ${bigHeader('💊 Drugstore Awards', `All ${drugstoreBranchesY.length} drugstore branch${drugstoreBranchesY.length === 1 ? '' : 'es'} as a whole • ${yearLabel}`, '#065f46')}

              ${sectionTitle('Drugstore Performance — Combined', '#6366f1')}
              <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:24px;">
                ${card('💊 Generic', fmt(drugTotY.gen), `Branded ${fmt(drugTotY.brd)}`, '#eff6ff', '#93c5fd', '#1e3a8a')}
                ${card('💰 Actual Sales', fmt(drugTotY.actualSales), `Discount − ${fmt(drugTotY.disc)}`, '#f0fdf4', '#86efac', '#14532d')}
                ${card('🧾 Expenses', fmt(drugTotY.expenses), 'All drugstores', '#fef2f2', '#fca5a5', '#991b1b')}
                ${card('📦 Purchase Orders', fmt(drugTotY.poTotal), `Gen ${fmt(drugTotY.poGen)} • Brd ${fmt(drugTotY.poBrd)}${Math.abs(drugTotY.poTotal - drugTotY.poGen - drugTotY.poBrd) >= 0.01 ? ` • Other ${fmt(drugTotY.poTotal - drugTotY.poGen - drugTotY.poBrd)}` : ''}`, '#fff7ed', '#fdba74', '#9a3412')}
                ${card('📊 Net Income', fmt(drugTotY.netIncome), 'Sales − Expenses − POs', drugTotY.netIncome >= 0 ? '#f0fdf4' : '#fef2f2', drugTotY.netIncome >= 0 ? '#10b981' : '#ef4444', drugTotY.netIncome >= 0 ? '#14532d' : '#991b1b')}
              </div>

              ${sectionTitle('Top Branch — by Sales', '#10b981')}
              ${topBranchesY[0] && topBranchesY[0].actualSales > 0
                ? trophy(`Top Branch of ${yearLabel}`, topBranchesY[0].branch.branch_name, `${fmt(topBranchesY[0].actualSales)} sales • ${pctOf(topBranchesY[0].actualSales, drugTotY.actualSales)} of all drugstore sales`)
                : ''}
              <div style="overflow-x:auto;border-radius:10px;border:1px solid #bbf7d0;margin-bottom:24px;">
                <table style="width:100%;border-collapse:collapse;font-size:12px;min-width:700px;">
                  <thead>
                    <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                      ${th('Rank', 'center')}
                      ${th('Branch')}
                      ${th('Actual Sales', 'right', 'background:#064e3b;color:#34d399;')}
                      ${th('% of Drugstore', 'center')}
                      ${th('Expenses', 'right')}
                      ${th('Purchase Orders', 'right')}
                      ${th('Net Income', 'right')}
                    </tr>
                  </thead>
                  <tbody>
                    ${topBranchesY
                      .map((d, i) => {
                        const share = drugTotY.actualSales > 0 ? (d.actualSales / drugTotY.actualSales) * 100 : 0;
                        return `<tr style="background:${i === 0 ? '#fefce8' : i % 2 === 0 ? '#ffffff' : '#f8fafc'};border-bottom:1px solid #f1f5f9;">
                      <td style="padding:9px 12px;text-align:center;font-size:14px;">${medal(i)}</td>
                      <td style="padding:9px 12px;font-weight:700;color:#1e293b;">${d.branch.branch_name}</td>
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:900;color:#16a34a;background:#f0fdf4;">${fmt(d.actualSales)}</td>
                      <td style="padding:9px 12px;text-align:center;">
                        <div style="display:flex;align-items:center;gap:6px;">
                          <div style="flex:1;background:#dcfce7;border-radius:99px;height:6px;min-width:60px;"><div style="background:#16a34a;height:6px;border-radius:99px;width:${Math.min(Math.max(share, 0), 100)}%;"></div></div>
                          <span style="font-weight:700;color:#16a34a;font-size:11px;white-space:nowrap;">${share.toFixed(1)}%</span>
                        </div>
                      </td>
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#dc2626;">${d.expenses > 0 ? '- ' + fmt(d.expenses) : '—'}</td>
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;color:#ea580c;">${d.poTotal > 0 ? '- ' + fmt(d.poTotal) : '—'}</td>
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:800;color:${netColor(d.netIncome)};">${fmt(d.netIncome)}</td>
                    </tr>`;
                      })
                      .join('')}
                    <tr style="background:#1e293b;">
                      <td colspan="2" style="padding:10px 12px;font-weight:900;color:#fff;font-size:11px;text-transform:uppercase;letter-spacing:1px;">DRUGSTORE TOTAL</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:900;color:#34d399;background:#064e3b;">${fmt(drugTotY.actualSales)}</td>
                      <td style="padding:10px 12px;text-align:center;font-weight:800;color:#94a3b8;">100%</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:800;color:#fca5a5;">${drugTotY.expenses > 0 ? '- ' + fmt(drugTotY.expenses) : '—'}</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:800;color:#fdba74;">${drugTotY.poTotal > 0 ? '- ' + fmt(drugTotY.poTotal) : '—'}</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:900;color:${drugTotY.netIncome >= 0 ? '#34d399' : '#fca5a5'};">${fmt(drugTotY.netIncome)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              ${sectionTitle('Top PA — by Days Hit Quota, All Drugstore Branches', '#8b5cf6')}
              ${topPaY
                ? trophy(`Top PA of ${yearLabel}`, topPaY.name, `${(() => {
                    const q = paQuotaY.get(paRowsY.find(([k]) => k !== 'UNASSIGNED')![0]);
                    return q && q.quotaDays > 0 ? `Hit quota ${q.daysHit} of ${q.quotaDays} days (${pctOf(q.daysHit, q.quotaDays)}) • ` : '';
                  })()}${fmt(topPaY.sales)} sales • ${topPaY.orders.toLocaleString()} orders${(() => {
                    const q = paQuotaY.get(paRowsY.find(([k]) => k !== 'UNASSIGNED')![0]);
                    return q && q.quota > 0 ? ` • ${pctOf(q.quotaGenNet, q.quota)} of yearly quota` : '';
                  })()}`)
                : '<p style="color:#94a3b8;font-style:italic;font-size:12px;">No drugstore orders recorded this year.</p>'}
              ${paRowsY.length > 0 ? `
              <div style="overflow-x:auto;border-radius:10px;border:1px solid #e9d5ff;margin-bottom:8px;">
                <table style="width:100%;border-collapse:collapse;font-size:12px;min-width:1080px;">
                  <thead>
                    <tr style="background:#1e293b;color:#94a3b8;text-align:left;">
                      ${th('Rank', 'center')}
                      ${th('Pharmacy Assistant')}
                      ${th('Days Worked', 'center', 'background:#334155;color:#e2e8f0;')}
                      ${th('Days Hit Quota<br><span style="font-size:8px;text-transform:none;letter-spacing:0;">hit / days with quota</span>', 'center', 'background:#334155;color:#e2e8f0;')}
                      ${th('Branches Worked')}
                      ${th('# Orders', 'center')}
                      ${th('Total Sales', 'right', 'background:#4c1d95;color:#ddd6fe;')}
                      ${th('% of Drugstore', 'center')}
                      ${th('Yearly Quota<br><span style="font-size:8px;text-transform:none;letter-spacing:0;">sum of daily quotas · % reached</span>', 'right')}
                      ${th('Generic Net<br><span style="font-size:8px;text-transform:none;letter-spacing:0;">on quota days</span>', 'right')}
                    </tr>
                  </thead>
                  <tbody>
                    ${paRowsY
                      .map(([key, p], i) => {
                        const unassigned = key === 'UNASSIGNED';
                        const share = paSalesTotalY > 0 ? (p.sales / paSalesTotalY) * 100 : 0;
                        const branchList = Array.from(p.branches.entries())
                          .sort((a, b) => b[1] - a[1])
                          .map(([bn]) => bn)
                          .join(', ');
                        const q = paQuotaY.get(key);
                        const noQuotaDays = q ? q.daysWorked - q.quotaDays : 0;
                        const dash = (align: string, extra = '') => `<td style="padding:9px 12px;text-align:${align};color:#94a3b8;${extra}">—</td>`;
                        const daysWorkedCell = q
                          ? `<td style="padding:9px 12px;text-align:center;background:#f8fafc;"><span style="font-size:16px;font-weight:900;color:#1e293b;">${q.daysWorked}</span><span style="font-size:10px;color:#64748b;"> days</span>${noQuotaDays > 0 ? `<br><span style="font-size:10px;color:#94a3b8;">${noQuotaDays} w/o quota</span>` : ''}</td>`
                          : dash('center', 'background:#f8fafc;');
                        return `<tr style="background:${i === 0 && !unassigned ? '#fefce8' : i % 2 === 0 ? '#faf5ff' : '#ffffff'};border-bottom:1px solid #e9d5ff;">
                      <td style="padding:9px 12px;text-align:center;font-size:14px;">${unassigned ? '—' : medal(i)}</td>
                      <td style="padding:9px 12px;font-weight:700;color:#111827;">${p.name}${unassigned ? '<br><span style="font-weight:400;font-size:10px;color:#94a3b8;">no creator on order — not ranked</span>' : ''}</td>
                      ${daysWorkedCell}
                      ${daysHitCell(q?.daysHit || 0, q?.quotaDays || 0)}
                      <td style="padding:9px 12px;color:#64748b;font-size:11px;">${branchList}</td>
                      <td style="padding:9px 12px;text-align:center;color:#64748b;">${p.orders.toLocaleString()}</td>
                      <td style="padding:9px 12px;text-align:right;font-family:monospace;font-weight:800;color:#7c3aed;background:#faf5ff;">${fmt(p.sales)}</td>
                      <td style="padding:9px 12px;text-align:center;">
                        <div style="display:flex;align-items:center;gap:6px;">
                          <div style="flex:1;background:#ede9fe;border-radius:99px;height:6px;min-width:60px;"><div style="background:#7c3aed;height:6px;border-radius:99px;width:${Math.min(Math.max(share, 0), 100)}%;"></div></div>
                          <span style="font-weight:700;color:#7c3aed;font-size:11px;white-space:nowrap;">${share.toFixed(1)}%</span>
                        </div>
                      </td>
                      ${q && q.quota > 0 ? `<td style="padding:9px 12px;text-align:right;font-family:monospace;color:#334155;white-space:nowrap;"><span style="font-weight:700;">${fmt(q.quota)}</span><br>${quotaPctInline(q.quotaGenNet, q.quota, 'Reached')}</td>` : dash('right')}
                      ${q && q.quotaDays > 0 ? `<td style="padding:9px 12px;text-align:right;font-family:monospace;color:#3b82f6;">${fmt(q.quotaGenNet)}</td>` : dash('right')}
                    </tr>`;
                      })
                      .join('')}
                    <tr style="background:#1e293b;">
                      <td colspan="2" style="padding:10px 12px;font-weight:900;color:#fff;font-size:11px;text-transform:uppercase;letter-spacing:1px;">TOTAL</td>
                      <td style="padding:10px 12px;text-align:center;font-weight:800;color:#e2e8f0;background:#334155;">${paQuotaTotY.daysWorked}</td>
                      <td style="padding:10px 12px;text-align:center;font-weight:800;color:#e2e8f0;background:#334155;white-space:nowrap;">${paQuotaTotY.quotaDays > 0 ? `${paQuotaTotY.daysHit} / ${paQuotaTotY.quotaDays} (${((paQuotaTotY.daysHit / paQuotaTotY.quotaDays) * 100).toFixed(0)}%)` : '—'}</td>
                      <td></td>
                      <td style="padding:10px 12px;text-align:center;font-weight:800;color:#94a3b8;">${paOrdersTotalY.toLocaleString()}</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:900;color:#ddd6fe;background:#4c1d95;">${fmt(paSalesTotalY)}</td>
                      <td style="padding:10px 12px;text-align:center;font-weight:800;color:#94a3b8;">100%</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:800;color:#e2e8f0;white-space:nowrap;">${paQuotaTotY.quota > 0 ? `${fmt(paQuotaTotY.quota)}<br><span style="font-size:10px;font-weight:600;color:#94a3b8;">Reached</span> ${quotaPctTotal(paQuotaTotY.quotaGenNet, paQuotaTotY.quota)}` : '—'}</td>
                      <td style="padding:10px 12px;text-align:right;font-family:monospace;font-weight:800;color:#93c5fd;">${paQuotaTotY.quotaDays > 0 ? fmt(paQuotaTotY.quotaGenNet) : '—'}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p style="margin:8px 2px 0 2px;color:#94a3b8;font-size:10px;line-height:1.5;">Top Branch is ranked by Actual Sales (Generic + Branded − Discount from the daily reports). <strong>Top PA ranking</strong> (the trophy goes to #1): PAs with ${RANK_MIN_QUOTA_DAYS}+ quota days first, by highest hit rate; PAs under ${RANK_MIN_QUOTA_DAYS} days next, by most days hit; then by sales. Total Sales adds up every order a PA created across <strong>all</strong> drugstore branches this year (order totals), so covering shifts at another branch still counts — branches are listed biggest first. PA totals come from the orders themselves, so they can differ a little from the daily-report figures above. <strong>Quota</strong> uses the same rules as the Monthly shift table: a PA worked a day at a branch if they created 2+ orders there that day; that day's quota is the branch's daily generic quota (on multi-shift branches with 2 PAs that day: AM 40% / PM 60%; 3+ PAs that day has no split, so no quota — shown as "w/o quota"). <strong>Yearly Quota</strong> = the sum of the quotas for the days they actually worked, since the POS started this year. "Reached" under the quota = their generic net (generic − discount) on those days vs the yearly quota. <strong>Days Worked</strong> = days they created 2+ orders at a drugstore branch. <strong>Days Hit Quota</strong> = days their generic net reached that day's quota, out of the days they worked that had a quota (bar = hit rate: green 75%+, amber 50%+, red below). Each branch's current daily quota is used for every day.</p>
              ` : ''}
              ` : ''}

            </div>

            <div style="padding:24px 32px;text-align:center;border-top:1px solid #e2e8f0;">
              <p style="margin:0 0 4px 0;color:#94a3b8;font-size:11px;font-weight:600;letter-spacing:1px;">ECONO PHARMA TRADING</p>
              <p style="margin:0;color:#cbd5e1;font-size:10px;">Generated automatically • ${new Date().toLocaleString('en-PH', { timeZone: 'Asia/Manila' })}</p>
            </div>
          </div></body></html>
        `;

        try {
          await resend.emails.send({
            from: 'Econo Drugstore <stock@alerts.econo-pos.com>',
            to: emailList,
            subject: `🏆 Yearly Report - ${yearLabel} | ${org.name}`,
            html,
          });
          console.log(`✅ Yearly email sent to ${emailList.join(', ')} (${org.name})`);
        } catch (err: any) {
          console.error(`❌ Yearly email failed for ${org.name}:`, err);
        }
      } // end org loop

      return NextResponse.json({ success: true, message: `Yearly report sent for ${yearLabel}` });
    }

    return NextResponse.json({ success: true });
  } catch (err: any) {
    console.error('Telegram Report Error:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}