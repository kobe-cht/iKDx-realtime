/**
 * Orchestrator: 抓取匯率資料（FinMind TaiwanExchangeRate）
 * 儲存至 public/data/USD/all.json
 */
import fs from 'fs/promises';
import path from 'path';
import axios from 'axios';
import dayjs from './lib/dayjs-lib.js';
import { isMainModule } from './config.js';
import { generatePeriodFiles } from './stock-price.js';
import { generateMasterIndex } from './generate-master-index.js';

// FinMind token ??????????????? token ????????axios ??? undefined ???
const FINMIND_TOKEN = process.env.FINMIND_TOKEN || undefined;

/**
 * 取得美元匯率資料 (FinMind TaiwanExchangeRate)
 * @returns {Promise<Array>} 匯率紀錄陣列
 */
async function fetchExchangeRate() {
    const url = 'https://api.finmindtrade.com/api/v4/data';
    const params = {
        dataset: 'TaiwanExchangeRate',
        data_id: 'USD',
        start_date: dayjs().subtract(10, 'year').format('YYYY-MM-DD'),
        token: FINMIND_TOKEN,
    };
    const res = await axios.get(url, { params, timeout: 20000 });
    if (!res.data || !Array.isArray(res.data.data)) return [];

    // 轉換為與台股價格相同的陣列格式 [日期, 開盤, 高, 低, 收盤, 成交量]
    // 匯率每天只有一個價格，使用 cash_buy（銀行現金買入價）作為 OHLC
    // 將 open/high/low/close 都設為同一價格，確保 KDJ 計算正常
    return res.data.data.map(item => {
        const dateStr = dayjs(item.date).format('YYYYMMDD');
        const price = item.cash_buy || 0;
        return [dateStr, price, price, price, price, 0];
    });
}

/**
 * 儲存匯率資料
 * @param {string} id 匯率代碼
 * @param {Array} records 匯率紀錄
 */
async function saveExchangeRate(id, records) {
    const dir = path.resolve(process.cwd(), 'public/data', id);
    await fs.mkdir(dir, { recursive: true });
    // 儲存為壓縮格式（無縮排），與台股格式一致
    await fs.writeFile(path.resolve(dir, 'all.json'), JSON.stringify(records), 'utf8');

    // 產生期間檔（YYYYMMDD.json），讓前端可依 master index 做增量抓取，
    // 與台股/美股一致，不必每次都抓整包 all.json
    const logs = [];
    await generatePeriodFiles(dir, records, id, logs);
    logs.forEach(line => console.log(line));
}

/**
 * 主程式入口：抓取美元匯率資料
 */
async function main() {
    const sep = '='.repeat(60);

    console.log('開始抓取美元匯率資料...');
    console.log(sep);

    try {
        process.stdout.write('抓取 USD 匯率 ... ');
        const records = await fetchExchangeRate();
        if (records.length > 0) {
            await saveExchangeRate('USD', records);
            console.log(`完成 (${records.length} 筆)`);
        } else {
            console.log('無資料');
        }
    } catch (err) {
        console.log('失敗', err.message || err);
    }

    console.log(sep);
    console.log('美元匯率資料抓取完成！');

    // 收尾：重新產生 master index（前端唯一入口），納入本次新增的期間檔
    try {
        await generateMasterIndex();
    } catch (err) {
        console.error('⚠️  Master index 產生失敗（不影響資料抓取結果）:', err);
    }
}

if (isMainModule(import.meta.url)) {
    main();
}

export { fetchExchangeRate, saveExchangeRate };
