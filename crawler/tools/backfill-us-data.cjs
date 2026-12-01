#!/usr/bin/env node
/**
 * backfill-us-data.cjs
 *
 * 使用方式：
 *   node crawler/tools/backfill-us-data.cjs <stockId> <field> <jsonArray>
 *
 * 例：
 *   node crawler/tools/backfill-us-data.cjs BRK-B eps '[["2021-06-30",12.33],...]'
 *
 * 邏輯：
 * - 讀取 public/data/<stockId>/<field>.json (若存在)
 * - 將傳入的日期 normalize 為「該日期所在月的最後一天」，與 Alpha Vantage 慣例對齊。
 *   (stockanalysis.com 給的日期常是實際財報週六，例：ADI 2026-05-02 應對齊 2026-04-30，
 *    因為 ADI Q2 財季實際結束於 2026-05-02 但屬於 "4 月會計期間"。)
 *
 *   Normalize 規則：
 *     - 日 <= 7  → 該筆屬於「上個月」的財季 → 取上月最後一天
 *     - 日 >= 25 → 該筆屬於「當月」的財季 → 取當月最後一天
 *     - 中間值 (罕見) → 取當月最後一天
 * - 用 normalize 後的日期為 key 合併
 * - **既有值優先** (現有資料通常來自 Alpha Vantage/yfinance，精度較高)
 * - 只 append 現有沒有的日期
 * - 按日期排序後回寫
 * - 印出「新增了幾筆」、「跳過幾筆 (日期已存在)」
 */
const fs = require('fs');
const path = require('path');

/**
 * 將 YYYY-MM-DD 對齊到「所屬財季月份的最後一天」。
 * 規則見檔頭。
 */
function normalizeToMonthEnd(dateStr) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
    if (!m) return dateStr;
    let year = Number(m[1]);
    let month = Number(m[2]); // 1-12
    const day = Number(m[3]);

    // 日期 <= 7 表示是「上一月」的財季結算 (實際結算日跨到下月初)
    if (day <= 7) {
        month -= 1;
        if (month === 0) {
            month = 12;
            year -= 1;
        }
    }

    // 取該月最後一天
    const last = new Date(Date.UTC(year, month, 0)); // day 0 of next month = last of current
    return last.toISOString().slice(0, 10);
}

const [, , stockId, field, jsonRaw] = process.argv;

if (!stockId || !field || !jsonRaw) {
    console.error('Usage: node crawler/tools/backfill-us-data.cjs <stockId> <field: eps|roe|fcf> <jsonArray>');
    process.exit(1);
}

const filePath = path.join(__dirname, '..', '..', 'public', 'data', stockId, `${field}.json`);

let existing = [];
try {
    existing = JSON.parse(fs.readFileSync(filePath, 'utf8'));
} catch {
    console.log(`(檔案不存在或無法解析，將建立新檔) ${filePath}`);
}

let newRows;
try {
    newRows = JSON.parse(jsonRaw);
} catch (e) {
    console.error('❌ 傳入的 JSON 無法解析:', e.message);
    process.exit(1);
}

if (!Array.isArray(newRows)) {
    console.error('❌ 傳入的 JSON 必須是陣列');
    process.exit(1);
}

// 合併：既有值優先
const map = new Map();
for (const [d, v] of existing) map.set(d, v);
let added = 0;
let skipped = 0;
const normalizedDebug = [];
for (const row of newRows) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const [rawD, v] = row;
    if (typeof v !== 'number' || !rawD) continue;
    const d = normalizeToMonthEnd(rawD);
    if (d !== rawD) normalizedDebug.push(`${rawD} → ${d}`);
    if (map.has(d)) {
        skipped++;
    } else {
        map.set(d, v);
        added++;
    }
}

const merged = [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));

// 確保目錄存在
fs.mkdirSync(path.dirname(filePath), { recursive: true });
fs.writeFileSync(filePath, JSON.stringify(merged));

if (normalizedDebug.length) {
    console.log(`   (日期正規化 ${normalizedDebug.length} 筆，例：${normalizedDebug.slice(0, 3).join(', ')}${normalizedDebug.length > 3 ? '...' : ''})`);
}
console.log(
    `✅ ${stockId}/${field}.json : 新增 ${added} 筆, 跳過 ${skipped} 筆已存在 → 總 ${merged.length} 筆`
);
console.log(`   最舊: ${merged[0]?.[0]}   最新: ${merged[merged.length - 1]?.[0]}`);
