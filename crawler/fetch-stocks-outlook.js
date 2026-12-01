/**
 * 抓取股票未來展望分析師共識資料（使用 yahoo-finance2 套件）
 *
 * - 對「未來展望」白名單股票（台股 6 檔 + 美股 12 檔）抓取分析師共識
 * - 將分析師共識寫入 public/data/{id}/outlook.json 的 `live` 區塊
 * - 同時自動補齊 years[] 中當年度與下一年度若為空的欄位
 * - 不會覆寫 drivers/risks 等策展內容
 *
 * 用法：
 *   node crawler/fetch-stocks-outlook.js
 *   node crawler/fetch-stocks-outlook.js --only 2330,NVDA
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import yahooFinanceModule from 'yahoo-finance2';

// v3 改為 class，需要 new 一個實例（v2 是 default export 的 singleton）
const YahooFinanceCtor =
    typeof yahooFinanceModule === 'function'
        ? yahooFinanceModule
        : yahooFinanceModule?.default || yahooFinanceModule;
const yahooFinance =
    typeof YahooFinanceCtor === 'function' ? new YahooFinanceCtor() : yahooFinanceModule;

// 關閉 yahoo-finance2 的 schema 驗證警告（避免 stdout 噪音）
if (typeof yahooFinance.suppressNotices === 'function') {
    yahooFinance.suppressNotices(['yahooSurvey', 'ripHistorical']);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '../');
const DATA_DIR = path.join(ROOT_DIR, 'public/data');

// 「未來展望」支援的股票清單（與前端 StockDetail.vue 中 OUTLOOK_IDS 對應）
const TW_IDS = ['2330', '2454', '2308', '2885', '2317', '2412'];
const US_IDS = ['NVDA', 'TSM', 'MSFT', 'GOOGL', 'AMZN', 'META', 'AAPL', 'TSLA', 'ORCL', 'BRK-B', 'MU', 'MRVL'];

/**
 * 將內部代號轉為 Yahoo Finance ticker
 *   2330  → 2330.TW
 *   BRK-B → BRK-B
 */
function toYahooSymbol(id) {
    if (/^\d+/.test(id)) return `${id}.TW`;
    return id;
}

/**
 * yahoo-finance2 回傳的數值欄位通常是 number 或 { raw, fmt }，統一取 number
 */
function numOrNull(val) {
    if (val == null) return null;
    if (typeof val === 'number') return Number.isFinite(val) ? val : null;
    if (typeof val === 'object' && 'raw' in val) {
        return Number.isFinite(val.raw) ? val.raw : null;
    }
    const n = parseFloat(val);
    return Number.isFinite(n) ? n : null;
}

/**
 * 透過 yahoo-finance2 取得分析師共識
 * @param {string} symbol Yahoo ticker（例：2330.TW、NVDA）
 * @returns {Promise<Object|null>} 標準化後的共識資料
 */
async function fetchYahooSummary(symbol) {
    const result = await yahooFinance.quoteSummary(symbol, {
        modules: [
            'financialData',
            'defaultKeyStatistics',
            'summaryDetail',
            'earningsTrend',
            'price',
        ],
    });

    if (!result) return null;

    const fd = result.financialData || {};
    const ks = result.defaultKeyStatistics || {};
    const sd = result.summaryDetail || {};
    const et = result.earningsTrend || {};
    const pr = result.price || {};

    // 從 earningsTrend 取本年度與下一年度的 EPS / 營收平均估值
    const trends = Array.isArray(et.trend) ? et.trend : [];
    const trend0y = trends.find(t => t.period === '0y') || {};
    const trend1y = trends.find(t => t.period === '+1y') || {};

    return {
        symbol,
        currency: pr.currency || null,
        currentPrice: numOrNull(fd.currentPrice),
        targetMeanPrice: numOrNull(fd.targetMeanPrice),
        targetLowPrice: numOrNull(fd.targetLowPrice),
        targetHighPrice: numOrNull(fd.targetHighPrice),
        recommendationKey: fd.recommendationKey || null,
        numberOfAnalystOpinions: numOrNull(fd.numberOfAnalystOpinions),
        grossMargins: numOrNull(fd.grossMargins),
        profitMargins: numOrNull(fd.profitMargins),
        returnOnEquity: numOrNull(fd.returnOnEquity),
        revenueGrowth: numOrNull(fd.revenueGrowth),
        earningsGrowth: numOrNull(fd.earningsGrowth),
        forwardEps: numOrNull(ks.forwardEps),
        trailingEps: numOrNull(ks.trailingEps),
        forwardPE: numOrNull(ks.forwardPE),
        trailingPE: numOrNull(sd.trailingPE),
        dividendRate: numOrNull(sd.dividendRate),
        dividendYield: numOrNull(sd.dividendYield),
        currentYearEpsAvg: numOrNull(trend0y.earningsEstimate?.avg),
        currentYearRevenueAvg: numOrNull(trend0y.revenueEstimate?.avg),
        nextYearEpsAvg: numOrNull(trend1y.earningsEstimate?.avg),
        nextYearRevenueAvg: numOrNull(trend1y.revenueEstimate?.avg),
        currentYearEndDate: trend0y.endDate ? String(trend0y.endDate).slice(0, 10) : null,
        nextYearEndDate: trend1y.endDate ? String(trend1y.endDate).slice(0, 10) : null,
    };
}

/**
 * 將分析師共識合併到 outlook.json
 *   - 寫入 `live` 區塊（完整保留）
 *   - 若 years[] 中當年/下一年的 revenue/eps/grossMargin/priceMid 為空字串，用估值補齊
 *   - 不覆寫 drivers/risks 等策展內容
 */
function mergeIntoOutlook(outlook, live) {
    if (!outlook || !live) return outlook;

    outlook.live = {
        ...live,
        fetchedAt: new Date().toISOString(),
    };
    outlook.updatedAt = new Date().toISOString().slice(0, 10);

    const now = new Date();
    const currentYear = now.getFullYear();
    const isUS = !/\.TW$/.test(live.symbol);

    const years = Array.isArray(outlook.years) ? outlook.years : [];

    /** 取得 year 字串中的數字部份（FY2025 → 2025） */
    const yearNum = y => parseInt(String(y || '').replace(/\D/g, ''), 10);

    /** 將 0~1 毛利轉百分比字串 */
    const pctStr = n => (n != null ? `${(n * 100).toFixed(1)}%` : '');

    /** 將大數值轉為適當單位字串 */
    const moneyStr = n => {
        if (n == null) return '';
        if (isUS) return `~${(n / 1e9).toFixed(1)}`;
        return `~${(n / 1e8).toFixed(0)}`;
    };

    // 當年度
    const currentRow = years.find(r => yearNum(r.year) === currentYear);
    if (currentRow) {
        if (!currentRow.eps && live.currentYearEpsAvg != null) {
            currentRow.eps = live.currentYearEpsAvg.toFixed(2);
        }
        if (!currentRow.revenue && live.currentYearRevenueAvg != null) {
            currentRow.revenue = moneyStr(live.currentYearRevenueAvg);
        }
        if (!currentRow.grossMargin && live.grossMargins != null) {
            currentRow.grossMargin = pctStr(live.grossMargins);
        }
        if (!currentRow.priceMid && live.targetMeanPrice != null) {
            currentRow.priceMid = live.targetMeanPrice.toFixed(0);
        }
        if (!currentRow.priceLow && live.targetLowPrice != null) {
            currentRow.priceLow = live.targetLowPrice.toFixed(0);
        }
        if (!currentRow.priceHigh && live.targetHighPrice != null) {
            currentRow.priceHigh = live.targetHighPrice.toFixed(0);
        }
        if (!currentRow.pe && live.trailingPE != null) {
            currentRow.pe = `~${live.trailingPE.toFixed(0)}x`;
        }
    }

    // 下一年度（預估）：僅補 EPS / 營收 / forwardPE（target price 是 12 個月目標，不適用 +1y）
    const nextRow = years.find(r => yearNum(r.year) === currentYear + 1);
    if (nextRow) {
        if (!nextRow.eps && live.nextYearEpsAvg != null) {
            nextRow.eps = live.nextYearEpsAvg.toFixed(2);
        }
        if (!nextRow.revenue && live.nextYearRevenueAvg != null) {
            nextRow.revenue = moneyStr(live.nextYearRevenueAvg);
        }
        if (!nextRow.pe && live.forwardPE != null) {
            nextRow.pe = `~${live.forwardPE.toFixed(0)}x`;
        }
    }

    return outlook;
}

/**
 * 處理單一股票
 * @param {string} id - 內部代號
 */
async function processStock(id) {
    const symbol = toYahooSymbol(id);
    const outlookPath = path.join(DATA_DIR, id, 'outlook.json');

    if (!fs.existsSync(outlookPath)) {
        console.log(`[${id}] 跳過：找不到 ${outlookPath}`);
        return { id, status: 'skip' };
    }

    try {
        const live = await fetchYahooSummary(symbol);
        if (!live) {
            console.log(`[${id}] 跳過：Yahoo 無資料`);
            return { id, status: 'no-data' };
        }

        const outlook = JSON.parse(fs.readFileSync(outlookPath, 'utf8'));
        const merged = mergeIntoOutlook(outlook, live);
        fs.writeFileSync(outlookPath, JSON.stringify(merged, null, 4) + '\n', 'utf8');

        console.log(
            `[${id}] ✓ targetMid=${live.targetMeanPrice} forwardEps=${live.forwardEps} ` +
                `forwardPE=${live.forwardPE} grossMargins=${live.grossMargins}`
        );
        return { id, status: 'ok' };
    } catch (e) {
        console.error(`[${id}] ✗ 失敗：${e.message}`);
        return { id, status: 'error', error: e.message };
    }
}

/**
 * 主程式
 */
async function main() {
    const args = process.argv.slice(2);
    const onlyArgIdx = args.indexOf('--only');
    let ids = [...TW_IDS, ...US_IDS];
    if (onlyArgIdx >= 0 && args[onlyArgIdx + 1]) {
        const onlyList = args[onlyArgIdx + 1].split(',').map(s => s.trim());
        ids = ids.filter(id => onlyList.includes(id));
    }

    console.log(`[outlook] 開始抓取 ${ids.length} 檔分析師共識...`);

    const results = [];
    for (const id of ids) {
        const r = await processStock(id);
        results.push(r);
        // 避免 Yahoo 速率限制：每筆間隔 1.5 秒
        await new Promise(res => setTimeout(res, 1500));
    }

    const ok = results.filter(r => r.status === 'ok').length;
    const fail = results.filter(r => r.status === 'error').length;
    console.log(`[outlook] 完成：成功 ${ok}、失敗 ${fail}、總計 ${results.length}`);

    // 全部失敗則以非零退出，便於 GitHub Actions 偵測
    if (results.length > 0 && ok === 0) process.exit(2);
}

main().catch(e => {
    console.error('[outlook] 未捕獲例外：', e);
    process.exit(1);
});
