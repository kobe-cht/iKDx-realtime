/**
 * 臨時腳本：使用 yfinance 立即抓取 ORCL 基本面資料
 * 用法: node crawler/fetch-orcl-now.js
 */
import { spawnSync } from 'child_process';
import { writeFileSync, mkdirSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

const symbol = 'ORCL';
const outDir = resolve(ROOT, 'public/data', symbol);
if (!existsSync(outDir)) {
    mkdirSync(outDir, { recursive: true });
}

const python = process.platform === 'win32' ? 'python' : 'python3';
const scriptPath = resolve(__dirname, 'yfinance_fallback.py');
const types = ['eps', 'per', 'dividend', 'roe', 'fcf'];

for (const type of types) {
    console.log(`📥 抓取 ${symbol} ${type}...`);
    const r = spawnSync(python, [scriptPath, symbol, type], {
        encoding: 'utf8',
        cwd: ROOT,
        timeout: 30000,
    });

    if (r.error) {
        console.error(`  ❌ 執行失敗: ${r.error.message}`);
        continue;
    }
    if (r.status !== 0) {
        console.warn(`  ⚠️ 非零退出碼: ${r.status} ${r.stderr?.slice(-200)}`);
        continue;
    }

    try {
        // 取最後一行 JSON（跳過 deprecation warning）
        const lines = r.stdout
            .trim()
            .split('\n')
            .filter(l => l.startsWith('{'));
        if (!lines.length) {
            console.warn(`  ⚠️ 無有效 JSON 輸出`);
            continue;
        }
        const parsed = JSON.parse(lines[lines.length - 1]);
        if (parsed?.data) {
            const file = resolve(outDir, `${type}.json`);
            writeFileSync(file, JSON.stringify(parsed.data, null, 2), 'utf8');
            console.log(`  ✅ ${type}: ${parsed.data.length} 筆 → ${file}`);
        } else {
            console.warn(`  ⚠️ ${type}: ${parsed?.error || '無資料'}`);
        }
    } catch (e) {
        console.error(`  ❌ JSON 解析失敗: ${e.message}`, r.stdout?.slice(-300));
    }
}

console.log('\n✅ ORCL 基本面資料抓取完成！');
