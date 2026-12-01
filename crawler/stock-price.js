/**
 * 股票價格爬蟲模組
 * 支援台股（FinMind + TWSE）與美股（Yahoo Finance）
 */
import dayjs from './lib/dayjs-lib.js';
import axios from 'axios';
import { promises as fs } from 'fs';
import { resolve } from 'path';

// ========== 常數設定 ==========
// FinMind token ??????????????? token ????????axios ??? undefined ???
const FINMIND_TOKEN = process.env.FINMIND_TOKEN || undefined;
const PERIOD_DAYS = [1, 5, 15, 30, 60];
const DATE_FILE_PATTERN = /^\d{8}\.json$/;

// ========== 工具函式 ==========

/** 檢查檔案是否存在 */
const fileExists = async path => {
    try {
        await fs.access(path);
        return true;
    } catch {
        return false;
    }
};

/** 取得股票資料目錄與路徑 */
export const getStockPaths = stockId => {
    const rootDir = process.cwd();
    const stockDir = resolve(rootDir, 'public/data', stockId);
    return { stockDir, allJsonPath: resolve(stockDir, 'all.json') };
};

/** 讀取 JSON 檔案，失敗回傳空陣列 */
export const readJsonSafe = async path => {
    try {
        return JSON.parse(await fs.readFile(path, 'utf8'));
    } catch {
        return [];
    }
};

/** 儲存 JSON 檔案 */
export const saveJson = (path, data) => fs.writeFile(path, JSON.stringify(data), 'utf8');

/**
 * 生成期間資料檔案（共用邏輯）
 * @param {string} stockDir - 股票目錄
 * @param {Array} klineArr - K線資料
 * @param {string} stockId - 股票代碼
 * @param {Array} logs - 日誌陣列
 * @param {boolean} verbose - 是否輸出詳細日誌
 */
export async function generatePeriodFiles(stockDir, klineArr, stockId, logs, verbose = false) {
    // 以「資料最新日期」為基準，而非執行當下時間，
    // 確保補抓（不論何時跑）產生的期間檔名與正常排程一致，前端候選命名才對得起來
    const latestDateStr = klineArr.length > 0 ? klineArr[klineArr.length - 1][0] : null;
    const baseDate = latestDateStr
        ? dayjs(
              `${latestDateStr.slice(0, 4)}-${latestDateStr.slice(4, 6)}-${latestDateStr.slice(6, 8)}`
          )
        : dayjs();

    // 1. 刪除舊的日期檔案
    const files = await fs.readdir(stockDir);
    const oldFiles = files.filter(f => DATE_FILE_PATTERN.test(f));
    await Promise.all(oldFiles.map(f => fs.unlink(resolve(stockDir, f))));

    if (verbose) {
        logs.push(`${stockId} 清理 ${oldFiles.length} 個舊檔案`);
    }

    // 2. 生成新的期間檔案
    for (const days of PERIOD_DAYS) {
        const startDate = baseDate.subtract(days - 1, 'day');
        const startStr = startDate.format('YYYYMMDD');

        // 過濾期間內資料
        const periodData = klineArr.filter(row => row[0] >= startStr);

        if (periodData.length > 0) {
            await saveJson(resolve(stockDir, `${startStr}.json`), periodData);
            logs.push(`✓ ${stockId} ${days}天: ${startStr}.json (${periodData.length} 筆)`);
        }
    }
}

// ========== 台股 ==========

/**
 * 從 FinMind 抓取台股歷史資料
 */
async function fetchTWHistoryFromFinMind(stockId, logs) {
    const startDate = dayjs().subtract(10, 'year').format('YYYY-MM-DD');
    const res = await axios.get('https://api.finmindtrade.com/api/v4/data', {
        params: {
            dataset: 'TaiwanStockPrice',
            data_id: stockId,
            start_date: startDate,
            token: FINMIND_TOKEN,
        },
    });

    const data = res.data?.data;
    if (!Array.isArray(data) || data.length === 0) {
        logs.push(`⚠ ${stockId} 無歷史資料`);
        return [];
    }

    // 轉換格式: [date, open, high, low, close, volume]
    return data.map(item => [
        item.date.replace(/-/g, ''),
        item.open,
        item.max,
        item.min,
        item.close,
        Math.round(Number(item.Trading_Volume) / 1000),
    ]);
}

/**
 * 將今日交易資料套用到 K 線陣列（共用處理邏輯）
 * @param {string} stockId - 股票代碼
 * @param {Array} klineArr - 既有 K 線資料
 * @param {Object} todayData - TWSE API 回傳的單檔今日資料
 * @param {Array} logs - 日誌陣列
 * @returns {Array} 更新後的 K 線陣列
 */
function applyTodayData(stockId, klineArr, todayData, logs) {
    logs.push(`✓ ${stockId} 今日價格: ${todayData.z || 'N/A'}`);

    // 解析日期
    const todayDate =
        todayData.d ||
        todayData.date ||
        (todayData.tlong ? new Date(Number(todayData.tlong)).toISOString().slice(0, 10) : null);

    if (!todayDate) return klineArr;

    // 檢查是否需要更新
    const existingIdx = klineArr.findIndex(row => row[0] === todayDate);
    const isUnconfirmed = existingIdx !== -1 && klineArr[existingIdx].length === 7;

    if (existingIdx === -1 || isUnconfirmed) {
        const isClosed = todayData.t === '13:30:00';
        const o = Number(todayData.o);
        const h = Number(todayData.h);
        const l = Number(todayData.l);
        const z = Number(todayData.z);
        const v = Number(todayData.v);

        // 驗證 OHLCV 資料有效性
        if (isNaN(o) || isNaN(h) || isNaN(l) || isNaN(z) || isNaN(v) || z <= 0 || o <= 0) {
            logs.push(
                `⚠ ${stockId} 今日資料無效` +
                    ` (o=${todayData.o}, h=${todayData.h},` +
                    ` l=${todayData.l}, z=${todayData.z})，跳過`
            );
            return klineArr;
        }

        const newRow = [
            todayDate,
            o,
            h,
            l,
            z,
            v,
            ...(isClosed ? [] : [todayData.t]), // 未收盤時加入時間標記
        ];

        if (existingIdx === -1) {
            klineArr.push(newRow);
            logs.push(`✓ ${stockId} 新增今日資料`);
        } else {
            klineArr[existingIdx] = newRow;
            logs.push(`✓ ${stockId} 更新今日資料`);
        }
    } else {
        logs.push(`✓ ${stockId} 今日資料已存在`);
    }

    return klineArr;
}

/**
 * 從 TWSE 抓取台股今日資料（單檔）
 */
async function fetchTWTodayFromTWSE(stock, klineArr, logs) {
    const exchange = stock.type === 'twse' ? 'tse' : 'otc';
    const url =
        'https://mis.twse.com.tw/stock/api/getStockInfo.jsp' + `?ex_ch=${exchange}_${stock.id}.tw`;

    const res = await axios.get(url, { timeout: 10000 });
    const todayData = res.data?.msgArray?.[0];

    if (!todayData) {
        logs.push(`⚠ ${stock.id} 無今日交易資料`);
        return klineArr;
    }

    return applyTodayData(stock.id, klineArr, todayData, logs);
}

/**
 * 批次從 TWSE 抓取多檔台股今日資料
 * 使用 mis.twse.com.tw 的多檔查詢功能，大幅減少 API 請求次數
 * @param {Array} stocks - 股票清單 [{ id, name, type }, ...]
 * @param {number} batchSize - 每次 API 請求的股票數量
 * @returns {Map<string, Object>} stockId → todayData
 */
export async function fetchTWTodayBatch(
    stocks,
    batchSize = 20,
    { maxRetryRounds = 3, retryDelayMs = 30000 } = {}
) {
    const todayMap = new Map();

    // 第一輪：抓全部
    await fetchTWBatchInto(stocks, batchSize, todayMap);

    // 台灣時間 13:31 之前盤中尚未收盤，重試也無意義（盤中 t 本來就不是 13:30:00）
    if (!isAfterTWClose()) return todayMap;

    // 後續輪次：只重抓「沒抓到 / 資料過舊 / 尚未收盤確認」的股票
    // （2026-11-06 事件：GitHub 機房抓到 TWSE 回傳停在 13:19 的舊快照或舊日期資料，
    //   只有約 28/285 檔拿到今日資料，且沒有任何錯誤訊息）
    for (let round = 1; round <= maxRetryRounds; round++) {
        const pending = getPendingTWStocks(stocks, todayMap);
        if (pending.length === 0) break;

        console.log(
            `⟳ 第 ${round}/${maxRetryRounds} 次補抓：${pending.length} 檔` +
                `尚未取得收盤確認資料 (${pending.slice(0, 10).map(s => s.id).join(',')}` +
                `${pending.length > 10 ? '...' : ''})，${retryDelayMs / 1000} 秒後重試`
        );
        await new Promise(r => setTimeout(r, retryDelayMs));
        await fetchTWBatchInto(pending, batchSize, todayMap);
    }

    const stillPending = getPendingTWStocks(stocks, todayMap);
    const marketDate = getTWMarketDate(todayMap);
    console.log(
        `📋 收盤資料彙總：市場日期 ${marketDate ?? 'N/A'}，` +
            `已確認 ${stocks.length - stillPending.length}/${stocks.length} 檔`
    );
    if (stillPending.length > 0) {
        const ids = stillPending.map(s => s.id).join(',');
        console.log(`⚠ 仍有 ${stillPending.length} 檔未取得收盤確認資料: ${ids}`);
        // 超過 10% 視為異常，輸出 GitHub Actions error annotation 方便在 Run 摘要看到
        if (stillPending.length > stocks.length * 0.1) {
            console.log(
                `::error title=台股收盤資料不完整::${stillPending.length}/${stocks.length} 檔` +
                    `未取得 ${marketDate} 收盤資料，請檢查 TWSE mis API`
            );
        }
    }

    return todayMap;
}

/** 目前是否已過台灣時間 13:31（台股收盤後） */
function isAfterTWClose() {
    const hhmm = new Date().toLocaleTimeString('en-GB', {
        timeZone: 'Asia/Taipei',
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
    });
    return hhmm >= '13:31';
}

/** 以所有回傳資料中最新的日期當作市場交易日（假日時全部同為上個交易日，不會觸發重試） */
function getTWMarketDate(todayMap) {
    let max = null;
    for (const item of todayMap.values()) {
        if (item.d && (!max || item.d > max)) max = item.d;
    }
    return max;
}

/** 找出尚未取得「市場交易日 + 13:30:00 收盤」資料的股票 */
function getPendingTWStocks(stocks, todayMap) {
    const marketDate = getTWMarketDate(todayMap);
    return stocks.filter(s => {
        const item = todayMap.get(s.id);
        if (!item) return true;
        if (item.d !== marketDate || item.t !== '13:30:00') return true;
        // 有開盤價卻沒有成交價（z 為 "-"）屬於異常快照，需重抓；
        // 整天沒成交的債券 ETF 等 o 也是 "-"，不算異常，避免每天白白重試
        return Number(item.o) > 0 && !(Number(item.z) > 0);
    });
}

/** 判斷 next 是否比 prev 新（日期較大，或同日時間較晚） */
function isNewerTWItem(next, prev) {
    if (!prev) return true;
    if ((next.d ?? '') !== (prev.d ?? '')) return (next.d ?? '') > (prev.d ?? '');
    return (next.t ?? '') >= (prev.t ?? '');
}

/**
 * 分批向 TWSE mis API 查詢，結果合併進 todayMap（只保留較新的資料）
 */
async function fetchTWBatchInto(stocks, batchSize, todayMap) {
    for (let i = 0; i < stocks.length; i += batchSize) {
        const batch = stocks.slice(i, i + batchSize);
        const batchLabel =
            `${i + 1}~${Math.min(i + batchSize, stocks.length)}/${stocks.length}`;
        const exCh = batch
            .map(s => {
                const exchange = s.type === 'twse' ? 'tse' : 'otc';
                return `${exchange}_${s.id}.tw`;
            })
            .join('|');

        // cache buster 避免 CDN 回傳舊快取
        const url =
            `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${exCh}&_=${Date.now()}`;

        try {
            const res = await axios.get(url, { timeout: 30000 });
            const msgArray = res.data?.msgArray || [];

            // msgArray 為空時印出 HTTP status 與回應內容片段，方便診斷是被擋還是真的沒資料
            if (msgArray.length === 0) {
                const preview = JSON.stringify(res.data).slice(0, 120);
                console.log(
                    `⚠ 批次 ${batchLabel} msgArray 為空` +
                        ` (HTTP ${res.status}, 回應: ${preview})`
                );
            } else {
                for (const item of msgArray) {
                    if (item.c && isNewerTWItem(item, todayMap.get(item.c))) {
                        todayMap.set(item.c, item);
                    }
                }
                // 附上日期分布與收盤確認數，之後可直接從 log 判斷 TWSE 是否回傳舊資料
                const dates = [...new Set(msgArray.map(m => m.d))].join('/');
                const closed = msgArray.filter(m => m.t === '13:30:00').length;
                console.log(
                    `✓ 批次 ${batchLabel} 完成 (${msgArray.length} 筆, 日期 ${dates}, 收盤確認 ${closed})`
                );
            }
        } catch (error) {
            const status = error.response?.status ?? 'N/A';
            console.log(`✗ 批次 ${batchLabel} 失敗: HTTP ${status}, ${error.message}`);
        }

        // 批次間隔 3 秒，避免被封鎖
        if (i + batchSize < stocks.length) {
            await new Promise(r => setTimeout(r, 3000));
        }
    }

    return todayMap;
}

/**
 * 使用預先批次抓取的今日資料更新單檔股票
 * @param {Object} stock - { id, name, type }
 * @param {Map<string, Object>} todayMap - 批次抓取結果
 * @returns {Object} { id, name, logs }
 */
export async function updateStockToday(stock, todayMap) {
    const logs = [];
    const { stockDir, allJsonPath } = getStockPaths(stock.id);

    await fs.mkdir(stockDir, { recursive: true });

    const existed = await fileExists(allJsonPath);
    if (!existed) {
        logs.push(`⚠ ${stock.id} 無歷史資料檔案，跳過今日更新`);
        return { id: stock.id, name: stock.name, logs };
    }

    let klineArr = await readJsonSafe(allJsonPath);

    // 套用今日資料
    const todayData = todayMap.get(stock.id);
    if (todayData) {
        klineArr = applyTodayData(stock.id, klineArr, todayData, logs);
        await saveJson(allJsonPath, klineArr);
    } else {
        logs.push(`⚠ ${stock.id} 批次抓取中無此股票資料`);
    }

    // 生成期間檔案
    await generatePeriodFiles(stockDir, klineArr, stock.id, logs);

    return { id: stock.id, name: stock.name, logs };
}

/**
 * 抓取台股價格（主函式）
 * @param {Object} stock - { id, name, type }
 */
export async function fetchStockPrice(stock) {
    const logs = [];
    const { stockDir, allJsonPath } = getStockPaths(stock.id);

    await fs.mkdir(stockDir, { recursive: true });

    const existed = await fileExists(allJsonPath);
    let klineArr = [];

    // 1. 讀取或抓取歷史資料
    if (existed) {
        klineArr = await readJsonSafe(allJsonPath);
    } else {
        try {
            logs.push(`抓取 ${stock.id} (${stock.name}) 歷史資料...`);
            klineArr = await fetchTWHistoryFromFinMind(stock.id, logs);
            if (klineArr.length > 0) {
                await saveJson(allJsonPath, klineArr);
                logs.push(`✓ ${stock.id} 歷史資料已儲存 (${klineArr.length} 筆)`);
            }
        } catch (error) {
            logs.push(`✗ ${stock.id} 歷史資料抓取失敗: ${error.message}`);
        }
    }

    // 2. 更新今日資料（僅當歷史檔案已存在）
    if (existed) {
        try {
            logs.push(`更新 ${stock.id} (${stock.name}) 今日資料...`);
            klineArr = await fetchTWTodayFromTWSE(stock, klineArr, logs);
            await saveJson(allJsonPath, klineArr);
        } catch (error) {
            logs.push(`✗ ${stock.id} 今日資料更新失敗: ${error.message}`);
        }
    }

    // 3. 生成期間檔案
    await generatePeriodFiles(stockDir, klineArr, stock.id, logs);

    return { id: stock.id, name: stock.name, logs };
}

// ========== 美股 ==========

/**
 * 從 Yahoo Finance 抓取美股價格
 * @param {Object} stock - { id, name }
 */
export async function fetchUSStockPrice(stock) {
    const logs = [];
    const { stockDir, allJsonPath } = getStockPaths(stock.id);

    await fs.mkdir(stockDir, { recursive: true });

    try {
        logs.push(`抓取 ${stock.id} (${stock.name}) 美股資料...`);

        // Yahoo Finance API: 2012-01-01 至今
        const period1 = 1325376000;
        const period2 = dayjs().unix();
        const url = `https://query1.finance.yahoo.com/v8/finance/chart/${stock.id}?period1=${period1}&period2=${period2}&interval=1d&events=history`;

        const res = await axios.get(url, {
            timeout: 30000,
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
        });

        const chart = res.data?.chart?.result?.[0];
        if (!chart) {
            logs.push(`⚠ ${stock.id} 無資料`);
            return { id: stock.id, name: stock.name, logs };
        }

        const { timestamp = [], indicators } = chart;
        const { open, high, low, close, volume } = indicators?.quote?.[0] || {};

        // 先用 UTC 取得交易日，再加一天（+1 day）
        const klineArr = timestamp
            .map((ts, i) => {
                if (close[i] == null) return null;
                const c = +close[i].toFixed(2);
                const o = +(open[i] ?? 0).toFixed(2);
                const h = +(high[i] ?? 0).toFixed(2);
                const l = +(low[i] ?? 0).toFixed(2);
                const v = Math.round((volume[i] ?? 0) / 1000);
                // 驗證 OHLCV 資料有效性
                if (isNaN(c) || isNaN(o) || c <= 0 || o <= 0) return null;
                // UTC 交易日 +1 天
                const nextDate = dayjs.unix(ts).utc().add(1, 'day').format('YYYYMMDD');
                return [nextDate, o, h, l, c, v];
            })
            .filter(Boolean);

        if (klineArr.length > 0) {
            // 依日期去重，保留最後一筆（Yahoo Finance 偶爾會回傳同一交易日兩筆資料）
            const dateMap = new Map();
            klineArr.forEach(row => dateMap.set(row[0], row));
            const dedupedArr = Array.from(dateMap.values());

            await saveJson(allJsonPath, dedupedArr);
            logs.push(`✓ ${stock.id} 美股資料已儲存 (${dedupedArr.length} 筆)`);
            await generatePeriodFiles(stockDir, dedupedArr, stock.id, logs);
        } else {
            logs.push(`⚠ ${stock.id} 無有效資料`);
        }
    } catch (error) {
        logs.push(`✗ ${stock.id} 抓取失敗: ${error.message}`);
    }

    return { id: stock.id, name: stock.name, logs };
}
