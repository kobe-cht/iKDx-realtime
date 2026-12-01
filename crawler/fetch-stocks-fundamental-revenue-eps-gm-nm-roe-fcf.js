/**
 * Orchestrator: 抓取股票基本面資料（EPS 和毛利率）
 * 僅抓取一般股票，排除 ETF
 * 支援 --slot 參數分批抓取：
 *   --slot 0 : 第 1/3 批
 *   --slot 1 : 第 2/3 批
 *   --slot 2 : 第 3/3 批
 *   無 --slot : 全部抓取
 */
import { getTargetStocks, isMainModule } from './config.js';
import { fetchStockEpsAndGrossMargin } from './stock-revenue-eps-gm-nm-roe-fcf.js';

const TOTAL_SLOTS = 3;

/**
 * 依 slot 索引切分股票清單
 * @param {Array} stocks - 全部股票
 * @param {number} slotIndex - 批次索引 (0, 1, 2)，-1 代表全部
 * @returns {Array} 該批次的股票
 */
function getSlotStocks(stocks, slotIndex) {
    if (slotIndex < 0) return stocks;
    const size = Math.ceil(stocks.length / TOTAL_SLOTS);
    const start = slotIndex * size;
    return stocks.slice(start, start + size);
}

async function main() {
    // 解析 --slot 參數
    const slotArgIdx = process.argv.indexOf('--slot');
    const slotIndex = slotArgIdx !== -1 ? parseInt(process.argv[slotArgIdx + 1], 10) : -1;

    const allStocks = getTargetStocks({ excludeETF: true });
    const stocks = getSlotStocks(allStocks, slotIndex);
    const sep = '='.repeat(60);

    const slotLabel = slotIndex >= 0 ? ` (批次 ${slotIndex + 1}/${TOTAL_SLOTS})` : '';
    console.log(`開始抓取 ${stocks.length}/${allStocks.length} 檔股票的基本面資料${slotLabel}...`);
    console.log(sep);

    const result = await fetchStockEpsAndGrossMargin(stocks);
    result.logs.forEach(line => console.log(line));

    console.log(sep);
    console.log('基本面資料抓取完成！');
}

if (isMainModule(import.meta.url)) {
    main();
}
