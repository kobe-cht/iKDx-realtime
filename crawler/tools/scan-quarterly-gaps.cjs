#!/usr/bin/env node
/**
 * scan-quarterly-gaps.js
 *
 * 掃描 public/data/<stockId>/{eps,roe,fcf}.json，找出「季度資料明顯漏抓」的股票。
 *
 * 演算法：
 * 1. 取每個檔案的日期陣列。
 * 2. 判斷是否為季度資料 (相鄰兩點通常間隔 60~120 天)。若是：
 *    a. 找出「近 3 年」內、相鄰兩點間隔 > 130 天的位置 → 標記為 gap。
 *    b. gap 兩端的日期打印出來，並嘗試推斷應該補的季度日期。
 * 3. 忽略資料太少 (<4 筆) 或首筆超過 5 年前才開始的股票 (通常剛上市/資料未回補)。
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', '..', 'public', 'data');
const FILES = ['eps.json', 'roe.json', 'fcf.json'];
const LOOKBACK_YEARS = 3; // 只檢查近 N 年是否有漏
const MS_PER_DAY = 86400_000;

/**
 * 取兩個 YYYY-MM-DD 之間差幾天
 */
function daysBetween(a, b) {
    return Math.round((new Date(b).getTime() - new Date(a).getTime()) / MS_PER_DAY);
}

/**
 * 給一個「前一筆日期」，推斷下一個季度應該落在哪個月底。
 * 例：2024-05-31 → 2024-08-31；2024-12-31 → 2025-03-31。
 * 直接對月做 +3，並在該月取最後一天 (與現有資料同月即可，不追精確 day)。
 */
function addQuarter(dateStr) {
    const d = new Date(dateStr);
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth(); // 0-11
    const nextMonth = m + 3;
    const targetYear = y + Math.floor(nextMonth / 12);
    const targetMonth = ((nextMonth % 12) + 12) % 12; // 0-11
    // 找該月最後一天
    const last = new Date(Date.UTC(targetYear, targetMonth + 1, 0)); // day 0 of next month = last of target
    return last.toISOString().slice(0, 10);
}

/**
 * 掃描一個檔案，回傳 gaps 陣列 (每筆 gap 含 before/after/expected)。
 */
function scanFile(rows) {
    if (!Array.isArray(rows) || rows.length < 4) return { skipped: 'too-few-rows', gaps: [] };

    const dates = rows.map(r => r[0]).filter(Boolean).sort();
    if (dates.length < 4) return { skipped: 'too-few-valid', gaps: [] };

    // 只看近 LOOKBACK_YEARS 年
    const cutoff = new Date();
    cutoff.setFullYear(cutoff.getFullYear() - LOOKBACK_YEARS);
    const cutoffStr = cutoff.toISOString().slice(0, 10);

    const recent = dates.filter(d => d >= cutoffStr);
    if (recent.length < 3) return { skipped: 'too-few-recent', gaps: [] };

    // 判斷週期：用「相鄰 diff 的最小值」作為真實季度長度
    // 用 median 會被 gap 本身污染 (資料筆數少時，gap 反而佔一半)；
    // 相鄰兩筆的最小 diff 就是「沒有漏」時的季度間隔，比較穩健。
    const diffs = [];
    for (let i = 1; i < recent.length; i++) {
        diffs.push(daysBetween(recent[i - 1], recent[i]));
    }
    const sortedDiffs = [...diffs].sort((a, b) => a - b);
    const period = sortedDiffs[0]; // 最小間隔 = 真實週期

    // 不是季度資料 → 跳過 (可能是月資料或年資料)
    if (period < 60 || period > 130) {
        return { skipped: `not-quarterly (period=${period}d)`, gaps: [] };
    }

    // 掃 gap：任何相鄰間隔 > period * 1.5 都視為漏
    const gaps = [];
    const threshold = period * 1.5;
    for (let i = 1; i < recent.length; i++) {
        const gap = daysBetween(recent[i - 1], recent[i]);
        if (gap > threshold) {
            const missing = Math.round(gap / period) - 1; // 中間漏了幾筆
            const expected = [];
            let cur = recent[i - 1];
            for (let k = 0; k < missing; k++) {
                cur = addQuarter(cur);
                expected.push(cur);
            }
            gaps.push({
                before: recent[i - 1],
                after: recent[i],
                gapDays: gap,
                missingCount: missing,
                expected,
            });
        }
    }

    // 檢查「最舊一筆」之前是否應該還有資料 (在 LOOKBACK 範圍內)
    // 若最舊一筆離 cutoff 還有一整季以上距離，可能是「起頭漏」
    const oldestGapFromCutoff = daysBetween(cutoffStr, recent[0]);
    if (oldestGapFromCutoff > threshold) {
        // 從 recent[0] 往回推，直到 <= cutoff
        const expected = [];
        let cur = recent[0];
        // 生成兩到三筆最近應該有的
        for (let k = 0; k < 3; k++) {
            // 減三個月：反向 addQuarter
            const d = new Date(cur);
            d.setUTCMonth(d.getUTCMonth() - 3);
            const yr = d.getUTCFullYear();
            const mo = d.getUTCMonth();
            const last = new Date(Date.UTC(yr, mo + 1, 0));
            cur = last.toISOString().slice(0, 10);
            if (cur < cutoffStr) break;
            expected.unshift(cur);
        }
        if (expected.length > 0) {
            gaps.push({
                before: `(起頭前，>= ${cutoffStr})`,
                after: recent[0],
                gapDays: oldestGapFromCutoff,
                missingCount: expected.length,
                expected,
                isLeading: true,
            });
        }
    }

    return { period, gaps };
}

// ============ main ============
const stocks = fs.readdirSync(DATA_DIR).filter(n => {
    const s = fs.statSync(path.join(DATA_DIR, n));
    return s.isDirectory();
});

const issues = [];

for (const stockId of stocks) {
    for (const fileName of FILES) {
        const fp = path.join(DATA_DIR, stockId, fileName);
        if (!fs.existsSync(fp)) continue;
        let rows;
        try {
            rows = JSON.parse(fs.readFileSync(fp, 'utf8'));
        } catch (e) {
            issues.push({ stockId, file: fileName, error: 'parse error: ' + e.message });
            continue;
        }
        const res = scanFile(rows);
        if (res.gaps && res.gaps.length > 0) {
            issues.push({ stockId, file: fileName, period: res.period, gaps: res.gaps });
        }
    }
}

// 輸出：分兩區
if (!issues.length) {
    console.log('沒有發現季度資料的漏抓。');
    process.exit(0);
}

// 分類
const midIssues = [];
const leadIssues = [];
for (const it of issues) {
    if (it.error) {
        midIssues.push(it);
        continue;
    }
    const mid = it.gaps.filter(g => !g.isLeading);
    const lead = it.gaps.filter(g => g.isLeading);
    if (mid.length) midIssues.push({ ...it, gaps: mid });
    if (lead.length) leadIssues.push({ ...it, gaps: lead });
}

// 中間漏 (最需要關注) — 逐筆顯示
console.log(`\n===== 中間漏 (值得單筆補) — ${midIssues.length} 個檔案 =====\n`);
for (const it of midIssues) {
    if (it.error) {
        console.log(`  ${it.stockId}/${it.file}  ❌ ${it.error}`);
        continue;
    }
    console.log(`▸ ${it.stockId}/${it.file}  (period=${it.period}d)`);
    for (const g of it.gaps) {
        console.log(
            `    ${g.before} → ${g.after}   缺 ${g.missingCount} 筆，可能為 [${g.expected.join(', ')}]`
        );
    }
}

// 起頭漏 (通常是系統性資料倉限制) — 按「file+缺哪些日期」聚類
console.log(`\n\n===== 起頭漏 (通常為系統性截斷) — ${leadIssues.length} 個檔案 =====`);
const groupByFile = new Map();
for (const it of leadIssues) {
    if (!groupByFile.has(it.file)) groupByFile.set(it.file, []);
    groupByFile.get(it.file).push(it);
}
for (const [file, arr] of groupByFile) {
    console.log(`\n▸ ${file}: ${arr.length} 個股票有起頭漏`);
    // 統計最常見的「起頭日期」
    const startCount = new Map();
    for (const it of arr) {
        const s = it.gaps[0].after;
        startCount.set(s, (startCount.get(s) || 0) + 1);
    }
    const sortedStart = [...startCount].sort((a, b) => b[1] - a[1]);
    for (const [s, c] of sortedStart.slice(0, 5)) {
        console.log(`    最舊筆 = ${s} 的股票數：${c}`);
    }
    // 如果 90% 以上都是同一起頭 → 判定為系統性截斷
    if (sortedStart[0][1] / arr.length > 0.9) {
        console.log(
            `    ⇒ 判定為系統性截斷 (資料倉統一從 ${sortedStart[0][0]} 開始)，非個別漏抓`
        );
    } else {
        console.log(`    ⇒ 起頭不一致，逐筆列出：`);
        for (const it of arr) {
            console.log(`      ${it.stockId}  最舊筆 = ${it.gaps[0].after}`);
        }
    }
}
