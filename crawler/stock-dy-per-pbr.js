import dayjs from './lib/dayjs-lib.js';
import axios from 'axios';
import { promises as fs } from 'fs';
import { resolve } from 'path';

/**
 * 抓取所有股票的 殖利率、PER、PBR 資料
 * @param {Array} stocks - 股票列表
 * @returns {Promise<Object>} 包含各指標的處理結果
 */
export async function fetchStockDyPerPbr(stocks) {
    const logs = [];
    let dyCount = 0,
        perCount = 0,
        pbrCount = 0;

    for (const stock of stocks) {
        try {
            logs.push(`開始抓取 ${stock.id} (${stock.name}) 的殖利率/PER/PBR...`);
            const startDate = dayjs().subtract(10, 'year').format('YYYY-MM-DD');
            const url = 'https://api.finmindtrade.com/api/v4/data';
            const params = {
                dataset: 'TaiwanStockPER',
                data_id: stock.id,
                start_date: startDate,
                token: process.env.FINMIND_TOKEN || undefined,
            };

            const res = await axios.get(url, { params });
            if (res.data && Array.isArray(res.data.data) && res.data.data.length > 0) {
                const rootDir = process.cwd();
                const stockDir = resolve(rootDir, 'public/data', stock.id);
                await fs.mkdir(stockDir, { recursive: true });

                // 依序整理三個指標
                const dyArr = [];
                const perArr = [];
                const pbrArr = [];
                for (const item of res.data.data) {
                    const date = item.date;
                    if (item.dividend_yield !== undefined) dyArr.push([date, item.dividend_yield]);
                    if (item.PER !== undefined) perArr.push([date, item.PER]);
                    if (item.PBR !== undefined) pbrArr.push([date, item.PBR]);
                }

                if (dyArr.length > 0) {
                    await fs.writeFile(
                        resolve(stockDir, 'dividend_yield.json'),
                        JSON.stringify(dyArr),
                        'utf8'
                    );
                    dyCount++;
                    logs.push(`✓ ${stock.id} 殖利率已儲存 (${dyArr.length} 筆)`);
                }
                if (perArr.length > 0) {
                    await fs.writeFile(
                        resolve(stockDir, 'per.json'),
                        JSON.stringify(perArr),
                        'utf8'
                    );
                    perCount++;
                    logs.push(`✓ ${stock.id} PER 已儲存 (${perArr.length} 筆)`);
                }
                if (pbrArr.length > 0) {
                    await fs.writeFile(
                        resolve(stockDir, 'pbr.json'),
                        JSON.stringify(pbrArr),
                        'utf8'
                    );
                    pbrCount++;
                    logs.push(`✓ ${stock.id} PBR 已儲存 (${pbrArr.length} 筆)`);
                }
            } else {
                logs.push(`⚠ ${stock.id} 無資料`);
            }
        } catch (error) {
            let detail = '';
            if (error.response && error.response.data) {
                detail = `\nFinMind 回應: ${JSON.stringify(error.response.data, null, 2)}`;
            }
            logs.push(`✗ 抓取 ${stock.id} 失敗: ${error.message}${detail}`);
        }
        await new Promise(resolve => setTimeout(resolve, 100));
    }

    logs.push(`\n總計: ${dyCount} 殖利率, ${perCount} PER, ${pbrCount} PBR`);
    return { dyCount, perCount, pbrCount, logs };
}
