# Hozamo

Hozamo is a multi-exchange spot trading CLI and reusable Node.js library.
It currently supports SafeTrade and CoinEx. The same client/service layer can
later be called from an AWS Lambda handler.

> **Setting up Hozamo?** Follow the
> [environment setup guide](docs/environment.md) for step-by-step HiveOS/Linux
> Windows and macOS instructions, API credential configuration and scheduled-run
> working-directory requirements.

> [!WARNING]
>
> Hozamo is beta software and can submit real cryptocurrency exchange orders.
> Always use a dedicated API key with only the permissions Hozamo requires, and **explicitly disable withdrawal permission**. Withdrawal access is not required for any Hozamo functionality.
>
> Test every strategy with `--dryrun` and start with the smallest order permitted by the exchange.
>
> Most importantly: **NEVER share your API key or secret with anyone.** Treat them like account credentials. A compromised API key may allow an unauthorized person to place harmful trades, and unnecessary permissions could put the assets stored in your account at even greater risk.

## Downloads and requirements

Every release provides both standalone executables and the existing Node.js
source packages:

| Release asset | Platform | Requires Node.js |
| --- | --- | --- |
| `hozamo-vX.Y.Z-linux-x64-standalone.tar.gz` | 64-bit Linux and HiveOS | No |
| `hozamo-vX.Y.Z-windows-x64-standalone.zip` | 64-bit Windows | No |
| `hozamo-vX.Y.Z-macos-arm64-standalone.tar.gz` | Apple Silicon macOS | No |
| `hozamo-vX.Y.Z-macos-x64-standalone.tar.gz` | Intel macOS | No |
| `hozamo-vX.Y.Z-linux.tar.gz` | Linux source package | Node.js 20 or newer |
| `hozamo-vX.Y.Z-windows.zip` | Windows source package | Node.js 20 or newer |

An API key is required for balances, statistics and orders on the selected
exchange. Public price requests do not require one. CoinEx status requests use
its authenticated deposit/withdrawal configuration endpoint.

## Run a standalone executable

Download and extract the standalone archive for your operating system. Copy
`.env.example` to `.env`, configure it, then run Hozamo directly.

Linux, HiveOS and macOS:

```bash
cp .env.example .env
./hozamo --help
./hozamo price --exchange coinex --pair BTC-USDT
```

Windows PowerShell:

```powershell
Copy-Item .env.example .env
.\hozamo.exe --help
.\hozamo.exe price --exchange coinex --pair BTC-USDT
```

The standalone executables embed Node.js and their production dependencies;
Node.js and npm do not need to be installed. They are currently not signed with
a commercial code-signing certificate or notarized by Apple, so Windows
SmartScreen or macOS Gatekeeper may require you to approve the first launch.
Do not disable either operating-system protection globally.

## Run the Node.js source package

The source packages remain available for users who prefer them. Release source
archives already contain production dependencies and can be run immediately
when Node.js 20 or newer is installed. For a Git checkout, install its exact
dependencies first:

```bash
npm ci
node hozamo --help
node hozamo price --exchange coinex --pair BTC-USDT
```

To make `hozamo` available as a command while developing locally:

```bash
npm link
hozamo --help
```

Alternatively, every command can be run through npm:

```bash
npm run hozamo -- price --exchange coinex --pair BTC-USDT
```

Running `node hozamo` without a command prints the help screen. In the command
examples below, standalone users can replace `node hozamo` with `./hozamo` on
Linux/macOS or `.\hozamo.exe` in Windows PowerShell.

## Configuration

Copy the example and insert dedicated, trading-only API credentials for the
exchange you want to use:

```bash
cp .env.example .env
```

```dotenv
HOZAMO_EXCHANGE=coinex
HOZAMO_DNS_RESULT_ORDER=ipv4first
# Leave empty for direct connections, or set one global proxy:
# HOZAMO_PROXY_URL=https://username:password@proxy.example.com:8443
# Optional SafeTrade pool address book used by --deposits-by-source:
# HOZAMO_DEPOSIT_SOURCES='{"My Pool":"prl1..."}'

COINEX_API_KEY=your-access-id
COINEX_API_SECRET=your-secret-key

SAFETRADE_API_KEY=your-api-key
SAFETRADE_API_SECRET=your-api-secret
```

Exchange selection uses this precedence:

1. the command's `--exchange safetrade|coinex` option;
2. `HOZAMO_EXCHANGE` from the environment or `.env`;
3. `safetrade` for backward compatibility.

The CLI loads `.env` itself; no `dotenv` package is needed. It first checks the
directory containing the standalone executable and then the current working
directory. A current-directory value takes precedence, and existing shell
environment variables override both files. The Node.js source version checks
the current working directory only.

`HOZAMO_DNS_RESULT_ORDER` controls DNS address ordering for every exchange,
not only SafeTrade. It defaults to `ipv4first`, which prefers IPv4 without
disabling IPv6 fallback. Use `ipv6first` to prefer IPv6 or `verbatim` to retain
the address order returned by the operating system's resolver.

`HOZAMO_PROXY_URL` is optional. When it is missing or empty, Hozamo
connects directly. When it is set, **all public and private API requests for
every exchange** use that HTTP(S) forward proxy. This includes prices, market
metadata, status, balances and order submission. Supported formats are:

```dotenv
HOZAMO_PROXY_URL=http://proxy.example.com:3128
HOZAMO_PROXY_URL=https://username:password@proxy.example.com:8443
```

Prefer an `https://` proxy when credentials cross the public internet. URL
encode special characters in the username or password. Proxy configuration is
global by design; it is not limited to SafeTrade.

Optional variables:

```dotenv
HOZAMO_BUY_RESERVE_PERCENT=0.5
# Optional persistent path; its parent directory must already exist:
# HOZAMO_TREASURY_FILE=/var/lib/hozamo/treasury.json
HOZAMO_TIMEOUT_MS=15000
SAFETRADE_BASE_URL=https://safe.trade/api/v2
COINEX_BASE_URL=https://api.coinex.com/v2
COINEX_WINDOW_TIME_MS=5000
```

`SAFETRADE_TIMEOUT_MS` and `COINEX_TIMEOUT_MS` can be used instead of the shared
timeout. Do not pass secrets as command-line flags: they can appear in shell
history and process listings.

## Commands

The following examples select CoinEx explicitly. You can omit
`--exchange coinex` after setting `HOZAMO_EXCHANGE=coinex`.

### Price

```bash
node hozamo price --exchange coinex --pair BTC-USDT
```

The displayed price is the ticker's **last traded price**.

### Asset and deposit status

```bash
node hozamo status --exchange coinex --coin PEARL,USDT
node hozamo status --exchange safetrade --coin BTC,USDT
```

Deposit and withdrawal availability belongs to an asset and, on some
exchanges, to a specific blockchain network rather than to a trading pair.
`--coin` accepts one asset or a comma-separated list. The command prints:

- aggregate deposit and withdrawal availability for every requested asset;
- network-specific rows when the exchange returns them.

`ENABLED` and `DISABLED` are direct normalized API values. `UNKNOWN` means the
exchange omitted the relevant field; Hozamo does not guess. CoinEx status
requests require `COINEX_API_KEY` and `COINEX_API_SECRET`. SafeTrade's currency
and market status requests are public, but may still be affected by its
Cloudflare block.

### Balances

```bash
node hozamo balance --exchange coinex --coin QUAI,RVN
```

Output contains total, available and locked amounts. CoinEx's `frozen` balance
is exposed as `locked`, and `total` is calculated exactly as
`available + locked`. A requested asset missing from the API response is
displayed as zero.

### Asset statistics

Show the current UTC day and the preceding 29 UTC days:

```bash
node hozamo stats \
  --exchange coinex \
  --coin PEARL \
  --days 30
```

Or select an inclusive UTC date range and write CSV to a file:

```bash
node hozamo stats \
  --exchange safetrade \
  --coin PEARL \
  --from 2026-08-01 \
  --to 2026-08-31 \
  --format csv > pearl-2026-08.csv
```

The default output is an aligned table. CSV output contains no explanatory
text, so it can be redirected directly to a `.csv` file. In both formats the
first data row is `SUM`. By default it is followed by one row for every UTC
date in the selected period, including dates with no activity.

Use `--group-by week` for ISO weeks running Monday through Sunday, or
`--group-by month` for UTC calendar months. Daily output remains the default:

```bash
node hozamo stats \
  --exchange coinex \
  --coin PEARL \
  --from 2026-01-15 \
  --to 2026-08-20 \
  --group-by month
```

Grouping applies only inside the selected `--days` or inclusive `--from/--to`
period. Consequently, the first and last weekly or monthly row may represent a
partial period. Weekly row labels use the ISO week-year format such as
`2026-W39`; monthly labels use `2026-09`.

Add `--hide-zero-days` to keep the `SUM` row but omit output rows where every
visible value is zero. Despite its original name, it also hides empty weeks or
months when grouping is enabled. Add `--hide-withdrawals` to omit the complete
`WITHDRAWN ...` column from table and CSV output. A period containing only a
hidden withdrawal is considered empty by `--hide-zero-days`.

The report contains:

- credited deposits of the requested asset;
- successful withdrawals of the requested asset, unless hidden with
  `--hide-withdrawals`;
- completed spot executions that spend the requested asset;
- one gross `RECEIVED ...` column for every asset received by those swaps.

A swap can spend the requested asset either by selling it as the base asset or
by using it as the quote asset to buy another coin. Acquisitions of the
requested asset are not counted as outgoing swaps. Received values are kept in
their original assets instead of combining unlike units such as BTC and USDT.
They are gross execution values; trading fees are not deducted.

Add `--average-price` to append a gross weighted-average USDT sell-price
column:

```bash
node hozamo stats \
  --exchange coinex \
  --coin PEARL \
  --days 30 \
  --average-price \
  --average-price-decimals 8
```

For each output row, `AVG SELL PRICE (USDT/PEARL)` is calculated as the gross
USDT received divided by the PEARL amount spent in those USDT trades. This is a
daily, weekly or monthly weighted average according to `--group-by`. The `SUM`
row uses the totals for the complete period, so it is a volume-weighted average
rather than an average of the displayed rows. Swaps that receive BTC or another
asset do not affect the USDT average. A row without a USDT trade shows `N/A`.
The calculation uses exact decimal arithmetic and returns up to 5 decimal
places by default. Set `--average-price-decimals` to an integer from 0 to 100 to
change that precision; the option can only be used together with
`--average-price`.

SafeTrade deposits can also be split into source columns:

```bash
node hozamo stats \
  --exchange safetrade \
  --coin PRL \
  --days 30 \
  --deposits-by-source
```

The total `DEPOSITED PRL` column remains in the report and is followed by one
`FROM ...` column for every source found in the selected period. Hozamo knows
the Kryptex, PearlHash and HeroMiners PRL payout addresses by default. An
unrecognized address is displayed using its first and last seven characters,
for example `prl1abc..3456789`. A deposit without an address is grouped under
`UNKNOWN`.

Additional pools can be configured in `.env` as a JSON object whose keys are
display names and whose values are either one address or an array of addresses:

```dotenv
HOZAMO_DEPOSIT_SOURCES='{"LuckyPool":"prl1...","My Pool":["prl1...","prl1..."]}'
```

Multiple addresses with the same name are combined into one column. A custom
entry can also rename a built-in address. The option is intentionally limited
to SafeTrade: CoinEx's authenticated deposit API exposes only the receiving
`to_address`, not the source address, so CoinEx rejects
`--deposits-by-source` with an explanatory error.

SafeTrade's transfer date filters apply to record updates rather than the
original transfer date. CoinEx does not provide transfer date filters. Hozamo
therefore paginates deposit and withdrawal histories on both exchanges and
applies the requested UTC period locally. Execution histories use each
exchange's server-side date filters.

### Treasury: accumulate a local reserve

Treasury keeps part of your exchange balance out of automated orders. It is
local bookkeeping: it does not move coins, stake them or lock them on the
exchange. SafeTrade and CoinEx balances are tracked separately, by coin ticker.
Use the exact current ticker used by `balance` and `order` (for example PEARL,
not its former PRL ticker); treasury entries are not automatically renamed.

Add 2 PEARL to the existing reserve:

```bash
node hozamo treasury add --exchange safetrade --coin PEARL --amount 2
```

Each successful invocation adds the requested amount once to a **reserve target**.
`add` works offline and does not check the exchange balance. The target may exceed
the funds currently available: orders can spend only
`max(0, available balance - treasury target)`. Future deposits make the excess
above that target spendable; they do not change the target itself.
For example, a target of 2 PEARL protects all of an available 1.9921177 PEARL.
When the available balance reaches 5 PEARL, a 100% balance order can spend 3 PEARL
(subject to exchange precision and minimum-order rules).
Repeated invocations are separate additions, including reruns of the same cron
job. There is no built-in daily deduplication or scheduler.

For example, run a standalone installation once a day at 06:00 in the cron
host's timezone (replace the paths with your installation):

```cron
0 6 * * * cd /opt/hozamo && ./hozamo treasury add --exchange safetrade --coin PEARL --amount 2 >> /opt/hozamo/treasury.log 2>&1
```

Inspect the reserve, release a fixed amount, release half, or release everything:

```bash
node hozamo treasury show --exchange safetrade --coin PEARL
node hozamo treasury free --exchange safetrade --coin PEARL --amount 1
node hozamo treasury free --exchange safetrade --coin PEARL --amount-percentage 50
node hozamo treasury free --exchange safetrade --coin PEARL --amount-percentage 100
```

`free` accepts exactly one selector. Percentages must be greater than 0 and at
most 100, and refer to the **treasury balance**, not the exchange balance.
Releasing more than is reserved is rejected. `add`, `free` and `show` work without API
credentials or network access. Releasing funds only makes them eligible for a
subsequent order; it does not itself sell or withdraw anything.

#### Estimate the current treasury cycle and closed results

```bash
node hozamo treasury cost --exchange safetrade --coin PEARL
node hozamo treasury cost --exchange coinex --coin PEARL --format csv --decimals 8
```

`cost` prices **daily net treasury changes**, using the same UTC day boundaries
and net quantities as `stats --treasury`. For each date, first calculate
`add - free - ignore`, then:

- Positive net change: quantity × that day's average = estimated addition cost
  (the gross USDT revenue forgone by reserving the coins).
- Negative net change: absolute quantity × that day's average = estimated release
  revenue. This reduces the running net cost.
- Zero net change: omit the date; no price is needed. Same-day additions and
  releases cancel before valuation, regardless of their order within the day.

The price is your own volume-weighted executed USDT swap price on that UTC date:
`gross USDT received / coin spent into USDT`, as in `stats --average-price`.
Purchases of the selected coin, swaps into other assets and unfilled orders do
not enter that average. No historical lots are matched: a negative day is valued
at its own day's price, without changing earlier days' quantities or prices.

A collection cycle starts with a positive daily change from zero and closes
when the **daily closing balance reaches exactly zero**. A partial release stays
in its cycle. The next positive day starts a new cycle. Same-day zero-and-re-add
operations remain a single net day; they do not split a cycle. The current day
uses movements recorded so far, so later movements that day can change the boundary.

The first table covers **only the currently open cycle**. Closed cycles' gains
or losses never offset its cost or average. Table and CSV output begin with its
three summary rows, followed by its nonzero daily changes in date order. Columns show quantity change, average price, estimated
addition cost, estimated release revenue and estimated net cost (all USDT values
are gross, before fees):

| Row | Quantity | Average price | Estimated values |
| --- | --- | --- | --- |
| `SUM` | Current treasury target | Current-cycle net cost / current target; N/A when zero | Current-cycle cost, revenue, and their difference |
| `ADDED` | Sum of positive daily changes | Total addition cost / added quantity | Total estimated addition cost |
| `RELEASED` | Sum of negative daily changes (negative quantity) | Total release revenue / absolute released quantity | Total estimated revenue; net cost is its negative |

`ADDED` and `RELEASED` cover the current cycle only and are breakdowns of `SUM`, not extra transactions. Their
quantities summarize **net days**, not every individual add/free invocation.
For example, a day with 6 added and 4 freed contributes 2 to `ADDED` and nothing
to `RELEASED`, exactly as it contributes +2 to `stats --treasury`.

Example: +10 coins at 2 USDT, +10 on another day at 3 USDT, then -4 on a third day
at 4 USDT gives:

- `ADDED`: 20 coins, estimated cost 50 USDT, weighted average 2.5 USDT/coin.
- `RELEASED`: -4 coins, estimated revenue 16 USDT, weighted average 4 USDT/coin.
- `SUM`: 16 coins, net cost `50 - 16 = 34 USDT`, net average `34 / 16 = 2.125`.

Within an open cycle, net cost and its average can be negative if estimated
release revenue exceeds its addition cost. At zero balance, there is no open
cycle: current quantity, cost and revenue are zero and its average is N/A.

A separate **Closed cycles** table shows each completed cycle's start/end UTC
dates, added/released quantities, weighted addition/release prices, cost, revenue,
and estimated result (`revenue - cost`). Positive result means estimated surplus;
negative means estimated loss. Its TOTAL row combines only closed cycles. History
is retained even when the current treasury is empty.

For example, if a closed cycle cost 30.89887 USDT and released 33.71863 USDT, its
estimated +2.81976 USDT result stays in the closed section. A later cycle holding
34 PEARL with estimated cost 50.22554 USDT shows that cost and a 1.47722 average,
without subtracting the old cycle's result.

CSV remains one rectangular table, but adds `SCOPE`, `FROM`, `TO` before the
existing columns and `EST. RESULT USDT (GROSS)` at the end. SCOPE is `CURRENT`,
`CLOSED`, or `CLOSED_TOTAL`. Each cycle includes SUM/ADDED/RELEASED and daily rows;
FROM/TO identify its first and last movement dates, not a closed date for CURRENT.
The result cell is populated only on closed SUM rows and CLOSED_TOTAL. Empty
current cycles have empty FROM/TO. Consumers should filter SCOPE and row labels:
summary rows are breakdowns, not additional movements to sum again.

This is an **estimate**, not purchase cost, tax cost basis, current market value
or verified realized profit. `free` only releases protection and does not sell.
An `ignore` entry records a reset after order acceptance, not proof of execution
of the entire target. The report assumes a negative day's net release was sold
at your average USDT price for that day; it does not match releases to specific
trades. Targets can also be unfunded. The ledger date is used even if actual
funding or execution happened later. Fees and slippage are excluded.

Monetary values are rounded to at most **5 decimal places** by default;
`--decimals 0..100` changes display precision. Quantities stay exact. Intermediate
divisions use 100 decimal places; display rounding happens after summing. The
rounded daily values may therefore differ slightly from their displayed total.

If a nonzero day has no USDT sales, its price and affected value are **N/A**, not
zero. Only the affected cycle's addition/release total is unavailable, along
with that cycle's net cost and average. Missing historical prices in a closed
cycle do not invalidate the current cycle. The combined closed result is N/A
if any closed cycle cannot be fully priced. Table output additionally shows priced/unpriced
quantities and known subtotals for each direction. No previous-day or ticker-price
fallback is used. An API failure fails the command instead of showing an apparently
complete report. Values depend on the history the exchange makes available.

The command reads one validated snapshot of the **entire local ledger** for the
selected exchange/coin, without date filtering, to identify every cycle boundary. It requests authenticated history
from the earliest to the latest nonzero net day (up to the current time for today).
Today's result can change as more trades or treasury movements occur. The existing
10,000-day range limit applies. A missing ledger or only zero-net days needs no
API request. A corrupt ledger, future-dated entry, or negative daily closing balance fails the command.

Use the same account credentials as `stats`. No orders are submitted, no ledger
is modified, and no blockchain explorer is used. Existing `treasury.json` files
need no migration. `add`, `free`, `show` and `stats` retain their existing behavior.

#### Storage, scheduling and upgrades

The default file is `treasury.json` in the Node.js project root, or beside the
standalone executable. It does not depend on the working directory. Override
it with `HOZAMO_TREASURY_FILE`; relative paths resolve from that same installation
directory. Prefer a stable absolute path for versioned release directories.
The parent directory must exist and be writable by the account running Hozamo.
The existing `.env` discovery rules above still apply to credentials and overrides.

The JSON contains `version`, current `balances` by exchange/coin, and an append-only
`ledger`. Each entry has a unique ID, UTC `at` timestamp, `exchange`, `coin`,
`action` (`add`, `free` or `ignore`), decimal-string `amount`, `before` and `after`.
An `ignore` entry also records the accepted order ID. All arithmetic is decimal;
financial amounts are never converted to JavaScript floating-point numbers.

Keep a backup and preserve the file when upgrading or moving the installation.
A missing file means an empty treasury; a corrupted file or an inconsistent
ledger stops trading, including `--ignore-treasury`. Do not edit balances alone
or delete the file to release funds: use `treasury free` to preserve the ledger.
The file is ignored by Git and is never bundled into releases.

One file represents **one account per exchange**. Changing API keys to a different
account requires a different treasury path. Instances with separate files do
not share their reserves. Processes on one host managing the same account
should use the same file; do not run independent treasury files for that account.
External tools, manual trades and withdrawals are not controlled by this local
reserve and do not update its ledger.

Updates use a temporary file and atomic rename. Mutations and all CLI orders
hold an exclusive `treasury.json.lock` through balance lookup and order submission.
An overlapping command exits with a lock error without submitting an order or
modifying the ledger; schedule jobs apart or retry later. A crashed process can
leave a lock behind. Only remove it after verifying the process has stopped and
checking the exchange for any order it may have submitted. Locks are never
automatically stolen based on age. Use a local filesystem, not a network share.

#### Order protection and explicit override

All CLI orders automatically account for the treasury of the **spent asset**:
base coin for sells, quote coin for buys. With 10 PEARL available and 2 reserved,
`--balance-percent 100` sells at most 8 PEARL; 50% sells at most 4. Existing
precision rounding and exchange minimum-order validation still apply. Exact
`--amount` or `--receive` orders that exceed the spendable amount are rejected,
not silently resized. A fully reserved or externally depleted balance cannot
produce a normal sell order.

Buy calculations use the remaining quote balance and retain the existing buy
fee reserve. A base-denominated market buy is rejected when quote funds are
reserved because its final cost is unknown. Use a limit buy, a supported
quote-budget market buy, or explicitly release the quote reserve. Protection
limits the order principal; exchange fees are still subject to exchange rules.
The low-level exported API clients do not read this CLI-local treasury file.

To explicitly bypass the reserve:

```bash
node hozamo order --exchange safetrade --type limit --side sell \
  --pair PEARL-USDT --balance-percent 100 --price-percent 0 \
  --ignore-treasury --dryrun
```

Replace `--dryrun` with `--yes` to submit without interactive confirmation.
`--ignore-treasury` always prints a warning, including with `--yes`. It does not
skip confirmation by itself. Once the exchange accepts the order with an ID,
the **entire reserve for that exchange and spent coin** is reset to zero and
logged, even if the order spends only part of it. Other coins/exchanges are
unchanged. Accepted pending/open limit orders also trigger the reset; a later
cancellation does not automatically restore the reserve.

Dry runs, declined confirmations, validation failures, rejected orders and API
errors never reset the reserve. A network timeout can leave order acceptance
unknown: check the exchange before retrying. Exchange submission and local file
storage cannot be one atomic transaction. If the order is accepted but saving
the reset fails, Hozamo reports the accepted order ID and exits with an error.
Do not resubmit it; reconcile using `treasury free` after checking the exchange.
A crash between acceptance and saving likewise requires reconciliation.

#### Treasury in statistics

```bash
node hozamo stats --exchange safetrade --coin PEARL --days 30 --treasury
node hozamo stats --exchange safetrade --coin PEARL --days 30 --treasury --format csv
```

`--treasury` adds one `<coin> TREASURY` column to table and CSV output
(for example `PEARL TREASURY`):

- The `SUM` row shows the **current total local reserve target**, independently
  of `--from`, `--to` and `--days`.
- Each day/week/month row shows the **net treasury change** during that UTC
  day, ISO week or calendar month, restricted to the selected period:
  `additions - releases - resets`. A `treasury add` increases it; `treasury free`
  decreases it; a successful `--ignore-treasury` reset subtracts the amount
  recorded in that reset's ledger entry. Negative values are valid.
  Multiple operations are summed exactly, including partial weeks and months.

The `SUM` value can differ from the sum of the displayed rows when changes
exist outside the selected period. The period rows show net movements, not
historical balances; if the range includes the complete ledger history, their
sum equals the current reserve.

Changes come from the local `treasury.json` ledger for the selected exchange
and exact coin ticker, not from exchange deposits or withdrawals. Days without
recorded changes show zero; missing or deleted history cannot be reconstructed
from the exchange. No treasury file migration is needed.

With `--hide-zero-days`, periods with a nonzero net treasury change remain visible
when `--treasury` is enabled, including release-only and reset-only periods.
The current reserve alone does not keep empty periods visible. If additions and
releases cancel to zero in a period, that period is hidden unless another visible
column has activity.

### Market order

```bash
node hozamo order \
  --exchange coinex \
  --type market \
  --side sell \
  --pair BTC-USDT \
  --amount 0.001
```

`--amount` always means the base-asset amount: in `BTC-USDT`, `--amount 0.001`
means 0.001 BTC for both buys and sells. Hozamo explicitly sends this
denomination to CoinEx for market orders.

Every order requires exactly one sizing option: an exact base `--amount`, an
available `--balance-percent`, or a target sell `--receive` amount. They cannot
be used together.

Before a sell, Hozamo checks the base asset's available balance. It then
shows an order summary and asks for confirmation. Use `--yes` only for an
intentional non-interactive submission.

The original `--order sell` spelling is accepted as a compatibility alias, but
`--side sell` is the preferred terminology.

### Order from an available-balance percentage

Sell all available base asset:

```bash
node hozamo order \
  --exchange safetrade \
  --type market \
  --side sell \
  --pair BTC-USDT \
  --balance-percent 100
```

Use the available quote balance for a buy:

```bash
node hozamo order \
  --exchange safetrade \
  --type market \
  --side buy \
  --pair BTC-USDT \
  --balance-percent 100 \
  --dryrun
```

`--balance-percent` accepts a value greater than zero and at most 100. Its
meaning follows the order side:

| Side | Balance used |
| --- | --- |
| `sell` | Available base asset, such as BTC in `BTC-USDT` |
| `buy` | Available quote asset, such as USDT in `BTC-USDT` |

Buy orders keep 0.5% of the selected quote allocation by default as a visible
safety reserve for fees, rounding and market movement. Override it per command
with `--reserve-percent`, or set `HOZAMO_BUY_RESERVE_PERCENT` in `.env`.
Use `--reserve-percent 0` only when you intentionally want Hozamo to attempt
using the complete selected quote allocation.

The CLI fetches the market's amount and price precision before calculating an
order, then rounds the result down so it cannot exceed the selected budget. A
calculated base amount below the exchange's advertised minimum is rejected
locally. The confirmation summary shows the available balance, allocation,
reserve, final budget and calculated order amount.

For CoinEx market buys, Hozamo sends the calculated budget in the quote
asset directly. SafeTrade market buys and all limit buys are converted to a
base-asset amount using the last traded or selected limit price.

### Sell for target quote proceeds

To sell enough of the base asset for approximately 100 USDT of gross proceeds:

```bash
node hozamo order \
  --exchange coinex \
  --type market \
  --side sell \
  --pair BTC-USDT \
  --receive 100
```

`--receive` is available only for sell orders and denotes the pair's quote
asset. For `BTC-USDT`, `--receive 100` therefore targets 100 USDT. Hozamo
fetches the market's base-amount precision and calculates how much BTC must be
sold. The amount is rounded **up** to that precision so the estimated gross
proceeds do not fall below the target solely because of amount rounding.

For a market order, the calculation uses the last traded price. The actual
execution price may differ because the market can move and the order can fill
at multiple prices. For a limit order, the calculation uses `--price` or the
price produced by `--price-percent`:

```bash
node hozamo order \
  --exchange coinex \
  --type limit \
  --side sell \
  --pair BTC-USDT \
  --receive 100 \
  --price 60000
```

The target and displayed estimate are **gross** values. Trading fees are not
included, and market-order slippage cannot be known before execution. Therefore
`--receive 100` cannot guarantee that exactly 100 USDT will be credited after
fees. Hozamo prints the reference price, calculated base amount and estimated
gross proceeds before confirmation, and rejects the order if the available base
balance is insufficient.

### Limit order with an exact price

```bash
node hozamo order \
  --exchange coinex \
  --type limit \
  --side sell \
  --pair BTC-USDT \
  --amount 0.001 \
  --price 60000
```

Hungarian decimal commas are accepted for individual numeric arguments and
normalized to decimal points.

### Limit order relative to the current price

```bash
node hozamo order \
  --exchange coinex \
  --type limit \
  --side sell \
  --pair BTC-USDT \
  --amount 0.001 \
  --price-percent 10
```

This uses the last traded price and places the limit price 10% higher. The
calculation uses exact decimal arithmetic and rounds to the number of decimal
places present in the ticker response. `--price` and `--price-percent` are
mutually exclusive.

### Dryrun

```bash
node hozamo order \
  --exchange coinex \
  --type limit \
  --side sell \
  --pair BTC-USDT \
  --amount 0.001 \
  --price 60000 \
  --dryrun
```

A dryrun performs the required private, read-only balance call and all local
validations, including balance-percentage sizing and market-precision lookup,
but never submits an order. It therefore still needs API credentials.

For buy orders, Hozamo estimates the required quote balance from the limit
price or last traded price. The estimate excludes fees and market-order
slippage; the selected exchange remains the final authority when accepting an
order.

## Tests: what they do and do not prove

```bash
npm test
```

The test suite uses Node's built-in test runner. Tests inject fake `fetch`
functions or fake clients and verify:

- SafeTrade and CoinEx HMAC-SHA256 signatures and monotonic timestamps;
- exact URLs, authentication headers and JSON order bodies;
- exchange selection through the CLI and factory;
- asset/network deposit and withdrawal status normalization;
- the global IPv4-first default and DNS result-order override;
- optional global proxy routing for SafeTrade and CoinEx requests;
- market/limit validation and mutually exclusive price options;
- balance normalization and insufficient-balance rejection;
- exact decimal and percentage calculations without floating-point rounding;
- balance-percentage allocation, buy reserve and downward amount rounding;
- target quote proceeds and upward base-amount rounding for sell orders;
- CLI parsing, help, human-readable output, confirmation and dryrun behavior;
- concise handling of SafeTrade/Cloudflare HTTP 403 pages;
- structured SafeTrade and CoinEx API errors.
- treasury accumulation/release, ledger consistency, order protection and override;
- treasury locking across commands/processes and unchanged state after failures;
- current treasury snapshots and net changes in table/CSV statistics;
- daily net treasury valuation, current/closed cycle isolation, separate averages, missing prices and signed rounding;
- unchanged treasury files during cost queries, including API errors and empty reserves.

For a fast syntax-only check, run:

```bash
npm run check
```

This uses Node's `--check` mode to parse the CLI and source files. No output
means the syntax is valid. It does not execute the code, call an exchange,
perform type checking or replace `npm test`.

They deliberately do **not** contact either exchange or create a real order.
This is why they can pass even when a live API is unavailable. Use one of these
public, read-only smoke tests to check network access:

```bash
npm run smoke:coinex
npm run smoke:safetrade
```

## SafeTrade/Cloudflare HTTP 403

SafeTrade's Cloudflare configuration may block a legitimate API request before
it reaches the exchange. This affects even public ticker requests and has also
been reported against SafeTrade's official example client. Hozamo recognizes
this response and prints a short actionable error instead of the full HTML
page.

This is not an API-key or Node.js error. Try the public SafeTrade smoke test
from another normal network and contact SafeTrade support with the displayed
Cloudflare Ray ID if the block persists. Before choosing AWS Lambda, ask
SafeTrade whether requests from AWS IP ranges are supported.

Some hosts have both IPv4 and IPv6 connectivity while SafeTrade has allowlisted
only one of their public addresses. Hozamo therefore prefers IPv4 for all
exchange requests by default. To temporarily restore Node's resolver order:

```dotenv
HOZAMO_DNS_RESULT_ORDER=verbatim
```

## Optional HTTPS CONNECT proxy

A standard forward proxy can provide a stable outbound IP address without
receiving exchange API credentials in plaintext. Hozamo sends an HTTP
`CONNECT` request to the proxy and then establishes the exchange's normal TLS
session through that tunnel. The proxy can see the destination hostname,
connection time and transferred byte counts, but not the exchange request
path, headers, API key, signature, body or response.

Hozamo does not install a custom certificate authority and does not disable
TLS certificate verification. A proxy attempting to impersonate an exchange
therefore causes certificate validation to fail instead of silently exposing
credentials.

An authenticated, TLS-protected Squid configuration restricted to the current
SafeTrade and CoinEx API hosts is included in
[`deploy/proxy/squid.conf.example`](deploy/proxy/squid.conf.example). See
[`docs/proxy.md`](docs/proxy.md) for Ubuntu installation, certificate renewal,
IPv4 enforcement and verification steps. Add each future exchange API hostname
to the proxy allowlist when a new integration is introduced.

## Node.js library usage

Use the exchange factory when application configuration chooses the provider:

```js
import {
  configureDnsResultOrder,
  createExchangeClient,
} from './src/index.js';

configureDnsResultOrder(process.env.HOZAMO_DNS_RESULT_ORDER);

const client = createExchangeClient({
  exchange: process.env.HOZAMO_EXCHANGE ?? 'coinex',
  env: process.env,
});

const { price } = await client.getPrice('BTC-USDT');
const status = await client.getAssetStatuses('PEARL,USDT');
const balances = await client.getBalances({ coins: 'BTC,USDT' });

await client.createOrder({
  pair: 'BTC-USDT',
  side: 'sell',
  type: 'market',
  amount: '0.001',
});
```

CoinEx market orders may also explicitly use the quote asset as their amount
denomination:

```js
await client.createOrder({
  pair: 'BTC-USDT',
  side: 'buy',
  type: 'market',
  amount: '100',
  amountAsset: 'USDT',
});
```

`SafeTradeClient` and `CoinExClient` can also be instantiated directly.
`configureDnsResultOrder()` uses the same global IPv4-first default for library
and future Lambda entry points. `createExchangeClient()` reads
`HOZAMO_PROXY_URL` from its `env` object and applies it to either provider.
All financial values stay as decimal strings.

## API mapping

| Capability | SafeTrade | CoinEx |
| --- | --- | --- |
| Markets | `GET /trade/public/markets` | `GET /spot/market` |
| Deposit/withdraw status | `GET /trade/public/currencies` | `GET /assets/deposit-withdraw-config?ccy={asset}` |
| Ticker | `GET /trade/public/tickers/{market}` | `GET /spot/ticker?market={market}` |
| Spot balances | `GET /trade/account/balances/spot` | `GET /assets/spot/balance` |
| Pending orders | `GET /trade/market/orders` | `GET /spot/pending-order` |
| Create order | `POST /trade/market/orders` | `POST /spot/order` |

Default base URLs:

- SafeTrade: `https://safe.trade/api/v2`
- CoinEx: `https://api.coinex.com/v2`

CoinEx private requests sign the exact HTTP method, `/v2` request path including
its query string, optional JSON body, and millisecond timestamp. Authentication
uses `X-COINEX-KEY`, `X-COINEX-SIGN`, `X-COINEX-TIMESTAMP` and
`X-COINEX-WINDOWTIME` headers.

## Security

- Use a dedicated API key with spot-trading permission only; disable withdrawals.
- IP-lock the API key if the selected exchange supports it for your account.
- Keep `.env` out of version control.
- Use a unique proxy account per user and rotate or revoke it independently.
- Never install a proxy CA or disable TLS verification on a Hozamo host.
- For Lambda, use AWS Secrets Manager or encrypted SSM Parameter Store.
- Start with `--dryrun`, then test the smallest permitted real amount.
- A successfully created limit order may remain open or fill only partially.

## Sources

- [CoinEx API v2 introduction](https://docs.coinex.com/api/v2/)
- [CoinEx authentication](https://docs.coinex.com/api/v2/authorization)
- [CoinEx ticker endpoint](https://docs.coinex.com/api/v2/spot/market/http/list-market-ticker)
- [CoinEx spot balance endpoint](https://docs.coinex.com/api/v2/assets/balance/http/get-spot-balance)
- [CoinEx deposit/withdrawal configuration](https://docs.coinex.com/api/v2/assets/deposit-withdrawal/http/get-deposit-withdrawal-config)
- [CoinEx create-order endpoint](https://docs.coinex.com/api/v2/spot/order/http/put-order)
- [SafeTrade API documentation](https://safetrade.com/api)
- [SafeTrade official example client](https://github.com/safetrade-exchange/example-client)
- [Reported SafeTrade Cloudflare block](https://github.com/safetrade-exchange/example-client/issues/1)
- [Undici ProxyAgent documentation](https://github.com/nodejs/undici/blob/main/docs/docs/api/ProxyAgent.md)
- [Node.js single executable applications](https://nodejs.org/api/single-executable-applications.html)
- [Squid HTTPS CONNECT documentation](https://wiki.squid-cache.org/Features/HTTPS)
