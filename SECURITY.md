# Security

This server reads one person's bank data on behalf of that person's own AI
agents. This page says who might attack it, what holds them off, and what does
not.

## What is protected

- **The Up personal access token** (`UP_TOKEN`). It can read the whole account
  through Up's API, and Up's API can also write tags, categories and webhooks
  with it. It is the thing to protect above all. It lives only as a Worker
  secret, is used only inside the Worker, is sent only to
  `https://api.up.com.au/api/v1/...`, and is never returned or logged.
- **The server key** (`SERVER_KEY`). Whoever holds it can call the tools.
- **What the tools return**: balances and transactions.

## Who might attack, and what holds

**A stranger who finds the address.** Every path and method answers `401` with
an empty body until the right key is presented, so nothing about the server
can be learnt. The only exception is `/health`, which says `ok` and the
version. The key is compared in constant time: both sides are hashed and the
hashes compared without stopping early. A server with no key set accepts
nothing. Before the key is looked at, Cloudflare's rate limiting binding
counts requests per caller address: past 120 a minute an address gets an empty
`429`, right key or wrong. Cloudflare counts per location and approximately,
so this is a brake on guessing, not an exact limit; a long random key is what
makes guessing hopeless.

**Someone who steals the key.** They can read what the tools return and
nothing more. That is why the tools return little (no account or BSB number,
no card detail, no raw upstream answer), why no tool changes anything at the
bank or moves money, and why changing the key is easy (`SERVER_KEY_NEXT`, see
the README). They never get the Up token: no tool returns it.

**A model that was fed hostile text and asks for too much.** Every argument
has a type and a bound and unknown arguments are refused. There is no
free-form query, path or address: an account is chosen by its display name, a
transaction by an id of fixed shape, a page by a cursor of fixed shape. Date
ranges are capped at 366 days, lists at 50 rows, answers at 15,000 characters,
a call at 40 requests to Up and 20 seconds.

**A hostile merchant description or payment message.** These are third
parties' words. They are returned only in fields named `..._from_bank`, with
control characters removed, cut at 200 characters, and never placed in the
tool's own text or its error messages. An MCP client should still treat every
tool result as untrusted data.

**A pull request to this public repository.** No secret exists in the
repository or in CI. The one workflow has read-only permissions and uses no
secrets, so it is safe to run on a fork's pull request. Never add a secret to
a workflow that runs on pull requests. A test fails if anything shaped like an
Up token or a long random key appears in the tree.

**A changed or compromised upstream answer.** The server follows only paging
links that stay under Up's API address, refuses redirects, and never passes on
an upstream error body.

## What this does not protect against

- Anyone with access to your Cloudflare account can replace the Worker's code
  and so use the token. Protect that account with two-factor sign-in.
- The MCP client holds the server key and sees every answer. Use a client you
  trust.
- Both rate limits are approximate: the per-address one is counted per
  Cloudflare location, the per-minute cap on accepted calls per Worker
  instance. They are brakes, not exact limits.

## What is never logged or stored

A log line holds the time, the tool's name, the outcome and the duration.
Arguments, answers, keys and tokens are never logged. Nothing about your money
is kept between calls: there is no database, cache or file.

## If something leaks

- The server key: set a new one (`wrangler secret put SERVER_KEY`) and update
  your client.
- The Up token: revoke it in the Up app at once, make a new one, and set it
  (`wrangler secret put UP_TOKEN`).

## Reporting a problem

Please report a vulnerability privately through the repository's "Report a
vulnerability" button (GitHub private vulnerability reporting), not in a
public issue. Never put a real token, key, account number or transaction in an
issue, a pull request or a test.
