import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { stdin as processStdin, stdout as processStdout } from 'node:process';
import {
  addDecimals,
  applyPercent,
  compareDecimals,
  divideDecimals,
  divideDecimalsCeil,
  multiplyDecimals,
  percentageOf,
  subtractDecimals,
} from './decimal.js';
import {
  buildDepositSourceColumns,
  depositSourceAmount,
  parseDepositSourceBook,
} from './deposit-sources.js';
import {
  HozamoApiError,
  HozamoValidationError,
} from './errors.js';
import {
  createExchangeClient,
  normalizeExchangeName,
} from './exchanges/index.js';
import {
  normalizeAsset,
  normalizePositiveDecimal,
  splitPair,
} from './normalizers.js';
import { configureDnsResultOrder } from './network.js';
import { readTreasury, recordTreasury, treasuryBalance, withTreasury } from './treasury.js';
import { treasuryDailyChanges, estimateTreasuryCost } from './treasury-cost.js';
import {
  aggregateAssetStatistics,
  resolveStatisticsPeriod,
} from './statistics.js';

const STANDALONE = (
  typeof __HOZAMO_STANDALONE__ !== 'undefined' &&
  __HOZAMO_STANDALONE__ === true
);
const VERSION = typeof __HOZAMO_VERSION__ === 'string'
  ? __HOZAMO_VERSION__
  : JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  ).version;
const CLI_INVOCATION = STANDALONE
  ? (process.platform === 'win32' ? 'hozamo.exe' : './hozamo')
  : 'node hozamo';
const INSTANCE_DIR = STANDALONE
  ? dirname(process.execPath)
  : resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_BUY_RESERVE_PERCENT = '0.5';
const DEFAULT_AVERAGE_PRICE_DECIMALS = 5;
const MAX_AVERAGE_PRICE_DECIMALS = 100;
const BOOLEAN_OPTIONS = new Set([
  'help', 'yes', 'dryrun', 'debug', 'hide-zero-days', 'deposits-by-source',
  'average-price', 'hide-withdrawals', 'ignore-treasury', 'treasury',
]);

export async function runCli(argv, dependencies = {}) {
  const stdout = dependencies.stdout ?? ((line) => console.log(line));
  const stderr = dependencies.stderr ?? ((line) => console.error(line));
  const env = dependencies.env ?? process.env;
  const cwd = dependencies.cwd ?? process.cwd();
  let debug = argv.includes('--debug');

  try {
    if (argv.length === 0) {
      stdout(helpText());
      return 0;
    }

    if (argv[0] === '--help' || argv[0] === '-h') {
      stdout(helpText());
      return 0;
    }

    if (argv[0] === '--version' || argv[0] === '-v') {
      stdout(VERSION);
      return 0;
    }

    const command = argv[0];
    const treasuryAction = command === 'treasury' && argv[1] && !argv[1].startsWith('-')
      ? argv[1]
      : undefined;
    const options = parseOptions(argv.slice(treasuryAction ? 2 : 1));
    debug = debug || options.debug === true;

    if (options.help) {
      stdout(commandHelp(command));
      return 0;
    }

    const executableDir = dependencies.executableDir ?? (
      STANDALONE ? dirname(process.execPath) : undefined
    );
    const executableEnv = executableDir
      ? loadEnvFile(join(executableDir, '.env'))
      : {};
    const fileEnv = loadEnvFile(join(cwd, '.env'));
    const config = { ...executableEnv, ...fileEnv, ...env };
    configureDnsResultOrder(
      config.HOZAMO_DNS_RESULT_ORDER,
      dependencies.setDnsResultOrder,
    );
    const exchange = normalizeExchangeName(
      options.exchange ?? config.HOZAMO_EXCHANGE ?? 'safetrade',
    );
    const instanceDir = dependencies.instanceDir ?? executableDir ?? INSTANCE_DIR;
    const treasuryPath = resolve(instanceDir, config.HOZAMO_TREASURY_FILE || 'treasury.json');
    const treasuryContext = {
      path: treasuryPath,
      exchange,
      now: dependencies.now ?? Date.now,
      stdout,
    };
    const clientFactory = dependencies.clientFactory ?? ((clientOptions) => (
      createExchangeClient(clientOptions)
    ));
    const createClient = () => clientFactory({
      exchange,
      env: config,
      timeoutMs: parseTimeout(
        config.HOZAMO_TIMEOUT_MS ??
        (exchange === 'coinex'
          ? config.COINEX_TIMEOUT_MS
          : config.SAFETRADE_TIMEOUT_MS),
      ),
    });
    // Only cost needs account history; add/free/show remain entirely offline.
    if (command === 'treasury') {
      await manageTreasury(treasuryAction, options, { ...treasuryContext, createClient });
      return 0;
    }
    const client = createClient();

    switch (command) {
      case 'price':
        assertKnownOptions(options, ['exchange', 'pair', 'debug']);
        await printPrice(client, options, stdout);
        return 0;
      case 'status':
        assertKnownOptions(options, ['exchange', 'coin', 'debug']);
        await printStatus(client, options, stdout);
        return 0;
      case 'balance':
        assertKnownOptions(options, ['exchange', 'coin', 'debug']);
        await printBalances(client, options, stdout);
        return 0;
      case 'stats':
        assertKnownOptions(options, [
          'exchange', 'coin', 'days', 'from', 'to', 'format',
          'hide-zero-days', 'deposits-by-source', 'average-price',
          'average-price-decimals', 'group-by', 'hide-withdrawals', 'treasury', 'debug',
        ]);
        await printStatistics(client, options, {
          stdout,
          now: dependencies.now ?? Date.now,
          exchange,
          depositSources: config.HOZAMO_DEPOSIT_SOURCES,
          treasuryPath,
        });
        return 0;
      case 'order':
        assertKnownOptions(options, [
          'exchange', 'type', 'side', 'order', 'pair', 'amount', 'price',
          'balance-percent', 'receive', 'reserve-percent', 'price-percent', 'yes',
          'dryrun', 'ignore-treasury', 'debug',
        ]);
        await submitTreasuryOrder(client, options, {
          ...treasuryContext,
          stdout,
          confirm: dependencies.confirm ?? defaultConfirm,
          buyReservePercent: config.HOZAMO_BUY_RESERVE_PERCENT,
        });
        return 0;
      default:
        throw new HozamoValidationError(
          `Unknown command: ${command}. Use "${CLI_INVOCATION} --help".`,
        );
    }
  } catch (error) {
    stderr(formatCliError(error));
    if (
      debug && error instanceof HozamoApiError &&
      error.method && error.url
    ) {
      stderr(`Request: ${error.method} ${error.url}`);
    }
    if (debug && error?.stack) {
      stderr(error.stack);
    }
    return 1;
  }
}

async function manageTreasury(action, options, { path, exchange, now, stdout, createClient }) {
  if (!['add', 'free', 'show', 'cost'].includes(action)) {
    throw new HozamoValidationError('Use treasury add, treasury free, treasury show or treasury cost; see treasury --help');
  }
  assertKnownOptions(options, [
    'exchange', 'coin', 'debug',
    ...(['add', 'free'].includes(action) ? ['amount'] : []),
    ...(action === 'free' ? ['amount-percentage'] : []),
    ...(action === 'cost' ? ['format', 'decimals'] : []),
  ]);
  requireOption(options.coin, '--coin');
  const coin = normalizeAsset(options.coin);
  if (action === 'cost') {
    await printTreasuryCost(options, { path, exchange, coin, now, stdout, createClient });
    return;
  }
  if (action === 'show') {
    const state = await readTreasury(path);
    stdout(`Treasury file: ${path}`);
    printTable(['EXCHANGE', 'ASSET', 'TREASURY'], [
      [exchange, coin, treasuryBalance(state, exchange, coin)],
    ], stdout);
    return;
  }
  if (Number(options.amount !== undefined) + Number(options['amount-percentage'] !== undefined) !== 1) {
    throw new HozamoValidationError(action === 'add'
      ? 'treasury add requires --amount'
      : 'treasury free requires exactly one of --amount or --amount-percentage');
  }
  const exactAmount = options.amount === undefined
    ? undefined
    : normalizePositiveDecimal(options.amount, 'amount');
  const percent = options['amount-percentage'] === undefined
    ? undefined
    : normalizePositiveDecimal(options['amount-percentage'], 'amount-percentage');
  if (percent !== undefined && compareDecimals(percent, '100') > 0) {
    throw new HozamoValidationError('--amount-percentage must be greater than 0 and at most 100');
  }
  await withTreasury(path, async (state, save) => {
    const current = treasuryBalance(state, exchange, coin);
    // Multiplication keeps this exact, including a 100% release of tiny balances.
    const amount = exactAmount ?? multiplyDecimals(current, multiplyDecimals(percent, '0.01'));
    if (compareDecimals(amount, '0') === 0) {
      stdout(`Treasury is already empty for ${exchange}/${coin}; nothing to free.`);
      return;
    }
    const after = recordTreasury(state, {
      exchange, coin, action, amount, at: new Date(now()).toISOString(),
    });
    await save();
    stdout(`Treasury ${action}: ${amount} ${coin} (${exchange}); balance ${current} -> ${after}`);
    stdout(`Treasury file: ${path}`);
  });
}

async function printTreasuryCost(options, { path, exchange, coin, now, stdout, createClient }) {
  const format = normalizeChoice(options.format ?? 'table', 'format', ['table', 'csv']);
  const precision = String(options.decimals ?? DEFAULT_AVERAGE_PRICE_DECIMALS).trim();
  if (!/^(?:0|[1-9]\d*)$/.test(precision) || Number(precision) > 100) {
    throw new HozamoValidationError('--decimals must be an integer between 0 and 100');
  }
  const decimals = Number(precision);
  const state = await readTreasury(path);
  const asOf = Number(typeof now === 'function' ? now() : now);
  if (!Number.isFinite(asOf)) throw new HozamoValidationError('Current time is invalid');
  const changes = treasuryDailyChanges(state, exchange, coin, asOf);
  let activity = { swaps: [] };
  let startTime = asOf, endTime = asOf + 1;
  if (changes.length) {
    const dates = changes.map((day) => day.date);
    const period = resolveStatisticsPeriod({ from: dates[0], to: dates.at(-1) });
    startTime = period.startTime;
    endTime = Math.min(period.endTime, asOf + 1);
    const client = createClient();
    if (typeof client.getAssetActivity !== 'function') {
      throw new HozamoValidationError('The selected exchange does not provide asset history statistics');
    }
    activity = await client.getAssetActivity({ coin, startTime, endTime });
  }
  const report = estimateTreasuryCost({ coin, changes, activity, startTime, endTime });
  // Round only for display, after weighting and summing at full calculation precision.
  const money = (value) => {
    if (value === null) return 'N/A';
    const negative = value.startsWith('-');
    const magnitude = negative ? value.slice(1) : value;
    const rounded = divideDecimals(addDecimals(magnitude, `0.${'0'.repeat(decimals)}5`), '1', decimals);
    return negative && rounded !== '0' ? `-${rounded}` : rounded;
  };
  const headers = [
    'DATE', `${coin} CHANGE`, `AVG PRICE (USDT/${coin})`,
    'EST. COST USDT (GROSS)', 'EST. REVENUE USDT (GROSS)', 'EST. NET COST USDT (GROSS)',
  ];
  const cells = (row) => [
    row.date, row.amount, money(row.price), money(row.cost), money(row.revenue), money(row.netCost),
  ];
  const rows = [...report.summaries, ...report.rows].map(cells);
  const result = (cycle) => cycle.sum.cost === null || cycle.sum.revenue === null
    ? null : subtractDecimals(cycle.sum.revenue, cycle.sum.cost);
  if (format === 'csv') {
    const csvRows = [report, ...report.closed].flatMap((cycle, index) => (
      [...cycle.summaries, ...cycle.rows].map((row) => [
        index === 0 ? 'CURRENT' : 'CLOSED', cycle.from ?? '', cycle.to ?? '', ...cells(row),
        index !== 0 && row.date === 'SUM' ? money(result(cycle)) : '',
      ])
    ));
    csvRows.push(['CLOSED_TOTAL', '', '', ...cells(report.closedTotal.sum), money(result(report.closedTotal))]);
    printCsv(['SCOPE', 'FROM', 'TO', ...headers, 'EST. RESULT USDT (GROSS)'], csvRows, stdout);
    return;
  }
  stdout(`Exchange: ${exchange}`);
  stdout(`Asset: ${coin}`);
  stdout(`Treasury file: ${path}`);
  stdout(`As of: ${new Date(asOf).toISOString()}`);
  stdout('Basis: daily net treasury changes (UTC), own same-day USDT trade averages; gross, before fees.');
  stdout(report.from ? `Current cycle: ${report.from} to ${report.to} (UTC movement dates)` : 'Current cycle: none; treasury is empty.');
  printTable(headers, rows, stdout);
  stdout('ADDED / RELEASED summarize positive / negative net days. SUM shows the current target, ' +
    'net cost (cost - revenue), and net cost per remaining coin for the CURRENT cycle only.');
  for (const [label, total] of [['Added', report.added], ['Released', report.released]]) {
    stdout(`${label}: priced ${total.pricedAmount} ${coin}; unpriced ${total.unpricedAmount} ${coin}; ` +
      `known subtotal: ${money(total.knownValue)} USDT (gross).`);
  }
  if (report.sum.netCost === null) {
    stdout('N/A: no USDT sale price for one or more nonzero days; affected totals are unavailable.');
  }
  stdout('Closed cycles (UTC): estimated result = revenue - cost; excluded from the current cycle.');
  const closedHeaders = [
    'FROM', 'TO', `${coin} ADDED`, `${coin} RELEASED`,
    `AVG ADD (USDT/${coin})`, `AVG RELEASE (USDT/${coin})`,
    'EST. COST USDT', 'EST. REVENUE USDT', 'EST. RESULT USDT',
  ];
  const closedRows = [...report.closed, report.closedTotal].map((cycle, index) => [
    index === report.closed.length ? 'TOTAL' : cycle.from,
    index === report.closed.length ? '' : cycle.to,
    cycle.added.amount, cycle.released.amount, money(cycle.added.price), money(cycle.released.price),
    money(cycle.sum.cost), money(cycle.sum.revenue), money(result(cycle)),
  ]);
  printTable(closedHeaders, closedRows, stdout);
  stdout('Release revenue is estimated: free/ignore do not prove a sale. This is not realized profit. ' +
    'Targets may be unfunded; today\'s average can change.');
}

async function submitTreasuryOrder(client, options, context) {
  const { path, exchange, stdout, now } = context;
  const pair = normalizeDisplayPair(options.pair);
  const { base, quote } = splitPair(pair);
  const side = normalizeChoice(resolveSideOption(options), 'side', ['buy', 'sell']);
  const type = normalizeChoice(options.type, 'type', ['market', 'limit']);
  const spentCoin = side === 'sell' ? base : quote;
  const ignore = options['ignore-treasury'] === true;

  await withTreasury(path, async (state, save) => {
    const reserved = treasuryBalance(state, exchange, spentCoin);
    if (ignore) {
      stdout(`WARNING: --ignore-treasury bypasses ${reserved} ${spentCoin} of treasury protection. ` +
        `If the exchange accepts this order, the entire ${exchange}/${spentCoin} treasury ` +
        `will be reset to 0 and recorded in ${path}, even for a partial sale/spend. ` +
        'Dry runs and cancelled confirmations do not reset it.');
    } else if (compareDecimals(reserved, '0') > 0) {
      stdout(`Treasury protection: keeping ${reserved} ${spentCoin} (${exchange})`);
      if (side === 'buy' && type === 'market') {
        const market = await requireMarketInfo(client, pair);
        if (options['balance-percent'] === undefined || market.marketBuyAmountAsset !== 'quote') {
          throw new HozamoValidationError(
            `Cannot protect a ${quote} treasury with a base-denominated market buy: ` +
            'its actual cost is unknown. Use a limit buy or explicitly free the treasury.',
          );
        }
      }
    }
    // Bind methods to the original client: exchange clients have private fields.
    const protectedClient = new Proxy(client, {
      get(target, property) {
        if (property === 'getBalance' && !ignore) {
          return async (coin, ...args) => {
            const balance = await target.getBalance(coin, ...args);
            if (coin !== spentCoin || compareDecimals(reserved, '0') === 0) return balance;
            const available = balance?.available ?? '0';
            const spendable = compareDecimals(available, reserved) > 0
              ? subtractDecimals(available, reserved)
              : '0';
            stdout(`Spendable balance: ${available} - ${reserved} treasury = ${spendable} ${coin}`);
            return { ...balance, available: spendable };
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const result = await submitOrder(protectedClient, options, context);
    if (ignore && result) {
      if (result.id === 'unknown') {
        throw new HozamoValidationError(
          'Order response has no ID; acceptance is uncertain. Treasury was NOT reset. ' +
          'Check exchange order history before retrying.',
        );
      }
      try {
        recordTreasury(state, {
          exchange, coin: spentCoin, action: 'ignore', amount: reserved,
          at: new Date(now()).toISOString(), orderId: result.id,
        });
        await save();
      } catch (error) {
        throw new HozamoValidationError(
          `Order ${result.id} was accepted, but treasury reset failed: ${error.message}. ` +
          'Do NOT resubmit the order. Reconcile the treasury with treasury free after checking the exchange.',
        );
      }
      stdout(`Treasury reset: ${exchange}/${spentCoin} = 0 (order ${result.id}; ledger updated)`);
    }
  });
}

async function printPrice(client, options, stdout) {
  const pair = normalizeDisplayPair(options.pair);
  const { base, quote } = splitPair(pair);
  const result = await client.getPrice(pair);
  stdout(
    `[${client.displayName ?? client.exchange}] ${pair}: ` +
    `1 ${base} = ${result.price} ${quote} (last traded price)`,
  );
}

async function printStatus(client, options, stdout) {
  const assets = parseAssetList(options.coin);
  const statuses = await client.getAssetStatuses(assets);
  const rows = [];

  stdout(`Exchange: ${client.displayName ?? client.exchange}`);

  for (const asset of statuses) {
    rows.push([
      asset.asset,
      'ALL',
      formatAvailability(asset.depositEnabled),
      formatAvailability(asset.withdrawalEnabled),
    ]);

    for (const network of asset.networks ?? []) {
      rows.push([
        asset.asset,
        network.network,
        formatAvailability(network.depositEnabled),
        formatAvailability(network.withdrawalEnabled),
      ]);
    }
  }

  printTable(['ASSET', 'NETWORK', 'DEPOSIT', 'WITHDRAWAL'], rows, stdout);
}

async function printBalances(client, options, stdout) {
  const assets = parseAssetList(options.coin);
  const balances = await client.getBalances({ coins: assets });
  const byAsset = new Map(balances.map((balance) => [balance.asset, balance]));
  const rows = assets.map((asset) => {
    const balance = byAsset.get(asset) ?? {
      total: '0',
      available: '0',
      locked: '0',
    };
    return [asset, balance.total, balance.available, balance.locked];
  });

  stdout(`Exchange: ${client.displayName ?? client.exchange}`);
  printTable(['ASSET', 'TOTAL', 'AVAILABLE', 'LOCKED'], rows, stdout);
}

async function printStatistics(
  client,
  options,
  { stdout, now, exchange, depositSources, treasuryPath },
) {
  requireOption(options.coin, '--coin');
  const coin = normalizeAsset(options.coin);
  const period = resolveStatisticsPeriod({
    days: options.days,
    from: options.from,
    to: options.to,
    now,
  });
  const format = normalizeChoice(
    options.format ?? 'table',
    'format',
    ['table', 'csv'],
  );
  const groupBy = normalizeChoice(
    options['group-by'] ?? 'day',
    'group-by',
    ['day', 'week', 'month'],
  );
  const depositsBySource = options['deposits-by-source'] === true;
  const averagePrice = options['average-price'] === true;
  const hideWithdrawals = options['hide-withdrawals'] === true;
  const treasury = options.treasury ? await readTreasury(treasuryPath) : undefined;
  const currentTreasury = treasury ? treasuryBalance(treasury, exchange, coin) : undefined;
  const treasuryAdditions = treasury?.ledger
    .filter((entry) => entry.exchange === exchange && entry.coin === coin && entry.action === 'add')
    .map((entry) => ({ timestamp: Date.parse(entry.at), amount: entry.amount })) ?? [];
  const treasuryReleases = treasury?.ledger
    .filter((entry) => entry.exchange === exchange && entry.coin === coin &&
      ['free', 'ignore'].includes(entry.action))
    .map((entry) => ({ timestamp: Date.parse(entry.at), amount: entry.amount })) ?? [];
  const averagePriceDecimals = normalizeAveragePriceDecimals(
    options['average-price-decimals'],
    averagePrice,
  );
  if (depositsBySource && exchange === 'coinex') {
    throw new HozamoValidationError(
      'CoinEx API does not provide deposit source addresses, so ' +
      '--deposits-by-source cannot be used with CoinEx',
    );
  }
  const sourceBook = depositsBySource
    ? parseDepositSourceBook(depositSources)
    : null;
  if (typeof client.getAssetActivity !== 'function') {
    throw new HozamoValidationError(
      'The selected exchange does not provide asset history statistics',
    );
  }

  const activity = await client.getAssetActivity({
    coin,
    startTime: period.startTime,
    endTime: period.endTime,
  });
  const report = aggregateAssetStatistics({
    coin,
    startTime: period.startTime,
    endTime: period.endTime,
    activity,
    groupBy,
    treasuryAdditions,
    treasuryReleases,
  });
  const sourceColumns = depositsBySource
    ? buildDepositSourceColumns(report.rows, sourceBook)
    : [];
  const headers = [
    statisticsPeriodHeader(groupBy),
    `DEPOSITED ${coin}`,
    ...sourceColumns.map(({ label }) => `FROM ${label}`),
    ...(hideWithdrawals ? [] : [`WITHDRAWN ${coin}`]),
    `SWAPPED ${coin}`,
    ...report.receivedAssets.map((asset) => `RECEIVED ${asset} (GROSS)`),
    ...(averagePrice ? [`AVG SELL PRICE (USDT/${coin})`] : []),
    ...(options.treasury ? [`${coin} TREASURY`] : []),
  ];
  const periodRows = options['hide-zero-days']
    ? report.rows.filter((row) => (
      statisticsRowHasActivity(row, { includeWithdrawals: !hideWithdrawals })
    ))
    : report.rows;
  const rows = [report.sum, ...periodRows].map((row, index) => [
    row.date,
    row.deposited,
    ...sourceColumns.map((column) => depositSourceAmount(row, column)),
    ...(hideWithdrawals ? [] : [row.withdrawn]),
    row.swapped,
    ...report.receivedAssets.map((asset) => row.received.get(asset) ?? '0'),
    ...(averagePrice
      ? [formatAverageSalePrice(row, averagePriceDecimals)]
      : []),
    ...(options.treasury ? [index === 0
      ? currentTreasury
      : subtractDecimals(row.treasuryAdded, row.treasuryReleased)] : []),
  ]);

  if (format === 'csv') {
    printCsv(headers, rows, stdout);
    return;
  }

  stdout(`Exchange: ${client.displayName ?? client.exchange}`);
  stdout(`Asset: ${coin}`);
  stdout(`Period: ${period.from} to ${period.to} (UTC, inclusive)`);
  if (groupBy === 'week') {
    stdout('Grouping: ISO week (Monday to Sunday, UTC)');
  } else if (groupBy === 'month') {
    stdout('Grouping: calendar month (UTC)');
  }
  printTable(headers, rows, stdout);
}

function statisticsRowHasActivity(row, { includeWithdrawals = true } = {}) {
  return [
    row.deposited,
    ...(includeWithdrawals ? [row.withdrawn] : []),
    row.swapped,
    ...row.received.values(),
  ].some((value) => compareDecimals(value, '0') !== 0) ||
    compareDecimals(row.treasuryAdded, row.treasuryReleased) !== 0;
}

function statisticsPeriodHeader(groupBy) {
  if (groupBy === 'week') {
    return 'ISO WEEK';
  }
  if (groupBy === 'month') {
    return 'MONTH';
  }
  return 'DATE';
}

function formatAverageSalePrice(row, decimals) {
  const swappedToUsdt = row.swappedByReceivedAsset.get('USDT') ?? '0';
  if (compareDecimals(swappedToUsdt, '0') === 0) {
    return 'N/A';
  }
  return divideDecimals(row.received.get('USDT') ?? '0', swappedToUsdt, decimals);
}

function normalizeAveragePriceDecimals(value, averagePriceEnabled) {
  if (value === undefined) {
    return DEFAULT_AVERAGE_PRICE_DECIMALS;
  }
  if (!averagePriceEnabled) {
    throw new HozamoValidationError(
      '--average-price-decimals can only be used with --average-price',
    );
  }

  const normalized = String(value).trim();
  if (!/^(?:0|[1-9]\d*)$/.test(normalized)) {
    throw new HozamoValidationError(
      `--average-price-decimals must be an integer between 0 and ${MAX_AVERAGE_PRICE_DECIMALS}`,
    );
  }
  const decimals = Number(normalized);
  if (!Number.isSafeInteger(decimals) || decimals > MAX_AVERAGE_PRICE_DECIMALS) {
    throw new HozamoValidationError(
      `--average-price-decimals must be an integer between 0 and ${MAX_AVERAGE_PRICE_DECIMALS}`,
    );
  }
  return decimals;
}

async function submitOrder(
  client,
  options,
  { stdout, confirm, buyReservePercent },
) {
  const pair = normalizeDisplayPair(options.pair);
  const { base, quote } = splitPair(pair);
  const type = normalizeChoice(options.type, 'type', ['market', 'limit']);
  const sideOption = resolveSideOption(options);
  const side = normalizeChoice(sideOption, 'side', ['buy', 'sell']);
  const hasAmount = options.amount !== undefined;
  const hasBalancePercent = options['balance-percent'] !== undefined;
  const hasReceive = options.receive !== undefined;
  const hasPrice = options.price !== undefined;
  const hasPricePercent = options['price-percent'] !== undefined;

  const sizingOptionCount = [hasAmount, hasBalancePercent, hasReceive]
    .filter(Boolean)
    .length;
  if (sizingOptionCount !== 1) {
    throw new HozamoValidationError(
      'Use exactly one of --amount, --balance-percent or --receive',
    );
  }
  if (hasReceive && side !== 'sell') {
    throw new HozamoValidationError(
      '--receive can only be used with sell orders',
    );
  }
  if (
    options['reserve-percent'] !== undefined &&
    (!hasBalancePercent || side !== 'buy')
  ) {
    throw new HozamoValidationError(
      '--reserve-percent can only be used with buy orders sized by --balance-percent',
    );
  }

  if (hasPrice && hasPricePercent) {
    throw new HozamoValidationError(
      '--price and --price-percent are mutually exclusive',
    );
  }

  if (type === 'market' && (hasPrice || hasPricePercent)) {
    throw new HozamoValidationError(
      'Market orders must not use --price or --price-percent',
    );
  }

  if (type === 'limit' && !hasPrice && !hasPricePercent) {
    throw new HozamoValidationError(
      'A limit order requires exactly one of --price or --price-percent',
    );
  }

  let price;
  let marketPrice;
  let amount = hasAmount
    ? normalizePositiveDecimal(options.amount, 'amount')
    : undefined;
  let amountAsset;

  if (hasAmount) {
    const marketInfo = await requireMarketInfo(client, pair);
    assertMinimumAmount(amount, marketInfo, base);
  }

  if (hasPrice) {
    price = normalizePositiveDecimal(options.price, 'price');
  } else if (hasPricePercent) {
    const percent = String(options['price-percent']).trim().replace(',', '.');
    marketPrice = await client.getPrice(pair);
    price = applyPercent(marketPrice.price, percent);
    stdout(
      `Price calculation: ${marketPrice.price} ${quote} ${formatPercent(percent)} = ${price} ${quote}`,
    );
  }

  if (hasBalancePercent) {
    ({ amount, amountAsset, marketPrice } = await resolveBalancePercentOrder({
      client,
      options,
      pair,
      base,
      quote,
      type,
      side,
      price,
      marketPrice,
      buyReservePercent,
      stdout,
    }));
  } else if (hasReceive) {
    ({ amount, marketPrice } = await resolveReceiveSellOrder({
      client,
      options,
      pair,
      base,
      quote,
      price,
      marketPrice,
      stdout,
    }));
    await checkSellBalance(client, base, amount, stdout);
  } else if (side === 'sell') {
    await checkSellBalance(client, base, amount, stdout);
  } else {
    if (!price) {
      marketPrice = marketPrice ?? await client.getPrice(pair);
    }
    const referencePrice = price ?? marketPrice.price;
    const requiredQuote = multiplyDecimals(amount, referencePrice);
    const balance = await client.getBalance(quote);
    const available = balance?.available ?? '0';
    if (compareDecimals(available, requiredQuote) < 0) {
      throw new HozamoValidationError(
        `Insufficient ${quote} balance: ${available} available, approximately ${requiredQuote} required`,
      );
    }
    stdout(
      `Balance check: ${available} ${quote} available; estimated principal ${requiredQuote} ${quote} (fees/slippage excluded)`,
    );
  }

  const summary = amountAsset === quote
    ? [
      side.toUpperCase(),
      pair,
      type.toUpperCase(),
      `using ${amount} ${quote}`,
    ].join(' ')
    : [
      side.toUpperCase(),
      amount,
      pair,
      type.toUpperCase(),
      price ? `@ ${price} ${quote}` : '',
    ].filter(Boolean).join(' ');
  stdout(`Exchange: ${client.displayName ?? client.exchange}`);
  stdout(`Order: ${summary}`);

  if (options['dryrun']) {
    stdout('Dry run complete: no order was submitted.');
    return;
  }

  if (!options.yes) {
    const approved = await confirm('Submit this order? [y/N] ');
    if (!approved) {
      stdout('Order cancelled; nothing was submitted.');
      return;
    }
  }

  const orderRequest = {
    pair,
    side,
    type,
    amount,
    price,
  };
  if (amountAsset !== undefined) {
    orderRequest.amountAsset = amountAsset;
  }

  const order = await client.createOrder(orderRequest);
  const id = order?.id ?? order?.order_id ?? order?.uuid ?? 'unknown';
  const orderState = String(order?.state ?? order?.status ?? '').toLowerCase();
  if (['rejected', 'cancel', 'cancelled', 'canceled'].includes(orderState)) {
    throw new HozamoValidationError(`Order was not accepted: id=${id}, state=${orderState}`);
  }
  const state = order?.state ? `, state=${order.state}` : '';
  stdout(`Order submitted successfully: id=${id}${state}`);
  return { id };
}

async function resolveBalancePercentOrder({
  client,
  options,
  pair,
  base,
  quote,
  type,
  side,
  price,
  marketPrice,
  buyReservePercent,
  stdout,
}) {
  const balancePercent = normalizeBalancePercent(options['balance-percent']);
  const marketInfo = await requireMarketInfo(client, pair);
  const balanceAsset = side === 'sell' ? base : quote;
  const balancePrecision = side === 'sell'
    ? marketInfo.basePrecision
    : marketInfo.quotePrecision;
  const balance = await client.getBalance(balanceAsset);
  const available = balance?.available ?? '0';
  const allocation = percentageOf(
    available,
    balancePercent,
    balancePrecision,
  );

  if (compareDecimals(allocation, '0') <= 0) {
    throw new HozamoValidationError(
      `${balancePercent}% of the available ${balanceAsset} balance rounds down to zero`,
    );
  }

  stdout(
    `Balance allocation: ${balancePercent}% of ${available} ${balanceAsset} = ` +
    `${allocation} ${balanceAsset}`,
  );

  if (side === 'sell') {
    assertMinimumAmount(allocation, marketInfo, base);
    return { amount: allocation, amountAsset: undefined, marketPrice };
  }

  const reservePercent = normalizeReservePercent(
    options['reserve-percent'] ??
    buyReservePercent ??
    DEFAULT_BUY_RESERVE_PERCENT,
  );
  const spendPercent = subtractDecimals('100', reservePercent);
  const budget = percentageOf(
    allocation,
    spendPercent,
    marketInfo.quotePrecision,
  );

  if (compareDecimals(budget, '0') <= 0) {
    throw new HozamoValidationError(
      `The ${quote} order budget rounds down to zero after applying the reserve`,
    );
  }

  stdout(
    `Buy reserve: ${reservePercent}% of the selected allocation; ` +
    `order budget ${budget} ${quote}`,
  );

  if (type === 'market' && marketInfo.marketBuyAmountAsset === 'quote') {
    stdout(
      `Market-buy amount: ${budget} ${quote} (quote-denominated by the exchange)`,
    );
    return { amount: budget, amountAsset: quote, marketPrice };
  }

  if (!price) {
    marketPrice = marketPrice ?? await client.getPrice(pair);
  }
  const referencePrice = price ?? marketPrice.price;
  const amount = divideDecimals(
    budget,
    referencePrice,
    marketInfo.basePrecision,
  );

  if (compareDecimals(amount, '0') <= 0) {
    throw new HozamoValidationError(
      `The calculated ${base} order amount rounds down to zero`,
    );
  }
  assertMinimumAmount(amount, marketInfo, base);
  stdout(
    `Calculated order amount: ${amount} ${base} using ` +
    `${referencePrice} ${quote} per ${base}`,
  );

  return { amount, amountAsset: undefined, marketPrice };
}

async function resolveReceiveSellOrder({
  client,
  options,
  pair,
  base,
  quote,
  price,
  marketPrice,
  stdout,
}) {
  const target = normalizePositiveDecimal(options.receive, 'receive');
  const marketInfo = await requireMarketInfo(client, pair);
  if (!price) {
    marketPrice = marketPrice ?? await client.getPrice(pair);
  }
  const referencePrice = price ?? marketPrice.price;
  const amount = divideDecimalsCeil(
    target,
    referencePrice,
    marketInfo.basePrecision,
  );

  if (compareDecimals(amount, '0') <= 0) {
    throw new HozamoValidationError(
      `The calculated ${base} order amount rounds to zero`,
    );
  }

  assertMinimumAmount(amount, marketInfo, base);
  const estimatedGross = multiplyDecimals(amount, referencePrice);
  const priceKind = price ? 'limit price' : 'last traded price';

  stdout(`Receive target: ${target} ${quote} gross`);
  stdout(
    `Calculated order amount: ${amount} ${base} using ${referencePrice} ` +
    `${quote} per ${base} (${priceKind}, rounded up to ` +
    `${marketInfo.basePrecision} decimal places)`,
  );
  stdout(
    `Estimated gross proceeds: ${estimatedGross} ${quote} ` +
    '(exchange fees and market-order slippage excluded)',
  );

  return { amount, marketPrice };
}

async function checkSellBalance(client, base, amount, stdout) {
  const balance = await client.getBalance(base);
  const available = balance?.available ?? '0';
  if (compareDecimals(available, amount) < 0) {
    throw new HozamoValidationError(
      `Insufficient ${base} balance: ${available} available, ` +
      `${amount} requested for this order`,
    );
  }
  stdout(`Balance check: ${available} ${base} available`);
}

async function requireMarketInfo(client, pair) {
  if (typeof client.getMarketInfo !== 'function') {
    throw new HozamoValidationError(
      'The selected exchange client does not provide market precision metadata',
    );
  }
  return client.getMarketInfo(pair);
}

function assertMinimumAmount(amount, marketInfo, base) {
  if (
    marketInfo.minAmount !== null &&
    marketInfo.minAmount !== undefined &&
    compareDecimals(amount, marketInfo.minAmount) < 0
  ) {
    const market = marketInfo.pair ?? marketInfo.market ?? 'selected';
    throw new HozamoValidationError(
      `Order amount ${amount} ${base} is below the ${market} market minimum ` +
      `of ${marketInfo.minAmount} ${base}`,
    );
  }
}

function normalizeBalancePercent(value) {
  const percent = normalizePositiveDecimal(value, 'balance-percent');
  if (compareDecimals(percent, '100') > 0) {
    throw new HozamoValidationError(
      'balance-percent must be greater than 0 and at most 100',
    );
  }
  return percent;
}

function normalizeReservePercent(value) {
  const percent = String(value).trim().replace(',', '.');
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(percent)) {
    throw new HozamoValidationError(
      'reserve-percent must be a decimal from 0 up to, but not including, 100',
    );
  }
  if (compareDecimals(percent, '100') >= 0) {
    throw new HozamoValidationError(
      'reserve-percent must be a decimal from 0 up to, but not including, 100',
    );
  }
  return percent;
}

function parseOptions(args) {
  const options = {};

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];

    if (argument === '-h') {
      options.help = true;
      continue;
    }

    if (!argument.startsWith('--')) {
      throw new HozamoValidationError(`Unexpected argument: ${argument}`);
    }

    const [rawName, inlineValue] = argument.slice(2).split(/=(.*)/s, 2);
    const name = rawName.trim();

    if (!name) {
      throw new HozamoValidationError('Invalid empty option');
    }

    if (Object.hasOwn(options, name)) {
      throw new HozamoValidationError(`Option --${name} was provided twice`);
    }

    if (BOOLEAN_OPTIONS.has(name)) {
      if (inlineValue !== undefined && !['true', 'false'].includes(inlineValue)) {
        throw new HozamoValidationError(
          `Boolean option --${name} accepts only true or false`,
        );
      }
      options[name] = inlineValue === undefined ? true : inlineValue === 'true';
      continue;
    }

    const value = inlineValue ?? args[index + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new HozamoValidationError(`Option --${name} requires a value`);
    }
    if (inlineValue === undefined) {
      index += 1;
    }
    options[name] = value;
  }

  return options;
}

function resolveSideOption(options) {
  if (options.side !== undefined && options.order !== undefined) {
    throw new HozamoValidationError(
      'Use either --side or the compatibility alias --order, not both',
    );
  }
  return options.side ?? options.order;
}

function normalizeChoice(value, name, allowed) {
  const normalized = String(value ?? '').trim().toLowerCase();
  if (!allowed.includes(normalized)) {
    throw new HozamoValidationError(
      `--${name} is required and must be one of: ${allowed.join(', ')}`,
    );
  }
  return normalized;
}

function normalizeDisplayPair(value) {
  requireOption(value, '--pair');
  const { base, quote } = splitPair(value);
  return `${base}-${quote}`;
}

function parseAssetList(value) {
  requireOption(value, '--coin');
  return String(value).split(',').map(normalizeAsset);
}

function requireOption(value, name) {
  if (value === undefined || String(value).trim() === '') {
    throw new HozamoValidationError(`${name} is required`);
  }
}

function assertKnownOptions(options, allowed) {
  const allowedSet = new Set(allowed);
  const unknown = Object.keys(options).find((name) => !allowedSet.has(name));
  if (unknown) {
    throw new HozamoValidationError(`Unknown option: --${unknown}`);
  }
}

function parseTimeout(value) {
  if (value === undefined || value === '') {
    return 15_000;
  }
  const timeout = Number(value);
  if (!Number.isInteger(timeout) || timeout <= 0) {
    throw new HozamoValidationError(
      'The configured timeout must be a positive integer',
    );
  }
  return timeout;
}

function loadEnvFile(path) {
  if (!existsSync(path)) {
    return {};
  }

  const result = {};
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) {
      continue;
    }
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[match[1]] = value;
  }
  return result;
}

async function defaultConfirm(question) {
  if (!processStdin.isTTY) {
    throw new HozamoValidationError(
      'Non-interactive order submission requires --yes',
    );
  }
  const readline = createInterface({ input: processStdin, output: processStdout });
  try {
    const answer = await readline.question(question);
    return ['y', 'yes'].includes(answer.trim().toLowerCase());
  } finally {
    readline.close();
  }
}

function formatPercent(percent) {
  return percent.startsWith('-') ? `${percent}%` : `+${percent}%`;
}

function formatAvailability(value) {
  if (value === true) {
    return 'ENABLED';
  }
  if (value === false) {
    return 'DISABLED';
  }
  return 'UNKNOWN';
}

function printTable(headers, rows, stdout) {
  const normalizedRows = [headers, ...rows].map((row) => (
    row.map((cell) => String(cell))
  ));
  const widths = headers.map((_, column) => Math.max(
    ...normalizedRows.map((row) => row[column]?.length ?? 0),
  ));

  for (const row of normalizedRows) {
    stdout(row.map((cell, column) => (
      cell.padEnd(widths[column])
    )).join('  ').trimEnd());
  }
}

function printCsv(headers, rows, stdout) {
  for (const row of [headers, ...rows]) {
    stdout(row.map(formatCsvCell).join(','));
  }
}

function formatCsvCell(value) {
  const cell = String(value);
  if (!/[",\r\n]/.test(cell)) {
    return cell;
  }
  return `"${cell.replaceAll('"', '""')}"`;
}

function formatCliError(error) {
  if (error instanceof HozamoApiError && error.code === 'CLOUDFLARE_BLOCKED') {
    const ray = error.rayId ? ` Cloudflare Ray ID: ${error.rayId}.` : '';
    return [
      'SafeTrade blocked the API request through Cloudflare (HTTP 403).',
      'This happened before SafeTrade processed the API call; it is not an API-key error.',
      `Try again from another network or contact SafeTrade support.${ray}`,
    ].join('\n');
  }
  return error?.message ?? String(error);
}

function helpText() {
  return `Hozamo ${VERSION} — multi-exchange spot trading CLI

Usage:
  ${CLI_INVOCATION} <command> [options]

Commands:
  price      Show the last traded price for a pair
  status     Show asset and network deposit/withdrawal status
  balance    Show total, available and locked balances
  stats      Show deposit, withdrawal and swap statistics
  treasury   Add, free, show or estimate the cost of a local reserve
  order      Validate and submit a market or limit order

Examples:
  ${CLI_INVOCATION} price --exchange coinex --pair BTC-USDT
  ${CLI_INVOCATION} status --exchange coinex --coin PEARL,USDT
  ${CLI_INVOCATION} balance --exchange coinex --coin QUAI,RVN
  ${CLI_INVOCATION} stats --exchange coinex --coin PEARL --days 30
  ${CLI_INVOCATION} stats --exchange coinex --coin PEARL --days 90 --group-by week
  ${CLI_INVOCATION} stats --exchange coinex --coin PEARL --days 30 --average-price
  ${CLI_INVOCATION} stats --exchange safetrade --coin PEARL --from 2026-08-01 --to 2026-08-31 --format csv
  ${CLI_INVOCATION} order --exchange coinex --type market --side sell --pair BTC-USDT --amount 0.001
  ${CLI_INVOCATION} order --exchange coinex --type market --side sell --pair BTC-USDT --balance-percent 100
  ${CLI_INVOCATION} order --exchange coinex --type market --side sell --pair BTC-USDT --receive 100 --dryrun
  ${CLI_INVOCATION} order --exchange coinex --type market --side buy --pair BTC-USDT --balance-percent 100 --dryrun
  ${CLI_INVOCATION} order --exchange coinex --type limit --side sell --pair BTC-USDT --amount 0.001 --price-percent 10
  ${CLI_INVOCATION} order --exchange coinex --type limit --side sell --pair BTC-USDT --amount 0.001 --price 60000 --dryrun

Run "${CLI_INVOCATION} <command> --help" for command-specific help.`;
}

function commandHelp(command) {
  const help = {
    treasury: `Usage:
  ${CLI_INVOCATION} treasury add --exchange safetrade --coin PEARL --amount 2
  ${CLI_INVOCATION} treasury free --exchange safetrade --coin PEARL --amount 1
  ${CLI_INVOCATION} treasury free --exchange safetrade --coin PEARL --amount-percentage 100
  ${CLI_INVOCATION} treasury show --exchange safetrade --coin PEARL
  ${CLI_INVOCATION} treasury cost --exchange safetrade --coin PEARL
  ${CLI_INVOCATION} treasury cost --exchange coinex --coin PEARL --format csv --decimals 8

Treasury is a local trading reserve, not an exchange transfer or staking product.
Add/free/show work offline. The reserve target may exceed available exchange funds.
Orders can spend only the available balance above this target. Each add invocation
adds once: cron controls the schedule. Free accepts exactly one amount selector.
Balances and the UTC ledger live in treasury.json beside Hozamo (project root
for Node). HOZAMO_TREASURY_FILE overrides this path. Back up this file and keep
it across upgrades. All orders spending a reserved coin respect this balance.

Cost prices each UTC day's net change (add - free - ignore) using your own
volume-weighted USDT trade price that day. Positive days add estimated cost;
negative days add estimated release revenue; zero-net days are omitted.
SUM: current cycle only; target, net cost (cost - revenue), net cost / target.
ADDED / RELEASED: separate quantities, estimated values and weighted prices.
Missing prices are N/A, never zero; a zero balance has no average price.
Cost reads authenticated exchange history without trading or changing the ledger.
Free/ignore do not prove a sale: revenue is estimated, not realized profit.
--format table|csv    Default: table; SUM, ADDED, RELEASED, then daily changes
--decimals 0..100     Price/value display precision, default 5 (rounded)
A cycle closes when the daily closing treasury balance reaches zero. The next
nonzero day starts a new cycle. Partial releases stay within their cycle.
Closed cycles show cost, revenue and estimated result separately; their result
never offsets the current cycle. Empty current treasury: zero cost, N/A average.
CSV adds SCOPE (CURRENT/CLOSED/CLOSED_TOTAL), FROM, TO and EST. RESULT USDT (GROSS).
No date filter: the full ledger is read to find cycle boundaries.`,
    price: `Usage: ${CLI_INVOCATION} price [--exchange safetrade|coinex] --pair BTC-USDT`,
    status: `Usage: ${CLI_INVOCATION} status [--exchange safetrade|coinex] --coin PEARL,USDT

Shows deposit/withdrawal availability for one or more comma-separated assets.
Network-specific rows are included when the exchange provides them.`,
    balance: `Usage: ${CLI_INVOCATION} balance [--exchange safetrade|coinex] --coin QUAI,RVN`,
    stats: `Usage: ${CLI_INVOCATION} stats [--exchange safetrade|coinex] --coin PEARL [period] [options]

Period (use exactly one form):
  --days 30             Current UTC day and the preceding 29 UTC days
  --from 2026-08-01     First UTC date, inclusive
  --to 2026-08-31       Last UTC date, inclusive; required with --from

Options:
  --format table        Aligned table output (default)
  --format csv          CSV written to stdout
  --group-by day        One row per UTC day (default)
  --group-by week       One row per ISO week (Monday to Sunday, UTC)
  --group-by month      One row per UTC calendar month
  --hide-zero-days      Omit output periods where every visible value is zero
  --hide-withdrawals    Do not include the withdrawal column
  --treasury            One treasury column: net change per period, current balance in SUM
  --deposits-by-source  Add one deposit column for each SafeTrade source address
  --average-price       Add the weighted average USDT sell price
  --average-price-decimals 5
                        Maximum decimal places in average prices (default: 5)

Only credited deposits and successful withdrawals are included. Swaps are
completed trades that spend the requested coin. Received amounts are gross and
are reported in separate columns for each received asset.

Grouping never expands the selected period. Partial weeks or months at the
--from/--to boundaries contain only dates inside that inclusive UTC range.

--deposits-by-source is supported by SafeTrade only. Known pool names are
resolved from the built-in and HOZAMO_DEPOSIT_SOURCES address books.

--average-price divides gross USDT received by the requested coin amount spent
in those USDT trades. Swaps into other assets do not affect the average.
--average-price-decimals accepts an integer from 0 to 100 and requires
--average-price.`,
    order: `Usage: ${CLI_INVOCATION} order --type market|limit --side buy|sell [options]

Options:
  --exchange coinex     Exchange (default: HOZAMO_EXCHANGE or safetrade)
  --pair BTC-USDT       Trading pair; required
  --amount 0.001        Exact base-asset amount
  --balance-percent 100 Percentage of available base (sell) or quote (buy)
  --receive 100         Target gross quote proceeds for a sell order
                        Use exactly one of --amount, --balance-percent or --receive
  --reserve-percent 0.5 Buy-side reserve used with --balance-percent
                        (default: HOZAMO_BUY_RESERVE_PERCENT or 0.5)
  --price 0.28          Exact limit price
  --price-percent 10    Limit price relative to last traded price
  --ignore-treasury     Spend protected funds; reset the spent coin's treasury
                        and log it after order acceptance (even with --yes)
  --dryrun              Validate without submitting
  --yes                 Skip the interactive confirmation
  --order sell          Compatibility alias for --side sell`,
  };
  if (!help[command]) {
    throw new HozamoValidationError(`Unknown command: ${command}`);
  }
  return help[command];
}
