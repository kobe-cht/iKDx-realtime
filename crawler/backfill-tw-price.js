/**
 * 一次性補抓腳本：台股歷史缺漏日補洞
 *
 * 背景：日常的 fetch-stocks-technical-price.js 對既有股票只用 TWSE 即時 API 抓「當天」
 * 資料，若某些交易日（例如 GitHub Actions 額度用盡的日子）沒跑到，那幾天的 K 線會永久
 * 缺漏。此腳本用 FinMind 的 TaiwanStockPrice 資料集，依指定日期區間把缺漏日補回各檔
 * all.json（依日期去重、排序後 merge），並重新產生期間檔案。
 *
 * 用法：
 *   node crawler/backfill-tw-price.js [startDate] [endDate]
 *   - startDate / endDate 可用 YYYY-MM-DD 或 YYYYMMDD；省略時預設補「2000-01-01 到今天」全歷史
 *   範例：
 *   node crawler/backfill-tw-price.js 2026-06-29 2026-06-30
 */
import axios from 'axios';
import dayjs from './lib/dayjs-lib.js';
import { getTargetStocks, batchProcess, isMainModule } from './config.js';
import { getStockPaths, readJsonSafe, saveJson, generatePeriodFiles } from './stock-price.js';

// FinMind token ??????????????? token ????????axios ??? undefined ???
const FINMIND_TOKEN = process.env.FINMIND_TOKEN || undefined;

/** 將 YYYYMMDD 或 YYYY-MM-DD 正規化為 YYYY-MM-DD（FinMind 需要的格式） */
function normalizeDate(input, fallback) {
    if (!input) return fallback;
    const digits = input.replace(/-/g, '');
    if (!/^\d{8}$/.test(digits)) {
        throw new Error(`日期格式錯誤：「${input}」，請用 YYYY-MM-DD 或 YYYYMMDD`);
    }
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

/**
 * 從 FinMind 抓取單檔台股指定日期區間的歷史資料
 * @returns {Array} [[YYYYMMDD, open, high, low, close, volume], ...]
 */
async function fetchTWRangeFromFinMind(stockId, startDate, endDate) {
    const res = await axios.get('https://api.finmindtrade.com/api/v4/data', {
        params: {
            dataset: 'TaiwanStockPrice',
            data_id: stockId,
            start_date: startDate,
            end_date: endDate,
            token: FINMIND_TOKEN,
        },
        timeout: 30000,
    });

    const data = res.data?.data;
    if (!Array.isArray(data) || data.length === 0) return [];

    return data.map(item => [
        item.date.replace(/-/g, ''),
        item.open,
        item.max,
        item.min,
        item.close,
        Math.round(Number(item.Trading_Volume) / 1000),
    ]);
}

/**
 * 補抓單檔股票：merge 缺漏日進 all.json（只新增不覆寫既有日期），重新產生期間檔案
 */
async function backfillStock(stock, startDate, endDate) {
    const logs = [];
    const { stockDir, allJsonPath } = getStockPaths(stock.id);

    const klineArr = await readJsonSafe(allJsonPath);
    if (klineArr.length === 0) {
        logs.push(
            `⚠ ${stock.id} 無 all.json，跳過（新股票請改用 fetch-stocks-technical-price.js）`
        );
        return { id: stock.id, name: stock.name, logs };
    }

    let rangeRows;
    try {
        rangeRows = await fetchTWRangeFromFinMind(stock.id, startDate, endDate);
    } catch (error) {
        logs.push(`✗ ${stock.id} FinMind 抓取失敗：${error.message}`);
        return { id: stock.id, name: stock.name, logs };
    }

    if (rangeRows.length === 0) {
        logs.push(`⚠ ${stock.id} 區間內無 FinMind 資料`);
        return { id: stock.id, name: stock.name, logs };
    }

    // 只補「既有檔案中不存在」的日期，避免覆寫已確認資料
    const existingDates = new Set(klineArr.map(row => row[0]));
    const added = [];
    for (const row of rangeRows) {
        if (!existingDates.has(row[0])) {
            klineArr.push(row);
            added.push(row[0]);
        }
    }

    if (added.length === 0) {
        logs.push(`✓ ${stock.id} 區間內無缺漏，無需補抓`);
        return { id: stock.id, name: stock.name, logs };
    }

    // 依日期（YYYYMMDD 字串可直接比較）排序後寫回
    klineArr.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    await saveJson(allJsonPath, klineArr);
    logs.push(`✓ ${stock.id} 補回 ${added.length} 天：${added.join(', ')}`);

    // 重新產生期間檔案，讓前端短期區間也能看到補回的資料
    await generatePeriodFiles(stockDir, klineArr, stock.id, logs);

    return { id: stock.id, name: stock.name, logs };
}

async function main() {
    const today = dayjs().format('YYYY-MM-DD');
    const defaultStart = '2000-01-01';

    const startDate = normalizeDate(process.argv[2], defaultStart);
    const endDate = normalizeDate(process.argv[3], today);

    const stocks = getTargetStocks();
    const sep = '='.repeat(60);

    console.log(`📥 台股歷史補洞：${startDate} ~ ${endDate}，共 ${stocks.length} 檔`);
    console.log(sep);

    // FinMind 有頻率限制，批次小一點、間隔長一點
    const results = await batchProcess(
        stocks,
        3,
        stock => backfillStock(stock, startDate, endDate),
        1500
    );

    results.forEach(({ logs }) => {
        logs.forEach(line => console.log(line));
    });

    console.log(sep);
    console.log('台股歷史補洞完成！');
}

if (isMainModule(import.meta.url)) {
    main();
}
