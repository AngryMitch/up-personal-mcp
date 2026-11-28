import { localDate } from "./dates";
import type { UpAccount, UpTransaction } from "./types";

/** Third parties' words are cut at this many characters. */
export const BANK_TEXT_MAX = 200;

/**
 * Makes a third party's text safe to carry as a labelled field: control
 * characters and line breaks become spaces, and it is cut to a length.
 */
export function bankText(text: string | null | undefined, max = BANK_TEXT_MAX): string {
  return (text ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** Cents as a plain amount: 1056 is "10.56", -5 is "-0.05". Nothing is rounded. */
export function formatCents(cents: number): string {
  const whole = Math.trunc(Math.abs(cents) / 100);
  return `${cents < 0 ? "-" : ""}${whole}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;
}

const KINDS: Record<string, string> = { TRANSACTIONAL: "spending", SAVER: "saver", HOME_LOAN: "home_loan" };
export const KIND_NAMES = Object.values(KINDS);

export function kindOf(account: UpAccount): string {
  return KINDS[account.attributes.accountType] ?? "other";
}

/** An account as an agent sees it. Never an account number, a BSB or Up's id. */
export function accountView(account: UpAccount) {
  return {
    name: bankText(account.attributes.displayName, 100),
    kind: kindOf(account),
    ownership: account.attributes.ownershipType === "JOINT" ? "joint" : "individual",
    balance: account.attributes.balance.value,
    currency: account.attributes.balance.currencyCode,
  };
}

export function isTransfer(t: UpTransaction): boolean {
  return t.relationships.transferAccount?.data != null;
}

/** A transaction as one row of a list. */
export function transactionRow(t: UpTransaction, accountNames: Map<string, string>, zone: string) {
  return {
    id: t.id,
    date: localDate(Date.parse(t.attributes.createdAt), zone),
    amount: t.attributes.amount.value,
    currency: t.attributes.amount.currencyCode,
    description_from_bank: bankText(t.attributes.description),
    category: t.relationships.category?.data?.id ?? null,
    account: accountNames.get(t.relationships.account.data.id) ?? "unknown",
    settled: t.attributes.status === "SETTLED",
    ...(isTransfer(t) ? { transfer_between_own_accounts: true } : {}),
  };
}
