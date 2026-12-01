/**
 * 爬蟲共用設定檔
 * 集中管理目標股票清單與共用工具函式
 */
import { fileURLToPath } from 'url';
import fs from 'fs';
import path from 'path';
import {
    TARGET_STOCK_IDS,
    US_STOCK_IDS,
    US_ETF_IDS,
    US_STOCK_SLOT_IDS,
    US_ETF_SLOT_IDS,
} from './lib/stock-ids.js';

// 台股與美股 ID 清單由 src/configs/stock-ids.js 統一維護，此處直接再匯出供外部使用
export { TARGET_STOCK_IDS };
// 維持原有 API 命名以兼容其他 import
export {
    US_STOCK_IDS as TARGET_US_STOCK_IDS,
    US_ETF_IDS as TARGET_US_ETF_IDS,
    US_STOCK_SLOT_IDS,
    US_ETF_SLOT_IDS,
};

/**
 * 依時段索引取得要抓取的美股清單（個股 + ETF）
 * @param {number} slotIndex - 時段索引（0, 1, 2），-1 代表全部
 * @param {Array} allStocks - 全部個股清單
 * @param {Array} allEtfs - 全部 ETF 清單
 * @returns {Array} 該時段應抓取的股票清單
 */
export function getUSStockSlot(slotIndex, allStocks, allEtfs) {
    if (slotIndex < 0) {
        return [...allStocks, ...allEtfs];
    }

    const stockIds = new Set(US_STOCK_SLOT_IDS[slotIndex] ?? []);
    const etfIds = new Set(US_ETF_SLOT_IDS[slotIndex] ?? []);

    const stocks = allStocks.filter(s => stockIds.has(s.id));
    const etfs = allEtfs.filter(s => etfIds.has(s.id));

    return [...stocks, ...etfs];
}

// 取得專案根目錄
const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '../');

/**
 * 讀取股票清單並過濾目標股票
 * @param {Object} options - 設定選項
 * @param {boolean} options.excludeETF - 是否排除 ETF（以 '00' 開頭的股票）
 * @returns {Array} 過濾後的股票清單
 */
export function getTargetStocks({ excludeETF = false } = {}) {
    const stockListPath = path.resolve(ROOT_DIR, 'public/data/stock_list.json');
    const stocksData = JSON.parse(fs.readFileSync(stockListPath, 'utf8'));

    // 過濾目標股票並去重（TARGET_STOCK_IDS 已是 Set，直接使用）
    let stocks = stocksData.filter(stock => TARGET_STOCK_IDS.has(stock.id));
    stocks = [...new Map(stocks.map(s => [s.id, s])).values()];

    // 若需排除 ETF
    if (excludeETF) {
        stocks = stocks.filter(s => !s.id.startsWith('00'));
    }

    return stocks;
}

/**
 * 延遲函式
 * @param {number} ms - 毫秒數
 */
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * 批次處理陣列
 * @param {Array} items - 待處理項目
 * @param {number} batchSize - 每批數量
 * @param {Function} handler - 處理函式，接收單一項目
 * @param {number} delayMs - 每批間隔毫秒數
 * @returns {Promise<Array>} 所有結果
 */
export async function batchProcess(items, batchSize, handler, delayMs = 500) {
    const results = [];
    for (let i = 0; i < items.length; i += batchSize) {
        const batch = items.slice(i, i + batchSize);
        const batchResults = await Promise.all(batch.map(handler));
        results.push(...batchResults);

        if (i + batchSize < items.length) {
            await sleep(delayMs);
        }
    }
    return results;
}

/**
 * 判斷是否為直接執行（非被 import）
 * @param {string} metaUrl - import.meta.url
 * @returns {boolean}
 */
export function isMainModule(metaUrl) {
    return process.argv[1] === fileURLToPath(metaUrl);
}

/**
 * 讀取美股清單並過濾目標股票（個股）
 * @param {Object} options - 設定選項
 * @param {boolean} options.excludeETF - 是否排除 ETF（type 為 'us_etf' 的股票）
 * @returns {Array} 過濾後的美股清單
 */
export function getUSTargetStocks({ excludeETF = false } = {}) {
    const usStockListPath = path.resolve(ROOT_DIR, 'public/data/us_stock_list.json');
    const usStocksData = JSON.parse(fs.readFileSync(usStockListPath, 'utf8'));

    // 過濾目標美股並去重（US_STOCK_IDS 為個股陣列，不含 ETF）
    const targetSet = new Set(US_STOCK_IDS);
    let stocks = usStocksData.filter(stock => targetSet.has(stock.id));
    stocks = [...new Map(stocks.map(s => [s.id, s])).values()];

    // 若需排除 ETF
    if (excludeETF) {
        stocks = stocks.filter(s => s.type !== 'us_etf');
    }

    return stocks;
}

/**
 * 讀取美股 ETF 清單
 * @returns {Array} 美股 ETF 清單
 */
export function getUSETFStocks() {
    const usStockListPath = path.resolve(ROOT_DIR, 'public/data/us_stock_list.json');
    const usStocksData = JSON.parse(fs.readFileSync(usStockListPath, 'utf8'));

    // 過濾目標美股 ETF 並去重（US_ETF_IDS 為 ETF 陣列）
    const targetSet = new Set(US_ETF_IDS);
    let stocks = usStocksData.filter(stock => targetSet.has(stock.id));
    stocks = [...new Map(stocks.map(s => [s.id, s])).values()];

    return stocks;
}
