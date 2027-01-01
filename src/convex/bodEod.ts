import { v } from "convex/values";
import { query, mutation } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  AppError,
  istDateKey,
  logAudit,
  notify,
  requirePermission,
  requireProfile,
  requireRole,
  scopedBranchId,
} from "../lib/server/convexHelpers";
import { money, requiredString, optionalString } from "../lib/finance/validate";

const r2 = (n: number) => Math.round(n * 100) / 100;

const DENOMS = [
  { key: "n500", value: 500 },
  { key: "n200", value: 200 },
  { key: "n100", value: 100 },
  { key: "n50", value: 50 },
  { key: "n20", value: 20 },
  { key: "n10", value: 10 },
  { key: "n5", value: 5 },
  { key: "n2", value: 2 },
  { key: "n1", value: 1 },
] as const;

type Denom = {
  n500: number; n200: number; n100: number; n50: number;
  n20: number; n10: number; n5: number; n2: number; n1: number;
};

function denomTotal(d: Denom): number {
  return r2(
    d.n500 * 500 + d.n200 * 200 + d.n100 * 100 + d.n50 * 50 +
    d.n20 * 20 + d.n10 * 10 + d.n5 * 5 + d.n2 * 2 + d.n1 * 1,
  );
}

const ZERO_DENOM: Denom = {
  n500: 0, n200: 0, n100: 0, n50: 0, n20: 0, n10: 0, n5: 0, n2: 0, n1: 0,
};

function amountOn(entry: Doc<"journalEntries">, code: string, side: "debit" | "credit"): number {
  return entry.lines
    .filter((l) => l.code === code)
    .reduce((s, l) => s + (side === "debit" ? l.debit : l.credit), 0);
}

async function resolveBranch(ctx: any, me: any, requested?: Id<"branches"> | null) {
  const bid = scopedBranchId(me, requested ?? null);
  if (!bid) throw new AppError("Branch is required.");
  const branch = await ctx.db.get(bid);
  if (!branch) throw new AppError("Branch not found.");
  return { bid, branch };
}

async function previousClosing(ctx: any, branchId: Id<"branches">): Promise<{ amount: number; isFirstDay: boolean; lastDateKey?: string }> {
  const rows = await ctx.db
    .query("eodRecords")
    .withIndex("by_branch", (q: any) => q.eq("branchId", branchId))
    .collect();
  const verified = rows
    .filter((r: any) => r.locked === true || r.status === "VERIFIED" || r.status === "SUBMITTED")
    .sort((a: any, b: any) => b.submittedAt - a.submittedAt);
  if (verified.length === 0) return { amount: 0, isFirstDay: true };
  return { amount: verified[0].actualClosingCash, isFirstDay: false, lastDateKey: verified[0].dateKey };
}

export const getBodStatus = query({
  args: { branchId: v.optional(v.id("branches")), dateKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const me = await requireProfile(ctx, { allowInactive: true });
    const now = Date.now();
    const dateKey = args.dateKey ?? istDateKey(now);
    const { bid, branch } = await resolveBranch(ctx, me, args.branchId ?? null);
    const prev = await previousClosing(ctx, bid);
    const existing = await ctx.db
      .query("bodRecords")
      .withIndex("by_branch_date", (q: any) => q.eq("branchId", bid).eq("dateKey", dateKey))
      .unique();
    return {
      branchId: bid,
      branchName: branch.name,
      branchCode: branch.code,
      dateKey,
      previousClosingCash: prev.amount,
      isFirstDay: prev.isFirstDay,
      lastEodDateKey: prev.lastDateKey,
      existingBod: existing ?? null,
    };
  },
});

export const submitBod = mutation({
  args: {
    branchId: v.optional(v.id("branches")),
    dateKey: v.optional(v.string()),
    bankCashReceived: v.number(),
    authorizedTransferReceived: v.number(),
    otherOpeningAdjustments: v.number(),
    firstDayOpeningBalance: v.optional(v.number()),
    actualOpeningCash: v.number(),
    explanation: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const me = await requireProfile(ctx);
    requirePermission(me, "cash_handover");
    requireRole(me, "BRANCH_MANAGER", "SUPER_ADMIN", "ACCOUNTANT");
    const now = Date.now();
    const dateKey = args.dateKey ?? istDateKey(now);
    const { bid, branch } = await resolveBranch(ctx, me, args.branchId ?? null);

    const existing = await ctx.db
      .query("bodRecords")
      .withIndex("by_branch_date", (q: any) => q.eq("branchId", bid).eq("dateKey", dateKey))
      .unique();
    if (existing) throw new AppError("BOD already submitted for this branch and date.");

    const prev = await previousClosing(ctx, bid);
    const isFirstDay = prev.isFirstDay;
    const previousClosingCash = isFirstDay
      ? r2(args.firstDayOpeningBalance ?? 0)
      : prev.amount;

    const bankCashReceived = money(args.bankCashReceived, "bankCashReceived");
    const authorizedTransferReceived = money(args.authorizedTransferReceived, "authorizedTransferReceived");
    const otherOpeningAdjustments = money(args.otherOpeningAdjustments, "otherOpeningAdjustments");
    const actualOpeningCash = money(args.actualOpeningCash, "actualOpeningCash");

    const expectedOpeningCash = r2(
      previousClosingCash + bankCashReceived + authorizedTransferReceived + otherOpeningAdjustments,
    );
    const difference = r2(actualOpeningCash - expectedOpeningCash);

    if (Math.abs(difference) > 0.004) {
      const exp = requiredString(args.explanation ?? "", "explanation", 500);
      if (!exp) throw new AppError("Explanation is required for opening difference.");
    }

    const id = await ctx.db.insert("bodRecords", {
      branchId: bid,
      dateKey,
      previousClosingCash,
      bankCashReceived,
      authorizedTransferReceived,
      otherOpeningAdjustments,
      firstDayOpeningBalance: isFirstDay ? (args.firstDayOpeningBalance ?? 0) : undefined,
      expectedOpeningCash,
      actualOpeningCash,
      difference,
      explanation: args.explanation ? requiredString(args.explanation, "explanation", 500) : undefined,
      isFirstDay,
      submittedBy: me._id,
      submittedAt: now,
      verifiedBy: me._id,
      verifiedAt: now,
      status: "VERIFIED",
    });

    await logAudit(ctx, {
      actorId: me._id,
      actorName: me.name,
      role: me.role,
      action: "BOD_SUBMITTED",
      entity: "bodRecords",
      entityId: String(id),
      after: { dateKey, branch: branch.name, expectedOpeningCash, actualOpeningCash, difference },
      branchId: bid,
    });

    if (Math.abs(difference) > 0.004) {
      const supers = await ctx.db.query("profiles").collect();
      for (const p of supers) {
        if (p.role === "SUPER_ADMIN") {
          await notify(ctx, p._id, {
            title: "BOD opening difference",
            body: `${branch.name} ${dateKey}: opening difference ₹${difference.toLocaleString("en-IN")}.`,
            kind: "CASH",
            link: "/dashboard/bod-eod",
          });
        }
      }
    }

    return { ok: true, bodId: id, expectedOpeningCash, actualOpeningCash, difference };
  },
});

export const getCashRegister = query({
  args: { branchId: v.optional(v.id("branches")), dateKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const me = await requireProfile(ctx, { allowInactive: true });
    const now = Date.now();
    const dateKey = args.dateKey ?? istDateKey(now);
    const { bid, branch } = await resolveBranch(ctx, me, args.branchId ?? null);

    const bod = await ctx.db
      .query("bodRecords")
      .withIndex("by_branch_date", (q: any) => q.eq("branchId", bid).eq("dateKey", dateKey))
      .unique();

    const openingCash = bod ? bod.actualOpeningCash : 0;

    const entries = (await ctx.db.query("journalEntries").collect())
      .filter((e: any) => e.dateKey === dateKey && e.branchId === bid)
      .sort((a: any, b: any) => a.createdAt - b.createdAt);

    const rows: any[] = [];
    let totalReceived = 0;
    let totalPaid = 0;
    for (const e of entries) {
      const counterIn = amountOn(e, "1015", "debit");
      const counterOut = amountOn(e, "1015", "credit");
      if (counterIn <= 0 && counterOut <= 0) continue;
      totalReceived = r2(totalReceived + counterIn);
      totalPaid = r2(totalPaid + counterOut);
      rows.push({
        _id: e._id,
        entryId: e.entryId,
        createdAt: e.createdAt,
        refType: e.refType,
        refId: e.refId,
        memo: e.memo,
        cashIn: r2(counterIn),
        cashOut: r2(counterOut),
      });
    }

    const expectedClosingCash = r2(openingCash + totalReceived - totalPaid);
    const eod = await ctx.db
      .query("eodRecords")
      .withIndex("by_branch_date", (q: any) => q.eq("branchId", bid).eq("dateKey", dateKey))
      .unique();

    return {
      branchId: bid,
      branchName: branch.name,
      dateKey,
      openingCash,
      totalCashReceived: totalReceived,
      totalCashPaid: totalPaid,
      expectedClosingCash,
      transactionCount: rows.length,
      entries: rows,
      bod: bod ?? null,
      eod: eod ?? null,
      locked: eod?.locked ?? false,
    };
  },
});

export const submitEod = mutation({
  args: {
    branchId: v.optional(v.id("branches")),
    dateKey: v.optional(v.string()),
    denomination: v.object({
      n500: v.number(), n200: v.number(), n100: v.number(), n50: v.number(),
      n20: v.number(), n10: v.number(), n5: v.number(), n2: v.number(), n1: v.number(),
    }),
    pendingSummary: v.optional(v.string()),
    explanation: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const me = await requireProfile(ctx);
    requirePermission(me, "cash_handover");
    requireRole(me, "BRANCH_MANAGER", "SUPER_ADMIN", "ACCOUNTANT");
    const now = Date.now();
    const dateKey = args.dateKey ?? istDateKey(now);
    const { bid, branch } = await resolveBranch(ctx, me, args.branchId ?? null);

    const existing = await ctx.db
      .query("eodRecords")
      .withIndex("by_branch_date", (q: any) => q.eq("branchId", bid).eq("dateKey", dateKey))
      .unique();
    if (existing) throw new AppError("EOD already submitted for this branch and date.");

    const bod = await ctx.db
      .query("bodRecords")
      .withIndex("by_branch_date", (q: any) => q.eq("branchId", bid).eq("dateKey", dateKey))
      .unique();
    if (!bod) throw new AppError("BOD must be completed before EOD.");

    // compute register totals
    const entries = (await ctx.db.query("journalEntries").collect())
      .filter((e: any) => e.dateKey === dateKey && e.branchId === bid);
    let totalReceived = 0;
    let totalPaid = 0;
    let txnCount = 0;
    for (const e of entries) {
      const ci = amountOn(e, "1015", "debit");
      const co = amountOn(e, "1015", "credit");
      if (ci <= 0 && co <= 0) continue;
      totalReceived = r2(totalReceived + ci);
      totalPaid = r2(totalPaid + co);
      txnCount += 1;
    }
    const openingCash = bod.actualOpeningCash;
    const expectedClosingCash = r2(openingCash + totalReceived - totalPaid);

    const denom = args.denomination;
    for (const k of Object.keys(ZERO_DENOM)) {
      const val = (denom as any)[k];
      if (typeof val !== "number" || val < 0 || !Number.isInteger(val)) {
        throw new AppError(`Invalid denomination count for ${k}.`);
      }
    }
    const actualClosingCash = denomTotal(denom);
    const shortage = r2(Math.max(0, expectedClosingCash - actualClosingCash));
    const excess = r2(Math.max(0, actualClosingCash - expectedClosingCash));

    if (Math.abs(shortage - excess) > 0.004 && (shortage > 0 || excess > 0)) {
      const exp = requiredString(args.explanation ?? "", "explanation", 500);
      if (!exp) throw new AppError("Explanation is required for cash shortage/excess.");
    }

    const id = await ctx.db.insert("eodRecords", {
      branchId: bid,
      dateKey,
      bodRecordId: bod._id,
      openingCash,
      totalCashReceived: totalReceived,
      totalCashPaid: totalPaid,
      expectedClosingCash,
      denomination: denom,
      actualClosingCash,
      shortage,
      excess,
      transactionCount: txnCount,
      pendingSummary: args.pendingSummary ? optionalString(args.pendingSummary, "pendingSummary", 500) : undefined,
      explanation: args.explanation ? requiredString(args.explanation, "explanation", 500) : undefined,
      submittedBy: me._id,
      submittedAt: now,
      status: "VERIFIED",
      locked: true,
      auditRef: `EOD-${bid}-${dateKey}`,
    });

    await logAudit(ctx, {
      actorId: me._id,
      actorName: me.name,
      role: me.role,
      action: "EOD_SUBMITTED",
      entity: "eodRecords",
      entityId: String(id),
      after: { dateKey, branch: branch.name, expectedClosingCash, actualClosingCash, shortage, excess },
      branchId: bid,
    });

    if (shortage > 0 || excess > 0) {
      const supers = await ctx.db.query("profiles").collect();
      for (const p of supers) {
        if (p.role === "SUPER_ADMIN") {
          await notify(ctx, p._id, {
            title: "EOD cash discrepancy",
            body: `${branch.name} ${dateKey}: shortage ₹${shortage.toLocaleString("en-IN")}, excess ₹${excess.toLocaleString("en-IN")}.`,
            kind: "CASH",
            link: "/dashboard/bod-eod",
          });
        }
      }
    }

    return { ok: true, eodId: id, expectedClosingCash, actualClosingCash, shortage, excess };
  },
});

export const getEodStatus = query({
  args: { branchId: v.optional(v.id("branches")), dateKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const me = await requireProfile(ctx, { allowInactive: true });
    const now = Date.now();
    const dateKey = args.dateKey ?? istDateKey(now);
    const { bid, branch } = await resolveBranch(ctx, me, args.branchId ?? null);
    const eod = await ctx.db
      .query("eodRecords")
      .withIndex("by_branch_date", (q: any) => q.eq("branchId", bid).eq("dateKey", dateKey))
      .unique();
    return { branchId: bid, branchName: branch.name, dateKey, eod: eod ?? null, locked: eod?.locked ?? false };
  },
});

export const listBranchMonitoring = query({
  args: { dateKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const me = await requireProfile(ctx, { allowInactive: true });
    const now = Date.now();
    const dateKey = args.dateKey ?? istDateKey(now);
    let branches = await ctx.db.query("branches").collect();
    if (me.role !== "SUPER_ADMIN" && me.role !== "ACCOUNTANT") {
      branches = branches.filter((b: any) => b._id === me.branchId);
    }
    const profiles = await ctx.db.query("profiles").collect();
    const byId = new Map(profiles.map((p: any) => [p._id, p]));
    const result: any[] = [];
    for (const b of branches) {
      const bod = await ctx.db
        .query("bodRecords")
        .withIndex("by_branch_date", (q: any) => q.eq("branchId", b._id).eq("dateKey", dateKey))
        .unique();
      const eod = await ctx.db
        .query("eodRecords")
        .withIndex("by_branch_date", (q: any) => q.eq("branchId", b._id).eq("dateKey", dateKey))
        .unique();
      const bm = b.managerId ? byId.get(b.managerId) : null;
      result.push({
        branchId: b._id,
        branchName: b.name,
        branchCode: b.code,
        bmName: bm?.name ?? "—",
        bodCompleted: !!bod,
        bodOpening: bod?.actualOpeningCash ?? null,
        bodSubmittedAt: bod?.submittedAt ?? null,
        eodCompleted: !!eod,
        expectedClosing: eod?.expectedClosingCash ?? null,
        actualClosing: eod?.actualClosingCash ?? null,
        shortage: eod?.shortage ?? 0,
        excess: eod?.excess ?? 0,
        locked: eod?.locked ?? false,
        eodSubmittedAt: eod?.submittedAt ?? null,
      });
    }
    return result.sort((a, b) => a.branchName.localeCompare(b.branchName));
  },
});

export const reopenEod = mutation({
  args: {
    eodId: v.id("eodRecords"),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const me = await requireProfile(ctx);
    requireRole(me, "SUPER_ADMIN");
    const eod = await ctx.db.get(args.eodId);
    if (!eod) throw new AppError("EOD record not found.");
    if (!eod.locked) throw new AppError("EOD is not locked.");
    const reason = requiredString(args.reason, "reason", 500);
    const now = Date.now();
    await ctx.db.patch(args.eodId, {
      status: "REOPENED",
      locked: false,
      reopenedBy: me._id,
      reopenedAt: now,
      reopenReason: reason,
    });
    await logAudit(ctx, {
      actorId: me._id,
      actorName: me.name,
      role: me.role,
      action: "EOD_REOPENED",
      entity: "eodRecords",
      entityId: String(args.eodId),
      before: { locked: true, status: eod.status },
      after: { locked: false, status: "REOPENED", reason },
      branchId: eod.branchId,
    });
    return { ok: true };
  },
});

/* ------------------------------- Reports -------------------------------- */

export const listBodRecords = query({
  args: {
    branchId: v.optional(v.id("branches")),
    dateFrom: v.optional(v.string()),
    dateTo: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const me = await requireProfile(ctx, { allowInactive: true });
    let rows = await ctx.db.query("bodRecords").collect();
    if (me.role !== "SUPER_ADMIN" && me.role !== "ACCOUNTANT") {
      rows = rows.filter((r: any) => r.branchId === me.branchId);
    }
    if (args.branchId) rows = rows.filter((r: any) => r.branchId === args.branchId);
    if (args.dateFrom) rows = rows.filter((r: any) => r.dateKey >= args.dateFrom!);
    if (args.dateTo) rows = rows.filter((r: any) => r.dateKey <= args.dateTo!);
    rows.sort((a: any, b: any) => (a.dateKey < b.dateKey ? 1 : -1));
    const branches = await ctx.db.query("branches").collect();
    const byId = new Map(branches.map((b: any) => [b._id, b]));
    return rows.map((r: any) => ({ ...r, branchName: byId.get(r.branchId)?.name ?? "—" }));
  },
});

export const listEodRecords = query({
  args: {
    branchId: v.optional(v.id("branches")),
    dateFrom: v.optional(v.string()),
    dateTo: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const me = await requireProfile(ctx, { allowInactive: true });
    let rows = await ctx.db.query("eodRecords").collect();
    if (me.role !== "SUPER_ADMIN" && me.role !== "ACCOUNTANT") {
      rows = rows.filter((r: any) => r.branchId === me.branchId);
    }
    if (args.branchId) rows = rows.filter((r: any) => r.branchId === args.branchId);
    if (args.dateFrom) rows = rows.filter((r: any) => r.dateKey >= args.dateFrom!);
    if (args.dateTo) rows = rows.filter((r: any) => r.dateKey <= args.dateTo!);
    rows.sort((a: any, b: any) => (a.dateKey < b.dateKey ? 1 : -1));
    const branches = await ctx.db.query("branches").collect();
    const byId = new Map(branches.map((b: any) => [b._id, b]));
    return rows.map((r: any) => ({ ...r, branchName: byId.get(r.branchId)?.name ?? "—" }));
  },
});

export const monthlyHistory = query({
  args: {
    branchId: v.optional(v.id("branches")),
    month: v.string(), // YYYY-MM
  },
  handler: async (ctx, args) => {
    const me = await requireProfile(ctx, { allowInactive: true });
    const prefix = args.month;
    let bods = await ctx.db.query("bodRecords").collect();
    let eods = await ctx.db.query("eodRecords").collect();
    if (me.role !== "SUPER_ADMIN" && me.role !== "ACCOUNTANT") {
      bods = bods.filter((r: any) => r.branchId === me.branchId);
      eods = eods.filter((r: any) => r.branchId === me.branchId);
    }
    if (args.branchId) {
      bods = bods.filter((r: any) => r.branchId === args.branchId);
      eods = eods.filter((r: any) => r.branchId === args.branchId);
    }
    bods = bods.filter((r: any) => r.dateKey.startsWith(prefix));
    eods = eods.filter((r: any) => r.dateKey.startsWith(prefix));
    const branches = await ctx.db.query("branches").collect();
    const byId = new Map(branches.map((b: any) => [b._id, b]));
    const eodByBranchDate = new Map(eods.map((e: any) => [`${e.branchId}|${e.dateKey}`, e]));
    const rows = bods.map((b: any) => ({
      dateKey: b.dateKey,
      branchId: b.branchId,
      branchName: byId.get(b.branchId)?.name ?? "—",
      bod: b,
      eod: eodByBranchDate.get(`${b.branchId}|${b.dateKey}`) ?? null,
    }));
    // include eod-only dates
    for (const e of eods) {
      if (!bods.some((b: any) => b.branchId === e.branchId && b.dateKey === e.dateKey)) {
        rows.push({
          dateKey: e.dateKey,
          branchId: e.branchId,
          branchName: byId.get(e.branchId)?.name ?? "—",
          bod: null,
          eod: e,
        });
      }
    }
    rows.sort((a: any, b: any) => (a.dateKey > b.dateKey ? -1 : 1));
    return rows;
  },
});

export const shortageExcessReport = query({
  args: {
    branchId: v.optional(v.id("branches")),
    dateFrom: v.optional(v.string()),
    dateTo: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const me = await requireProfile(ctx, { allowInactive: true });
    let rows = await ctx.db.query("eodRecords").collect();
    if (me.role !== "SUPER_ADMIN" && me.role !== "ACCOUNTANT") {
      rows = rows.filter((r: any) => r.branchId === me.branchId);
    }
    if (args.branchId) rows = rows.filter((r: any) => r.branchId === args.branchId);
    if (args.dateFrom) rows = rows.filter((r: any) => r.dateKey >= args.dateFrom!);
    if (args.dateTo) rows = rows.filter((r: any) => r.dateKey <= args.dateTo!);
    rows = rows.filter((r: any) => (r.shortage ?? 0) > 0 || (r.excess ?? 0) > 0);
    rows.sort((a: any, b: any) => (a.dateKey < b.dateKey ? 1 : -1));
    const branches = await ctx.db.query("branches").collect();
    const byId = new Map(branches.map((b: any) => [b._id, b]));
    const profiles = await ctx.db.query("profiles").collect();
    const pById = new Map(profiles.map((p: any) => [p._id, p]));
    return rows.map((r: any) => ({
      ...r,
      branchName: byId.get(r.branchId)?.name ?? "—",
      submittedByName: pById.get(r.submittedBy)?.name ?? "—",
    }));
  },
});

export const staffHandoverReport = query({
  args: {
    branchId: v.optional(v.id("branches")),
    dateFrom: v.optional(v.number()),
    dateTo: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const me = await requireProfile(ctx, { allowInactive: true });
    const from = args.dateFrom ?? 0;
    const to = (args.dateTo ?? Date.now()) + 86_399_999;
    let rows = (await ctx.db.query("cashHandovers").collect()).filter(
      (h: any) => h.requestedAt >= from && h.requestedAt <= to,
    );
    if (me.role === "FIELD_STAFF") rows = rows.filter((h: any) => h.staffId === me._id);
    else if (me.role === "BRANCH_MANAGER") rows = rows.filter((h: any) => h.branchId === me.branchId);
    if (args.branchId) rows = rows.filter((h: any) => h.branchId === args.branchId);
    rows.sort((a: any, b: any) => b.requestedAt - a.requestedAt);
    const profiles = await ctx.db.query("profiles").collect();
    const branches = await ctx.db.query("branches").collect();
    const pById = new Map(profiles.map((p: any) => [p._id, p]));
    const bById = new Map(branches.map((b: any) => [b._id, b]));
    return rows.map((h: any) => ({
      ...h,
      staffName: pById.get(h.staffId)?.name ?? "—",
      staffCode: pById.get(h.staffId)?.staffId ?? "—",
      bmName: h.bmId ? (pById.get(h.bmId)?.name ?? "—") : "—",
      branchName: bById.get(h.branchId)?.name ?? "—",
    }));
  },
});
