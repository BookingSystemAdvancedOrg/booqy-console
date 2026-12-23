import { FormEvent, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { Tabs } from "../components/Tabs";
import { CtaButton, Disclosure } from "../components/ds";
import { BarLineChart, HBarChart, LineChart, usdTick } from "../components/charts";
import { CountUp, Delta, deltaPct, useTrendPop } from "../components/motion";
import PaymentsView from "../components/PaymentsView";
import { Ring } from "../components/Ring";
import { Card, ErrorNotice, Modal, Notice, Status, fmtDate, useAction, useLoad } from "../components/ui";
import { SPANS, Span, SortKey, addDays, bucketSeries, costSplitTotals, daysBetween, fmtDay, fmtInt, fmtPct, fmtRate, fmtSek, fmtUsd, grainFor, insightTitle, isoDay, matchesCustomer, periodChoices, periodLabel, previousSpanRange, sortRows, spanRange, topAndBottom, customersCsv, dailyCsv, csvName } from "../finance";
import { NO_TREND, toneClass, trendOf } from "../trend";
import type { Trend, TrendTone } from "../trend";
import type { FinanceFx, FinanceOverview, FinanceTenantRow, TenantSummary } from "../types";
import { RefreshButton, SaveButton } from "../components/save";
import { MenuButton } from "../components/RowActions";
import { FilterSheet } from "../components/FilterSheet";
import { SkelCard, SkelKpis, SkelPage, SkelTable } from "../components/Skeleton";
import { useRowOpen } from "../components/rowLink";
import { helpSlug } from "../features/help/helpId";
import { FreeBadge } from "../components/FreeFields";
import { InfoTip } from "../components/StepFlow";
import { Select } from "../components/Select";
import { DateInput } from "../components/DateInput";
import { ScrollEdges } from "../components/ScrollEdges";
import { billingPhaseText } from "../billingPhase";
import "./finance.css";

const VIEWS = ["Overview", "Payments"] as const;

export default function FinancePage({ view: initialView = "Overview" }: { view?: (typeof VIEWS)[number] }) {
  const [view, setView] = useState<(typeof VIEWS)[number]>(initialView);
  // A billing period (a calendar month) and how many months back from it; the month in progress runs to today.
  const choices = useMemo(() => periodChoices(24), []);
  const [periodFrom, setPeriodFrom] = useState(() => choices[0].from);
  const [span, setSpan] = useState<Span>(1);
  const range = useMemo(() => spanRange(periodFrom, span), [periodFrom, span]);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [customer, setCustomer] = useState<TenantSummary | null>(null);
  const [locationId, setLocationId] = useState<string | null>(null);
  const [needle, setNeedle] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "marginSek", dir: "desc" });
  const [rebuild, setRebuild] = useState(false);
  const tenants = useLoad(() => api.tenants());
  // The period and the one before it (same length), for the comparisons.
  const { data: loaded, error, loading, reload } = useLoad(
    () => {
      const scope = { includeInactive, tenantId: customer?.tenantId ?? null, locationId: customer ? locationId : null };
      return Promise.all([
        api.financeOverview({ ...range, ...scope }),
        api.financeOverview({ ...previousSpanRange(range, span), ...scope }).catch(() => null),
      ]).then(([now, before]) => ({ now, before }));
    },
    [range.from, range.to, includeInactive, customer?.tenantId, locationId],
  );
  const data: FinanceOverview | null = loaded?.now ?? null;
  const before = loaded?.before?.kpis ?? null;
  const sync = useAction();
  const [syncErrors, setSyncErrors] = useState<string[]>([]);       // customers the import could not read
  // The header Refresh reloads the view on screen: the Payments list registers its own reload here.
  const paymentsReload = useRef<(() => Promise<boolean>) | null>(null);

  const days = daysBetween(range.from, range.to);
  const grain = grainFor(days);
  const buckets = useMemo(() => bucketSeries(data?.series ?? [], grain), [data, grain]);
  const rows = useMemo(() => sortRows(data?.tenants ?? [], sort.key, sort.dir), [data, sort]);
  const { top, bottom } = useMemo(() => topAndBottom(data?.tenants ?? [], 5), [data]);
  const suggestions = useMemo(
    () => (tenants.data ?? []).filter((t) => matchesCustomer(t, needle)).slice(0, 8),
    [tenants.data, needle],
  );
  const k = data?.kpis;
  const split = useMemo(() => data?.kpis.costSplitUsd ?? costSplitTotals(data?.tenants ?? []), [data]);
  const wholeBill = k?.costScope === "platform";
  const mrrStart = data?.series.length ? Number(data.series[0].mrrSek) : null;
  const mrrEnd = data?.series.length ? Number(data.series[data.series.length - 1].mrrSek) : null;
  // How each figure is doing against the period before (or, for MRR, the start of the period): green, red or neutral.
  const prev = "previous period";
  const trends = k && {
    margin: trendOf(k.marginSek, before?.marginSek, "margin", prev),
    revenue: trendOf(k.revenueSek, before?.revenueSek, "revenue", prev),
    mrr: trendOf(mrrEnd, mrrStart, "mrr", "the start of the period"),
    cost: k.costLoaded === false ? NO_TREND : trendOf(k.costUsd, before?.costLoaded === false ? null : before?.costUsd, "costUsd", prev),
    customers: trendOf(k.payingCustomers, before?.payingCustomers, "customers", prev),
    arpu: trendOf(k.arpuSek, before?.arpuSek, "arpu", prev),
    costPerBooking: trendOf(k.costPerBookingUsd, before?.costPerBookingUsd, "unitCostUsd", prev),
    costPerOrder: trendOf(k.costPerOrderUsd, before?.costPerOrderUsd, "unitCostUsd", prev),
    sms: trendOf(k.smsCostUsd, before?.smsCostUsd, "unitCostUsd", prev),
  };
  // A loss is red whatever the period before was.
  const marginTone: TrendTone = k && (k.marginSek ?? 0) < 0 ? "bad" : trends?.margin.tone ?? "neutral";
  // MRR over the period and the AWS cost in SEK at the day rates, only to share the MRR between profit and cost.
  const recurring = k ? k.recurringSek ?? k.mrrSek : 0;
  const costAtRate = k && k.marginSek !== null ? recurring - k.marginSek : null;
  const costMissing = k?.costLoaded === false;
  const unitCost = (n: number | null) => costMissing
    ? <span className="kpi__pending">Not loaded yet</span>
    : <CountUp value={n} format={(v) => fmtUsd(v, { precise: true })} />;
  const empty = !!data && data.tenants.length === 0 && data.series.length === 0;
  const pastDue = data?.attention.pastDue.length ?? 0;
  const noFigures = !!data && !empty && data.series.length === 0;
  const picked = choices.find((p) => p.from === periodFrom);
  const choiceLabel = picked ? periodLabel(picked) : "";

  const filters = (
    <div className="toolbar finance-toolbar">
      <div className="range">
        <label className="range__field range__field--period">
          <Select aria-label="Billing period" title="Billing period" value={periodFrom} onChange={setPeriodFrom}
                  options={choices.map((p) => ({ value: p.from, label: `${periodLabel(p)}${p.current ? " (now)" : ""}` }))} />
        </label>
      </div>
      <div className="chips" role="group" aria-label="How many periods">
        {SPANS.map((s) => (
          <button key={s.id} className={`chip${span === s.id ? " chip--on" : ""}`} aria-pressed={span === s.id}
                  onClick={() => setSpan(s.id)}>{s.label}</button>
        ))}
      </div>
      <label className="switch">
        <input type="checkbox" checked={includeInactive} onChange={(e) => setIncludeInactive(e.target.checked)} />
        <span>Include inactive customers</span>
      </label>
      {customer && data?.locations && data.locations.length > 0 && (
        <label className="range__field">
          <Select value={locationId ?? ""} aria-label="Location" title="Location" onChange={(v) => setLocationId(v || null)}
                  options={[{ value: "", label: "All locations" }, ...data.locations.map((l) => ({ value: l.locationId, label: l.name ?? l.locationId }))]} />
        </label>
      )}
      <div className="customer-filter">
        {customer ? (
          <span className="chip chip--on chip--customer">
            {customer.name}
            <button className="chip__x" aria-label="Show all customers" onClick={() => { setCustomer(null); setLocationId(null); }}>✕</button>
          </span>
        ) : (
          <>
            <input className="input search" placeholder="Customer: name, org. number or slug…" value={needle}
                   aria-label="Filter by customer" onChange={(e) => setNeedle(e.target.value)} />
            {needle.trim() && (
              <ul className="suggestions" role="listbox">
                {suggestions.map((t) => (
                  <li key={t.tenantId}>
                    <button role="option" aria-selected={false} onClick={() => { setCustomer(t); setLocationId(null); setNeedle(""); }}>
                      <strong>{t.name}</strong> <span className="muted mono small">{t.slug}</span> <Status value={t.status} />
                    </button>
                  </li>
                ))}
                {suggestions.length === 0 && (tenants.error
                  ? <li className="suggestions__none"><ErrorNotice error={tenants.error} onRetry={() => void tenants.reload()} /></li>
                  : tenants.loading && !tenants.data
                    ? <li className="muted small suggestions__none" role="status">Loading customers…</li>
                    : <li className="muted small suggestions__none">No customer matches.</li>)}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Finance</h1>
          <p className="muted">
            {data?.asOf ? `As of ${fmtDate(data.asOf)} · ` : data ? "No nightly figures yet · " : ""}Revenue SEK ex VAT · Cost USD{" "}
            <InfoTip label="About the figures">
              {data?.costAsOf ? `AWS cost known up to ${fmtDay(data.costAsOf)} (Cost Explorer lags about a day). ` : ""}
              Revenue in SEK excluding VAT, as invoiced. Every cost in USD, exactly as AWS Billing and Cost Explorer
              show it for this account (all charges: usage, tax, credits). The margin converts each day's cost at
              Riksbank's USD/SEK rate of that day. The figures come from the nightly job (Cost Explorer plus each
              customer's usage) and from Stripe when invoices are created and paid.
            </InfoTip>
          </p>
        </div>
        {/* One visible action (owner plan 2026-12-14): Rebuild; Refresh is the round icon, the rest under More. */}
        <div className="row page-head__actions">
          <span className="refresh-icon"><RefreshButton reload={() => (view === "Payments" && paymentsReload.current ? paymentsReload.current() : reload())} /></span>
          <MenuButton label="More" busy={sync.busy} status={sync.busy ? "Reading Stripe…" : sync.done && syncErrors.length === 0 ? "Imported" : undefined} items={[
            { key: "customers", label: "Export customers (CSV)", disabled: !data || data.tenants.length === 0,
              title: "One row per customer for the chosen period (revenue SEK ex VAT, cost USD)",
              onSelect: () => { if (data) downloadCsv(csvName("customers", data.period), customersCsv(rows)); } },
            { key: "daily", label: "Export daily (CSV)", disabled: !data || data.series.length === 0,
              title: "One row per day for the chosen period (the chart data)",
              onSelect: () => { if (data) downloadCsv(csvName("daily", data.period), dailyCsv(data.series)); } },
            { key: "stripe", label: "Import from Stripe", disabled: sync.busy,
              onSelect: async () => {
                setSyncErrors([]);
                const r = await sync.run(() => api.financeStripeSync());
                if (r) { setSyncErrors(r.sync.errors); void reload(); void paymentsReload.current?.(); }
              } },
          ]} />
          <CtaButton label="Rebuild" onClick={() => setRebuild(true)} />
        </div>
      </div>

      <Tabs names={VIEWS} value={view} onSelect={setView} helpPrefix="finance-tab" label="Finance" />

      {/* Above both views: "Import from Stripe" is in the page head. */}
      <ErrorNotice error={sync.error} />
      {syncErrors.length > 0 && (
        <Notice kind="warn">
          <strong>Not everything was imported from Stripe.</strong>
          <ul className="plain-list">{syncErrors.map((e) => <li key={e}>{e}</li>)}</ul>
        </Notice>
      )}

      {view === "Payments" && <PaymentsView reloadRef={paymentsReload} />}
      {view === "Overview" && <>
      {/* Phones and small tablets: one Filters chip with the active range, the filters in a sheet. */}
      <FilterSheet summary={`${SPANS.find((x) => x.id === span)?.label ?? ""}, ${choiceLabel}${includeInactive ? ", inactive" : ""}${customer ? `, ${customer.name}` : ""}`}>
        {filters}
      </FilterSheet>
      {filters}

      <ErrorNotice error={error} onRetry={() => void reload()} />
      {data?.period.locationId && (
        <Notice kind="info">
          One location{" "}
          <InfoTip label="One location">
            Usage and its share of the AWS cost. Revenue, collected, outstanding and MRR are the whole
            restaurant's, since there is one subscription per restaurant.
          </InfoTip>
        </Notice>
      )}

      {loading && !data ? (
        <SkelPage label="Adding up">
          <SkelKpis className="kpis--lead" />
          <SkelKpis n={3} className="kpis--units" />
          <div className="charts">
            <SkelCard chart />
            <SkelCard chart />
          </div>
          <SkelTable rows={5} cols={6} />
        </SkelPage>
      ) : data && k && trends && (
        <>
          {empty && (
            <Card title="Nothing to add up yet">
              <p>{customer || includeInactive ? "No figures for this selection." : "No active customers yet."}</p>
            </Card>
          )}
          {noFigures && (
            <Notice kind="info">
              No day rows in this period yet.{" "}
              <InfoTip label="Day rows">
                The nightly job writes yesterday's figures every morning; use Rebuild for older days (requests can be
                counted for the last 30 days, the logs' retention).
              </InfoTip>
            </Notice>
          )}

          {/* 1. What the founder checks first (owner 2026-11-18): MRR, what AWS costs, the gross margin
              (MRR minus AWS cost) and paying customers, for the period picked. */}
          <section className="kpis kpis--lead" aria-label="MRR, AWS cost and gross margin">
            <Kpi lead label="MRR" value={<CountUp value={k.mrrSek} format={fmtSek} />} trend={trends.mrr} />
            <Kpi label={wholeBill ? "AWS bill" : "AWS cost"} trend={trends.cost}
                 value={costMissing ? <span className="kpi__pending">Not loaded yet</span> : <CountUp value={k.costUsd} format={(n) => fmtUsd(n)} />}
                 info={costMissing
                   ? <>The nightly job has not loaded this period's AWS cost from Cost Explorer yet. It runs every morning.</>
                   : wholeBill ? <>The account's whole bill in USD, as AWS Billing and Cost Explorer show it
                     {(k.unallocatedUsd ?? 0) > 0 ? <>; {fmtUsd(k.unallocatedUsd)} of it is not on the customers shown</> : null}.</> : undefined} />
            <Kpi label="Gross margin" trend={costMissing ? undefined : trends.margin} tone={marginTone === "bad" ? "bad" : undefined}
                 value={costMissing ? <span className="kpi__pending">AWS cost not loaded yet</span> : <CountUp value={k.marginSek} format={fmtSek} />}
                 sub={!costMissing && k.marginPct !== null ? fmtPct(k.marginPct) : undefined}
                 info={<MarginNote fx={data.fx ?? null} recurring={recurring} months={recurringMonths(data.period)} />} />
            <Kpi label="Paying customers" value={<CountUp value={k.payingCustomers} format={(n) => fmtInt(Math.round(n))} />}
                 trend={trends.customers} />
          </section>

          {/* 2. Where the money goes. */}
          <section className="hero" aria-label="The period at a glance">
            <div className="kpi kpi--rings">
              {/* Shares of the MRR at the day rates; each amount in its own currency. */}
              <Ring title="Where the MRR goes" total={costAtRate === null ? 0 : Math.max(recurring, costAtRate, 0)} centerLabel="profit"
                    empty={costMissing ? "AWS cost not loaded yet" : recurring > 0 ? "No USD/SEK rate yet" : "No MRR yet"}
                    segments={[
                      { key: "margin", label: "Profit", value: Math.max(0, k.marginSek ?? 0), tone: "ink", display: fmtSek(k.marginSek) },
                      { key: "cost", label: "AWS cost", value: costAtRate ?? 0, tone: "wine", display: fmtUsd(k.costUsd) },
                    ]} />
              {!data.period.locationId && (
                <Ring delay={80} title="What the AWS cost is for" total={k.costUsd ?? 0} centerLabel="requests" empty={costMissing ? "Not loaded yet" : "No cost yet"} format={(n) => fmtUsd(n)}
                      segments={[
                        { key: "requests", label: "Requests", value: split.requests, tone: "ink" },
                        { key: "baseline", label: "Baseline", value: split.baseline, tone: "wine" },
                        { key: "email", label: "Emails", value: split.email, tone: "tan" },
                        { key: "sms", label: "SMS", value: split.sms, tone: "sand" },
                      ]} />
              )}
              <Ring delay={160} title="How much is collected" total={k.collectedSek + k.outstandingSek} centerLabel="collected" empty="Nothing invoiced"
                    segments={[
                      { key: "collected", label: "Collected", value: k.collectedSek, tone: "ok" },
                      { key: "outstanding", label: "Outstanding", value: k.outstandingSek, tone: "warn" },
                    ]} />
            </div>
          </section>

          {/* Cash: invoiced, collected and still owed. */}
          <section className="kpis kpis--units kpis--quiet" aria-label="Cash">
            <Kpi label="Revenue" value={<CountUp value={k.revenueSek} format={fmtSek} />} trend={trends.revenue} />
            <Kpi label="Collected" value={<CountUp value={k.collectedSek} format={fmtSek} />}
                 info={(k.refundedSek ?? 0) > 0 ? <>After {fmtSek(k.refundedSek)} refunded to cards (ex VAT).</> : undefined} />
            <Kpi label="Outstanding" value={<CountUp value={k.outstandingSek} format={fmtSek} />}
                 tone={k.outstandingSek > 0 || pastDue > 0 ? "warn" : undefined} />
          </section>

          {/* 3. What needs action: unpaid customers, customers without a subscription, the nightly job. */}
          {(data.attention.pastDue.length > 0 || data.attention.noSubscription.length > 0) && (
            <Notice kind="info">
              <strong>Needs attention.</strong>
              <ul className="plain-list">
                {data.attention.pastDue.map((p) => (
                  <li key={p.tenantId}>
                    <Link to={`/tenants/${p.tenantId}?tab=billing`}>{p.name}</Link> is past due since {fmtDay(p.since)}
                    {p.status === "suspended" ? " (suspended)" : ""}.
                  </li>
                ))}
                {data.attention.noSubscription.map((p) => (
                  <li key={p.tenantId}>
                    <Link to={`/tenants/${p.tenantId}?tab=billing`}>{p.name}</Link> is active without a subscription
                    {p.createdAt ? ` (customer since ${fmtDay(p.createdAt)})` : ""}.
                  </li>
                ))}
              </ul>
            </Notice>
          )}
          {data.job?.warnings?.length ? (
            <Notice kind="warn">
              <strong>The nightly job reported problems:</strong>
              <ul className="plain-list">{data.job.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
            </Notice>
          ) : null}

          {/* 4. Revenue and unit economics, then the charts and the per-customer detail. */}
          <Disclosure title="Unit economics" meta="ARPU, cost per booking and order, SMS">
            <section className="kpis kpis--quiet" aria-label="Unit economics">
              <Kpi label="ARPU" value={<CountUp value={k.arpuSek} format={fmtSek} />} trend={trends.arpu} />
              <Kpi label="Cost per booking" value={unitCost(k.costPerBookingUsd)}
                   trend={trends.costPerBooking} />
              <Kpi label="Cost per order" value={unitCost(k.costPerOrderUsd)}
                   trend={trends.costPerOrder} />
              <Kpi label="SMS" value={unitCost(k.smsCostUsd)} trend={trends.sms} />
            </section>
          </Disclosure>

          <div className="charts">
            <Card title={insightTitle("MRR", deltaPct(mrrEnd ?? NaN, mrrStart ?? NaN))}>
              <LineChart points={buckets.map((b) => ({ key: b.key, value: b.mrr }))} label="MRR" ariaLabel="Monthly recurring revenue over time" />
            </Card>
            <Card title={insightTitle("Revenue", deltaPct(k.revenueSek, before?.revenueSek ?? NaN))}>
              {recurring > 0 && costAtRate !== null && <p className="insight">AWS cost {fmtPct((costAtRate / recurring) * 100)} of MRR</p>}
              <BarLineChart points={buckets.map((b) => ({ key: b.key, bar: b.revenue }))}
                            barLabel="Revenue (SEK)" ariaLabel={`Revenue in SEK per ${grain}`} />
            </Card>
          </div>
          <div className="charts">
            <Card title={insightTitle("AWS cost", deltaPct(k.costUsd ?? NaN, before?.costUsd ?? NaN))}>
              <LineChart points={buckets.map((b) => ({ key: b.key, value: b.cost }))} label="AWS cost (USD)" tone="red"
                         format={(n) => fmtUsd(n)} tick={usdTick} ariaLabel={`AWS cost in USD per ${grain}`} />
            </Card>
          </div>

          {data.tenants.length > 1 && top.length > 0 && (
            <div className="charts">
              <Card title="Best margin">
                <HBarChart rows={top.map((t) => ({ key: t.tenantId, label: t.name, value: t.marginSek ?? 0 }))} ariaLabel="Customers with the best margin" valueLabel="Margin" />
              </Card>
              {bottom.length > 0 && (
                <Card title="Weakest margin">
                  <HBarChart rows={bottom.map((t) => ({ key: t.tenantId, label: t.name, value: t.marginSek ?? 0 }))} ariaLabel="Customers with the weakest margin" valueLabel="Margin" />
                </Card>
              )}
            </div>
          )}

          <ScrollEdges>
          <div className="table-wrap">
            <table className="table finance-table">
              <thead>
                <tr>
                  <Th k="name" sort={sort} setSort={setSort}>Customer</Th>
                  <th>Subscription</th>
                  <Th k="mrrSek" sort={sort} setSort={setSort}>MRR</Th>
                  <Th k="revenueSek" sort={sort} setSort={setSort}>Revenue</Th>
                  <Th k="collectedSek" sort={sort} setSort={setSort}>Collected</Th>
                  <Th k="outstandingSek" sort={sort} setSort={setSort}>Outstanding</Th>
                  <Th k="costUsd" sort={sort} setSort={setSort}>AWS cost (USD)</Th>
                  <Th k="marginSek" sort={sort} setSort={setSort}>Margin</Th>
                  <Th k="bookings" sort={sort} setSort={setSort}>Bookings</Th>
                  <Th k="orders" sort={sort} setSort={setSort}>Orders</Th>
                  <Th k="smsParts" sort={sort} setSort={setSort}>SMS</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => <TenantRow key={t.tenantId} t={t} />)}
                {rows.length === 0 && <tr><td colSpan={11} className="empty">No customers in this selection.</td></tr>}
              </tbody>
            </table>
          </div>
          </ScrollEdges>
        </>
      )}

      </>}

      {rebuild && <RebuildModal range={range} onClose={() => setRebuild(false)} onStarted={() => { setRebuild(false); }} />}
    </>
  );
}

/** Calendar months the period covers (each counts one month's MRR). */
function recurringMonths(p: { from: string; to: string }): number {
  return (Number(p.to.slice(0, 4)) - Number(p.from.slice(0, 4))) * 12 + Number(p.to.slice(5, 7)) - Number(p.from.slice(5, 7)) + 1;
}

/** What the gross margin is and which USD/SEK rate turned the AWS cost into SEK. */
function MarginNote({ fx, recurring, months }: { fx: FinanceFx | null; recurring: number; months: number }) {
  const what = <>MRR{months > 1 ? ` for ${months} months (${fmtSek(recurring)})` : ""} minus the AWS cost (USD). </>;
  if (!fx) return <>{what}No USD/SEK rate is known yet.</>;
  const range = fx.min === fx.max ? fmtRate(fx.latest) : `${fmtRate(fx.min)} to ${fmtRate(fx.max)}`;
  return (
    <>
      {what}The cost is converted at Riksbank's USD/SEK rate of each day: {range}, latest {fmtRate(fx.latest)} on{" "}
      {fmtDay(fx.latestDate)}. The cost itself stays in USD.
    </>
  );
}

/** A key figure: only its label and number. With a `trend` the figure turns
 * green or red by how it is doing (src/trend.ts) and the change is a chip by the label. */
function Kpi({ label, value, tone, trend, info, sub, lead = false }: {
  label: string; value: ReactNode; tone?: "warn" | "bad"; trend?: Trend; info?: ReactNode;
  /** The page's lead figure: the only one whose number takes the trend's colour and pops (owner plan 2026-12-14). */
  lead?: boolean;
  /** A second number under the value (the margin's percent). */
  sub?: string;
}) {
  const shade: TrendTone = trend?.tone ?? "neutral";
  const ref = useTrendPop<HTMLElement>(lead ? shade : "neutral");
  return (
    <div className={`kpi${lead ? " kpi--lead" : ""}${tone ? ` kpi--${tone}` : ""}`} data-help={`kpi:${helpSlug(label)}`}>
      <span className="kpi__head"><span className="kpi__label">{label}{info && <> <InfoTip label={`About ${label}`}>{info}</InfoTip></>}</span>{trend && <Delta trend={trend} />}</span>
      <strong ref={ref} className={`kpi__value${toneClass(tone === "bad" ? "bad" : shade)}`}>
        {value}{sub && <small className="kpi__pct">{sub}</small>}
      </strong>
    </div>
  );
}

function Th({ k, sort, setSort, children }: {
  k: SortKey; sort: { key: SortKey; dir: "asc" | "desc" }; setSort: (s: { key: SortKey; dir: "asc" | "desc" }) => void; children: string;
}) {
  const on = sort.key === k;
  return (
    <th aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
      <button className={`th-sort${on ? " th-sort--on" : ""}`}
              onClick={() => setSort({ key: k, dir: on && sort.dir === "desc" ? "asc" : "desc" })}>
        {children}{on ? (sort.dir === "desc" ? " ↓" : " ↑") : ""}
      </button>
    </th>
  );
}

function TenantRow({ t }: { t: FinanceTenantRow }) {
  const openRow = useRowOpen();
  return (
    <tr className="row-link" onClick={(e) => openRow(e, `/tenants/${t.tenantId}?tab=billing`)}>
      <td className="cell-title">
        <Link to={`/tenants/${t.tenantId}?tab=billing`} className="strong row-link__name">{t.name}</Link>
        <div className="muted small mono"><span className="finance-org">{t.orgNumber ?? t.slug}</span>{t.status !== "active" ? " · " : ""}{t.status !== "active" && <Status value={t.status} />}</div>
      </td>
      <td className="cell-badge">
        <span className={`status status--billing-${t.billingStatus}`}>{billingPhaseText(t.billingStatus)}</span>
        {t.free && <div><FreeBadge until={t.freeUntil ?? null} /></div>}
      </td>
      <td className="num" data-label="MRR">{fmtSek(t.mrrSek)}</td>
      <td className="num" data-label="Revenue">{fmtSek(t.revenueSek)}</td>
      <td className="num" data-label="Collected">{fmtSek(t.collectedSek)}</td>
      <td className={`num${t.outstandingSek > 0 ? " warn" : ""}`} data-label="Outstanding">{fmtSek(t.outstandingSek)}</td>
      <td className="num" data-label="AWS cost">{fmtUsd(t.costUsd)}</td>
      <td className={`num${(t.marginSek ?? 0) < 0 ? " bad" : ""}`} data-label="Margin">
        {fmtSek(t.marginSek)}<div className="muted small">{t.marginPct === null ? "-" : fmtPct(t.marginPct)}</div>
      </td>
      <td className="num" data-label="Bookings">{fmtInt(t.bookings)}</td>
      <td className="num" data-label="Orders">{fmtInt(t.orders)}</td>
      <td className="num" data-label="SMS">{fmtInt(t.smsParts)}{t.smsCostUsd !== null && <div className="muted small">{fmtUsd(t.smsCostUsd, { precise: true })} cost</div>}</td>
    </tr>
  );
}

function RebuildModal({ range, onClose, onStarted }: { range: { from: string; to: string }; onClose: () => void; onStarted: () => void }) {
  const yesterday = addDays(isoDay(new Date()), -1);
  const [from, setFrom] = useState(range.from < yesterday ? range.from : addDays(yesterday, -6));
  const [to, setTo] = useState(range.to < yesterday ? range.to : yesterday);
  const a = useAction();
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => { if (done) { const id = window.setTimeout(onStarted, 2500); return () => window.clearTimeout(id); } }, [done, onStarted]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const r = await a.run(() => api.financeRebuild(from, to));
    if (r) setDone(`${r.from} to ${r.to}`);
  }
  return (
    <Modal title="Rebuild figures" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p className="small">
          Up to 92 days, yesterday at the latest.{" "}
          <InfoTip label="About Rebuild">
            Recomputes the AWS cost (USD, from Cost Explorer), usage and allocation for a date range. Use it after
            changing the cost allocation, or when a night was missed. The run takes a few minutes; refresh the page afterwards.
            Request counts exist for the last 30 days only (log retention).
          </InfoTip>
        </p>
        <div className="range">
          <label className="range__field"><span>From</span><DateInput value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="range__field"><span>To</span><DateInput value={to} min={from} max={yesterday} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        <ErrorNotice error={a.error} />
        {done && <Notice kind="ok">Rebuild started for {done}.</Notice>}
        <div className="row">
          <SaveButton label="Start rebuild" busy={a.busy} busyLabel="Starting…" done={!!done} doneLabel="Started" />
          <button className="btn btn--ghost" type="button" onClick={onClose}>Close</button>
        </div>
      </form>
    </Modal>
  );
}

function downloadCsv(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
