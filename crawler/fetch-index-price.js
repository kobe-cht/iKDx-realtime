/**
 * 抓取市場指數價格（加權指數 TAIEX、S&P 500、費城半導體 SOX）
 * 使用 Yahoo Finance API，儲存格式與其它爬蟲一致
 */
import dayjs from './lib/dayjs-lib.js';
import axios from 'axios';
import { promises as fs } from 'fs';
import { resolve } from 'path';
import { generatePeriodFiles } from './stock-price.js';
import { generateMasterIndex } from './generate-master-index.js';

// 指數清單：id 為本地資料夾名稱，symbol 為 Yahoo Finance 符號
// shiftNextDay：美股指數交易日需 +1 天（對齊台灣日期，與美股個股一致）；加權指數本身就是台灣交易日，不可偏移
// finalAfterTaipei：當天 K 棒在這個台灣時間（HHmm）前不寫入。Yahoo 加權指數當天收盤價在 13:37 仍是暫時值，
//   13:57 才定案（實測差百點）；前端增量更新不會修正已存的舊列，暫時值會永久留在裝置上
const INDEX_LIST = [
    {
        id: 'TAIEX',
        symbol: '%5ETWII',
        name: '加權指數',
        shiftNextDay: false,
        finalAfterTaipei: '1350',
    },
    { id: 'SP500', symbol: '%5EGSPC', name: 'S&P 500', shiftNextDay: true },
    { id: 'SOX', symbol: '%5ESOX', name: '費城半導體', shiftNextDay: true },
];

const rootDir = process.cwd();

/**
 * 從 Yahoo Finance 抓取指數歷史價格
 * @param {Object} index - { id, symbol, name }
 */
async function fetchIndexPrice(index) {
    const logs = [];
    const stockDir = resolve(rootDir, 'public/data', index.id);
    const allJsonPath = resolve(stockDir, 'all.json');

    await fs.mkdir(stockDir, { recursive: true });

    try {
        logs.push(`抓取 ${index.id} (${index.name}) 指數資料...`);

        // Yahoo Finance API：從 2012-01-01 至今
        const period1 = 1325376000;
        const period2 = dayjs().unix();
        const url =
            `https://query1.finance.yahoo.com/v8/finance/chart/${index.symbol}` +
            `?period1=${period1}&period2=${period2}&interval=1d&events=history`;

        const res = await axios.get(url, {
            timeout: 30000,
            headers: {
                'User-Agent':
                    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
                    'AppleWebKit/537.36 (KHTML, like Gecko) ' +
                    'Chrome/124.0.0.0 Safari/537.36',
            },
        });

        const chart = res.data?.chart?.result?.[0];
        if (!chart) {
            logs.push(`⚠ ${index.id} 無資料`);
            return { id: index.id, logs };
        }

        const { timestamp = [], indicators } = chart;
        const { open, high, low, close, volume } = indicators?.quote?.[0] || {};

        const klineArr = timestamp
            .map((ts, i) => {
                if (close[i] == null) return null;
                const tradeDay = dayjs.unix(ts).utc();
                const dateStr = (index.shiftNextDay ? tradeDay.add(1, 'day') : tradeDay).format(
                    'YYYYMMDD'
                );
                const nowTaipei = dayjs().utc().add(8, 'hour');
                if (
                    index.finalAfterTaipei &&
                    dateStr === nowTaipei.format('YYYYMMDD') &&
                    nowTaipei.format('HHmm') < index.finalAfterTaipei
                ) {
                    logs.push(`⏭ ${index.id} ${dateStr} 當日 K 棒尚未定案，不寫入`);
                    return null;
                }
                return [
                    dateStr,
                    +(open[i] ?? 0).toFixed(2),
                    +(high[i] ?? 0).toFixed(2),
                    +(low[i] ?? 0).toFixed(2),
                    +(close[i] ?? 0).toFixed(2),
                    Math.round((volume[i] ?? 0) / 1000),
                ];
            })
            .filter(Boolean);

        if (klineArr.length > 0) {
            // 依日期去重
            const dateMap = new Map();
            klineArr.forEach(row => dateMap.set(row[0], row));
            const dedupedArr = Array.from(dateMap.values());

            await fs.writeFile(allJsonPath, JSON.stringify(dedupedArr), 'utf8');
            logs.push(`✓ ${index.id} 指數資料已儲存 (${dedupedArr.length} 筆)`);

            // 產生期間檔（YYYYMMDD.json），讓前端可依 master index 做增量抓取，
            // 與台股/美股一致，不必每次都抓整包 all.json
            await generatePeriodFiles(stockDir, dedupedArr, index.id, logs);
        } else {
            logs.push(`⚠ ${index.id} 無有效資料`);
        }
    } catch (error) {
        logs.push(`✗ ${index.id} 抓取失敗: ${error.message}`);
    }

    return { id: index.id, logs };
}

/**
 * 主程式：逐一抓取所有指數
 */
async function main() {
    const sep = '='.repeat(60);
    for (const index of INDEX_LIST) {
        const result = await fetchIndexPrice(index);
        console.log(sep);
        result.logs.forEach(line => console.log(line));
    }
    console.log(sep);
    console.log('所有指數資料抓取完成！');

    // 收尾：重新產生 master index（前端唯一入口），納入本次新增的期間檔
    try {
        await generateMasterIndex();
    } catch (err) {
        console.error('⚠️  Master index 產生失敗（不影響資料抓取結果）:', err);
    }
}

main();
