#!/usr/bin/env node
/**
 * backfill-us-revenue.cjs
 *
 * 一次性回補美股季度營收 / 毛利率 / 淨利率 三檔資料。
 *
 * 用途：新爬蟲欄位（revenue / gross_margin / net_margin）首次上線時，
 *      不等 GH Actions cron，本機直接把 33 檔全跑一次。
 *
 * 資料來源：Alpha Vantage INCOME_STATEMENT（主）＋ yfinance（備援）
 * 產出：public/data/<SYMBOL>/{revenue,gross_margin,net_margin}.json
 * 合併策略：沿用 mergeSeriesData —— 只補新日期、不覆寫舊值
 *
 * 用法：
 *   node crawler/tools/backfill-us-revenue.cjs                      # 全部個股（不含 ETF）
 *   node crawler/tools/backfill-us-revenue.cjs --only AAPL,NVDA     # 只跑指定股票
 *   node crawler/tools/backfill-us-revenue.cjs --dry-run            # 不寫檔，只印會抓什麼
 */

const path = require('path');

function parseArgs(argv) {
    const args = { only: null, dryRun: false };
    for (let i = 2; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--only') {
            args.only = (argv[++i] || '')
                .split(',')
                .map(s => s.trim().toUpperCase())
                .filter(Boolean);
        } else if (a.startsWith('--only=')) {
            args.only = a
                .slice('--only='.length)
                .split(',')
                .map(s => s.trim().toUpperCase())
                .filter(Boolean);
        } else if (a === '--dry-run') {
            args.dryRun = true;
        } else if (a === '-h' || a === '--help') {
            console.log(
                [
                    '用法：node crawler/tools/backfill-us-revenue.cjs [--only AAPL,NVDA] [--dry-run]',
                    '  --only <syms>   逗號分隔的股票代碼清單（大寫）',
                    '  --dry-run       不呼叫 API 也不寫檔，只列印計畫',
                ].join('\n')
            );
            process.exit(0);
        } else {
            console.error(`未知參數：${a}`);
            process.exit(1);
        }
    }
    return args;
}

async function main() {
    const args = parseArgs(process.argv);

    // 兩支模組皆為 ESM，透過動態 import() 載入
    const configModule = await import('../config.js');
    const usModule = await import('../us-stock-fundamental.js');

    const stocks = configModule.getUSTargetStocks({ excludeETF: true });

    let targets = stocks;
    if (args.only) {
        const set = new Set(args.only);
        targets = stocks.filter(s => set.has(s.id.toUpperCase()));
        const missing = args.only.filter(id => !stocks.some(s => s.id.toUpperCase() === id));
        if (missing.length) {
            console.warn(`⚠️ 找不到以下股票（將略過）：${missing.join(', ')}`);
        }
    }

    if (!targets.length) {
        console.error('❌ 沒有可回補的股票');
        process.exit(1);
    }

    console.log('='.repeat(60));
    console.log(`即將回補 ${targets.length} 檔美股 revenue / gross_margin / net_margin：`);
    console.log(`  ${targets.map(s => s.id).join(', ')}`);
    console.log(`資料目錄：${path.resolve(process.cwd(), 'public/data')}`);
    if (args.dryRun) {
        console.log('（--dry-run 模式，不會呼叫 API 也不會寫檔）');
        process.exit(0);
    }
    console.log('='.repeat(60));

    // 直接使用 fetchUSStockFundamental()：它已內建三檔合併寫入邏輯
    // （只是我們這裡也會順便更新 eps/per/dividend/roe/fcf，畢竟同一支腳本）
    // 若要「只寫 revenue/gross_margin/net_margin」，需另外抽公用函式；
    // 目前選擇沿用同一支腳本，避免資料版本分歧。
    const result = await usModule.fetchUSStockFundamental(targets);

    result.logs.forEach(line => console.log(line));

    console.log('='.repeat(60));
    console.log('回補完成！');
    console.log(
        `Revenue ${result.revenueCount} 筆, GrossMargin ${result.grossMarginCount} 筆, NetMargin ${result.netMarginCount} 筆`
    );
    console.log(
        `（附帶更新: EPS ${result.epsCount}, PER ${result.perCount}, Dividend ${result.dividendCount}, ROE ${result.roeCount}, FCF ${result.fcfCount}）`
    );
}

main().catch(err => {
    console.error('❌ 執行失敗：', err);
    process.exit(1);
});
