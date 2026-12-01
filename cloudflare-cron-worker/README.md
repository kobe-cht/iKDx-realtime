# iKDx Cloudflare Cron Worker

這個 worker 的用途是補強 GitHub Actions 的定時觸發：由 Cloudflare Cron Triggers 在指定時間呼叫
GitHub API，對 **kobe-cht/iKDx-realtime** 的 workflow 發出 `workflow_dispatch`。

> 爬蟲已全部集中到 iKDx-realtime，因此本 worker 觸發的「所有」workflow 都在本 repo，
> 一律使用 `KOBE_GITHUB_TOKEN`（以及 `GITHUB_OWNER_FOR_REALTIME` / `GITHUB_REPO_FOR_REALTIME`）。

## ⚠️ 與舊 worker 的關係

`wrangler.toml` 的 `name` 與原本放在 iKDx repo 的 worker 相同（`ikdx-cron-worker`）。

- 從本資料夾執行 `npx wrangler deploy` 會**直接取代**舊的 iKDx worker（同一個 Cloudflare Worker）。
- 在部署之前，舊 worker 仍會照舊觸發 17kobe/iKDx 的 `fetch-stocks-technical-price.yml`、
  `fetch-index-price.yml`、`fetch-us-stocks-technical-price.yml`。
- 部署後如要避免兩邊重複抓，記得停用 iKDx repo 內對應的 workflow（或其 schedule）。

## 觸發的 workflow

| cron（UTC）                         | workflow                              | 說明                                                         |
| ----------------------------------- | ------------------------------------- | ------------------------------------------------------------ |
| `35 5 * * 2-6`                      | `fetch-stocks-technical-price.yml`    | 台灣 13:35 台股收盤後第一次抓取                              |
| `55 5 * * 2-7`                      | `fetch-stocks-technical-price.yml`    | 台灣 13:55 第二次抓取（週六除外）                            |
| `55 5 * * 2-7`                      | `fetch-index-price.yml`               | 僅週六：只抓大盤指數日線（S&P 500、SOX 週五收盤）            |
| `30 21 * * 2-6`                     | `fetch-us-stocks-technical-price.yml` | 美股收盤後（美東冬令時 UTC 21:30）                            |
| `*/10 * * * *`                      | `fetch-realtime.yml`                  | 台股即時，台灣時間週一到週五 09:00~13:50                     |
| `*/10 * * * *`                      | `fetch-world-realtime.yml`            | 世界行情，平日每 10 分鐘、其餘每小時                         |
| `3,13,23,33,43,53 13-22 * * 2-6`    | `fetch-us-realtime.yml`               | 美股即時，以紐約時間 09:30-16:10、17:00-18:00 過濾            |

Cloudflare 免費方案最多 5 個 cron，目前剛好用滿；同一個 cron 可對應多個 workflow，由 `timeFilter` 決定實際觸發哪個。
其他爬蟲 workflow（基本面、配息、匯率、基金、展望…）使用 GitHub Actions 原生 `schedule`，不經過本 worker。

## 1. 前置條件

- Cloudflare 帳號
- 一組 GitHub Personal Access Token（`KOBE_GITHUB_TOKEN`），對 kobe-cht/iKDx-realtime 具備 Actions 寫入權限
  （Fine-grained token：Actions: Read and write；classic token 至少需 `repo` 權限）

## 2. 安裝與登入

```bash
cd cloudflare-cron-worker
npm install
npx wrangler login
```

## 3. 設定變數

機密值一律用 secret（不要寫進 `wrangler.toml` 或 commit 到 repo）：

```bash
npx wrangler secret put KOBE_GITHUB_TOKEN
```

非機密值已寫在 `wrangler.toml` 的 `[vars]`：

```toml
[vars]
GITHUB_OWNER_FOR_REALTIME = "kobe-cht"
GITHUB_REPO_FOR_REALTIME = "iKDx-realtime"
```

舊版用來觸發 iKDx 的 `GITHUB_TOKEN` secret 已不再使用，可用 `npx wrangler secret delete GITHUB_TOKEN` 移除。

## 4. 部署

```bash
npx wrangler deploy            # 正式部署（會取代舊的 ikdx-cron-worker）
npx wrangler deploy --dry-run  # 只驗證設定
```

## 5. 手動觸發 / 除錯

```bash
# 狀態頁：列出所有排程
curl https://ikdx-cron-worker.<your-subdomain>.workers.dev

# 模擬某個 cron 字串觸發；force=1 略過 timeFilter
curl "https://ikdx-cron-worker.<your-subdomain>.workers.dev/test?cron=35+5+*+*+2-6&force=1"

# 直接觸發指定 workflow（一律跳過時點過濾）
curl "https://ikdx-cron-worker.<your-subdomain>.workers.dev/trigger?workflow=fetch-stocks-technical-price.yml"

# 看線上 log
npx wrangler tail
```

## 6. 這個 worker 不做什麼

它不直接抓資料，只負責把 Cloudflare 排程轉成 GitHub Actions 的 `workflow_dispatch`。
worker 觸發成功但資料沒更新時，請看 iKDx-realtime 的 GitHub Actions 執行紀錄。
