import type { Prop, Tool } from "../../types";
import { ToolError } from "../../types";
import { NotFound, Up, UP_MAX_PAGE } from "./client";
import { addDays, DATE_PATTERN, DAY_MS, localDate, resolveRange, startOfDay, zoneOf } from "./dates";
import { findRecurring, type Charge } from "./recurring";
import type { UpAccount, UpCategory, UpTransaction } from "./types";
import { accountView, bankText, formatCents, isTransfer, KIND_NAMES, kindOf, transactionRow } from "./view";

/** Rows of a list stop being added once they pass this many characters. */
const ROWS_CHAR_BUDGET = 12_000;
const UUID_PATTERN = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

const fromProp: Prop = { type: "string", description: "First day, YYYY-MM-DD. Default: 30 days before the last day.", maxLength: 10, pattern: DATE_PATTERN };
const toProp: Prop = { type: "string", description: "Last day, YYYY-MM-DD, inclusive. Default: today. A range is at most 366 days.", maxLength: 10, pattern: DATE_PATTERN };
const accountProp: Prop = { type: "string", description: "An account's display name, as list_accounts gives it. Default: every account.", minLength: 1, maxLength: 100 };

const iso = (ms: number) => new Date(ms).toISOString();
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

async function loadAccounts(up: Up): Promise<UpAccount[]> {
  return up.all<UpAccount>("/accounts", { "page[size]": String(UP_MAX_PAGE) });
}

async function loadCategories(up: Up): Promise<UpCategory[]> {
  return up.all<UpCategory>("/categories");
}

const namesById = (accounts: UpAccount[]) => new Map(accounts.map((a) => [a.id, bankText(a.attributes.displayName, 100)]));

/** The one account with this display name, or a plain refusal. */
function accountNamed(accounts: UpAccount[], name: string): UpAccount {
  const matches = accounts.filter((a) => same(a.attributes.displayName, name));
  if (matches.length === 0) throw new ToolError("No account has that name. list_accounts gives the names.");
  if (matches.length > 1) throw new ToolError("More than one account has that name, so this server cannot tell them apart.");
  return matches[0]!;
}

/** Where to read transactions from: one account, or all of them. */
function transactionsPath(accounts: UpAccount[], account: unknown): string {
  return typeof account === "string" ? `/accounts/${accountNamed(accounts, account).id}/transactions` : "/transactions";
}

const listAccounts: Tool = {
  name: "list_accounts",
  description: "Lists the person's Up bank accounts: each one's display name, kind (spending, saver or home_loan), ownership, available balance and currency. Reads only.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  async run(_args, ctx) {
    const accounts = await loadAccounts(new Up(ctx));
    return { count: accounts.length, accounts: accounts.map(accountView) };
  },
};

const getBalance: Tool = {
  name: "get_balance",
  description:
    "Gets the available balance of one Up account by its display name, or with no account the totals for each kind of account (spending, saver, home_loan). Reads only.",
  inputSchema: {
    type: "object",
    properties: {
      account: { ...accountProp, description: "An account's display name, as list_accounts gives it. Default: totals by kind." },
      kind: { type: "string", description: "Only this kind of account. Ignored when an account is named.", maxLength: 20, enum: KIND_NAMES },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const accounts = await loadAccounts(new Up(ctx));
    if (typeof args.account === "string") {
      const wanted = args.account;
      const matches = accounts.filter((a) => same(a.attributes.displayName, wanted));
      if (matches.length === 0) throw new ToolError("No account has that name. list_accounts gives the names.");
      return { accounts: matches.map(accountView) };
    }
    const chosen = accounts.filter((a) => typeof args.kind !== "string" || kindOf(a) === args.kind);
    const totals = new Map<string, { cents: number; accounts: number; currency: string }>();
    for (const account of chosen) {
      const total = totals.get(kindOf(account)) ?? { cents: 0, accounts: 0, currency: account.attributes.balance.currencyCode };
      total.cents += account.attributes.balance.valueInBaseUnits;
      total.accounts++;
      totals.set(kindOf(account), total);
    }
    const withoutLoans = chosen.filter((a) => kindOf(a) !== "home_loan");
    return {
      totals: [...totals].map(([kind, t]) => ({ kind, balance: formatCents(t.cents), currency: t.currency, accounts: t.accounts })),
      total_excluding_home_loans: formatCents(withoutLoans.reduce((sum, a) => sum + a.attributes.balance.valueInBaseUnits, 0)),
      currency: chosen[0]?.attributes.balance.currencyCode ?? "AUD",
    };
  },
};

interface Cursor {
  ms: number;
  id: string;
}

const encodeCursor = (t: UpTransaction) => btoa(`${t.attributes.createdAt}|${t.id}`).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function decodeCursor(text: string): Cursor {
  try {
    const match = /^([0-9T:.+Z-]{20,35})\|([0-9a-f-]{36})$/.exec(atob(text.replace(/-/g, "+").replace(/_/g, "/")));
    const ms = match ? Date.parse(match[1]!) : NaN;
    if (match && Number.isFinite(ms)) return { ms, id: match[2]! };
  } catch {
    // Falls through to the refusal below.
  }
  throw new ToolError('"cursor" is not one this server handed out.');
}

const listTransactions: Tool = {
  name: "list_transactions",
  description:
    "Lists Up transactions, newest first, for a date range (default: the last 31 days), optionally for one account, one category, a settled or held status, or a text match on the description. At most 50 rows; when more is true, pass next_cursor as cursor for the next rows. Negative amounts are money out. For totals use summarise_spending instead. Reads only.",
  inputSchema: {
    type: "object",
    properties: {
      from: fromProp,
      to: toProp,
      account: accountProp,
      category: { type: "string", description: "A category id or name, as list_categories gives it. A parent category includes its children.", minLength: 1, maxLength: 100 },
      text: { type: "string", description: "Only transactions whose description contains this text, ignoring case.", minLength: 1, maxLength: 100 },
      status: { type: "string", description: "Only settled or only held (pending) transactions.", maxLength: 10, enum: ["settled", "held"] },
      limit: { type: "integer", description: "Most rows to return. Default 25.", minimum: 1, maximum: 50 },
      cursor: { type: "string", description: "The next_cursor of an earlier answer, with the same other arguments.", maxLength: 200, pattern: "^[A-Za-z0-9_-]+$" },
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const up = new Up(ctx);
    const range = resolveRange(args.from, args.to, ctx);
    const cursor = typeof args.cursor === "string" ? decodeCursor(args.cursor) : null;
    const limit = typeof args.limit === "number" ? args.limit : 25;
    const text = typeof args.text === "string" ? args.text.toLowerCase() : null;

    const [accounts, categories] = await Promise.all([loadAccounts(up), typeof args.category === "string" ? loadCategories(up) : null]);
    const query: Record<string, string> = {
      // One more than asked for shows whether there are more; a text match needs full pages to search.
      "page[size]": String(text === null ? Math.min(UP_MAX_PAGE, limit + 1) : UP_MAX_PAGE),
      "filter[since]": iso(range.sinceMs),
      "filter[until]": iso(cursor ? Math.min(range.untilMs, cursor.ms + 1) : range.untilMs),
    };
    if (typeof args.status === "string") query["filter[status]"] = args.status === "settled" ? "SETTLED" : "HELD";
    if (categories) {
      const wanted = args.category as string;
      const category = categories.find((c) => same(c.id, wanted) || same(c.attributes.name, wanted));
      if (!category) throw new ToolError("No category has that id or name. list_categories gives them.");
      query["filter[category]"] = category.id;
    }

    const names = namesById(accounts);
    const rows: ReturnType<typeof transactionRow>[] = [];
    let chars = 0;
    const state = { more: false, passedCursor: cursor === null, lastRead: null as UpTransaction | null };
    const end = await up.scan<UpTransaction>(transactionsPath(accounts, args.account), query, (t) => {
      const ms = Date.parse(t.attributes.createdAt);
      if (!state.passedCursor && cursor) {
        // Skip what earlier answers already covered: anything newer than the
        // cursor, and rows of the same instant up to the cursor's own row.
        if (ms > cursor.ms) return true;
        if (ms === cursor.ms) {
          if (t.id === cursor.id) state.passedCursor = true;
          return true;
        }
        state.passedCursor = true;
      }
      if (ms < range.sinceMs || ms >= range.untilMs) return true;
      if (text !== null && !t.attributes.description.toLowerCase().includes(text)) {
        state.lastRead = t;
        return true;
      }
      const row = transactionRow(t, names, range.zone);
      const size = JSON.stringify(row).length + 1;
      if (rows.length >= limit || chars + size > ROWS_CHAR_BUDGET) {
        state.more = true;
        return false;
      }
      rows.push(row);
      chars += size;
      state.lastRead = t;
      return true;
    });
    if (end === "capped") state.more = true;
    return {
      from: range.from,
      to: range.to,
      timezone: range.zone,
      count: rows.length,
      transactions: rows,
      more: state.more,
      ...(state.more && state.lastRead ? { next_cursor: encodeCursor(state.lastRead) } : {}),
    };
  },
};

const getTransaction: Tool = {
  name: "get_transaction",
  description: "Gets one Up transaction in more detail, by the id that list_transactions or summarise_spending gave. Reads only.",
  inputSchema: {
    type: "object",
    properties: { id: { type: "string", description: "A transaction id from an earlier answer.", maxLength: 36, pattern: UUID_PATTERN } },
    required: ["id"],
    additionalProperties: false,
  },
  async run(args, ctx) {
    const up = new Up(ctx);
    let found: { data: UpTransaction };
    let accounts: UpAccount[];
    try {
      [found, accounts] = await Promise.all([up.get(`/transactions/${args.id as string}`) as Promise<{ data: UpTransaction }>, loadAccounts(up)]);
    } catch (error) {
      if (error instanceof NotFound) throw new ToolError("No transaction has that id.");
      throw error;
    }
    const t = found.data;
    const a = t.attributes;
    const zone = zoneOf(ctx);
    return {
      ...transactionRow(t, namesById(accounts), zone),
      created_at: a.createdAt,
      settled_at: a.settledAt,
      parent_category: t.relationships.parentCategory?.data?.id ?? null,
      kind_of_transaction: a.transactionType ? bankText(a.transactionType, 60) : null,
      message_from_bank: a.message === null ? null : bankText(a.message),
      raw_text_from_bank: a.rawText === null ? null : bankText(a.rawText),
      ...(a.foreignAmount ? { foreign_amount: a.foreignAmount.value, foreign_currency: a.foreignAmount.currencyCode } : {}),
      tags: (t.relationships.tags?.data ?? []).slice(0, 10).map((tag) => bankText(tag.id, 50)),
    };
  },
};

interface Tally {
  cents: number;
  count: number;
}

const bump = <K>(map: Map<K, Tally>, key: K, cents: number) => {
  const tally = map.get(key) ?? { cents: 0, count: 0 };
  tally.cents += cents;
  tally.count++;
  map.set(key, tally);
};

const summariseSpending: Tool = {
  name: "summarise_spending",
  description:
    "Summarises Up spending for a date range (default: the last 31 days) in one call: total spent and received, totals by category and by merchant, the five largest payments, and the change against the same number of days before. Transfers between the person's own accounts are left out. Use this first for questions like \"what did I spend on groceries this month\". Reads only.",
  inputSchema: {
    type: "object",
    properties: { from: fromProp, to: toProp, account: accountProp },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const up = new Up(ctx);
    const range = resolveRange(args.from, args.to, ctx);
    const previousFrom = addDays(range.from, -range.days);
    const previousSince = startOfDay(previousFrom, range.zone);
    const [accounts, categories] = await Promise.all([loadAccounts(up), loadCategories(up)]);
    const categoryNames = new Map(categories.map((c) => [c.id, bankText(c.attributes.name, 60)]));
    const names = namesById(accounts);

    const now = { spent: 0, received: 0, count: 0 };
    const before = { spent: 0, received: 0, count: 0 };
    const byCategory = new Map<string | null, Tally>();
    const byCategoryBefore = new Map<string | null, Tally>();
    const byMerchant = new Map<string, Tally & { shown: string }>();
    const largest: UpTransaction[] = [];
    let currency = "AUD";
    const seen = { before: false };

    // One pass, newest first, over this range and the same number of days before it.
    const end = await up.scan<UpTransaction>(
      transactionsPath(accounts, args.account),
      { "page[size]": String(UP_MAX_PAGE), "filter[since]": iso(previousSince), "filter[until]": iso(range.untilMs) },
      (t) => {
        const ms = Date.parse(t.attributes.createdAt);
        if (ms >= range.untilMs || ms < previousSince) return true;
        const current = ms >= range.sinceMs;
        if (!current) seen.before = true;
        if (isTransfer(t)) return true;
        const cents = t.attributes.amount.valueInBaseUnits;
        currency = t.attributes.amount.currencyCode;
        const totals = current ? now : before;
        totals.count++;
        if (cents >= 0) {
          totals.received += cents;
          return true;
        }
        totals.spent += -cents;
        const category = t.relationships.category?.data?.id ?? null;
        bump(current ? byCategory : byCategoryBefore, category, -cents);
        if (!current) return true;
        const shown = bankText(t.attributes.description, 80);
        const merchant = byMerchant.get(shown.toLowerCase()) ?? { cents: 0, count: 0, shown };
        merchant.cents += -cents;
        merchant.count++;
        byMerchant.set(shown.toLowerCase(), merchant);
        largest.push(t);
        largest.sort((x, y) => x.attributes.amount.valueInBaseUnits - y.attributes.amount.valueInBaseUnits);
        if (largest.length > 5) largest.pop();
        return true;
      },
    );

    const complete = end === "end";
    const categoryRows = [...byCategory]
      .sort((x, y) => y[1].cents - x[1].cents)
      .slice(0, 40)
      .map(([id, tally]) => ({
        category: id,
        name: id === null ? "Uncategorised" : (categoryNames.get(id) ?? id),
        spent: formatCents(tally.cents),
        count: tally.count,
        spent_before: formatCents(byCategoryBefore.get(id)?.cents ?? 0),
      }));
    return {
      from: range.from,
      to: range.to,
      days: range.days,
      timezone: range.zone,
      currency,
      ...(typeof args.account === "string" ? { account: bankText(args.account, 100) } : {}),
      spent: formatCents(now.spent),
      received: formatCents(now.received),
      transaction_count: now.count,
      // False when Up had more than this server reads in one call: the figures then cover only the newest part.
      complete: complete || seen.before,
      before: {
        from: previousFrom,
        to: addDays(range.from, -1),
        spent: formatCents(before.spent),
        received: formatCents(before.received),
        transaction_count: before.count,
        complete,
      },
      change_in_spent: formatCents(now.spent - before.spent),
      by_category: categoryRows,
      top_merchants: [...byMerchant.values()]
        .sort((x, y) => y.cents - x.cents)
        .slice(0, 10)
        .map((m) => ({ description_from_bank: m.shown, spent: formatCents(m.cents), count: m.count })),
      largest: largest.map((t) => transactionRow(t, names, range.zone)),
    };
  },
};

const listCategories: Tool = {
  name: "list_categories",
  description: "Lists Up's spending categories: each one's id, name and parent category. Use these ids or names with list_transactions. Reads only.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  async run(_args, ctx) {
    const categories = await loadCategories(new Up(ctx));
    return {
      count: categories.length,
      categories: categories.slice(0, 150).map((c) => ({
        id: bankText(c.id, 60),
        name: bankText(c.attributes.name, 60),
        parent: c.relationships.parent?.data?.id ?? null,
      })),
    };
  },
};

const findRecurringTool: Tool = {
  name: "find_recurring",
  description:
    "Finds Up payments that repeat (the same merchant at a steady interval, such as rent or a subscription), with the usual amount, how often, and the next expected date. Looks back 180 days unless told otherwise. Reads only.",
  inputSchema: {
    type: "object",
    properties: {
      lookback_days: { type: "integer", description: "How many days back to look. Default 180.", minimum: 60, maximum: 366 },
      account: accountProp,
    },
    additionalProperties: false,
  },
  async run(args, ctx) {
    const up = new Up(ctx);
    const zone = zoneOf(ctx);
    const nowMs = ctx.deps.now();
    const days = typeof args.lookback_days === "number" ? args.lookback_days : 180;
    const accounts = await loadAccounts(up);
    const charges: Charge[] = [];
    const end = await up.scan<UpTransaction>(
      transactionsPath(accounts, args.account),
      { "page[size]": String(UP_MAX_PAGE), "filter[since]": iso(nowMs - days * DAY_MS) },
      (t) => {
        const cents = t.attributes.amount.valueInBaseUnits;
        if (cents < 0 && !isTransfer(t)) {
          charges.push({
            description: bankText(t.attributes.description, 80),
            createdMs: Date.parse(t.attributes.createdAt),
            cents: -cents,
            category: t.relationships.category?.data?.id ?? null,
          });
        }
        return true;
      },
    );
    const recurring = findRecurring(charges, nowMs, zone);
    return {
      looked_back_days: days,
      as_of: localDate(nowMs, zone),
      timezone: zone,
      complete: end === "end",
      count: recurring.length,
      recurring: recurring.slice(0, 25),
      more: recurring.length > 25,
    };
  },
};

/** The Up tool set. Every tool reads; none changes anything at the bank. */
export const upTools: Tool[] = [listAccounts, getBalance, listTransactions, getTransaction, summariseSpending, listCategories, findRecurringTool];
