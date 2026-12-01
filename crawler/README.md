# crawler/

從主專案 iKDx 搬過來的收盤 / 基本面爬蟲（ESM，本資料夾的 `package.json` 設定 `"type": "module"`）。
一律從 **repo 根目錄** 執行（部分腳本以 `process.cwd()` 決定 `public/data` 位置）：

```bash
node crawler/fetch-stocks-technical-price.js
```

| 檔案                                                     | 說明                                                                 |
| -------------------------------------------------------- | -------------------------------------------------------------------- |
| `fetch-stocks-technical-price.js`                        | 台股清單 + 日 K（FinMind / TWSE），產生 `all.json`、`YYYYMMDD.json`   |
| `fetch-index-price.js`                                   | 大盤指數日 K（TAIEX、S&P 500、SOX）                                  |
| `fetch-us-stocks-technical-price.js`                     | 美股日 K                                                             |
| `fetch-stocks-fundamental-dividend.js`                   | 台股配息 `dividend.json`                                             |
| `fetch-stocks-fundamental-dy-per-pbr.js`                 | 台股殖利率 / 本益比 / 淨值比                                         |
| `fetch-stocks-fundamental-revenue-eps-gm-nm-roe-fcf.js`  | 台股 EPS、營收、毛利率、淨利率、ROE、FCF（`--slot 0/1/2` 分批）       |
| `fetch-us-stocks-fundamental.js`                         | 美股基本面（Alpha Vantage，備援 `yfinance_fallback.py`；`stockanalysis_fallback.py` 供 tools/ 回補用） |
| `fetch-stocks-outlook.js`                                | 分析師共識 `outlook.json`（yahoo-finance2）                          |
| `fetch-funds-price.js`、`fetch-funds-dividend.js`         | 基金淨值與配息                                                       |
| `fetch-currency-exchange.js`                             | 美元匯率 `public/data/USD/`                                          |
| `generate-master-index.js`                               | 重新產生 `public/data/index.json`（各爬蟲結束時會自動呼叫）           |
| `cnn-index.js`、`fetch-global-data.js`                   | 舊版 CNN 指數（寫 `global.json`）；本 repo 改由 `scripts/fetch-cnn-realtime.js` 產生，**workflow 不執行** |
| `backfill-tw-price.js`、`fetch-orcl-now.js`               | 手動回補工具                                                         |
| `lib/stock-ids.js`                                       | 股票白名單（`config.js` 與 `scripts/sync-stock-lists.js` 共用）       |
| `lib/dayjs-lib.js`                                       | dayjs 與 isoWeek / isSameOrBefore / isSameOrAfter / utc 外掛          |
| `tools/`                                                 | 一次性回補 / 檢查工具（`backfill-us-*.cjs`、`scan-quarterly-gaps.cjs`、`backfill-us-revenue-margins.js`） |

金鑰只從環境變數讀取（本 repo 為公開 repo，原始碼內不得寫入任何 key）：

- `ALPHA_VANTAGE_KEY_1` … `ALPHA_VANTAGE_KEY_10`：美股基本面；全部未設定時只用 yfinance 備援
- `FINMIND_TOKEN`（選填）：未設定時以 FinMind 免 token 的較低額度呼叫
