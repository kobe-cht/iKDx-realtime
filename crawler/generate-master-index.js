/**
 * 產生全站總 index：public/data/index.json
 *
 * 設計理念：
 *   前端只讀「檔名固定」的 data/index.json（透過 _headers 設 no-store 保證拿最新），
 *   由 index 告訴前端每支股票的期間檔實際檔名，前端不再自行推算檔名。
 *   期間檔（YYYYMMDD.json）的內容一旦寫出就不會變 → 可 immutable 永久快取。
 *
 * 觸發時機：
 *   所有爬蟲（台股、美股、基金、指數...）跑完之後最後一步呼叫 generateMasterIndex()
 *   （或 CLI 直接 `node crawler/generate-master-index.js`）。
 *
 * 產出格式（範例）：
 * {
 *   "updated": "20260702",                        // 本次 index 產生時間（YYYYMMDD）
 *   "generated_at": "2026-07-02T09:15:32+08:00",  // ISO 8601 詳細時間
 *   "count": 375,                                 // 有資料的股票數
 *   "stocks": {
 *     "0050": {
 *       "latest": "20260701",                     // 資料最新日期（取自 all.json 最後一筆）
 *       "files": {
 *         "1":  "20260701.json",
 *         "5":  "20260627.json",
 *         "15": "20260617.json",
 *         "30": "20260602.json",
 *         "60": "20260503.json"
 *       },
 *       "has_all": true,                          // 是否有 all.json
 *       "has_dividend": true,                     // 是否有 dividend.json
 *       "has_eps": true,                          // 是否有 eps.json（美股 ETF / 部分特殊股無）
 *       "has_per": true,                          // 是否有 per.json
 *       "has_pbr": true,                          // 是否有 pbr.json
 *       "has_roe": true,                          // 是否有 roe.json
 *       "has_gross_margin": true,                 // 是否有 gross_margin.json（金融股常缺）
 *       "has_net_margin": true,                   // 是否有 net_margin.json
 *       "has_fcf": true,                          // 是否有 fcf.json
 *       "has_revenue": true                       // 是否有 revenue.json
 *     },
 *     ...
 *   }
 * }
 */
import { promises as fs } from 'fs';
import { resolve, join } from 'path';
import dayjs from './lib/dayjs-lib.js';
import { isMainModule } from './config.js';

const DATA_ROOT = resolve(process.cwd(), 'public/data');
const INDEX_PATH = resolve(DATA_ROOT, 'index.json');
const PERIOD_DAYS = [1, 5, 15, 30, 60];
const DATE_FILE_PATTERN = /^(\d{8})\.json$/;

// 財務指標檔案清單 (檔名 → index 欄位名)
// 前端依這些旗標決定是否 fetch，避免撞到不存在的檔而收到 Cloudflare Pages 的 SPA fallback HTML。
const METRIC_FILES = {
    'dividend.json': 'has_dividend',
    'eps.json': 'has_eps',
    'per.json': 'has_per',
    'pbr.json': 'has_pbr',
    'roe.json': 'has_roe',
    'gross_margin.json': 'has_gross_margin',
    'net_margin.json': 'has_net_margin',
    'fcf.json': 'has_fcf',
    'revenue.json': 'has_revenue',
};

/**
 * 讀取單一資料檔的日期範圍（first / last）
 * 兩種格式：
 *   K 線：[[date, o, h, l, c, v], ...]
 *   基金：[[date, nav], ...]
 * 日期在 row[0]，可能是 "20260701" 或 "20260701 13:30:00"，取前 8 碼
 *
 * @returns {Promise<{first: string, last: string, count: number} | null>}
 */
async function readDateRange(jsonPath) {
    try {
        const content = await fs.readFile(jsonPath, 'utf8');
        const arr = JSON.parse(content);
        if (!Array.isArray(arr) || arr.length === 0) return null;
        const firstRow = arr[0];
        const lastRow = arr[arr.length - 1];
        if (!Array.isArray(firstRow) || !firstRow[0]) return null;
        if (!Array.isArray(lastRow) || !lastRow[0]) return null;
        const first = String(firstRow[0]).substring(0, 8);
        const last = String(lastRow[0]).substring(0, 8);
        if (!/^\d{8}$/.test(first) || !/^\d{8}$/.test(last)) return null;
        return { first, last, count: arr.length };
    } catch {
        return null;
    }
}

/**
 * 讀 all.json 的最後一筆日期（薄封裝）
 */
async function readLatestDateFromAll(allJsonPath) {
    const range = await readDateRange(allJsonPath);
    return range?.last || null;
}

/**
 * 掃描單支股票目錄，決定各 period 對應哪個檔名
 *
 * 策略（v2 — 依實際資料範圍決定，不依檔名反推）：
 *   1. 讀 all.json 取得 latest（資料真實最新日）
 *   2. 讀每個 YYYYMMDD.json，取得 (first, last, count)
 *   3. 對每個 period 找「last == latest 且 (latest - first) 天數最接近 period-1」的檔
 *      → 保證檔內最後一筆一定是最新資料，前端不會拿到過舊檔
 *
 * 為什麼不從檔名反推？
 *   股票爬蟲 (crawler/stock-price.js) 用「資料最新日」當 baseDate → 檔名合乎預期公式
 *   基金爬蟲 (crawler/fetch-funds-price.js) 用「爬蟲執行日」當 baseDate → 檔名可能超前 latest
 *   指數/匯率爬蟲根本不產期間檔
 *   → 唯一穩定的方式是直接讀檔案內容決定它「涵蓋到哪一天」
 *
 * @param {string} stockDir - 股票目錄絕對路徑
 * @param {string} stockId - 股票代碼（除錯用）
 * @returns {Promise<Object|null>}
 */
async function scanStockDir(stockDir /* eslint-disable-line no-unused-vars */, stockId) {
    let files;
    try {
        files = await fs.readdir(stockDir);
    } catch {
        return null;
    }

    const hasAll = files.includes('all.json');
    const filesSet = new Set(files);

    // 取 latest：一律以 all.json 最後一筆為準（最權威的「資料最新日」來源）
    let latest = null;
    if (hasAll) {
        latest = await readLatestDateFromAll(join(stockDir, 'all.json'));
    }

    // 讀取每個日期檔案的實際內容範圍
    const dateFileNames = files.filter(f => DATE_FILE_PATTERN.test(f));
    const dateFileRanges = await Promise.all(
        dateFileNames.map(async name => {
            const range = await readDateRange(join(stockDir, name));
            return range ? { name, ...range } : null;
        })
    );
    const validDateFiles = dateFileRanges.filter(Boolean);

    // 沒有 all.json 時，fallback：以所有日期檔案中最大的 last 當 latest
    if (!latest && validDateFiles.length > 0) {
        latest = validDateFiles.reduce((max, f) => (f.last > max ? f.last : max), '0');
    }

    if (!latest) {
        return null;
    }

    // 對每個 period 找最合適的檔案：
    //   優先條件 A: file.last === latest（涵蓋到最新資料）
    //   在滿足 A 的檔案中，選 (latest - first) 天數最接近 (period - 1) 的
    const periodFiles = {};
    for (const days of PERIOD_DAYS) {
        const targetSpan = days - 1; // period=5 → 期望跨 4 天

        // 只考慮「最後一筆 = latest」的檔案（否則會拿到過期資料）
        const candidates = validDateFiles.filter(f => f.last === latest);
        if (candidates.length === 0) continue;

        let best = null;
        let bestDiff = Infinity;
        for (const f of candidates) {
            const actualSpan = dayjs(f.last, 'YYYYMMDD').diff(dayjs(f.first, 'YYYYMMDD'), 'day');
            const diff = Math.abs(actualSpan - targetSpan);
            if (diff < bestDiff) {
                best = f;
                bestDiff = diff;
            }
        }
        if (best) {
            periodFiles[String(days)] = best.name;
        }
    }

    // 如果連一個期間檔都沒有但有 all.json，仍算有效（前端會用 all.json）
    if (Object.keys(periodFiles).length === 0 && !hasAll) {
        return null;
    }

    const result = {
        latest,
        files: periodFiles,
    };
    if (hasAll) result.has_all = true;
    // 檢查所有財務指標檔（僅在存在時才寫入 index，讓 index.json 保持精簡）
    for (const [fileName, indexKey] of Object.entries(METRIC_FILES)) {
        if (filesSet.has(fileName)) result[indexKey] = true;
    }
    return result;
}

/**
 * 產生 master index
 * @param {Object} options
 * @param {boolean} options.verbose - 是否輸出詳細日誌
 * @returns {Promise<{path: string, count: number}>}
 */
export async function generateMasterIndex({ verbose = false } = {}) {
    const startTs = Date.now();

    // 掃 public/data/ 下所有子目錄
    let entries;
    try {
        entries = await fs.readdir(DATA_ROOT, { withFileTypes: true });
    } catch (err) {
        throw new Error(`無法讀取 ${DATA_ROOT}: ${err.message}`);
    }

    const dirs = entries.filter(e => e.isDirectory()).map(e => e.name);
    if (verbose) console.log(`📂 掃描 ${dirs.length} 個股票目錄...`);

    const stocks = {};
    let skipped = 0;

    // 並行掃描（IO bound，可放大）
    const CONCURRENCY = 32;
    for (let i = 0; i < dirs.length; i += CONCURRENCY) {
        const batch = dirs.slice(i, i + CONCURRENCY);
        const results = await Promise.all(
            batch.map(async id => ({
                id,
                data: await scanStockDir(join(DATA_ROOT, id), id),
            }))
        );
        for (const { id, data } of results) {
            if (data) {
                stocks[id] = data;
            } else {
                skipped++;
            }
        }
    }

    const nowIso = dayjs().format('YYYY-MM-DDTHH:mm:ssZ');
    const updated = dayjs().format('YYYYMMDD');

    const index = {
        updated,
        generated_at: nowIso,
        count: Object.keys(stocks).length,
        stocks,
    };

    await fs.writeFile(INDEX_PATH, JSON.stringify(index), 'utf8');

    const elapsed = Date.now() - startTs;
    console.log(
        `✅ Master index 產生完成: ${INDEX_PATH}` +
            ` (${index.count} 支股票, 略過 ${skipped}, ${elapsed}ms)`
    );

    return { path: INDEX_PATH, count: index.count };
}

// CLI 執行
if (isMainModule(import.meta.url)) {
    generateMasterIndex({ verbose: true }).catch(err => {
        console.error('❌ 產生失敗:', err);
        process.exit(1);
    });
}
