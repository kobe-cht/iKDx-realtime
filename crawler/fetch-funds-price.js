/**
 * 抓取基金價格模組（price 類型）
 * 可被其他模組匯入，或直接以 node 執行
 */

import axios from 'axios';
import { promises as fs } from 'fs';
import path from 'path';
import dayjs from './lib/dayjs-lib.js';
import { isMainModule } from './config.js';
import { generateMasterIndex } from './generate-master-index.js';

// 與 stock-price.js 共用的期間設定
export const PERIOD_DAYS = [1, 5, 15, 30, 60];

// 基金專用期間設定（基金 NAV 為 T+1~T+3，1 天期間幾乎無資料，略過）
const FUND_PERIOD_DAYS = [5, 15, 30, 60];

/**
 * 產生 Yahoo Finance 基金歷史價格 API URL
 * @param {string} fundId - Morningstar/Yahoo 基金 ID
 * @returns {string} API URL
 */
function yahooFundUrl(fundId) {
    return (
        'https://tw.stock.yahoo.com/_td-stock/api/resource/' +
        `FundServices.fundsPriceHistory;fundId=${fundId}:FO;timeslot=` +
        '2012-01-01T00:00:00Z-' +
        dayjs().format('YYYY-MM-DD') +
        'T23:59:59Z?bkt=&device=desktop&ecma=modern&feature=' +
        'ecmaModern,useVersionSwitch,useNewQuoteTabColor&intl=tw&' +
        'lang=zh-Hant-TW&partner=none&prid=e4nof9lh3r54p&region=TW&' +
        'site=finance&tz=Asia/Taipei&ver=1.2.1233&returnMeta=true'
    );
}

/**
 * 產生期間資料檔案（共用邏輯）
 * @param {string} dir - 目標目錄
 * @param {Array} arr - 資料陣列（[date, price]）
 * @param {string} id - 代碼
 * @param {Array} logs - 日誌陣列
 * @param {boolean} verbose - 是否詳細日誌
 */
export async function generatePeriodFiles(dir, arr, id, logs, verbose = false) {
    const today = dayjs();
    // 1. 刪除舊的日期檔案
    const files = await fs.readdir(dir);
    const oldFiles = files.filter(f => /^\d{8}\.json$/.test(f));
    await Promise.all(oldFiles.map(f => fs.unlink(path.resolve(dir, f))));
    if (verbose) logs.push(`${id} 清理 ${oldFiles.length} 個舊檔案`);
    // 2. 以今日（爬蟲執行日）為檔名寫出一個期間檔案，讓前端逐日往回找時能正確比對。
    //    基金淨值為 T+1~T+3，實際使用最小 5 天期間即可涵蓋最近有效資料。
    //    舊命名用 startDate（可能是週末）會被前端跳過，改以 crawlDate 確保能被找到。
    const todayStr = today.format('YYYYMMDD');
    const minDays = FUND_PERIOD_DAYS[0]; // 最小期間（5 天）
    const startDate = today.subtract(minDays - 1, 'day');
    const startStr = startDate.format('YYYYMMDD');
    const periodData = arr.filter(row => row[0].replace(/[-\/]/g, '').slice(0, 8) >= startStr);
    if (periodData.length > 0) {
        await fs.writeFile(path.join(dir, `${todayStr}.json`), JSON.stringify(periodData), 'utf8');
        logs.push(`✓ ${id} ${minDays}天: ${todayStr}.json (${periodData.length} 筆)`);
    }
}

const funds = [
    // === 原有基金 ===
    {
        id: 'F00000VTAH',
        name: '富達全球科技基金',
        url: yahooFundUrl('F00000VTAH'),
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/yp/yp010001.djhtm?a=FTZR0',
    },
    {
        id: 'F000001V09',
        name: '安聯台灣智慧基金',
        url: yahooFundUrl('F000001V09'),
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/ya/yp010000.djhtm?a=ACDD19',
    },
    {
        id: 'F0GBR04AR8',
        name: '貝萊德世界黃金基金A2',
        url: yahooFundUrl('F0GBR04AR8'),
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/ya/yp010001.djhtm?a=SHZ18',
    },
    {
        id: 'F0GBR04K8F',
        name: '貝萊德世界能源基金A2',
        url: yahooFundUrl('F0GBR04K8F'),
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/ya/yp010001.djhtm?a=shza6',
    },
    {
        id: 'F00001EM6G',
        name: '元大2至10年投資級企業債券基金',
        url: yahooFundUrl('F00001EM6G'),
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/ya/yp010000.djhtm?a=ACYT175',
    },
    // === 台股基金（有 Yahoo ID） ===
    {
        id: 'F0HKG05X22',
        name: '安聯台灣科技基金',
        url: yahooFundUrl('F0HKG05X22'),
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/ya/yp010000.djhtm?a=ACDD04',
    },
    {
        id: 'F0HKG05X2C',
        name: '統一奔騰基金',
        url: yahooFundUrl('F0HKG05X2C'),
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/ya/yp010000.djhtm?a=ACPS10',
    },
    {
        id: 'F0HKG05X20',
        name: '野村優質基金',
        url: yahooFundUrl('F0HKG05X20'),
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/ya/yp010000.djhtm?a=ACIC01',
    },
    {
        id: 'F0HKG05X4I',
        name: '安聯台灣大壩基金',
        url: yahooFundUrl('F0HKG05X4I'),
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/ya/yp010000.djhtm?a=ACDD01',
    },
    {
        id: 'F0HKG05X0O',
        name: '統一黑馬基金',
        url: yahooFundUrl('F0HKG05X0O'),
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/ya/yp010000.djhtm?a=ACPS02',
    },
    {
        id: 'F0HKG05X09',
        name: '群益馬拉松基金',
        url: yahooFundUrl('F0HKG05X09'),
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/ya/yp010000.djhtm?a=ACCA03',
    },
    {
        id: 'F0HKG05X0E',
        name: '野村成長基金',
        url: yahooFundUrl('F0HKG05X0E'),
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/ya/yp010000.djhtm?a=ACIC04',
    },
    // === 境外基金（有 Yahoo ID） ===
    {
        id: 'F000011TN5',
        name: '貝萊德世界科技基金A2(美元)',
        url: yahooFundUrl('F000011TN5'),
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/yp/yp010001.djhtm?a=SHZ71',
    },
    // === 台股基金（僅 MoneyDJ） ===
    {
        id: 'ACCA09',
        name: '群益創新科技基金',
        url: null,
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/ya/yp010000.djhtm?a=ACCA09',
    },
    {
        id: 'ACFH06',
        name: '復華數位經濟基金',
        url: null,
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/ya/yp010000.djhtm?a=ACFH06',
    },
    {
        id: 'ACYT151',
        name: '元大台灣卓越50ETF連結基金A不配息',
        url: null,
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/ya/yp010000.djhtm?a=ACYT151',
    },
    {
        id: 'ACYT153',
        name: '元大台灣高股息ETF連結基金',
        url: null,
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/ya/yp010000.djhtm?a=ACYT153',
    },
    {
        id: 'ACCA278',
        name: '群益台灣高息ETF-B(台幣)',
        url: null,
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/ya/yp010000.djhtm?a=ACCA278',
    },
    {
        id: 'AC0052',
        name: '富邦台灣科技指數基金',
        url: null,
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/ya/yp010000.djhtm?a=AC0052',
    },
    // === 境外基金（僅 MoneyDJ） ===
    {
        id: 'FLZ07',
        name: '富蘭克林高科技基金美元A',
        url: null,
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/yp/yp010001.djhtm?a=FLZ07',
    },
    {
        id: 'ALZ60',
        name: '聯博全球高收益基金AT(美元)',
        url: null,
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/yp/yp010001.djhtm?a=ALZ60',
    },
    {
        id: 'JFZ57',
        name: '摩根太平洋科技基金',
        url: null,
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/yp/yp010001.djhtm?a=JFZ57',
    },
    {
        id: 'ALZ01',
        name: '聯博美國成長基金A(美元)',
        url: null,
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/yp/yp010001.djhtm?a=ALZ01',
    },
    {
        id: 'FLZ92',
        name: '富坦穩定月收益美元A(Mdis)',
        url: null,
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/yp/yp010001.djhtm?a=FLZ92',
    },
    {
        id: 'TLZ64',
        name: '安聯收益成長-AM穩定月收(美元)',
        url: null,
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/yp/yp010001.djhtm?a=TLZ64',
    },
    {
        id: 'FLZ30',
        name: '富蘭克林坦伯頓新興國家固定收益',
        url: null,
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/yp/yp010001.djhtm?a=FLZ30',
    },
    {
        id: 'ALZ59',
        name: '聯博美國收益基金AT(美元)',
        url: null,
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/yp/yp010001.djhtm?a=ALZ59',
    },
    {
        id: 'JFZ91',
        name: '摩根新興市場本地債券基金',
        url: null,
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/yp/yp010001.djhtm?a=JFZ91',
    },
    {
        id: 'FLZ33',
        name: '富蘭克林美國政府基金美元A',
        url: null,
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/yp/yp010001.djhtm?a=FLZ33',
    },
    {
        id: 'PIZA4',
        name: '鋒裕匯理新興市場債券基金',
        url: null,
        type: 'price',
        moneyDjUrl: 'https://www.moneydj.com/funddj/yp/yp010001.djhtm?a=PIZA4',
    },
];

/**
 * @param {object} fund
 * @param {string|null} existingLastDate - all.json 最後一筆日期(YYYYMMDD)；
 *   null = 冷啟動，需跑 Yahoo；
 *   非 null 且在 MoneyDJ 涵蓋範圍內 = 只跑 MoneyDJ（快速更新）；
 *   非 null 但超出 MoneyDJ 範圍 = 需補跑 Yahoo
 * @param {Array} existingValues - all.json 現有資料，快速更新時直接在上面 patch
 */
async function fetchPriceOnce(fund, existingLastDate = null, existingValues = []) {
    try {
        // MoneyDJ 固定回傳 30 筆交易日，換算約 45 個自然日，留 5 天緩衝用 50 天
        const MONEYDJ_SAFE_DAYS = 50;
        const moneyDjCutoff = dayjs().subtract(MONEYDJ_SAFE_DAYS, 'day').format('YYYYMMDD');

        // 判斷是否可以跳過 Yahoo（快速更新模式）
        const skipYahoo =
            existingLastDate !== null &&
            existingLastDate >= moneyDjCutoff &&
            fund.moneyDjUrl !== null;

        // 快速更新模式：從現有資料出發；冷啟動 / 補漏：從空陣列出發
        const values = skipYahoo ? [...existingValues] : [];

        if (skipYahoo) {
            console.log(
                `[${fund.id}] ⚡ 快速更新模式（最後資料 ${existingLastDate}，只跑 MoneyDJ）`
            );
        }

        // 1. Yahoo Finance API（冷啟動 / 補漏才跑）
        if (!skipYahoo && fund.url) {
            let body;
            try {
                const res = await axios.get(fund.url, {
                    headers: {
                        'User-Agent':
                            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
                        Accept: 'application/json, text/plain, */*',
                        'Accept-Language': 'zh-TW,zh;q=0.9',
                        'Sec-Fetch-Site': 'same-origin',
                        'Sec-Fetch-Mode': 'cors',
                    },
                    timeout: 15000,
                });
                body = res.data;
            } catch (axErr) {
                // axios failed. try curl as fallback (simulate browser)
                console.error(`axios failed for ${fund.id}:`, axErr && axErr.message);
                try {
                    const { execSync } = await import('child_process');
                    const ua =
                        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
                    const curlCmd = `curl -sS -H "User-Agent: ${ua}" -H "Accept: application/json, text/plain, */*" -H "Accept-Language: zh-TW,zh;q=0.9" -H "Sec-Fetch-Site: same-origin" -H "Sec-Fetch-Mode: cors" -m 20 "${fund.url.replace(/"/g, '\\"')}"`;
                    let out = execSync(curlCmd, { encoding: 'utf8' });
                    try {
                        body = JSON.parse(out);
                    } catch (jsonErr) {
                        console.error(
                            `curl returned but JSON.parse failed for ${fund.id}:`,
                            jsonErr.message
                        );
                        body = null;
                    }
                } catch (curlErr) {
                    console.error(
                        `curl fallback failed for ${fund.id}:`,
                        curlErr && curlErr.message
                    );
                }
            }
            if (body && body.data && Array.isArray(body.data.dates)) {
                body.data.dates.forEach((date, idx) => {
                    const yyyymmdd = date.replace(/[-\/]/g, '').slice(0, 8);
                    const closeRaw = body.data.closePrices && body.data.closePrices[idx];
                    const close = parseFloat(closeRaw);
                    values.push([yyyymmdd, isNaN(close) ? null : close]);
                });
            } else {
                console.warn(
                    `No body.data.dates for ${fund.id}; body keys: ${body ? Object.keys(body).join(',') : 'null'}`
                );
            }
        }

        // 2. MoneyDJ（有 URL 的都跑：快速更新 = 唯一來源；冷啟動 / 補漏 = 覆蓋精度）
        if (fund.moneyDjUrl) {
            try {
                const res2 = await axios.get(fund.moneyDjUrl, {
                    headers: {
                        'User-Agent':
                            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
                        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                        'Accept-Language': 'zh-TW,zh;q=0.9',
                    },
                    timeout: 15000,
                });
                const { load } = await import('cheerio');
                const $ = load(res2.data);
                // 優先找精確 selector，若找不到則退而求其次找所有 .t01
                let tables = $('td[width="33%"] > table.t01');
                if (tables.length === 0) {
                    tables = $('table.t01');
                }
                const data = [];
                const currentYear = dayjs().year();
                const currentMmdd = dayjs().format('MMDD');
                tables.find('tr').each((i, row) => {
                    const tds = $(row).find('td');
                    if (tds.length < 2) return;
                    let dateTxt = $(tds[0]).text().trim();
                    const valTxt = $(tds[1]).text().trim().replace(/,/g, '');
                    if (!dateTxt || !valTxt || isNaN(parseFloat(valTxt))) return;

                    // 處理 MM/DD 格式（MoneyDJ 近30日淨值僅顯示月/日，需補上年份）
                    const mmddMatch = dateTxt.match(/^(\d{1,2})[\/\-](\d{1,2})$/);
                    if (mmddMatch) {
                        const mm = mmddMatch[1].padStart(2, '0');
                        const dd = mmddMatch[2].padStart(2, '0');
                        // 若 MMDD 大於今天的 MMDD，表示是上一年的資料
                        const year = `${mm}${dd}` > currentMmdd ? currentYear - 1 : currentYear;
                        dateTxt = `${year}${mm}${dd}`;
                    } else {
                        dateTxt = dateTxt.replace(/[-\/]/g, '').slice(0, 8);
                    }

                    // 確保日期為 8 位數字格式
                    if (/^\d{8}$/.test(dateTxt)) {
                        data.push([dateTxt, parseFloat(valTxt)]);
                    }
                });
                // selector fallback 可能命中多個重疊的 .t01 表格，同一天會被 push 多次；
                // 先依日期去重（同日取最後一筆），避免寫入重複列造成「最後兩筆同值→漲跌幅算成 0%」
                const dedupedData = Array.from(new Map(data.map(item => [item[0], item])).values());
                if (dedupedData.length > 0) {
                    const lastDate = values.length > 0 ? values[values.length - 1][0] : null;
                    // cutoff = MoneyDJ 本次實際回傳的最早日期（比固定天數更準確，不會漏）
                    dedupedData.sort((a, b) => (a[0] > b[0] ? 1 : -1));
                    const moneyDjEarliestDate = dedupedData[0][0];
                    // 建立 values 的 index，僅針對 MoneyDJ 涵蓋範圍內的日期
                    const dateIndex = new Map(
                        values
                            .map((item, i) => [item[0], i])
                            .filter(([date]) => date >= moneyDjEarliestDate)
                    );
                    dedupedData.forEach(item => {
                        if (dateIndex.has(item[0])) {
                            // MoneyDJ 涵蓋範圍內：4 位精度覆蓋 Yahoo 2 位精度
                            values[dateIndex.get(item[0])] = item;
                        } else if (!lastDate || item[0] > lastDate) {
                            // MoneyDJ 有但 values 尚未收錄的新日期：直接補充，
                            // 並登記進 index 避免同一批次內（理論上已去重）再次重複 push
                            values.push(item);
                            dateIndex.set(item[0], values.length - 1);
                        }
                    });
                } else {
                    console.warn(
                        `[${fund.id}] MoneyDJ 解析 0 筆資料（selector 未命中或無有效日期）`
                    );
                }
            } catch (e) {
                console.warn(`[${fund.id}] MoneyDJ 抓取失敗: ${e.message}`);
            }
        }

        // 最終防呆：不論來源，寫出前一律依日期去重（同日取最後一筆），
        // 可自動修復舊資料中殘留的重複列，避免前端漲跌幅算成 0%
        const dedupedValues = Array.from(new Map(values.map(item => [item[0], item])).values());
        dedupedValues.sort((a, b) => (a[0] > b[0] ? 1 : a[0] < b[0] ? -1 : 0));

        return { name: fund.name, type: fund.type, values: dedupedValues };
    } catch (e) {
        return { name: fund.name, type: fund.type, values: [], error: e.message };
    }
}

export async function fetchAllPrices({ outDir = 'public/data' } = {}) {
    const allLogs = [];
    for (const fund of funds) {
        const logs = [];
        const fundDir = path.resolve(process.cwd(), outDir, fund.id);
        await fs.mkdir(fundDir, { recursive: true });

        // 讀取舊的 all.json，決定快速更新 or 冷啟動/補漏
        const allJsonPath = path.join(fundDir, 'all.json');
        let existingValues = [];
        let existingLastDate = null;
        try {
            const raw = await fs.readFile(allJsonPath, 'utf8');
            existingValues = JSON.parse(raw);
            if (existingValues.length > 0) {
                existingLastDate = existingValues[existingValues.length - 1][0];
            }
        } catch {
            // 檔案不存在 → 冷啟動，existingLastDate 維持 null
        }

        const r = await fetchPriceOnce(fund, existingLastDate, existingValues);
        // all.json
        await fs.writeFile(path.join(fundDir, 'all.json'), JSON.stringify(r.values), 'utf8');

        // 記錄從 API 取得的資料範圍
        if (Array.isArray(r.values) && r.values.length > 0) {
            const firstDate = r.values[0][0];
            const lastDate = r.values[r.values.length - 1][0];
            const latestNav = r.values[r.values.length - 1][1];
            const dateStr = new Date().toISOString().slice(0, 10);
            logs.push(
                `[${fund.id}] ${fund.name}: 共 ${r.values.length} 筆 | ` +
                    `資料最早: ${firstDate} | ` +
                    `最新淨值日: ${lastDate} (${latestNav}) | ` +
                    `上傳日期: ${dateStr}`
            );
            if (lastDate < dateStr) {
                const diffDays = Math.round((new Date(dateStr) - new Date(lastDate)) / 86400000);
                logs.push(`  ⚠️  委責淨值敬後 ${diffDays} 天（API 未公佈最新資料，屬正常現象）`);
            }
        } else {
            const errMsg = r && r.error ? ` (錯誤: ${r.error})` : '';
            logs.push(`[${fund.id}] ${fund.name}: 無法取得資料${errMsg}`);
        }

        // 產生期間檔案
        if (Array.isArray(r.values)) {
            await generatePeriodFiles(fundDir, r.values, fund.id, logs, true);
        }

        logs.forEach(line => console.log(line));
        allLogs.push(...logs);
    }
    return outDir;
}

async function main() {
    const outPath = await fetchAllPrices();
    console.log('Wrote', outPath);

    // 收尾：重新產生 master index（前端唯一入口）
    try {
        await generateMasterIndex();
    } catch (err) {
        console.error('⚠️  Master index 產生失敗（不影響資料抓取結果）:', err);
    }
}

if (isMainModule(import.meta.url)) {
    main().catch(e => {
        console.error(e);
        process.exit(1);
    });
}
