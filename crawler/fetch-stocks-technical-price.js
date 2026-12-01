/**
 * Orchestrator: 先抓股票清單，再批次抓取今日價格
 * - 使用 TWSE 批次 API 一次查詢多檔，避免逐筆被封鎖
 * - 新股票（無 all.json）才逐筆抓歷史資料
 */
import { promises as fs } from 'fs';
import { resolve } from 'path';
import { getTargetStocks, batchProcess, isMainModule } from './config.js';
import { fetchStockList } from './stock-list.js';
import { fetchStockPrice, fetchTWTodayBatch, updateStockToday } from './stock-price.js';
import { generateMasterIndex } from './generate-master-index.js';

async function main() {
    await fetchStockList();

    const stocks = getTargetStocks();
    const sep = '='.repeat(60);

    // Phase 1: 分類 — 有歷史檔案 vs 需抓歷史
    const needHistory = [];
    const needTodayUpdate = [];

    for (const stock of stocks) {
        const allJsonPath = resolve('public/data', stock.id, 'all.json');
        try {
            await fs.access(allJsonPath);
            needTodayUpdate.push(stock);
        } catch {
            needHistory.push(stock);
        }
    }

    // Phase 2: 新股票 — 逐筆抓歷史資料（FinMind API）
    if (needHistory.length > 0) {
        console.log(`\n📥 需抓歷史資料: ${needHistory.length} 檔`);
        const histResults = await batchProcess(needHistory, 3, fetchStockPrice);
        histResults.forEach(({ logs }) => {
            console.log(sep);
            logs.forEach(line => console.log(line));
        });
    }

    // Phase 3: 批次抓取今日價格（TWSE 批次 API，每批 20 檔）
    if (needTodayUpdate.length > 0) {
        console.log(`\n📊 批次抓取今日價格: ${needTodayUpdate.length} 檔`);
        const todayMap = await fetchTWTodayBatch(needTodayUpdate);
        console.log(`✓ 共取得 ${todayMap.size} 檔今日資料`);

        // Phase 4: 使用預抓資料更新各股檔案
        const todayResults = await batchProcess(needTodayUpdate, 10, stock =>
            updateStockToday(stock, todayMap)
        );
        todayResults.forEach(({ logs }) => {
            console.log(sep);
            logs.forEach(line => console.log(line));
        });
    }

    console.log(sep);
    console.log('全部股票資料抓取完成！');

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
