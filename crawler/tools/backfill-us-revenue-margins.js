/**
 * 一次性回補：美股 revenue / gross_margin / net_margin 歷史
 *
 * 動機：
 *   Alpha Vantage 免費版 INCOME_STATEMENT 的 quarterlyReports 只回近 5 季，
 *   導致 21 檔美股的 revenue.json / gross_margin.json / net_margin.json
 *   都只有近 5 季歷史。EPS/FCF/ROE 因當初手動回補過所以有 5 年，但
 *   Revenue/Margins 這批新欄位沒有補過。
 *
 *   本腳本用 stockanalysis.com 一次性補進去（可拿到 20 季），走「只補新日期、
 *   不覆寫舊值」策略，與 crawler/us-stock-fundamental.js 的 mergeSeriesData()
 *   保持一致，避免動到 Alpha Vantage 已回的近期值（兩來源同一季數字可能有
 *   1~2% 差異，本地既有值一律優先）。
 *
 * 用法：
 *   node crawler/tools/backfill-us-revenue-margins.js            # 全部 21 檔
 *   node crawler/tools/backfill-us-revenue-margins.js BRK-B      # 指定單檔
 *   node crawler/tools/backfill-us-revenue-margins.js BRK-B AAPL # 指定多檔
 *
 * 前置：
 *   Python 3（無額外套件；crawler/stockanalysis_fallback.py 只用 urllib）
 */
import { promises as fs } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../..');
const DATA_DIR = resolve(REPO_ROOT, 'public/data');
const STOCKANALYSIS_SCRIPT = resolve(REPO_ROOT, 'crawler/stockanalysis_fallback.py');

const FILES = ['revenue.json', 'gross_margin.json', 'net_margin.json'];

/**
 * 判斷一個目錄是否為「美股」個股資料夾（有 revenue.json 且 symbol 非純數字）
 */
async function isUsStockDir(symbol) {
    if (/^\d+$/.test(symbol)) return false; // 台股純數字
    try {
        await fs.access(resolve(DATA_DIR, symbol, 'revenue.json'));
        return true;
    } catch {
        return false;
    }
}

/**
 * 呼叫 stockanalysis_fallback.py 取 revenue_margins，回傳:
 *   { revenue: [[date, val], ...], grossMargin: [...], netMargin: [...] }
 * 失敗回傳 null
 */
function fetchStockanalysisRevenueMargins(symbol) {
    const python = process.platform === 'win32' ? 'python' : 'python3';
    const result = spawnSync(python, [STOCKANALYSIS_SCRIPT, symbol, 'revenue_margins'], {
        encoding: 'utf8',
        timeout: 60000,
    });

    if (result.error) {
        console.warn(`  ⚠️ [${symbol}] stockanalysis 執行失敗: ${result.error.message}`);
        return null;
    }
    if (result.status !== 0) {
        const err = (result.stderr || '').trim();
        // parser 用 exit 1 表示有 error；stdout 內 JSON 會有 error 欄位
        try {
            const parsed = JSON.parse((result.stdout || '').trim());
            if (parsed.error) {
                console.warn(`  ⚠️ [${symbol}] stockanalysis: ${parsed.error}`);
            }
        } catch {
            console.warn(`  ⚠️ [${symbol}] stockanalysis 非零退出 (${result.status}) ${err}`);
        }
        return null;
    }

    try {
        const parsed = JSON.parse((result.stdout || '').trim());
        if (parsed.error) {
            console.warn(`  ⚠️ [${symbol}] stockanalysis: ${parsed.error}`);
            return null;
        }
        return parsed.data;
    } catch (e) {
        console.warn(`  ⚠️ [${symbol}] JSON 解析失敗: ${e.message}`);
        return null;
    }
}

/**
 * 讀既有 [[date, value], ...] 檔案；不存在則回空陣列。
 * 解析失敗會直接拋錯（讓錯誤浮出來，避免把壞檔靜默當空檔覆寫）。
 */
async function readSeriesFile(filepath) {
    let raw;
    try {
        raw = await fs.readFile(filepath, 'utf8');
    } catch (e) {
        if (e.code === 'ENOENT') return [];
        throw e;
    }
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) {
        throw new Error(`${filepath}: 內容非陣列`);
    }
    return data;
}

/**
 * 合併新舊資料：一律採「既有值優先」— 只補既有沒有的日期，不覆寫。
 * 與 crawler/us-stock-fundamental.js:mergeSeriesData() 行為一致。
 */
function mergeOnlyNewDates(existing, incoming) {
    const map = new Map(existing.map(item => [item[0], item[1]]));
    let added = 0;
    let skipped = 0;
    for (const [date, value] of incoming) {
        if (map.has(date)) {
            skipped++;
        } else {
            map.set(date, value);
            added++;
        }
    }
    const merged = [...map.entries()].map(([d, v]) => [d, v]);
    merged.sort((a, b) => a[0].localeCompare(b[0]));
    return { merged, added, skipped };
}

async function backfillOne(symbol) {
    console.log(`\n📈 ${symbol}`);
    const symbolDir = resolve(DATA_DIR, symbol);

    const yfData = fetchStockanalysisRevenueMargins(symbol);
    if (!yfData) {
        console.log(`  ⏭️  stockanalysis 無資料，跳過`);
        return { symbol, ok: false };
    }

    const sources = {
        'revenue.json': yfData.revenue || [],
        'gross_margin.json': yfData.grossMargin || [],
        'net_margin.json': yfData.netMargin || [],
    };

    const summary = {};
    for (const filename of FILES) {
        const incoming = sources[filename];
        if (!incoming.length) {
            console.log(`  ⏭️  ${filename}: stockanalysis 無資料`);
            summary[filename] = { added: 0, total: null };
            continue;
        }

        const filepath = resolve(symbolDir, filename);
        const existing = await readSeriesFile(filepath);
        const { merged, added, skipped } = mergeOnlyNewDates(existing, incoming);

        if (added === 0) {
            console.log(
                `  = ${filename}: stockanalysis ${incoming.length} 筆全部已存在，無新增 (現 ${merged.length} 筆)`
            );
            summary[filename] = { added: 0, total: merged.length };
            continue;
        }

        // dividend.json 用 pretty (不在此腳本處理範圍)，其他一律緊湊
        await fs.writeFile(filepath, JSON.stringify(merged), 'utf8');
        console.log(
            `  ✅ ${filename}: +${added} 新日期 / ${skipped} 已存在 → 總 ${merged.length} 筆`
        );
        summary[filename] = { added, total: merged.length };
    }

    return { symbol, ok: true, summary };
}

async function main() {
    // 從命令列取指定 symbols；無參數則掃描所有美股
    const argv = process.argv.slice(2).filter(a => !a.startsWith('-'));

    let symbols;
    if (argv.length > 0) {
        symbols = argv;
    } else {
        const entries = await fs.readdir(DATA_DIR, { withFileTypes: true });
        symbols = [];
        for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            if (await isUsStockDir(entry.name)) {
                symbols.push(entry.name);
            }
        }
        symbols.sort();
    }

    console.log(`準備回補 ${symbols.length} 檔美股 revenue / gross_margin / net_margin`);
    console.log(`來源：stockanalysis.com (crawler/stockanalysis_fallback.py)`);
    console.log(`策略：只補既有沒有的日期，不覆寫既有值`);
    console.log('='.repeat(70));

    const results = [];
    for (const symbol of symbols) {
        const r = await backfillOne(symbol);
        results.push(r);
    }

    console.log('\n' + '='.repeat(70));
    console.log('回補結果摘要：');
    for (const r of results) {
        if (!r.ok) {
            console.log(`  ❌ ${r.symbol}: 失敗`);
            continue;
        }
        const parts = FILES.map(f => {
            const s = r.summary[f];
            if (s.total === null) return `${f.replace('.json', '')}=(無資料)`;
            return `${f.replace('.json', '')}=+${s.added}/${s.total}`;
        });
        console.log(`  ✅ ${r.symbol}: ${parts.join(', ')}`);
    }
}

main().catch(e => {
    console.error('回補失敗：', e);
    process.exit(1);
});
