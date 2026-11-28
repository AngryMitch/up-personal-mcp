// A small MCP client: does the handshake, lists the tools and calls each one,
// then prints the size of every answer in characters and how long it took.
//
//   MCP_KEY=<your key> node scripts/smoke.mjs http://127.0.0.1:8787/mcp
//
// The key is read from the environment and never printed. Answers are not
// printed either unless you add --show.

const url = process.argv[2] ?? "http://127.0.0.1:8787/mcp";
const show = process.argv.includes("--show");
const key = process.env.MCP_KEY;
if (!key) {
  console.error("Set MCP_KEY to the server's key first.");
  process.exit(1);
}

let nextId = 1;
async function send(method, params, version) {
  const notification = method.startsWith("notifications/");
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${key}`,
      ...(version ? { "mcp-protocol-version": version } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", ...(notification ? {} : { id: nextId++ }), method, ...(params ? { params } : {}) }),
  });
  if (notification) return response.status;
  if (!response.ok) throw new Error(`${method}: HTTP ${response.status}`);
  const reply = await response.json();
  if (reply.error) throw new Error(`${method}: ${reply.error.message}`);
  return reply.result;
}

const hello = await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } });
const version = hello.protocolVersion;
await send("notifications/initialized", undefined, version);
const { tools } = await send("tools/list", undefined, version);
console.log(`${hello.serverInfo.name} ${hello.serverInfo.version}, protocol ${version}, ${tools.length} tools`);

async function call(name, args = {}) {
  const started = performance.now();
  const result = await send("tools/call", { name, arguments: args }, version);
  const text = result.content[0].text;
  rows.push({ tool: name, arguments: JSON.stringify(args).replace(/"id":"[^"]+"/, '"id":"<id>"'), ok: !result.isError, characters: text.length, ms: Math.round(performance.now() - started) });
  if (show || result.isError) console.log(`\n${name} ${JSON.stringify(args)}\n${text}`);
  return result.isError ? null : JSON.parse(text);
}

const rows = [];
const offered = new Set(tools.map((t) => t.name));
await call("check_connection", { message: "hello" });
if (offered.has("list_accounts")) {
  await call("list_accounts");
  await call("get_balance");
  const list = await call("list_transactions");
  await call("list_transactions", { limit: 50 });
  const id = list?.transactions[0]?.id;
  if (id) await call("get_transaction", { id });
  await call("summarise_spending");
  await call("list_categories");
  await call("find_recurring");
}
console.table(rows);
if (rows.some((row) => !row.ok)) process.exit(1);
