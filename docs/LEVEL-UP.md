# Level-up roadmap

What I would change about ExpenseTracker if the rules in CLAUDE.md/RULES.md were
off the table. Written after reading the whole repo at `41206c1` (main).
Items marked **[built]** have a PR open; the rest are not started.

## Where the app stands

The foundations are better than most personal finance apps: capture is split
from processing (manifest receiver / notification listener → SharedPreferences
ring buffer → JS drain on open), the parser has a real negative guard and a
regression corpus, dedup is two-tier (strict key + cross-channel soft match),
and migrations are additive-only. 203 unit tests pass and typecheck is clean.

The gaps are in four places:

1. **The money math is untested where it lives.** `db.ts` holds every total the
   app shows (spent, received, netting, transfers, Uber reimbursements, soft
   dedup SQL) and none of that SQL runs under Jest because op-sqlite is a native
   module. `dedup.ts` mirrors the soft-dedup predicate in TS "to keep it
   testable", which means the tested code is not the shipped code.
2. **Parsing is one regex pipeline for every bank.** It works on the formats
   seen so far, but it has no notion of confidence, so a half-parsed message
   (amount found, merchant missed) is stored exactly like a clean one and the
   user only learns about it when a total looks wrong.
3. **The app records; it doesn't tell you anything.** Insights are charts of
   what happened. There's no forecast, no "this is unusual", no proper
   subscription detection (`getRecurring` groups by merchant with ≥2 rows and
   calls that recurring — two Swiggy orders count).
4. **Categorization stops at keywords + exact merchant rules.** Every manual
   correction the user makes is evidence that only helps the one merchant key it
   was saved under.

## Level-ups, by area

### Tests and engineering
- **[built] Real SQLite under Jest.** Map `@op-engineering/op-sqlite` to a shim
  over Node 22's built-in `node:sqlite` so `db.ts` runs unmodified in tests:
  migrations v0→v4 on a fresh and an old DB, `getSummary` netting, transfers,
  soft dedup SQL, settlement unlinking on delete.
- **[built] Lint clean + lint in CI.** Three lint errors on main (a
  conditional `useMemo` in `BarsChart` is a real rules-of-hooks bug).
- Screen tests with react-test-renderer for the flows that move money
  (edit, settle, restore).
- A parser fuzz harness: random bank-SMS-shaped strings, assert the parser
  never throws and never returns amount ≤ 0.

### Parsing and capture
- **[built] Parse confidence + more formats.** Score every parse
  (amount / direction / merchant / account found, keyword ambiguity) and
  surface low-confidence rows in the Review queue. Extend formats: card
  "spent on card XX1234 at", "Sent Rs.X From ... To ...", "INR X debited from
  a/c ... towards", IMPS/NEFT credits with sender names, ATM withdrawals.
- Per-bank template registry (sender-ID prefix → template set) so a new bank
  format is a data change plus a fixture, not a regex edit that risks every
  other bank.
- Inbox backfill on first install (`READ_SMS`, one-shot, user-triggered) so the
  app starts with months of history instead of an empty screen.
- Statement import: parse bank/credit-card CSV and PDF statements to
  reconcile against captured rows and fill gaps.

### Intelligence (on-device first)
- **[built] Analytics engine.** Month-end spend forecast from daily pace and
  last months' shape, anomaly flags (a charge far outside that merchant's or
  category's history), proper subscription detection (stable amount + regular
  interval, with next expected date), and a "safe to spend per day" figure
  against the overall budget.
- **[built] Learned categorizer.** A small naive-Bayes model over merchant /
  counterparty / message tokens, trained on the user's own categorized rows.
  Used as a fallback before `Other` and to rank suggestions in the Review
  queue. Fully offline, retrains in milliseconds on app open.
- **[built] Natural-language quick add and search.** "250 swiggy yesterday",
  "paid rahul 1.2k for dinner" → a pre-filled manual entry; "food last month
  over 500" → Transactions filters.
- **[built] Opt-in AI monthly review (Claude API).** Off by default. Sends only
  aggregates (category totals, month-over-month deltas, top merchants by
  name, subscriptions) — never raw SMS, account numbers or counterparties —
  and returns a short written review with three concrete suggestions.
- "Ask your money" chat over the same aggregate API, with tool calls that run
  local SQL queries instead of shipping data.
- Receipt/screenshot OCR (ML Kit, on-device) for cash and card purchases with
  no SMS.

### Product and UX
- Home-screen widget: this month's spend, budget bar, last transaction
  (Glance/RemoteViews, refreshed only on capture — no polling).
- Budget alerts as local notifications fired from the capture path when a
  category crosses 80% / 100% (needs a tiny native threshold cache so the
  receiver can decide without waking JS).
- Splits beyond Uber: generalize settlement links to any expense, with a
  per-person "who owes whom" ledger.
- Tags and trips (schema v5: `tags` table + join), so "Goa trip" spans
  categories.
- Net-worth view combining last-known balances, investments total and loans.
- Light theme and dynamic color; the true-black theme stays default.
- Biometric lock on open; encrypted DB (SQLCipher is supported by op-sqlite).

### Architecture
- Move native modules to TurboModules with codegen specs (typed boundary,
  no interop layer).
- Replace the SharedPreferences JSON-array buffer with an append-only file
  or a tiny Room table once the per-event rewrite risk is worth paying.
- FTS5 index on merchant/raw_text for search (today's `LIKE %x%` on four
  columns scans the table).
- Encrypted, versioned auto-backup to a user-chosen SAF folder (weekly, on
  app open, no background job).

## What was built in this session

See the PR list in the session summary. Each built item is its own PR off
`main` so they can be reviewed and merged independently.
