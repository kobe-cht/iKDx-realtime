/**
 * Orchestrator: 抓取美股基本面資料（EPS、Dividend、ROE、PER）
 * 使用 Alpha Vantage API，支援多組 API Key 並行呼叫
 * 個股：抓取 EPS、Dividend、ROE、PER
 * ETF：僅抓取 Dividend（用於計算殖利率）
 *
 * 支援分時段抓取：透過環境變數 SLOT_INDEX 指定本次執行的時段
 *   SLOT_INDEX=0  → 半導體 9 檔
 *   SLOT_INDEX=1  → 雲端/AI/軟體 8 檔
 *   SLOT_INDEX=2  → 消費科技+金融+其他 11 檔
 *   SLOT_INDEX=3  → ETF 11 檔
 *   未設定        → 全部股票
 */
import { getUSTargetStocks, getUSETFStocks, getUSStockSlot, isMainModule } from './config.js';
import { fetchUSStockFundamental } from './us-stock-fundamental.js';

async function main() {
    // 取得個股和 ETF 清單
    const stocks = getUSTargetStocks();
    const etfs = getUSETFStocks();

    // 依環境變數決定本次抓取的時段
    const slotIndexEnv = process.env.SLOT_INDEX;
    const slotIndex = slotIndexEnv !== undefined ? parseInt(slotIndexEnv, 10) : -1;

    const allStocks = getUSStockSlot(slotIndex, stocks, etfs);

    const sep = '='.repeat(60);

    if (slotIndex >= 0) {
        console.log(`[時段 ${slotIndex}] 本次抓取 ${allStocks.length} 檔美股基本面資料...`);
    } else {
        console.log(`開始抓取 ${allStocks.length} 檔美股的基本面資料（全部時段）...`);
    }
    console.log(`  股票: ${allStocks.map(s => s.id).join(', ')}`);

    const result = await fetchUSStockFundamental(allStocks);
    result.logs.forEach(line => console.log(line));

    console.log(sep);
    console.log('美股基本面資料抓取完成！');
    console.log(
        `總計: EPS ${result.epsCount} 筆, PER ${result.perCount} 筆, Dividend ${result.dividendCount} 筆, ROE ${result.roeCount} 筆, FCF ${result.fcfCount} 筆, Revenue ${result.revenueCount} 筆, GrossMargin ${result.grossMarginCount} 筆, NetMargin ${result.netMarginCount} 筆`
    );
}

if (isMainModule(import.meta.url)) {
    main();
}
