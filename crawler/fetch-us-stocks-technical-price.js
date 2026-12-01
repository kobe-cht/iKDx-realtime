/**
 * Orchestrator: 抓取美股價格資料
 * 使用 Yahoo Finance API 抓取美股清單中的所有股票
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { batchProcess, isMainModule } from './config.js';
import { fetchUSStockPrice } from './stock-price.js';
import { generateMasterIndex } from './generate-master-index.js';

// 讀取美股清單
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const usStockListPath = path.resolve(__dirname, '../public/data/us_stock_list.json');
const US_STOCKS = JSON.parse(fs.readFileSync(usStockListPath, 'utf8'));

async function main() {
    const sep = '='.repeat(60);

    console.log(`開始抓取 ${US_STOCKS.length} 檔美股的價格資料...`);
    console.log(sep);

    const results = await batchProcess(US_STOCKS, 3, fetchUSStockPrice);

    // 輸出日誌
    results.forEach(({ logs }) => {
        console.log(sep);
        logs.forEach(line => console.log(line));
    });

    console.log(sep);
    console.log('全部美股資料抓取完成！');

    // 收尾：重新產生 master index（前端唯一入口）
    try {
        await generateMasterIndex();
    } catch (err) {
        console.error('⚠️  Master index 產生失敗（不影響資料抓取結果）:', err);
    }
}

if (isMainModule(import.meta.url)) {
    main();
}
