import dayjs from './lib/dayjs-lib.js';
import axios from 'axios';
import { promises as fs } from 'fs';
import { resolve } from 'path';

// FinMind token ??????????????? token ????????axios ??? undefined ???
const FINMIND_TOKEN = process.env.FINMIND_TOKEN || undefined;

/**
 * FinMind API 速率限制器
 * 註冊會員上限 600 次/小時，預留緩衝設為 500
 */
const RATE_LIMIT = 500;
const RATE_WINDOW_MS = 60 * 60 * 1000; // 1 小時（毫秒）
let requestCount = 0;
let windowStart = Date.now();

/**
 * 速率限制：每次 API 請求前呼叫，超過限制則等待至下一個時間窗口
 */
async function rateLimitWait() {
    const now = Date.now();
    // 若已超過 1 小時窗口，重設計數器
    if (now - windowStart >= RATE_WINDOW_MS) {
        requestCount = 0;
        windowStart = now;
    }
    requestCount++;
    if (requestCount >= RATE_LIMIT) {
        const waitMs = RATE_WINDOW_MS - (now - windowStart) + 5000; // 多等 5 秒緩衝
        console.log(`⏳ 已達速率限制 (${requestCount} 次)，等待 ${Math.ceil(waitMs / 1000)} 秒...`);
        await new Promise(resolve => setTimeout(resolve, waitMs));
        requestCount = 0;
        windowStart = Date.now();
    }
    // 每次請求間隔至少 3 秒
    await new Promise(resolve => setTimeout(resolve, 3000));
}

/**
 * 抓取所有股票的 EPS、毛利率和 ROE 資料
 * @param {Array} stocks - 股票列表
 * @returns {Promise<Object>} 包含 EPS、毛利率和 ROE 的處理結果
 */
export async function fetchStockEpsAndGrossMargin(stocks) {
    const logs = [];
    let epsCount = 0;
    let grossMarginCount = 0;
    let roeCount = 0;
    let netMarginCount = 0;
    let revenueMonthCount = 0;

    for (const stock of stocks) {
        try {
            logs.push(`開始抓取 ${stock.id} (${stock.name}) 的財務資料...`);

            const startDate = dayjs().subtract(10, 'year').format('YYYY-MM-DD');
            const url = 'https://api.finmindtrade.com/api/v4/data';
            const rootDir = process.cwd();
            const stockDir = resolve(rootDir, 'public/data', stock.id);

            // 確保股票目錄存在
            await fs.mkdir(stockDir, { recursive: true });

            // 1. 取得財務報表資料（EPS、毛利率用）
            await rateLimitWait();
            const financialRes = await axios.get(url, {
                params: {
                    dataset: 'TaiwanStockFinancialStatements',
                    data_id: stock.id,
                    start_date: startDate,
                    token: FINMIND_TOKEN,
                },
            });

            const financialData = financialRes.data?.data || [];

            // 處理 EPS 資料
            const epsItems = financialData.filter(item => item.type === 'EPS');
            if (epsItems.length > 0) {
                const epsData = epsItems.map(item => [item.date, item.value]);
                const epsPath = resolve(stockDir, 'eps.json');
                await fs.writeFile(epsPath, JSON.stringify(epsData), 'utf8');
                epsCount++;
                logs.push(`✓ ${stock.id} EPS 資料已儲存: ${epsPath} (${epsItems.length} 筆)`);
            }

            // 處理淨利率資料（NetMargin = IncomeAfterTaxes / Revenue * 100）
            const netIncomeItems = financialData.filter(
                item => item.type === 'IncomeAfterTaxes' || item.type === 'IncomeAfterTax'
            );
            const revenueItemsForNet = financialData.filter(item => item.type === 'Revenue');
            const netIncomeMap = Object.fromEntries(
                netIncomeItems.map(item => [item.date, item.value])
            );
            const revenueMapForNet = Object.fromEntries(
                revenueItemsForNet.map(item => [item.date, item.value])
            );
            const netMarginItems = Object.entries(revenueMapForNet)
                .filter(([date]) => netIncomeMap[date] && revenueMapForNet[date] !== 0)
                .map(([date]) => [
                    date,
                    Number(((netIncomeMap[date] / revenueMapForNet[date]) * 100).toFixed(2)),
                ]);
            if (netMarginItems.length > 0) {
                const netMarginPath = resolve(stockDir, 'net_margin.json');
                await fs.writeFile(netMarginPath, JSON.stringify(netMarginItems), 'utf8');
                netMarginCount++;
                logs.push(
                    `✓ ${stock.id} 淨利率資料已儲存: ${netMarginPath} (${netMarginItems.length} 筆)`
                );
            }
            // 取得每月營收資料
            try {
                await rateLimitWait();
                const revenueMonthRes = await axios.get(url, {
                    params: {
                        dataset: 'TaiwanStockMonthRevenue',
                        data_id: stock.id,
                        start_date: startDate,
                        token: FINMIND_TOKEN,
                    },
                });
                const revenueMonthData = revenueMonthRes.data?.data || [];
                if (revenueMonthData.length > 0) {
                    // 轉換為 [YYYY-MM, revenue] 格式（以實際營收月份）
                    const revenueMonthArr = revenueMonthData.map(item => {
                        // 若有 revenue_month 和 revenue_year，優先用
                        if (item.revenue_month && item.revenue_year) {
                            const month = String(item.revenue_month).padStart(2, '0');
                            return [`${item.revenue_year}-${month}`, item.revenue];
                        }
                        // 否則用公佈日減一個月
                        const pubDate = dayjs(item.date);
                        const actualDate = pubDate.subtract(1, 'month').format('YYYY-MM');
                        return [actualDate, item.revenue];
                    });
                    const revenueMonthPath = resolve(stockDir, 'revenue.json');
                    await fs.writeFile(revenueMonthPath, JSON.stringify(revenueMonthArr), 'utf8');
                    revenueMonthCount++;
                    logs.push(
                        `✓ ${stock.id} 每月營收資料已儲存: ${revenueMonthPath} (${revenueMonthArr.length} 筆)`
                    );
                }
            } catch (err) {
                logs.push(`✗ ${stock.id} 每月營收資料抓取失敗: ${err.message}`);
            }

            // 處理毛利率資料（毛利率 = GrossProfit / Revenue * 100）
            const revenueItems = financialData.filter(item => item.type === 'Revenue');
            const grossProfitItems = financialData.filter(item => item.type === 'GrossProfit');

            const revenueMap = Object.fromEntries(
                revenueItems.map(item => [item.date, item.value])
            );
            const grossProfitMap = Object.fromEntries(
                grossProfitItems.map(item => [item.date, item.value])
            );

            const grossMarginItems = Object.entries(revenueMap)
                .filter(([date]) => grossProfitMap[date] && revenueMap[date] !== 0)
                .map(([date]) => [
                    date,
                    Number(((grossProfitMap[date] / revenueMap[date]) * 100).toFixed(2)),
                ]);

            if (grossMarginItems.length > 0) {
                const grossMarginPath = resolve(stockDir, 'gross_margin.json');
                await fs.writeFile(grossMarginPath, JSON.stringify(grossMarginItems), 'utf8');
                grossMarginCount++;
                logs.push(
                    `✓ ${stock.id} 毛利率資料已儲存: ${grossMarginPath} (${grossMarginItems.length} 筆)`
                );
            }

            // 2. 取得資產負債表資料（股東權益用於計算 ROE）
            await rateLimitWait();
            const balanceRes = await axios.get(url, {
                params: {
                    dataset: 'TaiwanStockBalanceSheet',
                    data_id: stock.id,
                    start_date: startDate,
                    token: FINMIND_TOKEN,
                },
            });

            const balanceData = balanceRes.data?.data || [];

            // 取得稅後淨利和股東權益
            // 注意：一般股票使用 IncomeAfterTaxes，金控股使用 IncomeAfterTax
            const incomeItems = financialData.filter(
                item => item.type === 'IncomeAfterTaxes' || item.type === 'IncomeAfterTax'
            );
            const equityItems = balanceData.filter(item => item.type === 'Equity');

            const incomeMap = Object.fromEntries(incomeItems.map(item => [item.date, item.value]));
            const equityMap = Object.fromEntries(equityItems.map(item => [item.date, item.value]));

            // 計算 ROE = (稅後淨利 / 股東權益) * 100
            const roeItems = Object.entries(equityMap)
                .filter(([date]) => incomeMap[date] && equityMap[date] !== 0)
                .map(([date]) => [
                    date,
                    Number(((incomeMap[date] / equityMap[date]) * 100).toFixed(2)),
                ])
                .sort((a, b) => a[0].localeCompare(b[0]));

            if (roeItems.length > 0) {
                const roePath = resolve(stockDir, 'roe.json');
                await fs.writeFile(roePath, JSON.stringify(roeItems), 'utf8');
                roeCount++;
                logs.push(`✓ ${stock.id} ROE 資料已儲存: ${roePath} (${roeItems.length} 筆)`);
            }

            // 3. 取得現金流量表資料（FCF 用）
            await rateLimitWait();
            const cashFlowRes = await axios.get(url, {
                params: {
                    dataset: 'TaiwanStockCashFlowsStatement',
                    data_id: stock.id,
                    start_date: startDate,
                    token: FINMIND_TOKEN,
                },
            });

            const cashFlowData = cashFlowRes.data?.data || [];
            // Debug: 印出現金流量表所有 type，方便檢查資料源
            // console.log(
            //     `【${stock.id}】cashFlowData types:`,
            //     Array.from(new Set(cashFlowData.map(i => i.type))).join(', ')
            // );

            // FCF = 營業活動現金流量 - 資本支出
            // 營業活動現金流量: CashFlowsFromOperatingActivities
            // 資本支出: 可從投資活動中的固定資產購置推算，或用 CapitalExpenditures
            const operatingCashFlow = cashFlowData.filter(
                item => item.type === 'CashFlowsFromOperatingActivities'
            );
            // 取得投資活動現金流量中的資本支出相關項目
            const investingCashFlow = cashFlowData.filter(
                item => item.type === 'CashFlowsFromInvestingActivities'
            );
            // 若有明確的資本支出欄位
            const capexItems = cashFlowData.filter(
                item =>
                    item.type === 'CapitalExpenditures' ||
                    item.type === 'AcquisitionOfPropertyPlantAndEquipment'
            );

            const operatingMap = Object.fromEntries(
                operatingCashFlow.map(item => [item.date, item.value])
            );

            // 計算 FCF
            let fcfItems = [];

            if (capexItems.length > 0) {
                // 有明確的資本支出資料
                const capexMap = Object.fromEntries(
                    capexItems.map(item => [item.date, Math.abs(item.value)])
                );
                fcfItems = Object.entries(operatingMap)
                    .filter(([date]) => capexMap[date] !== undefined)
                    .map(([date, ocf]) => {
                        const capex = capexMap[date] || 0;
                        // FCF = 營業現金流 - 資本支出（資本支出通常為負數，取絕對值）
                        const fcf = ocf - capex;
                        return [date, Number((fcf / 1000).toFixed(2))]; // 轉換為千元
                    })
                    .sort((a, b) => a[0].localeCompare(b[0]));
            } else {
                // 無明確資本支出，嘗試用 PropertyAndPlantAndEquipment 欄位估算
                const ppeItems = cashFlowData.filter(
                    item => item.type === 'PropertyAndPlantAndEquipment'
                );
                if (ppeItems.length > 0) {
                    logs.push(
                        `⚠️  ${stock.id} 無 CapEx 欄位，改用 PropertyAndPlantAndEquipment 欄位估算 FCF（僅供參考）`
                    );
                    const ppeMap = Object.fromEntries(
                        ppeItems.map(item => [item.date, Math.abs(item.value)])
                    );
                    fcfItems = Object.entries(operatingMap)
                        .filter(([date]) => ppeMap[date] !== undefined)
                        .map(([date, ocf]) => {
                            const capex = ppeMap[date] || 0;
                            const fcf = ocf - capex;
                            return [date, Number((fcf / 1000).toFixed(2))];
                        })
                        .sort((a, b) => a[0].localeCompare(b[0]));
                } else {
                    logs.push(
                        `⚠️  ${stock.id} 無 CapEx 及 PropertyAndPlantAndEquipment 欄位，無法計算 FCF`
                    );
                }
            }

            if (fcfItems.length > 0) {
                const fcfPath = resolve(stockDir, 'fcf.json');
                await fs.writeFile(fcfPath, JSON.stringify(fcfItems), 'utf8');
                logs.push(`✓ ${stock.id} FCF 資料已儲存: ${fcfPath} (${fcfItems.length} 筆)`);
            }

            logs.push(
                `✓ ${stock.id} 財務資料處理完成 (EPS: ${epsItems.length}, 毛利率: ${grossMarginItems.length}, ROE: ${roeItems.length}, FCF: ${fcfItems.length} 筆)`
            );
        } catch (error) {
            const detail = error.response?.data
                ? `\nFinMind 回應: ${JSON.stringify(error.response.data, null, 2)}`
                : '';
            logs.push(`✗ 抓取 ${stock.id} 財務資料失敗: ${error.message}${detail}`);
        }

        // 每個股票處理完後的間隔（主要速率控制由 rateLimitWait 負責）
        await new Promise(resolve => setTimeout(resolve, 500));
    }

    logs.push(
        `\n總計: ${epsCount} 個股票的 EPS 資料, ${grossMarginCount} 個股票的毛利率資料, ${roeCount} 個股票的 ROE 資料, ${netMarginCount} 個股票的淨利率資料, ${revenueMonthCount} 個股票的每月營收資料`
    );

    return { epsCount, grossMarginCount, roeCount, logs };
}
