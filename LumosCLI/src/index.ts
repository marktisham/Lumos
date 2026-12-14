#!/usr/bin/env node

/*
 * Copyright 2026 Mark Isham
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { Conductor, SCHClient, AccountImport, DataAccess, Order, OrderActionSellShort, OrderActionBuyToCover, Trade, TradeRollup, AccountRollup, Quote, OrderActionBuy, OrderActionSell, Account, ETClient, PlaceOrderDetail, PreviewOrderResponse, AccountRollupBackfill, BrokerCaller, LogHelper, TransactionImport, TradeHistoryRebuild, TradeRebuildReport, SymbolTransferHistoryBackfill, SymbolTransferBackfillReport, DataHealthCheck, installConsoleRedaction } from 'lumostrade';
import { ETClientExtended } from 'lumostrade/dist/Brokers/ETrade/ETClientExtended';

// Mask credentials in console output, including raw broker API errors
installConsoleRedaction();
import { OptionExpectedMove } from 'lumostrade';
import { SimulateQuotes } from 'lumostrade/dist/Brokers/Simulator/SimulateQuotes';

// Helper constants and functions for ad-hoc testing
const AAPL_SYMBOL = 'AAPL';
const MOCK_ACCOUNT_ID = 42;
const mockAccount = () => ({ AccountID: MOCK_ACCOUNT_ID } as any);
const mockQuote = (price: number) => new Quote(0, MOCK_ACCOUNT_ID, AAPL_SYMBOL, price, new Date());

const formatAmount = (value: number | null): string => value == null ? 'n/a' : value.toFixed(2);

function printRebuildReport(report: TradeRebuildReport): void {
  const changes = [...report.Changes].sort((a, b) =>
    Math.abs((b.TotalGainAfter ?? 0) - (b.TotalGainBefore ?? 0)) + b.DailyPeriodGainShift -
    (Math.abs((a.TotalGainAfter ?? 0) - (a.TotalGainBefore ?? 0)) + a.DailyPeriodGainShift));

  console.log('');
  console.log(report.Applied ? '=== Trade rebuild APPLIED ===' : '=== Trade rebuild DRY RUN (nothing written) ===');
  console.log(`Trades examined: ${report.TradesExamined}, trades changed: ${report.TradesChanged} (total gain changed on ${report.TradesWithTotalGainChanged})`);
  console.log(`History rows examined: ${report.HistoryRowsExamined}, history rows changed: ${report.HistoryRowsChanged}`);

  console.log('');
  console.log('Account | TradeID | Symbol | State  | Total gain before -> after | Realized before -> after | History rows changed | Daily period gain shift');
  const material = changes.filter(c => c.TotalGainChanged || c.HistoryRowsChanged > 0);
  for (const c of material) {
    console.log(`${c.AccountID} | ${c.TradeID} | ${c.Symbol} | ${c.Closed ? 'closed' : 'open'} | ${formatAmount(c.TotalGainBefore)} -> ${formatAmount(c.TotalGainAfter)} | ${formatAmount(c.RealizedGainBefore)} -> ${formatAmount(c.RealizedGainAfter)} | ${c.HistoryRowsChanged} of ${c.HistoryRows} | ${formatAmount(c.DailyPeriodGainShift)}`);
  }

  if (material.length < changes.length) {
    console.log('');
    console.log(`${changes.length - material.length} more trades only have supporting fields filled in (realized gain, average entry and exit price); their total gain and history are unchanged.`);
  }

  if (report.Skipped.length > 0) {
    console.log('');
    console.log(`Skipped ${report.Skipped.length} trades (left untouched):`);
    for (const s of report.Skipped) {
      console.log(`${s.AccountID} | ${s.TradeID} | ${s.Symbol} | ${s.Reason}`);
    }
  }
}

// Restate trades and trade history from their orders. Dry run unless --apply is passed.
// Usage: rebuild-trades [--apply] [--account=<AccountID>]
async function rebuildTrades(args: string[]): Promise<void> {
  const apply = args.includes('--apply');
  const accountArg = args.find(a => a.startsWith('--account='));
  const accountId = accountArg ? parseInt(accountArg.substring('--account='.length), 10) : null;
  if (accountArg && (accountId == null || isNaN(accountId))) {
    throw new Error(`Invalid account: ${accountArg}`);
  }

  const report = await TradeHistoryRebuild.Rebuild(apply, accountId);
  printRebuildReport(report);
}

function printSymbolTransferReport(report: SymbolTransferBackfillReport): void {
  console.log('');
  console.log(report.Applied ? '=== Symbol transfer backfill APPLIED ===' : '=== Symbol transfer backfill DRY RUN (nothing written) ===');
  console.log('Account | OrderID | TxID | Date | Symbol | Transfer amount | Status');
  for (const e of report.Entries) {
    const status = e.AlreadyRecorded ? 'already recorded' : (report.Applied ? 'recorded' : 'would record');
    console.log(`${e.AccountID} ${e.AccountName} | ${e.OrderID} | ${e.BrokerTransactionID} | ${e.Date.toISOString()} | ${e.Symbol} | ${formatAmount(e.Amount)} | ${status}`);
  }
  console.log('');
  for (const b of report.Backfills) {
    console.log(`${report.Applied ? 'Recalculated' : 'Would recalculate'} rollups for ${b.AccountID} ${b.AccountName} from ${b.FromDate.toISOString().substring(0, 10)}`);
  }
  if (report.Backfills.length === 0) {
    console.log('Nothing to record.');
  }
}

// Record symbol transfers imported before they were tracked in account history, then recalculate the
// affected account rollups. Dry run unless --apply is passed.
// Usage: backfill-symbol-transfers [--apply] [--account=<AccountID>]
async function backfillSymbolTransfers(args: string[]): Promise<void> {
  const apply = args.includes('--apply');
  const accountArg = args.find(a => a.startsWith('--account='));
  const accountId = accountArg ? parseInt(accountArg.substring('--account='.length), 10) : null;
  if (accountArg && (accountId == null || isNaN(accountId))) {
    throw new Error(`Invalid account: ${accountArg}`);
  }

  const report = await SymbolTransferHistoryBackfill.Backfill(apply, accountId);
  printSymbolTransferReport(report);
}

// Run the data health check and print what it finds. Read-only.
// Usage: data-check
async function dataCheck(): Promise<void> {
  const report = DataHealthCheck.FormatIssues(await DataHealthCheck.Run());
  console.log(report ?? 'No data issues found.');
}

// List orders left out of trade results (IncompleteTrade), by account and symbol, most recent first. Read-only.
// Usage: incomplete-trades [--account=<AccountID>]
async function incompleteTrades(args: string[]): Promise<void> {
  const accountArg = args.find(a => a.startsWith('--account='));
  const accountId = accountArg ? parseInt(accountArg.substring('--account='.length), 10) : null;
  if (accountArg && (accountId == null || isNaN(accountId))) {
    throw new Error(`Invalid account: ${accountArg}`);
  }
  const rows = await DataHealthCheck.GetIncompleteTrades(accountId);
  console.log('Orders left out of trade results, usually a position held from before the order history starts.');
  console.log('Net cash is money from sales minus money spent on buys; it is a gain only when net shares are 0.');
  console.log('');
  console.log('Account | Symbol | Orders | First | Latest | Net shares | Net cash');
  for (const r of rows) {
    console.log(`${r.AccountID} ${r.AccountName} | ${r.Symbol} | ${r.Orders} | ${r.FirstExecuted.toISOString().substring(0, 10)} | ` +
      `${r.LastExecuted.toISOString().substring(0, 10)} | ${r.NetQuantity.toFixed(2)} | ${formatAmount(r.NetCash)}`);
  }
  if (rows.length === 0) {
    console.log('None.');
  }
}

async function main() {

  const [command, ...args] = process.argv.slice(2);
  if (command === 'rebuild-trades') {
    await rebuildTrades(args);
    process.exit(0);
  }
  if (command === 'data-check') {
    await dataCheck();
    process.exit(0);
  }
  if (command === 'incomplete-trades') {
    await incompleteTrades(args);
    process.exit(0);
  }
  if (command === 'backfill-symbol-transfers') {
    await backfillSymbolTransfers(args);
    process.exit(0);
  }

  // 
  // Use this CLI for ad-hoc testing of various LumosTrade functions
  //

  await Conductor.RefreshTheWorld();
  process.exit(0);
}

if (require.main === module) {
  main();
}
