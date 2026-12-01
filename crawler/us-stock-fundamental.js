/**
 * 美股基本面資料抓取模組
 * 使用 Alpha Vantage API 抓取 EPS、Dividend、ROE、PER（主要來源）
 * 當 Alpha Vantage 達到配額限制時，自動以 yfinance（Python）備援
 */
import axios from 'axios';
import { promises as fs } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import dayjs from './lib/dayjs-lib.js';

const __dirname_crawler = dirname(fileURLToPath(import.meta.url));

// Alpha Vantage API Keys（多組並行使用）：只從環境變數 ALPHA_VANTAGE_KEY_1..10 讀取，
// 本 repo 為公開 repo，切勿在原始碼寫入任何 key
const ALPHA_VANTAGE_API_KEYS = Array.from(
    { length: 10 },
    (_, i) => process.env[`ALPHA_VANTAGE_KEY_${i + 1}`]
).filter(key => key && key.length > 0);

if (ALPHA_VANTAGE_API_KEYS.length === 0) {
    console.warn(
        '⚠️ 未設定任何 ALPHA_VANTAGE_KEY_1..10 環境變數，將略過 Alpha Vantage，僅使用 yfinance 備援'
    );
}

// log 只顯示 Key 序號，不輸出 key 內容（公開 repo 的 Actions log 任何人都看得到）
const keyLabel = key => `#${ALPHA_VANTAGE_API_KEYS.indexOf(key) + 1}`;

// 每個 Key 的呼叫計數
const keyCallCount = new Map();
ALPHA_VANTAGE_API_KEYS.forEach(key => keyCallCount.set(key, 0));

// 每個 Key 的呼叫歷史(時間戳陣列)，用於計算每分鐘速率
const keyCallHistory = new Map();
ALPHA_VANTAGE_API_KEYS.forEach(key => keyCallHistory.set(key, []));

// 每個 Key 的當日已達到每日上限標記（被 API 回應確認已超限）
const keyDailyExhausted = new Set();

let totalApiCalls = 0;
const MAX_CALLS_PER_MINUTE = 5; // 每個 Key 每分鐘最多 5 次
const MAX_CALLS_PER_DAY = 25; // 每個 Key 每日最多 25 次
const ONE_MINUTE_MS = 60000; // 1 分鐘毫秒數

/**
 * 延遲函式
 */
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * 取得下一個可用的 API Key(優先選用次數最少的)
 * 同時排除：(1) 本分鐘已滿 5 次；(2) 本日已確認超限的 Key
 * @returns {Object} { key, waitTime }
 */
function getNextAvailableKey() {
    const now = Date.now();

    // 清理所有 Key 的過期呼叫紀錄並統計最近 1 分鐘內的呼叫次數
    const keyStats = [];
    for (const key of ALPHA_VANTAGE_API_KEYS) {
        // 跳過當日已確認超限的 Key
        if (keyDailyExhausted.has(key)) continue;

        const history = keyCallHistory.get(key);
        const recentCalls = history.filter(timestamp => now - timestamp < ONE_MINUTE_MS);
        keyCallHistory.set(key, recentCalls);
        const totalCalls = keyCallCount.get(key) || 0;
        keyStats.push({
            key,
            count: recentCalls.length,
            totalCalls,
            oldestCall: recentCalls[0] || 0,
        });
    }

    if (keyStats.length === 0) {
        // 所有 Key 當日已耗盡，無法繼續
        console.error('  ❌ 所有 API Key 當日配額已耗盡，無法繼續抓取');
        return { key: null, waitTime: 0 };
    }

    // 優先選用：本分鐘呼叫最少 → 本日總呼叫最少
    keyStats.sort((a, b) => a.count - b.count || a.totalCalls - b.totalCalls);
    const leastUsed = keyStats[0];

    // 如果還有未滿 5 次/分鐘 的 Key，直接用
    if (leastUsed.count < MAX_CALLS_PER_MINUTE) {
        return { key: leastUsed.key, waitTime: 0 };
    }

    // 所有可用 Key 都已滿 5 次/分鐘，計算需要等待多久
    let minWaitTime = Infinity;
    for (const stat of keyStats) {
        if (stat.oldestCall > 0) {
            const waitTime = ONE_MINUTE_MS - (now - stat.oldestCall);
            minWaitTime = Math.min(minWaitTime, waitTime);
        }
    }

    return { key: leastUsed.key, waitTime: Math.max(0, minWaitTime) };
}

/**
 * 呼叫 Alpha Vantage API（自動選擇最佳 Key，達到限制時自動換 Key 重試）
 * @param {string} url - API URL（不含 apikey 參數）
 * @param {string} description - 描述（用於 log）
 * @param {number} retryCount - 重試次數（內部使用）
 * @returns {Promise<Object|null>}
 */
async function callAlphaVantageApi(url, description = '', retryCount = 0) {
    const maxRetries = 3;
    const { key, waitTime } = getNextAvailableKey();

    if (!key) {
        console.error(`  ❌ 無可用 API Key，放棄請求: ${description}`);
        return null;
    }

    // 等待直到該 Key 可用
    if (waitTime > 0) {
        console.log(`  ⏳ 所有 Key 都已滿 5 次,等待 ${(waitTime / 1000).toFixed(1)}s...`);
        await sleep(waitTime);
    }

    // 記錄本次呼叫時間及總計數
    const now = Date.now();
    keyCallHistory.get(key).push(now);
    keyCallCount.set(key, (keyCallCount.get(key) || 0) + 1);
    totalApiCalls++;

    const fullUrl = `${url}&apikey=${key}`;
    const keyPrefix = keyLabel(key);
    const history = keyCallHistory.get(key);
    const recentCalls = history.filter(t => now - t < ONE_MINUTE_MS).length;
    const totalCalls = keyCallCount.get(key);
    console.log(
        `[#${totalApiCalls}] ${description} (Key ${keyPrefix} ${recentCalls}/5, 今日:${totalCalls}/${MAX_CALLS_PER_DAY})`
    );

    try {
        const response = await axios.get(fullUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            },
            timeout: 30000,
        });

        const body = response.data;

        // 檢查是否達到 API 限制（Note 或 Information 欄位都代表非正常資料回應）
        if (body?.Note || body?.Information) {
            const msg = body.Note || body.Information;
            console.warn(`  ⚠️ Key ${keyPrefix} 達到限制: ${msg}`);

            // 判斷是每日超限還是每分鐘超限
            const isDailyLimit =
                msg.includes('25 requests per day') || msg.includes('standard API rate limit');

            if (isDailyLimit) {
                // 每日配額已耗盡，永久標記此 Key 不再使用
                keyDailyExhausted.add(key);
                console.warn(`  🚫 Key ${keyPrefix} 當日配額已耗盡，後續請求將停用此 Key`);
            } else {
                // 每分鐘超限，填滿分鐘歷史讓系統等待
                keyCallHistory.set(key, [now, now, now, now, now]);
            }

            // 自動換 Key 重試
            if (retryCount < maxRetries) {
                console.log(`  🔄 換 Key 重試 (${retryCount + 1}/${maxRetries})...`);
                return await callAlphaVantageApi(url, description, retryCount + 1);
            } else {
                console.warn(`  ❌ 已重試 ${maxRetries} 次，放棄此次請求`);
                return null;
            }
        }

        return body;
    } catch (error) {
        console.error(`  ✗ API 呼叫失敗: ${error.message}`);
        return null;
    }
}

/**
 * 抓取美股 EPS 資料
 * @param {string} symbol - 股票代碼
 * @returns {Promise<Array>} EPS 資料陣列 [[date, value], ...]
 */
/**
 * 判斷是否應跳過本檔股票的「季報類」抓取
 *
 * 動機：
 *   Alpha Vantage 免費版每次呼叫 INCOME_STATEMENT / BALANCE_SHEET / CASH_FLOW / EARNINGS
 *   都會回傳全部歷史（20 年 80 筆季度）。若本地資料已是近期最新（財報公布未滿 60 天）
 *   則後續數週跑 cron 都不會有新東西，重複拉取只是浪費 API 額度與時間。
 *
 * 規則（皆須滿足才 skip）：
 *   1. 本地 eps.json 最新日期距今 < thresholdDays
 *   2. 所有預期產出的檔案都已存在（revenue / gross_margin / net_margin / roe / fcf / dividend）
 *      任一檔缺失 → 強制抓取以補齊（新股上線、新欄位擴充時的自動偵測）
 *
 * 注意：GLOBAL_QUOTE（股價/PER）不受此判斷影響，仍每次執行都會呼叫。
 *
 * @param {string} symbol - 股票代碼
 * @param {number} thresholdDays - 距今幾天以內視為「近期已有資料」，預設 60
 * @returns {Promise<{skip: boolean, reason: string}>}
 */
async function shouldSkipQuarterlyFetch(symbol, thresholdDays = 60) {
    const rootDir = process.cwd();
    const stockDir = resolve(rootDir, 'public/data', symbol);

    // 條件 1：eps.json 存在且最新日期距今 < thresholdDays
    let ageDays = Infinity;
    try {
        const raw = await fs.readFile(resolve(stockDir, 'eps.json'), 'utf8');
        const data = JSON.parse(raw);
        if (Array.isArray(data) && data.length > 0) {
            const latest = data[data.length - 1];
            if (Array.isArray(latest) && typeof latest[0] === 'string') {
                const ms = new Date(latest[0]).getTime();
                if (!isNaN(ms)) {
                    ageDays = Math.floor((Date.now() - ms) / (86400 * 1000));
                }
            }
        }
    } catch {
        // eps.json 不存在 → ageDays 保持 Infinity → 不 skip
    }

    if (ageDays >= thresholdDays) {
        return { skip: false, reason: `eps 距今 ${ageDays} 天 >= ${thresholdDays}` };
    }

    // 條件 2：所有預期檔案都要存在，缺一就強制抓取
    const requiredFiles = [
        'revenue.json',
        'gross_margin.json',
        'net_margin.json',
        'roe.json',
        'fcf.json',
        'dividend.json',
    ];
    for (const filename of requiredFiles) {
        try {
            await fs.access(resolve(stockDir, filename));
        } catch {
            return { skip: false, reason: `缺 ${filename}，需補齊` };
        }
    }

    return { skip: true, reason: `eps 距今 ${ageDays} 天 < ${thresholdDays} 且所有欄位齊全` };
}

async function fetchUSStockEPS(symbol) {
    const url = `https://www.alphavantage.co/query?function=EARNINGS&symbol=${symbol}`;
    const body = await callAlphaVantageApi(url, `${symbol} EPS`);

    if (!body || !body.quarterlyEarnings) {
        console.warn(
            `  ⚠️ ${symbol} EPS: 回應缺少 quarterlyEarnings`,
            body ? JSON.stringify(body).substring(0, 200) : 'null'
        );
        return [];
    }

    // 轉換為與台股一致的格式: [[date, value], ...]
    const epsData = body.quarterlyEarnings
        .filter(item => item.fiscalDateEnding && item.reportedEPS)
        .map(item => {
            const date = item.fiscalDateEnding; // YYYY-MM-DD
            const value = parseFloat(item.reportedEPS);
            return [date, isNaN(value) ? null : value];
        })
        .filter(item => item[1] !== null)
        .reverse(); // 由舊到新排序

    return epsData;
}

/**
 * 抓取美股股息資料
 * @param {string} symbol - 股票代碼
 * @returns {Promise<Array>} 股息資料陣列（與台股格式一致）
 */
async function fetchUSStockDividend(symbol) {
    const url = `https://www.alphavantage.co/query?function=TIME_SERIES_MONTHLY_ADJUSTED&symbol=${symbol}`;
    const body = await callAlphaVantageApi(url, `${symbol} Dividend`);

    if (!body || !body['Monthly Adjusted Time Series']) {
        console.warn(
            `  ⚠️ ${symbol} Dividend: 回應缺少 Monthly Adjusted Time Series`,
            body ? JSON.stringify(body).substring(0, 200) : 'null'
        );
        return [];
    }

    const monthlyData = body['Monthly Adjusted Time Series'];
    const dividendData = [];

    for (const [date, values] of Object.entries(monthlyData)) {
        const dividendAmount = parseFloat(values['7. dividend amount']);
        if (dividendAmount > 0) {
            dividendData.push({
                CashDividendPaymentDate: date,
                CashEarningsDistribution: dividendAmount,
                CashExDividendTradingDate: date,
                StockEarningsDistribution: 0,
                StockExDividendTradingDate: '',
                date: date,
            });
        }
    }

    dividendData.sort((a, b) => a.date.localeCompare(b.date));

    const tenYearsAgo = dayjs().subtract(10, 'year').format('YYYY-MM-DD');
    return dividendData.filter(item => item.date >= tenYearsAgo);
}

/**
 * INCOME_STATEMENT 快取（key = symbol）
 * 讓 ROE 與 Revenue/Margins 兩個函式共用同一次 API 呼叫，節省配額。
 * 每檔 symbol 開始抓取時由 fetchUSStockFundamental() 主流程清空。
 */
const _incomeStatementCache = new Map();

/**
 * 取得美股 INCOME_STATEMENT（附 per-symbol 快取）
 * @param {string} symbol - 股票代碼
 * @returns {Promise<Object|null>} Alpha Vantage 原始回應
 */
async function fetchIncomeStatement(symbol) {
    if (_incomeStatementCache.has(symbol)) {
        return _incomeStatementCache.get(symbol);
    }
    const url = `https://www.alphavantage.co/query?function=INCOME_STATEMENT&symbol=${symbol}`;
    const body = await callAlphaVantageApi(url, `${symbol} Income Statement`);
    _incomeStatementCache.set(symbol, body);
    return body;
}

/**
 * 抓取美股 ROE 資料
 * @param {string} symbol - 股票代碼
 * @returns {Promise<Array>} ROE 資料陣列 [[date, value], ...]
 */
async function fetchUSStockROE(symbol) {
    const incomeBody = await fetchIncomeStatement(symbol);

    const balanceUrl = `https://www.alphavantage.co/query?function=BALANCE_SHEET&symbol=${symbol}`;
    const balanceBody = await callAlphaVantageApi(balanceUrl, `${symbol} Balance Sheet`);

    // 優先使用季報；剛上市的新股在 Alpha Vantage 可能只有年報，退而求其次使用年報
    const incomeReports = incomeBody?.quarterlyReports?.length
        ? incomeBody.quarterlyReports
        : incomeBody?.annualReports;
    const balanceReports = balanceBody?.quarterlyReports?.length
        ? balanceBody.quarterlyReports
        : balanceBody?.annualReports;

    if (!incomeReports?.length || !balanceReports?.length) {
        if (!incomeReports?.length) {
            console.warn(
                `  ⚠️ ${symbol} ROE: Income Statement 缺少 quarterly/annual reports`,
                incomeBody ? JSON.stringify(incomeBody).substring(0, 200) : 'null'
            );
        }
        if (!balanceReports?.length) {
            console.warn(
                `  ⚠️ ${symbol} ROE: Balance Sheet 缺少 quarterly/annual reports`,
                balanceBody ? JSON.stringify(balanceBody).substring(0, 200) : 'null'
            );
        }
        return [];
    }

    const equityMap = new Map();
    for (const report of balanceReports) {
        const date = report.fiscalDateEnding;
        const equity = parseFloat(report.totalShareholderEquity);
        if (!isNaN(equity) && equity > 0) {
            equityMap.set(date, equity);
        }
    }

    const roeData = [];
    for (const report of incomeReports) {
        const date = report.fiscalDateEnding;
        const netIncome = parseFloat(report.netIncome);
        const equity = equityMap.get(date);

        if (!isNaN(netIncome) && equity) {
            const roe = (netIncome / equity) * 100;
            roeData.push([date, Number(roe.toFixed(2))]);
        }
    }

    roeData.sort((a, b) => a[0].localeCompare(b[0]));
    return roeData;
}

/**
 * 抓取美股季度營收 / 毛利率 / 淨利率
 * 共用 fetchIncomeStatement 快取，不會額外消耗 API 配額
 * @param {string} symbol - 股票代碼
 * @returns {Promise<{revenue: Array, grossMargin: Array, netMargin: Array}>}
 *   revenue: [[fiscalDateEnding, 美元原值], ...]
 *   grossMargin/netMargin: [[fiscalDateEnding, 百分比], ...]
 */
async function fetchUSStockRevenueAndMargins(symbol) {
    const body = await fetchIncomeStatement(symbol);

    // 優先使用季報；剛上市的新股在 Alpha Vantage 可能只有年報，退而求其次使用年報
    const reports = body?.quarterlyReports?.length
        ? body.quarterlyReports
        : body?.annualReports;

    if (!reports?.length) {
        console.warn(
            `  ⚠️ ${symbol} Revenue/Margins: Income Statement 缺少 quarterly/annual reports`,
            body ? JSON.stringify(body).substring(0, 200) : 'null'
        );
        return { revenue: [], grossMargin: [], netMargin: [] };
    }

    const revenue = [];
    const grossMargin = [];
    const netMargin = [];

    for (const report of reports) {
        const date = report.fiscalDateEnding;
        const rev = parseFloat(report.totalRevenue);
        const gross = parseFloat(report.grossProfit);
        const ni = parseFloat(report.netIncome);

        if (isNaN(rev) || rev <= 0) continue;

        revenue.push([date, rev]);

        if (!isNaN(gross)) {
            grossMargin.push([date, Number(((gross / rev) * 100).toFixed(2))]);
        }
        if (!isNaN(ni)) {
            netMargin.push([date, Number(((ni / rev) * 100).toFixed(2))]);
        }
    }

    const byDate = (a, b) => a[0].localeCompare(b[0]);
    revenue.sort(byDate);
    grossMargin.sort(byDate);
    netMargin.sort(byDate);

    return { revenue, grossMargin, netMargin };
}

/**
 * 抓取美股 FCF（自由現金流）資料
 * FCF = Operating Cash Flow - Capital Expenditures
 * @param {string} symbol - 股票代碼
 * @returns {Promise<Array>} FCF 資料陣列 [[date, value], ...]
 */
async function fetchUSStockFCF(symbol) {
    const url = `https://www.alphavantage.co/query?function=CASH_FLOW&symbol=${symbol}`;
    const body = await callAlphaVantageApi(url, `${symbol} Cash Flow`);

    // 優先使用季報；剛上市的新股在 Alpha Vantage 可能只有年報，退而求其次使用年報
    const reports = body?.quarterlyReports?.length ? body.quarterlyReports : body?.annualReports;
    if (!reports?.length) {
        console.warn(
            `  ⚠️ ${symbol} FCF: Cash Flow 缺少 quarterly/annual reports`,
            body ? JSON.stringify(body).substring(0, 200) : 'null'
        );
        return [];
    }

    const fcfData = [];
    for (const report of reports) {
        const date = report.fiscalDateEnding;
        const operatingCashFlow = parseFloat(report.operatingCashflow);
        const capitalExpenditures = parseFloat(report.capitalExpenditures);

        // FCF = 營業現金流 - 資本支出（資本支出通常為正數表示支出）
        if (!isNaN(operatingCashFlow) && !isNaN(capitalExpenditures)) {
            const fcf = operatingCashFlow - Math.abs(capitalExpenditures);
            // 轉換為百萬美元
            fcfData.push([date, Number((fcf / 1000000).toFixed(2))]);
        }
    }

    fcfData.sort((a, b) => a[0].localeCompare(b[0]));
    return fcfData;
}

/**
 * 抓取美股最新股價並計算本益比
 * 格式與台股一致：[[date, value], ...]
 * 由於無法取得歷史股價，僅計算最新一期的 PER
 * @param {string} symbol - 股票代碼
 * @param {Array} epsData - EPS 資料陣列
 * @returns {Promise<Array|null>} 本益比資料陣列 [[date, value], ...]
 */
async function fetchUSStockPER(symbol, epsData) {
    if (!epsData || epsData.length < 4) {
        return null;
    }

    // 取得最新股價
    const url = `https://www.alphavantage.co/query?function=GLOBAL_QUOTE&symbol=${symbol}`;
    const body = await callAlphaVantageApi(url, `${symbol} Quote`);

    if (!body || !body['Global Quote'] || !body['Global Quote']['05. price']) {
        console.warn(
            `  ⚠️ ${symbol} PER: Quote 缺少 Global Quote 資料`,
            body ? JSON.stringify(body).substring(0, 200) : 'null'
        );
        return null;
    }

    const price = parseFloat(body['Global Quote']['05. price']);
    if (isNaN(price) || price <= 0) {
        return null;
    }

    // 計算近 4 季 EPS（TTM EPS）
    const lastFourQuarters = epsData.slice(-4);
    const ttmEps = lastFourQuarters.reduce((sum, [, eps]) => sum + eps, 0);

    if (ttmEps <= 0) {
        return null;
    }

    // 計算本益比
    const per = price / ttmEps;
    const today = dayjs().format('YYYY-MM-DD');

    // 返回最近 EPS 日期及最新計算的 PER
    // 使用最近 EPS 的日期作為參考
    const lastEpsDate = epsData[epsData.length - 1][0];

    return [[lastEpsDate, Number(per.toFixed(2))]];
}

/**
 * 使用 yfinance（Python）作為備援抓取美股基本面資料
 * 在 Alpha Vantage 無資料或所有 Key 配額耗盡時呼叫
 * @param {string} symbol - 股票代碼
 * @param {'eps'|'dividend'|'roe'|'per'|'fcf'} type - 資料類型
 * @returns {Object|null} { data: [...] } 或 null（失敗時）
 */
function fetchWithYfinance(symbol, type) {
    const scriptPath = resolve(__dirname_crawler, 'yfinance_fallback.py');
    const python = process.platform === 'win32' ? 'python' : 'python3';

    console.log(`  🐍 [yfinance] 嘗試備援抓取 ${symbol} ${type}...`);

    const result = spawnSync(python, [scriptPath, symbol, type], {
        encoding: 'utf8',
        timeout: 30000,
    });

    if (result.error) {
        console.warn(`  ⚠️ [yfinance] 執行失敗: ${result.error.message}`);
        return null;
    }

    if (result.status !== 0) {
        const errMsg = (result.stderr || '').trim();
        console.warn(`  ⚠️ [yfinance] 非零退出碼: ${result.status}${errMsg ? ` - ${errMsg}` : ''}`);
        return null;
    }

    try {
        const parsed = JSON.parse((result.stdout || '').trim());
        if (parsed.error) {
            console.warn(`  ⚠️ [yfinance] ${symbol} ${type}: ${parsed.error}`);
            return null;
        }
        // revenue_margins 型別回傳的 data 是物件，其他型別是陣列
        let countLabel;
        if (Array.isArray(parsed.data)) {
            countLabel = `${parsed.data.length} 筆資料`;
        } else if (parsed.data && typeof parsed.data === 'object') {
            const parts = Object.entries(parsed.data).map(
                ([k, v]) => `${k}=${Array.isArray(v) ? v.length : '?'}`
            );
            countLabel = parts.join(', ');
        } else {
            countLabel = '無資料';
        }
        console.log(`  ✅ [yfinance] ${symbol} ${type}: 取得 ${countLabel}`);
        return parsed;
    } catch (e) {
        console.warn(`  ⚠️ [yfinance] JSON 解析失敗: ${e.message}`);
        return null;
    }
}

/**
 * 儲存資料到 JSON 檔案
 */
async function saveToJson(stockId, filename, data) {
    const rootDir = process.cwd();
    const stockDir = resolve(rootDir, 'public/data', stockId);

    await fs.mkdir(stockDir, { recursive: true });

    const filePath = resolve(stockDir, filename);
    // dividend.json 需要 pretty print，其他都是緊湊格式
    const content =
        filename === 'dividend.json' ? JSON.stringify(data, null, 2) : JSON.stringify(data);

    await fs.writeFile(filePath, content, 'utf8');
    return filePath;
}

/**
 * 合併新舊時間序列資料（[[date, value], ...]），避免每次覆寫損失歷史
 * 以日期為 key 去重，最後由舊到新排序。適用於 eps.json / roe.json / fcf.json
 *
 * 【防呆策略 (2026-07 加入，2026-11 修正)】
 * 由於 Alpha Vantage 免費版與 yfinance 都可能只回近幾筆季度資料，若既有資料是
 * 手動回補的完整 5 年歷史 (20 筆)，本函式需避免爬蟲把「稀疏、來源不明」的資料
 * 隨便蓋掉既有值。因此：
 *   - authoritative = false（例如 yfinance 備援）：只補新日期，絕不覆寫既有值。
 *     （yfinance 回傳的是 GAAP 原始 EPS，口徑常與 Alpha Vantage 的 reportedEPS
 *     不同，不該用它覆寫其他來源已有的值。）
 *   - authoritative = true（呼叫端已確認是 Alpha Vantage 當次直接回傳的資料）：
 *     新值會覆寫既有值。Alpha Vantage 的 EARNINGS 等端點每次都回傳「完整」歷史，
 *     不是稀疏資料，且是本爬蟲設計上的主要權威來源；若既有值跟它不同（可能是
 *     手動回補的 GAAP 數字、或是先前某次 AV 配額用盡時被 yfinance 寫入的錯誤
 *     口徑數字），應該讓 AV 的最新資料自我修正，而不是永久卡死在舊值。
 *
 * 2026-11：發現 NVDA 2026-07-31 季 EPS 被凍結在 0.99（來自某次非 AV 的來源），
 * 但 AV 目前回傳的權威值是 2.22；同時 ADI / CRM / DIS / LLY 等股票整段歷史都
 * 卡在非 AV 口徑（疑似手動回補 GAAP EPS）。根因就是呼叫端把 AV 資料與 yfinance
 * 資料「混在同一個陣列」後才呼叫本函式、導致 authoritative 旗標對單一日期失真，
 * 因此被暫時關閉。修正後呼叫端須分開呼叫（見 fetchUSStockFundamental 內 EPS
 * 區塊），本函式才能安全地依 authoritative 覆寫。
 *
 * @param {string} stockId - 股票代碼
 * @param {string} filename - 檔名
 * @param {Array} newData - 新抓取資料 [[date, value], ...]
 * @param {boolean} authoritative - true：新值覆寫既有值（僅限單一來源、未與其他來源混合的資料）；
 *                                    false：只補既有資料沒有的日期，絕不覆寫
 * @returns {Promise<Array>} 合併後的完整陣列
 */
async function mergeSeriesData(stockId, filename, newData, authoritative = true) {
    const rootDir = process.cwd();
    const filePath = resolve(rootDir, 'public/data', stockId, filename);

    let existingData = [];
    try {
        const raw = await fs.readFile(filePath, 'utf8');
        existingData = JSON.parse(raw);
    } catch {
        // 檔案不存在或解析失敗，從空陣列開始
    }

    const map = new Map(existingData.map(item => [item[0], item[1]]));
    let addedDates = 0;
    let skippedDates = 0;
    let overwrittenDates = 0;
    for (const [date, value] of newData) {
        if (!map.has(date)) {
            map.set(date, value);
            addedDates++;
        } else if (authoritative && map.get(date) !== value) {
            console.log(
                `  ♻️ [${stockId}/${filename}] ${date} 權威來源覆寫：${map.get(date)} → ${value}`
            );
            map.set(date, value);
            overwrittenDates++;
        } else {
            skippedDates++;
        }
    }

    const merged = [...map.entries()].map(([d, v]) => [d, v]);
    merged.sort((a, b) => a[0].localeCompare(b[0]));

    // 【防呆告警 1】新資料筆數少於既有的 50% → 可能來源退化，值得留意
    if (existingData.length >= 4 && newData.length > 0 && newData.length < existingData.length * 0.5) {
        console.warn(
            `  ⚠️ [${stockId}/${filename}] 新資料只有 ${newData.length} 筆，既有已有 ${existingData.length} 筆 —` +
                ` 疑似來源退化，僅補新日期未覆寫舊值`
        );
    }

    // 【防呆告警 2】新資料的日期範圍完全落在既有資料的日期範圍內 (無新資訊)
    if (
        existingData.length > 0 &&
        newData.length > 0 &&
        addedDates === 0
    ) {
        const existingLatest = existingData
            .map(r => r[0])
            .sort()
            .pop();
        console.log(
            `  ℹ️ [${stockId}/${filename}] 新資料 ${newData.length} 筆全部已存在 (既有最新: ${existingLatest})，無新增`
        );
    }

    // 【防呆告警 3】既有資料的最新日期比新資料最新日期還新 → 爬蟲拿到過期資料
    if (existingData.length > 0 && newData.length > 0) {
        const existingLatest = existingData.map(r => r[0]).sort().pop();
        const newLatest = newData.map(r => r[0]).sort().pop();
        if (existingLatest > newLatest) {
            console.warn(
                `  ⚠️ [${stockId}/${filename}] 新資料最新日期 (${newLatest}) 比既有 (${existingLatest}) 舊 —` +
                    ` 爬蟲可能拿到過時資料`
            );
        }
    }

    console.log(
        `  💾 [${stockId}/${filename}] 合併結果：+${addedDates} 新日期 / ${overwrittenDates} 覆寫 / ${skippedDates} 已存在 → 總 ${merged.length} 筆`
    );

    return merged;
}

/**
 * 抓取所有美股的基本面資料（並行加速版）
 * @param {Array} stocks - 股票列表
 * @returns {Promise<Object>} 處理結果
 */
export async function fetchUSStockFundamental(stocks) {
    const logs = [];
    let epsCount = 0;
    let dividendCount = 0;
    let roeCount = 0;
    let perCount = 0;
    let fcfCount = 0;
    let revenueCount = 0;
    let grossMarginCount = 0;
    let netMarginCount = 0;

    console.log(`使用 ${ALPHA_VANTAGE_API_KEYS.length} 組 API Key 並行抓取`);
    console.log('='.repeat(60));

    for (const stock of stocks) {
        const symbol = stock.id;
        const isETF = stock.type === 'us_etf';
        const typeLabel = isETF ? 'ETF' : '個股';
        console.log(`\n📈 開始抓取 ${symbol} (${stock.name}) [${typeLabel}]...`);
        logs.push(`\n開始抓取 ${symbol} (${stock.name}) [${typeLabel}] 的基本面資料...`);

        // 清空 INCOME_STATEMENT 快取（此快取為 per-symbol 共用，換股必須清除）
        _incomeStatementCache.clear();

        // 若本地 eps.json 最新日期距今 < 60 天，且所有預期產出檔案都存在，則跳過季報類 API
        // （只有 PER/股價會照常更新）；用於節省 Alpha Vantage 每日 API 額度。
        // 任一預期檔案不存在 → 強制抓取（自動偵測新股/新欄位擴充）
        const skipCheck = !isETF
            ? await shouldSkipQuarterlyFetch(symbol, 60)
            : { skip: false, reason: 'ETF 不執行季報 skip' };
        const skipQuarterly = skipCheck.skip;
        if (skipQuarterly) {
            console.log(`  ⏭️  ${symbol} 跳過季報類抓取 (${skipCheck.reason})`);
            logs.push(`  ⏭️  ${symbol} 跳過季報類抓取 (${skipCheck.reason})`);
        } else if (!isETF) {
            console.log(`  ▶️  ${symbol} 需抓取季報 (${skipCheck.reason})`);
        }

        try {
            // ETF 只抓取 Dividend，個股抓取全部
            if (!isETF) {
                // 1. 抓取 EPS（若季報未過期則從本地讀取，僅供 PER 計算用）
                let mergedEps;
                if (skipQuarterly) {
                    // 直接讀本地 eps.json 提供給 PER 計算
                    try {
                        const raw = await fs.readFile(
                            resolve(process.cwd(), 'public/data', symbol, 'eps.json'),
                            'utf8'
                        );
                        mergedEps = JSON.parse(raw);
                    } catch {
                        mergedEps = [];
                    }
                } else {
                    // 完整抓取流程
                    // 【2026-11 修正】AV 與 yfinance 的 EPS 口徑不同（AV 的 reportedEPS
                    // 是對比分析師預估用的調整後數字，yfinance 是財報原始 GAAP EPS）。
                    // 兩者絕不能先在記憶體裡合併成一個陣列再整批傳給 mergeSeriesData，
                    // 否則 authoritative 旗標會對單一日期失真。因此分開呼叫兩次：
                    //   1. AV 資料（authoritative = true）→ 可覆寫既有值，讓 AV 自我修正。
                    //   2. yfinance 只用來補 AV 沒有的日期（authoritative = false）→ 絕不覆寫。
                    const avEpsData = await fetchUSStockEPS(symbol);
                    const epsFromAlphaVantage = avEpsData.length > 0;

                    if (epsFromAlphaVantage) {
                        mergedEps = await mergeSeriesData(symbol, 'eps.json', avEpsData, true);
                        await saveToJson(symbol, 'eps.json', mergedEps);
                    } else {
                        mergedEps = [];
                    }

                    const yf = fetchWithYfinance(symbol, 'eps');
                    if (yf?.data?.length) {
                        mergedEps = await mergeSeriesData(symbol, 'eps.json', yf.data, false);
                        await saveToJson(symbol, 'eps.json', mergedEps);
                    }

                    if (mergedEps.length > 0) {
                        logs.push(`  ✓ ${symbol} EPS (${mergedEps.length} 筆)`);
                        epsCount++;
                    } else {
                        logs.push(`  ✗ ${symbol} 無 EPS 資料`);
                    }
                }

                // 2. 抓取 PER（每次都要更新，因為股價每天變）
                if (mergedEps && mergedEps.length > 0) {
                    let perData = await fetchUSStockPER(symbol, mergedEps);
                    if (!perData || perData.length === 0) {
                        const yf = fetchWithYfinance(symbol, 'per');
                        if (yf?.data?.length) perData = yf.data;
                    }
                    if (perData && perData.length > 0) {
                        await saveToJson(symbol, 'per.json', perData);
                        const lastPer = perData[perData.length - 1][1];
                        logs.push(`  ✓ ${symbol} PER (${perData.length} 筆, 最新: ${lastPer})`);
                        perCount++;
                    }
                }
            }

            // 3. 抓取 Dividend（個股和 ETF 都要抓；skip 模式下個股省略，ETF 仍要）
            if (!skipQuarterly) {
                let dividendData = await fetchUSStockDividend(symbol);
                if (dividendData.length === 0) {
                    const yf = fetchWithYfinance(symbol, 'dividend');
                    if (yf?.data?.length) dividendData = yf.data;
                }
                if (dividendData.length > 0) {
                    await saveToJson(symbol, 'dividend.json', dividendData);
                    logs.push(`  ✓ ${symbol} Dividend (${dividendData.length} 筆)`);
                    dividendCount++;
                } else {
                    logs.push(`  ✗ ${symbol} 無 Dividend 資料`);
                }
            }

            // 4~6. 抓取 ROE / FCF / Revenue+Margins（僅個股，且 skip 模式下省略）
            if (!isETF && !skipQuarterly) {
                let roeData = await fetchUSStockROE(symbol);
                const roeFromAlphaVantage = roeData.length > 0;
                if (roeData.length === 0) {
                    // Alpha Vantage 無 ROE（新股季報/年報缺漏）時，備援 yfinance
                    const yf = fetchWithYfinance(symbol, 'roe');
                    if (yf?.data?.length) roeData = yf.data;
                }
                if (roeData.length > 0) {
                    // 合併既有資料：yfinance 備援只補缺漏不覆寫 Alpha Vantage 值
                    const mergedRoe = await mergeSeriesData(
                        symbol,
                        'roe.json',
                        roeData,
                        roeFromAlphaVantage
                    );
                    await saveToJson(symbol, 'roe.json', mergedRoe);
                    logs.push(`  ✓ ${symbol} ROE (${mergedRoe.length} 筆)`);
                    roeCount++;
                } else {
                    logs.push(`  ✗ ${symbol} 無 ROE 資料`);
                }

                // 5. 抓取 FCF（僅個股，失敗時備援 yfinance）
                let fcfData = await fetchUSStockFCF(symbol);
                const fcfFromAlphaVantage = fcfData.length > 0;
                if (fcfData.length === 0) {
                    // Alpha Vantage 無 FCF（新股季報/年報缺漏）時，備援 yfinance
                    const yf = fetchWithYfinance(symbol, 'fcf');
                    if (yf?.data?.length) fcfData = yf.data;
                }
                if (fcfData.length > 0) {
                    // 合併既有資料：yfinance 備援只補缺漏不覆寫 Alpha Vantage 值
                    const mergedFcf = await mergeSeriesData(
                        symbol,
                        'fcf.json',
                        fcfData,
                        fcfFromAlphaVantage
                    );
                    await saveToJson(symbol, 'fcf.json', mergedFcf);
                    logs.push(`  ✓ ${symbol} FCF (${mergedFcf.length} 筆)`);
                    fcfCount++;
                } else {
                    logs.push(`  ✗ ${symbol} 無 FCF 資料`);
                }

                // 6. 抓取 Revenue / Gross Margin / Net Margin（僅個股，失敗時備援 yfinance）
                //    共用 fetchIncomeStatement 快取，若 ROE 已呼叫過則不會再耗 API 配額
                let { revenue, grossMargin, netMargin } =
                    await fetchUSStockRevenueAndMargins(symbol);
                const revenueFromAlphaVantage = revenue.length > 0;

                if (revenue.length === 0) {
                    // Alpha Vantage 無 Income Statement 資料時，備援 yfinance
                    const yf = fetchWithYfinance(symbol, 'revenue_margins');
                    if (yf?.data) {
                        revenue = yf.data.revenue || [];
                        grossMargin = yf.data.grossMargin || [];
                        netMargin = yf.data.netMargin || [];
                    }
                }

                if (revenue.length > 0) {
                    const mergedRev = await mergeSeriesData(
                        symbol,
                        'revenue.json',
                        revenue,
                        revenueFromAlphaVantage
                    );
                    await saveToJson(symbol, 'revenue.json', mergedRev);
                    logs.push(`  ✓ ${symbol} Revenue (${mergedRev.length} 筆)`);
                    revenueCount++;
                } else {
                    logs.push(`  ✗ ${symbol} 無 Revenue 資料`);
                }

                if (grossMargin.length > 0) {
                    const mergedGm = await mergeSeriesData(
                        symbol,
                        'gross_margin.json',
                        grossMargin,
                        revenueFromAlphaVantage
                    );
                    await saveToJson(symbol, 'gross_margin.json', mergedGm);
                    logs.push(`  ✓ ${symbol} GrossMargin (${mergedGm.length} 筆)`);
                    grossMarginCount++;
                } else {
                    logs.push(`  ✗ ${symbol} 無 GrossMargin 資料`);
                }

                if (netMargin.length > 0) {
                    const mergedNm = await mergeSeriesData(
                        symbol,
                        'net_margin.json',
                        netMargin,
                        revenueFromAlphaVantage
                    );
                    await saveToJson(symbol, 'net_margin.json', mergedNm);
                    logs.push(`  ✓ ${symbol} NetMargin (${mergedNm.length} 筆)`);
                    netMarginCount++;
                } else {
                    logs.push(`  ✗ ${symbol} 無 NetMargin 資料`);
                }
            }

            console.log(`  ✅ ${symbol} 完成`);
        } catch (error) {
            logs.push(`  ✗ 抓取 ${symbol} 失敗: ${error.message}`);
            console.error(`  ❌ ${symbol} 失敗: ${error.message}`);
        }

        // 每檔股票間延遲 12 秒，避免觸發 Alpha Vantage 未公開的頻率限制
        if (stocks.indexOf(stock) < stocks.length - 1) {
            console.log('  ⏳ 等待 12 秒後抓取下一檔...');
            await sleep(12000);
        }
    }

    // 輸出統計
    console.log('\n' + '='.repeat(60));
    console.log('API Key 使用統計:');
    for (const key of ALPHA_VANTAGE_API_KEYS) {
        console.log(`  Key ${keyLabel(key)}: ${keyCallCount.get(key) || 0} 次`);
    }
    console.log(`總呼叫次數: ${totalApiCalls}`);

    return {
        epsCount,
        dividendCount,
        roeCount,
        perCount,
        fcfCount,
        revenueCount,
        grossMarginCount,
        netMarginCount,
        logs,
    };
}
