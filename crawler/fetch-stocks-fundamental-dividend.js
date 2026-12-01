import fs from 'fs/promises';
import path from 'path';
import axios from 'axios';
import dayjs from './lib/dayjs-lib.js';
import { getTargetStocks, isMainModule } from './config.js';

// FinMind token ??????????????? token ????????axios ??? undefined ???
const FINMIND_TOKEN = process.env.FINMIND_TOKEN || undefined;

/**
 * 判斷是否為債券 ETF（代碼結尾為 B，如 00679B、00937B）
 * 債券 ETF 需使用 TaiwanStockDividendResult dataset
 * @param {string} stockId 股票代碼
 * @returns {boolean}
 */
function isBondETF(stockId) {
    return /^\d+B$/i.test(stockId);
}

/**
 * 取得指定股票的配息資料 (FinMind)
 * - 一般股票：使用 TaiwanStockDividend dataset
 * - 債券 ETF（代碼結尾 B）：使用 TaiwanStockDividendResult dataset
 * @param {string} stockId 股票代碼
 * @returns {Promise<Array>} 配息紀錄陣列
 */
async function fetchDividendFor(stockId) {
    const url = 'https://api.finmindtrade.com/api/v4/data';
    const useDividendResult = isBondETF(stockId);
    const params = {
        dataset: useDividendResult ? 'TaiwanStockDividendResult' : 'TaiwanStockDividend',
        data_id: stockId,
        start_date: dayjs().subtract(10, 'year').format('YYYY-MM-DD'),
        token: FINMIND_TOKEN,
    };

    console.log(`[Dividend] 抓取 ${stockId}` + ` (dataset: ${params.dataset})...`);

    const res = await axios.get(url, { params, timeout: 20000 });
    if (!res.data || !Array.isArray(res.data.data)) return [];

    // 債券 ETF 使用不同的欄位對應
    if (useDividendResult) {
        return res.data.data
            .filter(
                item => item.stock_or_cache_dividend === '除息' && item.stock_and_cache_dividend > 0
            )
            .map(item => ({
                CashDividendPaymentDate: null,
                CashEarningsDistribution: item.stock_and_cache_dividend,
                CashExDividendTradingDate: item.date,
                StockEarningsDistribution: 0,
                StockExDividendTradingDate: '',
                date: item.date,
            }));
    }

    return res.data.data.map(item => ({
        CashDividendPaymentDate: item.CashDividendPaymentDate || null,
        CashEarningsDistribution: item.CashEarningsDistribution ?? item.CashDividend ?? null,
        CashExDividendTradingDate: item.CashExDividendTradingDate || null,
        StockEarningsDistribution: item.StockEarningsDistribution ?? 0,
        StockExDividendTradingDate: item.StockExDividendTradingDate || '',
        date: item.date || item.CashDividendPaymentDate || item.CashExDividendTradingDate || null,
    }));
}

async function saveDividend(stockId, records) {
    // 過濾掉現金股利為 0 或 0.0 且有除息日與發放日的資料
    // 原因：有些資料雖有日期但實際未配息，CashEarningsDistribution=0 應視為無效，不寫入 dividend.json
    const filtered = records.filter(r => {
        // 若有除息日與發放日，且現金股利為 0/0.0，則排除
        if (
            r.CashExDividendTradingDate &&
            r.CashDividendPaymentDate &&
            Number(r.CashEarningsDistribution) === 0
        ) {
            return false;
        }
        return true;
    });
    const dir = path.resolve(process.cwd(), 'public/data', stockId);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
        path.resolve(dir, 'dividend.json'),
        JSON.stringify(filtered, null, 2),
        'utf8'
    );
}

async function loadStockList() {
    try {
        const content = await fs.readFile(
            path.resolve(process.cwd(), 'public/data/stock_list.json'),
            'utf8'
        );
        return JSON.parse(content);
    } catch (_) {
        return [];
    }
}

/**
 * 主程式入口：一次性抓取所有股票配息資料，仿 orchestrator 寫法
 */
async function main() {
    const stocks = getTargetStocks();
    const sep = '='.repeat(60);

    console.log(`開始抓取 ${stocks.length} 檔股票的配息資料...`);
    console.log(sep);

    // 一次性抓取所有股票配息資料
    const result = await Promise.all(
        stocks.map(async s => {
            try {
                const records = await fetchDividendFor(s.id);
                if (records.length > 0) {
                    await saveDividend(s.id, records);
                    return `抓取 ${s.id} 完成 (${records.length} 筆)`;
                } else {
                    return `抓取 ${s.id} 無資料`;
                }
            } catch (err) {
                return `抓取 ${s.id} 失敗: ${err.message || err}`;
            }
        })
    );
    result.forEach(line => console.log(line));

    console.log(sep);
    console.log('配息資料抓取完成！');
}

if (isMainModule(import.meta.url)) {
    main();
}

export default { fetchDividendFor, saveDividend };
