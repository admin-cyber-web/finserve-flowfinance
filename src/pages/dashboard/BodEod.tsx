import { api } from "@/convex/_generated/api";
import { useProfile } from "@/hooks/use-profile";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { Id } from "@/convex/_generated/dataModel";

const DENOMS = [
  { key: "n500", label: "₹500", value: 500 },
  { key: "n200", label: "₹200", value: 200 },
  { key: "n100", label: "₹100", value: 100 },
  { key: "n50", label: "₹50", value: 50 },
  { key: "n20", label: "₹20", value: 20 },
  { key: "n10", label: "₹10", value: 10 },
  { key: "n5", label: "₹5", value: 5 },
  { key: "n2", label: "₹2", value: 2 },
  { key: "n1", label: "₹1", value: 1 },
] as const;

type DenomKey = (typeof DENOMS)[number]["key"];

export default function BodEodPage() {
  const { profile, role } = useProfile();
  const isSuper = role === "SUPER_ADMIN" || role === "ACCOUNTANT";
  const branches = useQuery(api.admin.branches, isSuper ? {} : "skip");
  const [branchId, setBranchId] = useState<Id<"branches"> | null>(null);
  const effectiveBranchId = branchId ?? (profile?.branch?._id ?? null);

  const [tab, setTab] = useState<"bod" | "register" | "eod" | "monitor" | "reports">("bod");
  const [dateKey, setDateKey] = useState<string>(new Date().toISOString().slice(0, 10));

  const bodStatus = useQuery(
    api.bodEod.getBodStatus,
    effectiveBranchId ? { branchId: effectiveBranchId, dateKey } : "skip",
  );
  const register = useQuery(
    api.bodEod.getCashRegister,
    effectiveBranchId ? { branchId: effectiveBranchId, dateKey } : "skip",
  );
  const eodStatus = useQuery(
    api.bodEod.getEodStatus,
    effectiveBranchId ? { branchId: effectiveBranchId, dateKey } : "skip",
  );
  const monitoring = useQuery(
    api.bodEod.listBranchMonitoring,
    isSuper ? { dateKey } : "skip",
  );

  const [reportMonth, setReportMonth] = useState<string>(new Date().toISOString().slice(0, 7));
  const [reportDateFrom, setReportDateFrom] = useState<string>(new Date().toISOString().slice(0, 10));
  const [reportDateTo, setReportDateTo] = useState<string>(new Date().toISOString().slice(0, 10));

  const monthly = useQuery(
    api.bodEod.monthlyHistory,
    tab === "reports" ? { branchId: effectiveBranchId ?? undefined, month: reportMonth } : "skip",
  );
  const shortageExcess = useQuery(
    api.bodEod.shortageExcessReport,
    tab === "reports" ? { branchId: effectiveBranchId ?? undefined, dateFrom: reportDateFrom, dateTo: reportDateTo } : "skip",
  );
  const handovers = useQuery(
    api.bodEod.staffHandoverReport,
    tab === "reports" ? { branchId: effectiveBranchId ?? undefined, dateFrom: new Date(reportDateFrom).getTime(), dateTo: new Date(reportDateTo).getTime() } : "skip",
  );

  // BOD form state
  const [bankCash, setBankCash] = useState("0");
  const [transfer, setTransfer] = useState("0");
  const [otherAdj, setOtherAdj] = useState("0");
  const [firstDayOpening, setFirstDayOpening] = useState("0");
  const [actualOpening, setActualOpening] = useState("");
  const [bodExplanation, setBodExplanation] = useState("");
  const submitBod = useMutation(api.bodEod.submitBod);

  // EOD form state
  const [denom, setDenom] = useState<Record<DenomKey, string>>({
    n500: "0", n200: "0", n100: "0", n50: "0", n20: "0", n10: "0", n5: "0", n2: "0", n1: "0",
  });
  const [pendingSummary, setPendingSummary] = useState("");
  const [eodExplanation, setEodExplanation] = useState("");
  const submitEod = useMutation(api.bodEod.submitEod);

  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const denomTotal = DENOMS.reduce((s, d) => s + (parseInt(denom[d.key]) || 0) * d.value, 0);

  const handleBod = async () => {
    setMsg(null); setErr(null);
    if (!effectiveBranchId) { setErr("Select a branch."); return; }
    try {
      const res = await submitBod({
        branchId: effectiveBranchId,
        dateKey,
        bankCashReceived: Number(bankCash) || 0,
        authorizedTransferReceived: Number(transfer) || 0,
        otherOpeningAdjustments: Number(otherAdj) || 0,
        firstDayOpeningBalance: bodStatus?.isFirstDay ? Number(firstDayOpening) || 0 : undefined,
        actualOpeningCash: Number(actualOpening) || 0,
        explanation: bodExplanation || undefined,
      });
      setMsg(`BOD submitted. Expected ₹${res.expectedOpeningCash}, actual ₹${res.actualOpeningCash}, diff ₹${res.difference}.`);
    } catch (e: any) {
      setErr(e?.message ?? "BOD failed.");
    }
  };

  const handleEod = async () => {
    setMsg(null); setErr(null);
    if (!effectiveBranchId) { setErr("Select a branch."); return; }
    try {
      const res = await submitEod({
        branchId: effectiveBranchId,
        dateKey,
        denomination: {
          n500: parseInt(denom.n500) || 0,
          n200: parseInt(denom.n200) || 0,
          n100: parseInt(denom.n100) || 0,
          n50: parseInt(denom.n50) || 0,
          n20: parseInt(denom.n20) || 0,
          n10: parseInt(denom.n10) || 0,
          n5: parseInt(denom.n5) || 0,
          n2: parseInt(denom.n2) || 0,
          n1: parseInt(denom.n1) || 0,
        },
        pendingSummary: pendingSummary || undefined,
        explanation: eodExplanation || undefined,
      });
      setMsg(`EOD submitted. Expected ₹${res.expectedClosingCash}, actual ₹${res.actualClosingCash}, shortage ₹${res.shortage}, excess ₹${res.excess}.`);
    } catch (e: any) {
      setErr(e?.message ?? "EOD failed.");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-black uppercase tracking-wide">BOD / EOD Management</h1>
        {isSuper && branches && (
          <select
            className="border-2 border-ink bg-white px-2 py-1 text-sm font-bold"
            value={effectiveBranchId ?? ""}
            onChange={(e) => setBranchId(e.target.value as Id<"branches">)}
          >
            <option value="">Select branch</option>
            {branches.map((b: any) => (
              <option key={b._id} value={b._id}>{b.name} ({b.code})</option>
            ))}
          </select>
        )}
        <input
          type="date"
          className="border-2 border-ink bg-white px-2 py-1 text-sm font-bold"
          value={dateKey}
          onChange={(e) => setDateKey(e.target.value)}
        />
      </div>

      <div className="flex gap-2 border-b-2 border-ink">
        {(["bod", "register", "eod", "monitor", "reports"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-3 py-1.5 text-xs font-black uppercase tracking-wide ${tab === t ? "bg-gold text-ink" : "text-ink/60"}`}
          >
            {t === "bod" ? "BOD" : t === "register" ? "Cash Register" : t === "eod" ? "EOD" : t === "monitor" ? "Monitoring" : "Reports"}
          </button>
        ))}
      </div>

      {msg && <div className="border-2 border-green-700 bg-green-50 px-3 py-2 text-sm font-bold text-green-800">{msg}</div>}
      {err && <div className="border-2 border-red-700 bg-red-50 px-3 py-2 text-sm font-bold text-red-800">{err}</div>}

      {tab === "bod" && (
        <div className="space-y-3">
          {bodStatus === undefined ? (
            <p className="text-sm">Loading…</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div className="border-2 border-ink bg-white p-2"><span className="font-black">Branch:</span> {bodStatus.branchName}</div>
                <div className="border-2 border-ink bg-white p-2"><span className="font-black">Date:</span> {bodStatus.dateKey}</div>
                <div className="border-2 border-ink bg-white p-2"><span className="font-black">Previous closing:</span> ₹{bodStatus.previousClosingCash}</div>
                <div className="border-2 border-ink bg-white p-2"><span className="font-black">First day:</span> {bodStatus.isFirstDay ? "Yes" : "No"}</div>
              </div>
              {bodStatus.existingBod ? (
                <div className="border-2 border-ink bg-white p-3 text-sm">
                  <p className="font-black">BOD already submitted.</p>
                  <p>Expected opening: ₹{bodStatus.existingBod.expectedOpeningCash}</p>
                  <p>Actual opening: ₹{bodStatus.existingBod.actualOpeningCash}</p>
                  <p>Difference: ₹{bodStatus.existingBod.difference}</p>
                </div>
              ) : (
                <div className="space-y-2 border-2 border-ink bg-white p-3">
                  {bodStatus.isFirstDay && (
                    <label className="block text-xs font-bold">
                      Authorized opening balance (first day)
                      <input className="mt-1 w-full border-2 border-ink px-2 py-1" value={firstDayOpening} onChange={(e) => setFirstDayOpening(e.target.value)} />
                    </label>
                  )}
                  <label className="block text-xs font-bold">
                    Bank cash received
                    <input className="mt-1 w-full border-2 border-ink px-2 py-1" value={bankCash} onChange={(e) => setBankCash(e.target.value)} />
                  </label>
                  <label className="block text-xs font-bold">
                    Authorized transfer received
                    <input className="mt-1 w-full border-2 border-ink px-2 py-1" value={transfer} onChange={(e) => setTransfer(e.target.value)} />
                  </label>
                  <label className="block text-xs font-bold">
                    Other opening adjustments
                    <input className="mt-1 w-full border-2 border-ink px-2 py-1" value={otherAdj} onChange={(e) => setOtherAdj(e.target.value)} />
                  </label>
                  <label className="block text-xs font-bold">
                    Actual physical opening cash
                    <input className="mt-1 w-full border-2 border-ink px-2 py-1" value={actualOpening} onChange={(e) => setActualOpening(e.target.value)} />
                  </label>
                  <label className="block text-xs font-bold">
                    Explanation (required if difference)
                    <textarea className="mt-1 w-full border-2 border-ink px-2 py-1" value={bodExplanation} onChange={(e) => setBodExplanation(e.target.value)} />
                  </label>
                  <button onClick={handleBod} className="border-2 border-ink bg-gold px-4 py-2 text-xs font-black uppercase">
                    Submit BOD
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {tab === "register" && (
        <div className="space-y-3">
          {register === undefined ? (
            <p className="text-sm">Loading…</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2 text-sm md:grid-cols-4">
                <div className="border-2 border-ink bg-white p-2"><span className="font-black">Opening:</span> ₹{register.openingCash}</div>
                <div className="border-2 border-ink bg-white p-2"><span className="font-black">Received:</span> ₹{register.totalCashReceived}</div>
                <div className="border-2 border-ink bg-white p-2"><span className="font-black">Paid:</span> ₹{register.totalCashPaid}</div>
                <div className="border-2 border-ink bg-white p-2"><span className="font-black">Expected closing:</span> ₹{register.expectedClosingCash}</div>
              </div>
              <div className="border-2 border-ink bg-white">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b-2 border-ink bg-muted">
                      <th className="p-2 text-left">Time</th>
                      <th className="p-2 text-left">Ref</th>
                      <th className="p-2 text-left">Type</th>
                      <th className="p-2 text-left">Memo</th>
                      <th className="p-2 text-right">In</th>
                      <th className="p-2 text-right">Out</th>
                    </tr>
                  </thead>
                  <tbody>
                    {register.entries.map((e: any) => (
                      <tr key={e._id} className="border-b border-ink/20">
                        <td className="p-2">{new Date(e.createdAt).toLocaleTimeString()}</td>
                        <td className="p-2">{e.refId}</td>
                        <td className="p-2">{e.refType}</td>
                        <td className="p-2">{e.memo}</td>
                        <td className="p-2 text-right">{e.cashIn ? `₹${e.cashIn}` : "—"}</td>
                        <td className="p-2 text-right">{e.cashOut ? `₹${e.cashOut}` : "—"}</td>
                      </tr>
                    ))}
                    {register.entries.length === 0 && (
                      <tr><td colSpan={6} className="p-3 text-center">No posted cash transactions.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              <p className="text-xs font-bold">Transactions: {register.transactionCount} · Locked: {register.locked ? "Yes" : "No"}</p>
            </>
          )}
        </div>
      )}

      {tab === "eod" && (
        <div className="space-y-3">
          {eodStatus?.eod ? (
            <div className="border-2 border-ink bg-white p-3 text-sm">
              <p className="font-black">EOD already submitted.</p>
              <p>Expected closing: ₹{eodStatus.eod.expectedClosingCash}</p>
              <p>Actual closing: ₹{eodStatus.eod.actualClosingCash}</p>
              <p>Shortage: ₹{eodStatus.eod.shortage} · Excess: ₹{eodStatus.eod.excess}</p>
              <p>Status: {eodStatus.eod.status} · Locked: {eodStatus.eod.locked ? "Yes" : "No"}</p>
            </div>
          ) : (
            <div className="space-y-2 border-2 border-ink bg-white p-3">
              <p className="text-xs font-black uppercase">Physical cash denomination</p>
              <div className="grid grid-cols-3 gap-2">
                {DENOMS.map((d) => (
                  <label key={d.key} className="text-xs font-bold">
                    {d.label} ×
                    <input
                      type="number"
                      min="0"
                      className="ml-1 w-20 border-2 border-ink px-1 py-0.5"
                      value={denom[d.key]}
                      onChange={(e) => setDenom((prev) => ({ ...prev, [d.key]: e.target.value }))}
                    />
                    <span className="ml-1">= ₹{(parseInt(denom[d.key]) || 0) * d.value}</span>
                  </label>
                ))}
              </div>
              <p className="text-sm font-black">Total physical cash: ₹{denomTotal}</p>
              {register && (
                <p className="text-xs font-bold">
                  Expected closing: ₹{register.expectedClosingCash} · Difference: ₹{denomTotal - (register.expectedClosingCash || 0)}
                </p>
              )}
              <label className="block text-xs font-bold">
                Pending transaction summary
                <textarea className="mt-1 w-full border-2 border-ink px-2 py-1" value={pendingSummary} onChange={(e) => setPendingSummary(e.target.value)} />
              </label>
              <label className="block text-xs font-bold">
                Explanation (required if shortage/excess)
                <textarea className="mt-1 w-full border-2 border-ink px-2 py-1" value={eodExplanation} onChange={(e) => setEodExplanation(e.target.value)} />
              </label>
              <button onClick={handleEod} className="border-2 border-ink bg-gold px-4 py-2 text-xs font-black uppercase">
                Submit EOD
              </button>
            </div>
          )}
        </div>
      )}

      {tab === "monitor" && (
        <div className="space-y-3">
          {monitoring === undefined ? (
            <p className="text-sm">Loading…</p>
          ) : (
            <div className="overflow-x-auto border-2 border-ink bg-white">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b-2 border-ink bg-muted">
                    <th className="p-2 text-left">Branch</th>
                    <th className="p-2 text-left">BM</th>
                    <th className="p-2 text-center">BOD</th>
                    <th className="p-2 text-right">BOD Opening</th>
                    <th className="p-2 text-center">EOD</th>
                    <th className="p-2 text-right">Expected</th>
                    <th className="p-2 text-right">Actual</th>
                    <th className="p-2 text-right">Shortage</th>
                    <th className="p-2 text-right">Excess</th>
                    <th className="p-2 text-center">Locked</th>
                  </tr>
                </thead>
                <tbody>
                  {monitoring.map((m: any) => (
                    <tr key={m.branchId} className="border-b border-ink/20">
                      <td className="p-2">{m.branchName}</td>
                      <td className="p-2">{m.bmName}</td>
                      <td className="p-2 text-center">{m.bodCompleted ? "✓" : "—"}</td>
                      <td className="p-2 text-right">{m.bodOpening != null ? `₹${m.bodOpening}` : "—"}</td>
                      <td className="p-2 text-center">{m.eodCompleted ? "✓" : "—"}</td>
                      <td className="p-2 text-right">{m.expectedClosing != null ? `₹${m.expectedClosing}` : "—"}</td>
                      <td className="p-2 text-right">{m.actualClosing != null ? `₹${m.actualClosing}` : "—"}</td>
                      <td className="p-2 text-right">{m.shortage ? `₹${m.shortage}` : "—"}</td>
                      <td className="p-2 text-right">{m.excess ? `₹${m.excess}` : "—"}</td>
                      <td className="p-2 text-center">{m.locked ? "Yes" : "No"}</td>
                    </tr>
                  ))}
                  {monitoring.length === 0 && (
                    <tr><td colSpan={10} className="p-3 text-center">No branches.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {tab === "reports" && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-3 print:hidden">
            <button onClick={() => window.print()} className="border-2 border-ink bg-gold px-4 py-2 text-xs font-black uppercase">Print / PDF</button>
            <label className="text-xs font-bold">Month <input type="month" className="ml-1 border-2 border-ink px-1 py-0.5" value={reportMonth} onChange={(e) => setReportMonth(e.target.value)} /></label>
            <label className="text-xs font-bold">From <input type="date" className="ml-1 border-2 border-ink px-1 py-0.5" value={reportDateFrom} onChange={(e) => setReportDateFrom(e.target.value)} /></label>
            <label className="text-xs font-bold">To <input type="date" className="ml-1 border-2 border-ink px-1 py-0.5" value={reportDateTo} onChange={(e) => setReportDateTo(e.target.value)} /></label>
          </div>

          <div className="space-y-2">
            <h2 className="text-sm font-black uppercase">Monthly BOD/EOD History — {reportMonth}</h2>
            <div className="overflow-x-auto border-2 border-ink bg-white">
              <table className="w-full text-xs">
                <thead><tr className="border-b-2 border-ink bg-muted">
                  <th className="p-2 text-left">Date</th><th className="p-2 text-left">Branch</th>
                  <th className="p-2 text-right">BOD Opening</th><th className="p-2 text-right">EOD Expected</th>
                  <th className="p-2 text-right">EOD Actual</th><th className="p-2 text-right">Shortage</th><th className="p-2 text-right">Excess</th>
                  <th className="p-2 text-center">Locked</th>
                </tr></thead>
                <tbody>
                  {(monthly ?? []).map((r: any, i: number) => (
                    <tr key={i} className="border-b border-ink/20">
                      <td className="p-2">{r.dateKey}</td>
                      <td className="p-2">{r.branchName}</td>
                      <td className="p-2 text-right">{r.bod ? `₹${r.bod.actualOpeningCash}` : "—"}</td>
                      <td className="p-2 text-right">{r.eod ? `₹${r.eod.expectedClosingCash}` : "—"}</td>
                      <td className="p-2 text-right">{r.eod ? `₹${r.eod.actualClosingCash}` : "—"}</td>
                      <td className="p-2 text-right">{r.eod ? `₹${r.eod.shortage}` : "—"}</td>
                      <td className="p-2 text-right">{r.eod ? `₹${r.eod.excess}` : "—"}</td>
                      <td className="p-2 text-center">{r.eod?.locked ? "Yes" : "No"}</td>
                    </tr>
                  ))}
                  {(monthly ?? []).length === 0 && <tr><td colSpan={8} className="p-3 text-center">No records.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>

          <div className="space-y-2">
            <h2 className="text-sm font-black uppercase">Cash Shortage / Excess Report</h2>
            <div className="overflow-x-auto border-2 border-ink bg-white">
              <table className="w-full text-xs">
                <thead><tr className="border-b-2 border-ink bg-muted">
                  <th className="p-2 text-left">Date</th><th className="p-2 text-left">Branch</th>
                  <th className="p-2 text-right">Expected</th><th className="p-2 text-right">Actual</th>
                  <th className="p-2 text-right">Shortage</th><th className="p-2 text-right">Excess</th>
                  <th className="p-2 text-left">Submitted by</th>
                </tr></thead>
                <tbody>
                  {(shortageExcess ?? []).map((r: any) => (
                    <tr key={r._id} className="border-b border-ink/20">
                      <td className="p-2">{r.dateKey}</td>
                      <td className="p-2">{r.branchName}</td>
                      <td className="p-2 text-right">₹{r.expectedClosingCash}</td>
                      <td className="p-2 text-right">₹{r.actualClosingCash}</td>
                      <td className="p-2 text-right">₹{r.shortage}</td>
                      <td className="p-2 text-right">₹{r.excess}</td>
                      <td className="p-2">{r.submittedByName}</td>
                    </tr>
                  ))}
                  {(shortageExcess ?? []).length === 0 && <tr><td colSpan={7} className="p-3 text-center">No discrepancies.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>

          <div className="space-y-2">
            <h2 className="text-sm font-black uppercase">Staff Cash Handover Report</h2>
            <div className="overflow-x-auto border-2 border-ink bg-white">
              <table className="w-full text-xs">
                <thead><tr className="border-b-2 border-ink bg-muted">
                  <th className="p-2 text-left">Date</th><th className="p-2 text-left">Staff</th>
                  <th className="p-2 text-left">Branch</th><th className="p-2 text-right">Amount</th>
                  <th className="p-2 text-center">Status</th><th className="p-2 text-left">BM</th>
                </tr></thead>
                <tbody>
                  {(handovers ?? []).map((h: any) => (
                    <tr key={h._id} className="border-b border-ink/20">
                      <td className="p-2">{new Date(h.requestedAt).toLocaleDateString()}</td>
                      <td className="p-2">{h.staffName} ({h.staffCode})</td>
                      <td className="p-2">{h.branchName}</td>
                      <td className="p-2 text-right">₹{h.amount}</td>
                      <td className="p-2 text-center">{h.status}</td>
                      <td className="p-2">{h.bmName}</td>
                    </tr>
                  ))}
                  {(handovers ?? []).length === 0 && <tr><td colSpan={6} className="p-3 text-center">No handovers.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
