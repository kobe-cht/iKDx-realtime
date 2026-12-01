/**
 * Orchestrator: 抓取股票基本面資料（殖利率、PER、PBR）
 * 僅抓取一般股票，排除 ETF
 */
import { getTargetStocks, isMainModule } from './config.js';
import { fetchStockDyPerPbr } from './stock-dy-per-pbr.js';

async function main() {
    const stocks = getTargetStocks({ excludeETF: true });
    const sep = '='.repeat(60);

    console.log(`開始抓取 ${stocks.length} 檔股票的殖利率、PER、PBR資料...`);
    console.log(sep);

    const result = await fetchStockDyPerPbr(stocks);
    result.logs.forEach(line => console.log(line));

    console.log(sep);
    console.log('殖利率、PER、PBR資料抓取完成！');
}

if (isMainModule(import.meta.url)) {
    main();
}
