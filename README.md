# Expense Tracker

An Android app that builds an expense log on its own from bank SMS and UPI app notifications. Everything is parsed and stored on the phone. There is no server and no account.

I built it for myself and use it every day. It is written in React Native with TypeScript, plus Kotlin for the parts Android only exposes natively.

[![CI](https://github.com/dhruv4740/expense-tracker/actions/workflows/ci.yml/badge.svg)](https://github.com/dhruv4740/expense-tracker/actions/workflows/ci.yml)

## What it does

- Captures debit and credit alerts from bank SMS and from an editable allowlist of banking and UPI apps (GPay, PhonePe, Paytm and several bank apps by default).
- Turns each alert into a transaction: amount, direction, merchant, counterparty (UPI id, phone or account), your own account hint and the last seen balance.
- Assigns a category from a keyword map, then learns from your corrections. Recategorizing a merchant in the Review or Edit screen saves a rule that applies next time.
- Marks transfers between your own accounts as self transfers, using the phone numbers, UPI ids and account digits you enter in Settings.
- Shows a dashboard with a spending trend and a category donut, monthly budgets, an Insights tab with grouped categories and recurring payments, and an Uber screen that tracks ride spend and matches friends paying back their share.
- Exports to CSV or JSON and restores from a JSON backup.

## Why it is interesting

**Battery first capture.** A naive version wakes JavaScript on every SMS. That loses events when the app is closed and costs battery. Here capture and processing are split:

- `SmsReceiver.kt` is a manifest registered receiver. It drops anything without a currency amount, then appends the raw message to a small ring buffer in SharedPreferences (`EventBuffer.kt`, capped at 500 events). No React context, no wake lock, no threads.
- `NotificationService.kt` checks the package name against the allowlist before doing any other work, then writes to the same buffer.
- When the app is opened or comes back to the foreground, `src/sync.ts` reads the buffer, parses each event and only then acknowledges how many it processed. If processing crashes halfway, the rest of the events are still there next time.
- While the app is open, the native side also emits live events that go through the same pipeline.

**A parser with negative guards.** `src/parser.ts` is plain regex, no ML. Before it looks for an amount it rejects messages that only look like transactions: "will be debited" notices, failed or declined payments, OTPs, e-mandate and autopay registrations, and money requests. It handles lakh and crore amounts, rejects zero amounts, and when a message mentions both a debit and a credit it picks the keyword closest to the amount. `src/__tests__/sms_regression.test.ts` records real bugs this caught, such as a purchase with a partial refund being stored as income.

**Dedup across SMS and notifications.** The same payment often arrives twice, once as an SMS and once as a bank app notification, with different text. There are two layers (`src/dedup.ts`, `src/db.ts`):

- A strict key, a hash of source, amount, minute and raw text, inserted with `INSERT OR IGNORE`. This stops the live event and the buffered copy of the same message from both being stored.
- A soft cross channel check. A new row is dropped only if an existing row came from the other channel, has the same amount, is within 2 minutes, and the counterparties match or one is unknown. Two identical payments on the same channel are always kept.

**Schema migrations that never touch existing rows.** `src/db.ts` migrates from v1 to v4 using `PRAGMA user_version`. Every step is an `ALTER TABLE ... ADD COLUMN` or `CREATE ... IF NOT EXISTS`, so real history on the phone survives every update. The migration throws if the final version does not match the expected one. Data fixes that need the live keyword map run once, behind a flag, in `src/maintenance.ts`.

## Tech stack

- React Native 0.86 (New Architecture, Hermes), React 19, TypeScript
- Kotlin native modules for SMS, notification access and file export
- SQLite through `@op-engineering/op-sqlite`, WAL mode
- React Navigation 7, `react-native-gifted-charts` and `react-native-svg`
- Jest for unit tests, GitHub Actions for CI and release builds

## Architecture

```mermaid
flowchart LR
  SMS[Bank SMS] --> R[SmsReceiver.kt]
  N[Bank or UPI app notification] --> S[NotificationService.kt<br/>allowlist check first]
  R --> B[(EventBuffer<br/>SharedPreferences, max 500)]
  S --> B
  B -- on app open --> Y[sync.ts<br/>peek then ack]
  R -. live event while open .-> Y
  S -. live event while open .-> Y
  Y --> P[parser.ts] --> C[categories.ts] --> D[db.ts<br/>dedup and insert]
  D --> Q[(SQLite)]
  Q --> UI[Dashboard, Transactions, Insights, Settings]
```

More detail on the design and the reasons behind it is in [RULES.md](RULES.md). [CLAUDE.md](CLAUDE.md) holds the short product spec.

```
android/app/src/main/java/com/expensetracker/   Kotlin capture and native modules
src/parser.ts        SMS and notification parser
src/categories.ts    keyword map, learned rules, credit categories
src/dedup.ts         strict key and cross channel dedup predicate
src/db.ts            schema, migrations, queries
src/sync.ts          buffer drain and live event pipeline
src/settle.ts        matching reimbursements to split rides
src/screens/         UI
src/__tests__/       Jest tests
```

## Privacy

- All data stays on the phone. The app code makes no network calls. The `INTERNET` permission in the manifest comes from the React Native template and is what lets the debug build load JavaScript from Metro.
- `android:allowBackup="false"`, so the database is never sent to Google's cloud backup.
- Only `RECEIVE_SMS` is requested. The app never reads your SMS inbox, so it only sees messages that arrive after it is installed.
- SMS without a currency amount never enter the buffer, so OTPs and personal texts are not stored.
- Notification capture only reads apps on the allowlist, and you can switch it off by unchecking every app in Settings.

## Install

Tagged versions publish a signed APK on the [Releases](https://github.com/dhruv4740/expense-tracker/releases) page. To install it:

1. Download the APK on the phone and allow installs from your browser or file manager.
2. Open the app and allow the SMS permission.
3. Grant Notification access when the app asks. On Android 13 and later the system may block this for a sideloaded app until you open App info, use the menu and allow restricted settings.

## Build from source

Requirements: Node 22.11 or newer, JDK 21, the Android SDK (via `ANDROID_HOME` or `android/local.properties`), and a real Android phone for real use. The emulator works for the UI, but it never receives real bank traffic.

```sh
npm install
```

There are two build variants with different package ids, so installing one never touches the other's data.

| Variant | Package id | Needs Metro | Use on |
|---|---|---|---|
| release | `com.expensetracker` | No, JS is bundled and compiled to Hermes bytecode | Your phone |
| debug | `com.expensetracker.debug` | Yes, loads JS from `localhost:8081` | Emulator or dev device |

Release build for the phone:

```sh
cd android
./gradlew assembleRelease
adb install -r app/build/outputs/apk/release/app-release.apk
```

`-r` replaces the app in place and keeps its data. Do not uninstall first, because that deletes the local transaction history. Local release builds are signed with the debug key so every new build can replace the last one. An APK from the Releases page is signed with a different key, so it cannot replace a locally built install. Don't install the debug APK on the phone: it shows a red "unable to load script" screen without Metro.

Debug build with Metro:

```sh
npx react-native start        # terminal 1
npx react-native run-android  # terminal 2
```

## Tests

```sh
npm run typecheck   # tsc --noEmit
npm test            # jest
```

The tests cover the parser and its guards, real SMS regressions, categorization and learned rules, both dedup layers, local day bucketing and date ranges, self transfer detection, settlement matching, the buffer sync loop, export and restore, budgets, and the one time data cleanup. Native Kotlin code and screens are not unit tested. CI runs the typecheck and tests on every push and pull request.

## Backups

There is no cloud backup. Use Settings, Export CSV or JSON, to make your own, and Settings, Restore from JSON, to bring one back. Restore skips rows that already exist.

## Limits

- Android only. It reads Android SMS broadcasts and notifications, which iOS does not allow.
- Built around Indian banks and UPI: rupee amounts, Indian phone numbers and English alerts. Bank formats vary, so the parser is best effort and grows with new samples.
- Only messages that arrive after install are captured. There is no inbox import.
- If more than 500 qualifying events arrive before the app is opened again, the oldest are dropped.
- Notification access has to be granted by hand in Android settings.
- Not on the Play Store. Release APKs include `arm64-v8a` and `x86_64` only.

## License

All rights reserved. See [LICENSE](LICENSE).
