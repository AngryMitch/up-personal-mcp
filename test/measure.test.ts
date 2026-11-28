import { expect, it } from "vitest";
import { call } from "./helpers";

/**
 * Measures the size of each tool's answer against the fake, in characters, in
 * the largest shape each tool can be asked for. `pnpm measure` prints the table.
 */
it("keeps every answer well under the 16,000 characters a model reads", async () => {
  const id = (await call("list_transactions", { limit: 1 })).data.transactions[0].id;
  const cases: [string, Record<string, unknown>][] = [
    ["check_connection", { message: "hello" }],
    ["list_accounts", {}],
    ["get_balance", {}],
    ["list_transactions", {}],
    ["list_transactions", { limit: 50 }],
    ["list_transactions", { limit: 50, from: "2025-11-28", to: "2026-11-28" }],
    ["get_transaction", { id }],
    ["summarise_spending", {}],
    ["summarise_spending", { from: "2025-11-28", to: "2026-11-28" }],
    ["list_categories", {}],
    ["find_recurring", {}],
    ["find_recurring", { lookback_days: 366 }],
  ];
  const table: Record<string, unknown>[] = [];
  for (const [tool, args] of cases) {
    const reply = await call(tool, args);
    expect(reply.isError).toBe(false);
    expect(reply.text.length).toBeLessThan(12_500);
    table.push({ tool, arguments: JSON.stringify(args).replace(id, "<id>"), characters: reply.text.length });
  }
  console.table(table);
});
