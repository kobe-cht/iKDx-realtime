/**
 * 抓取基金配息模組（fund_dividend 類型）
 * 可被其他模組匯入，或直接以 node 執行
 */
import axios from 'axios';
import { promises as fs } from 'fs';
import path from 'path';
import dayjs from './lib/dayjs-lib.js';
import { isMainModule } from './config.js';

// 儲存配息資料到 data/{$id}/dividend.json
async function saveDividend(id, records) {
    const dir = path.resolve(process.cwd(), 'public/data', id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.resolve(dir, 'dividend.json'), JSON.stringify(records), 'utf8');
}

const funds = [
    // === 境內配息基金 ===
    {
        id: 'F00001EM6G',
        name: '元大2至10年投資級企業債券基金',
        url: 'https://www.moneydj.com/funddj/ya/funddividend.djhtm?a=ACYT175',
        type: 'fund_dividend',
    },
    {
        id: 'ACYT153',
        name: '元大台灣高股息ETF連結基金',
        url: 'https://www.moneydj.com/funddj/ya/funddividend.djhtm?a=ACYT153',
        type: 'fund_dividend',
    },
    {
        id: 'ACCA278',
        name: '群益台灣高息ETF-B(台幣)',
        url: 'https://www.moneydj.com/funddj/ya/funddividend.djhtm?a=ACCA278',
        type: 'fund_dividend',
    },
    // === 境外配息基金 ===
    {
        id: 'ALZ60',
        name: '聯博全球高收益基金AT(美元)',
        url: 'https://www.moneydj.com/funddj/yp/funddividend.djhtm?a=ALZ60',
        type: 'fund_dividend',
    },
    {
        id: 'FLZ92',
        name: '富坦穩定月收益美元A(Mdis)',
        url: 'https://www.moneydj.com/funddj/yp/funddividend.djhtm?a=FLZ92',
        type: 'fund_dividend',
    },
    {
        id: 'TLZ64',
        name: '安聯收益成長-AM穩定月收(美元)',
        url: 'https://www.moneydj.com/funddj/yp/funddividend.djhtm?a=TLZ64',
        type: 'fund_dividend',
    },
    {
        id: 'FLZ30',
        name: '富蘭克林坦伯頓新興國家固定收益',
        url: 'https://www.moneydj.com/funddj/yp/funddividend.djhtm?a=FLZ30',
        type: 'fund_dividend',
    },
    {
        id: 'ALZ59',
        name: '聯博美國收益基金AT(美元)',
        url: 'https://www.moneydj.com/funddj/yp/funddividend.djhtm?a=ALZ59',
        type: 'fund_dividend',
    },
    {
        id: 'JFZ91',
        name: '摩根新興市場本地債券基金',
        url: 'https://www.moneydj.com/funddj/yp/funddividend.djhtm?a=JFZ91',
        type: 'fund_dividend',
    },
    {
        id: 'FLZ33',
        name: '富蘭克林美國政府基金美元A',
        url: 'https://www.moneydj.com/funddj/yp/funddividend.djhtm?a=FLZ33',
        type: 'fund_dividend',
    },
    {
        id: 'PIZA4',
        name: '鋒裕匯理新興市場債券基金',
        url: 'https://www.moneydj.com/funddj/yp/funddividend.djhtm?a=PIZA4',
        type: 'fund_dividend',
    },
];

async function fetchDividendOnce(fund) {
    try {
        const res = await axios.get(fund.url, {
            headers: { 'User-Agent': 'Mozilla/5.0' },
            timeout: 15000,
        });
        const html = res.data;
        // 解析 <table class="t01"> ... </table>
        const tableMatch = html.match(/<table class="t01"[\s\S]*?<\/table>/);
        const data = [];
        if (tableMatch) {
            const tableHtml = tableMatch[0];
            // 找出所有 <tr>...</tr>
            const trMatches = tableHtml.match(/<tr>[\s\S]*?<\/tr>/g) || [];
            for (const tr of trMatches) {
                // 取出所有 <td>...</td>
                const tdMatches = tr.match(/<td[^>]*>([\s\S]*?)<\/td>/g) || [];
                if (tdMatches.length >= 6) {
                    // 取出欄位文字
                    let date = tdMatches[0].replace(/<[^>]+>/g, '').trim();
                    let CashExDividendTradingDate = tdMatches[1].replace(/<[^>]+>/g, '').trim();
                    let CashDividendPaymentDate = tdMatches[2].replace(/<[^>]+>/g, '').trim();
                    let CashEarningsDistribution =
                        parseFloat(tdMatches[4].replace(/<[^>]+>/g, '').trim()) || 0;
                    // 日期格式轉 yyyymmdd
                    if (date) date = date.replace(/[-\/]/g, '').slice(0, 8);
                    if (CashExDividendTradingDate)
                        CashExDividendTradingDate = CashExDividendTradingDate.replace(
                            /[-\/]/g,
                            ''
                        ).slice(0, 8);
                    if (CashDividendPaymentDate)
                        CashDividendPaymentDate = CashDividendPaymentDate.replace(
                            /[-\/]/g,
                            ''
                        ).slice(0, 8);
                    // 僅保留 date 為 8 碼數字的資料（排除表頭與無效列）
                    if (/^\d{8}$/.test(date)) {
                        data.push({
                            date,
                            CashExDividendTradingDate,
                            CashDividendPaymentDate,
                            CashEarningsDistribution,
                        });
                    }
                }
            }
        }
        return { name: fund.name, type: fund.type, values: data };
    } catch (e) {
        return { name: fund.name, type: fund.type, values: [], error: e.message };
    }
}

export async function fetchAllDividends({ outDir = 'public/data' } = {}) {
    for (const fund of funds) {
        const r = await fetchDividendOnce(fund);
        // 寫入 data/{$id}/dividend.json
        await saveDividend(fund.id, r.values);
    }
    return outDir;
}

async function main() {
    const outPath = await fetchAllDividends();
    console.log('Wrote', outPath);
}

if (isMainModule(import.meta.url)) {
    main().catch(e => {
        console.error(e);
        process.exit(1);
    });
}
