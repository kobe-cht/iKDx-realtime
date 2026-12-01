/**
 * Cloudflare Worker - GitHub Actions 排程觸發器
 *
 * 透過 Cron Triggers 定時呼叫 GitHub API，手動觸發 workflow_dispatch 事件。
 * 此 Worker 作為 GitHub Actions 排程時間不穩定的補強方案。
 *
 * 所有爬蟲已集中到 iKDx-realtime repo，因此「全部」workflow 都觸發 kobe-cht/iKDx-realtime。
 *
 * 必要環境變數：
 *   KOBE_GITHUB_TOKEN          - （secret，wrangler secret put）對 iKDx-realtime 具 actions:write 權限的 GitHub PAT
 *   GITHUB_OWNER_FOR_REALTIME  - （wrangler.toml [vars]）GitHub 帳號，例如 kobe-cht
 *   GITHUB_REPO_FOR_REALTIME   - （wrangler.toml [vars]）儲存庫名稱，例如 iKDx-realtime
 */

/**
 * 判斷給定的 ScheduledEvent 時間是否落在美股即時抓取時段（紐約當地時間，週一到週五）：
 *   - 盤中 09:30–16:10（含收盤後 16:03 抓個股最終收盤價）
 *   - 收盤後 17:00–18:00：Yahoo 指數（S&P 500、SOX）報價要到收盤後約 16:50~17:15 才更新成定案值，
 *     16:03 那次抓到的是舊值，因此另外補抓（workflow 內只更新指數）
 * 收盤後日 K 由 fetch-us-stocks-technical-price.yml 負責
 * 使用紐約當地時間比對可自動處理夏冬令，不需在 worker 內另外判斷
 * @param {number} scheduledTime - epoch ms
 * @returns {boolean}
 */
function shouldFetchUsRealtime(scheduledTime) {
    const d = new Date(scheduledTime);
    // 紐約時間 HH:MM
    const hm = d.toLocaleTimeString('en-GB', {
        timeZone: 'America/New_York',
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
    });
    // 紐約週幾（1=Mon, 5=Fri）
    const weekday = d.toLocaleDateString('en-US', {
        timeZone: 'America/New_York',
        weekday: 'short',
    });
    const isWeekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(weekday);
    const [h, m] = hm.split(':').map(Number);
    const minutesOfDay = h * 60 + m;
    // 09:30 = 570, 16:10 = 970（含收盤後 16:03 那次，抓最終收盤價）
    // 17:00 = 1020, 18:00 = 1080（收盤後指數定案值補抓）
    const inSession = minutesOfDay >= 570 && minutesOfDay <= 970;
    const inPostClose = minutesOfDay >= 1020 && minutesOfDay <= 1080;
    return isWeekday && (inSession || inPostClose);
}

/**
 * 判斷給定的 ScheduledEvent 時間在台灣是否為週六
 * 週六沒有台股收盤，但前一晚美股指數（S&P 500、SOX）的日線以週六日期標記，需要單獨補抓
 * @param {number} scheduledTime - epoch ms
 * @returns {boolean}
 */
function isTaipeiSaturday(scheduledTime) {
    const weekday = new Date(scheduledTime).toLocaleDateString('en-US', {
        timeZone: 'Asia/Taipei',
        weekday: 'short',
    });
    return weekday === 'Sat';
}

/**
 * 判斷是否為台股即時抓取時段：台灣時間週一到週五 09:00–13:50
 * （原本由 cron 本身限定 UTC 01:00–05:50；改為全天每 10 分鐘的 cron 後，由這裡過濾）
 * @param {number} scheduledTime - epoch ms
 * @returns {boolean}
 */
function shouldFetchTwRealtime(scheduledTime) {
    const d = new Date(scheduledTime);
    const weekday = d.toLocaleDateString('en-US', { timeZone: 'Asia/Taipei', weekday: 'short' });
    const [h, m] = d
        .toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei', hour12: false, hour: '2-digit', minute: '2-digit' })
        .split(':')
        .map(Number);
    const minutesOfDay = h * 60 + m;
    const isWeekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(weekday);
    return isWeekday && minutesOfDay >= 540 && minutesOfDay <= 830; // 09:00 ~ 13:50
}

/**
 * 判斷是否要抓世界行情（Mapverse 地圖世界）：
 *   - 週一到週五（UTC）00:00–21:59：涵蓋亞洲、歐洲、美股盤，每 10 分鐘
 *   - 其餘時間（週末、週五晚間）只剩加密貨幣與匯率在動，每小時一次（整點那次）
 * 每次執行都會 commit 並觸發 Cloudflare Pages 重新部署，所以休市時降頻。
 * @param {number} scheduledTime - epoch ms
 * @returns {boolean}
 */
function shouldFetchWorld(scheduledTime) {
    const d = new Date(scheduledTime);
    const day = d.getUTCDay(); // 0=Sun … 6=Sat
    const busy = day >= 1 && day <= 5 && d.getUTCHours() < 22;
    return busy || d.getUTCMinutes() < 10;
}

// 所有 workflow 的觸發目標：iKDx-realtime repo（爬蟲已全部搬到這裡）
const REALTIME_REPO = {
    ownerEnvVar: 'GITHUB_OWNER_FOR_REALTIME',
    repoEnvVar: 'GITHUB_REPO_FOR_REALTIME',
    tokenEnvVar: 'KOBE_GITHUB_TOKEN',
};

// workflow 設定：cron 運行時間 -> 對應要觸發的 workflow 檔案
// 注意：Cloudflare 免費方案最多支援 5 個 cron triggers
const WORKFLOW_SCHEDULE = [
    {
        // 台股收盤後第一次抓取（台灣時間 13:35 = UTC 05:35）
        crons: ['35 5 * * 2-6'],
        workflow: 'fetch-stocks-technical-price.yml',
        ref: 'main',
        ...REALTIME_REPO,
    },
    {
        // 台股收盤後第二次抓取（台灣時間 13:55 = UTC 05:55，穩固用）
        // cron 含週六（2-7），週六無台股收盤，因此在此排除，改由下方只抓指數的 workflow 處理
        crons: ['55 5 * * 2-7'],
        workflow: 'fetch-stocks-technical-price.yml',
        ref: 'main',
        ...REALTIME_REPO,
        timeFilter: scheduledTime => !isTaipeiSaturday(scheduledTime),
    },
    {
        // 週六台灣 13:55：只抓大盤指數日線（S&P 500、SOX 週五美股收盤以週六日期標記，
        // 否則要等到週一 13:35 才會有這一列）
        crons: ['55 5 * * 2-7'],
        workflow: 'fetch-index-price.yml',
        ref: 'main',
        ...REALTIME_REPO,
        timeFilter: isTaipeiSaturday,
    },
    {
        // 美股收盤後抓取（美東冬令時 UTC 21:30）
        crons: ['30 21 * * 2-6'],
        workflow: 'fetch-us-stocks-technical-price.yml',
        ref: 'main',
        ...REALTIME_REPO,
    },
    {
        // 台股即時抓取（使用第二組 GitHub 帳號）：
        //   cron 每 10 分鐘全天觸發（與世界行情共用同一個 cron，免費方案只有 5 個額度），
        //   由 shouldFetchTwRealtime() 限定台灣時間週一到週五 09:00~13:50
        crons: ['*/10 * * * *'],
        workflow: 'fetch-realtime.yml',
        ref: 'main',
        ...REALTIME_REPO,
        timeFilter: shouldFetchTwRealtime,
    },
    {
        // 世界行情（Mapverse 地圖世界，抓各國指數、商品、匯率、台股市值排行）：
        //   與台股即時共用同一個 cron，由 shouldFetchWorld() 決定平日每 10 分鐘 / 其餘每小時
        crons: ['*/10 * * * *'],
        workflow: 'fetch-world-realtime.yml',
        ref: 'main',
        ...REALTIME_REPO,
        timeFilter: shouldFetchWorld,
    },
    {
        // 美股即時抓取（使用第二組 GitHub 帳號）：
        //   cron 在 UTC 每小時 :03/:13/:23/:33/:43/:53 觸發（13-22 點，週一到週五），
        //   覆蓋紐約夏令 (UTC-4) 與冬令 (UTC-5) 所有可能的盤中與收盤後補抓時段
        //   由 shouldFetchUsRealtime() 以紐約當地時間區間（09:30-16:10、17:00-18:00）篩選實際要觸發的時刻
        crons: ['3,13,23,33,43,53 13-22 * * 2-6'],
        workflow: 'fetch-us-realtime.yml',
        ref: 'main',
        ...REALTIME_REPO,
        // 額外時點過濾：只在紐約時間落在盤中區間才觸發
        timeFilter: shouldFetchUsRealtime,
    },
];

/**
 * 呼叫 GitHub API 觸發指定 workflow 的 workflow_dispatch 事件
 * @param {string} owner - GitHub 帳號
 * @param {string} repo - 儲存庫名稱
 * @param {string} workflow - workflow 檔案名稱（如 fetch-stocks.yml）
 * @param {string} ref - 分支名稱
 * @param {string} token - GitHub PAT
 * @returns {Promise<{ok: boolean, status: number, body: string}>}
 */
async function triggerWorkflow(owner, repo, workflow, ref, token) {
    const url = `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflow}/dispatches`;
    const response = await fetch(url, {
        method: 'POST',
        headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${token}`,
            'X-GitHub-Api-Version': '2022-11-28',
            'Content-Type': 'application/json',
            'User-Agent': 'ikdx-cron-worker/1.0',
        },
        body: JSON.stringify({ ref }),
    });

    const body = response.status === 204 ? '(no content)' : await response.text();
    return { ok: response.ok, status: response.status, body };
}

/**
 * 實際執行排程邏輯（模組層級函式，避免 this 綁定問題）
 * @param {{ cron: string, scheduledTime: number }} event
 * @param {object} env
 * @param {{ skipTimeFilter?: boolean }} [opts]
 */
async function run(event, env, opts = {}) {
    const { GITHUB_TOKEN, GITHUB_OWNER, GITHUB_REPO } = env;
    const { skipTimeFilter = false } = opts;
    const twTime = new Date(event.scheduledTime).toLocaleString('zh-TW', {
        timeZone: 'Asia/Taipei',
    });

    console.log(`[cron] 🕐 觸發 event.cron="${event.cron}" 台灣時間=${twTime}`);

    // 不再全域檢查 GITHUB_TOKEN / GITHUB_OWNER / GITHUB_REPO：所有 workflow 都改用
    // REALTIME_REPO 指定的 env var，缺少時由下方逐一 workflow 檢查並記錄

    // 找出符合當前 cron 時間的 workflow
    const triggered = WORKFLOW_SCHEDULE.filter(s => s.crons.includes(event.cron));

    if (triggered.length === 0) {
        const allCrons = WORKFLOW_SCHEDULE.flatMap(s => s.crons).join(' | ');
        console.warn(
            `[cron] ⚠️ 無符合 cron="${event.cron}" 的 workflow，已設定的 crons: ${allCrons}`
        );
        return;
    }

    console.log(`[cron] 找到 ${triggered.length} 個符合的 workflow`);

    // 依序觸發（支援 ownerEnvVar / repoEnvVar / tokenEnvVar 不同帳號）
    for (const schedule of triggered) {
        // 額外時點過濾（例如美股 realtime 需以紐約當地時間比對白名單）
        if (!skipTimeFilter && typeof schedule.timeFilter === 'function') {
            const pass = schedule.timeFilter(event.scheduledTime);
            if (!pass) {
                console.log(
                    `[cron] ⏭ 跳過 ${schedule.workflow}（時點過濾未通過，scheduledTime=${new Date(event.scheduledTime).toISOString()}）`
                );
                continue;
            }
        }

        const owner = schedule.ownerEnvVar
            ? env[schedule.ownerEnvVar]
            : schedule.ownerOverride || GITHUB_OWNER;
        const repo = schedule.repoEnvVar ? env[schedule.repoEnvVar] : GITHUB_REPO;
        const token = schedule.tokenEnvVar ? env[schedule.tokenEnvVar] : GITHUB_TOKEN;

        console.log(`[cron] 準備觸發 ${schedule.workflow} owner=${owner} repo=${repo}`);

        if (!token) {
            console.error(
                `[cron] ❌ 缺少 token env var "${schedule.tokenEnvVar}"，請執行: wrangler secret put ${schedule.tokenEnvVar}`
            );
            continue;
        }

        if (!owner || !repo) {
            console.error(`[cron] ❌ owner 或 repo 為空，owner="${owner}" repo="${repo}"`);
            continue;
        }

        const result = await triggerWorkflow(owner, repo, schedule.workflow, schedule.ref, token);

        if (result.ok) {
            console.log(
                `[cron] ✅ 成功觸發 ${schedule.workflow} (owner=${owner}, cron=${event.cron}, status=${result.status})`
            );
        } else {
            console.error(
                `[cron] ❌ 觸發失敗 ${schedule.workflow} (owner=${owner}, cron=${event.cron}, status=${result.status}, body=${result.body})`
            );
        }
    }
}

export default {
    /**
     * HTTP 請求處理器（直接訪問 Worker URL 時回傳狀態頁）
     * @param {Request} request
     * @param {object} env
     */
    async fetch(request, env) {
        const url = new URL(request.url);

        // 手動觸發端點（除錯用）：GET /test?cron=0+0+*+*+1-6&force=1
        // force=1 會略過 timeFilter（例如美股 realtime 的紐約時間白名單）
        if (url.pathname === '/test') {
            const cronStr = url.searchParams.get('cron') || '0 0 * * 1-6';
            const force = url.searchParams.get('force') === '1';
            const fakeEvent = { cron: cronStr, scheduledTime: Date.now() };
            try {
                await run(fakeEvent, env, { skipTimeFilter: force });
                return new Response(
                    JSON.stringify({
                        ok: true,
                        cron: cronStr,
                        force,
                        message: '執行完成，請查看 wrangler tail 確認結果',
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            } catch (e) {
                return new Response(JSON.stringify({ ok: false, error: e.message }), {
                    status: 500,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
        }

        // 直接觸發指定 workflow（不必透過 cron 對應）：
        //   GET /trigger?workflow=fetch-us-realtime.yml
        //   會用 WORKFLOW_SCHEDULE 中第一個符合的 workflow 取得 owner/repo/token
        if (url.pathname === '/trigger') {
            const wf = url.searchParams.get('workflow');
            if (!wf) {
                return new Response(
                    JSON.stringify({
                        ok: false,
                        error: 'missing workflow query param',
                        usage: '/trigger?workflow=fetch-us-realtime.yml',
                    }),
                    { status: 400, headers: { 'Content-Type': 'application/json' } }
                );
            }
            const schedule = WORKFLOW_SCHEDULE.find(s => s.workflow === wf);
            if (!schedule) {
                return new Response(
                    JSON.stringify({
                        ok: false,
                        error: `unknown workflow "${wf}"`,
                        available: WORKFLOW_SCHEDULE.map(s => s.workflow),
                    }),
                    { status: 404, headers: { 'Content-Type': 'application/json' } }
                );
            }
            const owner = schedule.ownerEnvVar
                ? env[schedule.ownerEnvVar]
                : schedule.ownerOverride || env.GITHUB_OWNER;
            const repo = schedule.repoEnvVar ? env[schedule.repoEnvVar] : env.GITHUB_REPO;
            const token = schedule.tokenEnvVar ? env[schedule.tokenEnvVar] : env.GITHUB_TOKEN;

            if (!owner || !repo || !token) {
                return new Response(
                    JSON.stringify({
                        ok: false,
                        error: 'missing owner/repo/token env vars',
                        owner: !!owner,
                        repo: !!repo,
                        token: !!token,
                    }),
                    { status: 500, headers: { 'Content-Type': 'application/json' } }
                );
            }

            try {
                const result = await triggerWorkflow(
                    owner,
                    repo,
                    schedule.workflow,
                    schedule.ref,
                    token
                );
                return new Response(
                    JSON.stringify({
                        ok: result.ok,
                        workflow: schedule.workflow,
                        owner,
                        repo,
                        status: result.status,
                        body: result.body,
                    }),
                    {
                        status: result.ok ? 200 : 500,
                        headers: { 'Content-Type': 'application/json' },
                    }
                );
            } catch (e) {
                return new Response(JSON.stringify({ ok: false, error: e.message }), {
                    status: 500,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
        }

        return new Response(
            JSON.stringify({
                name: 'ikdx-cron-worker',
                status: 'running',
                description:
                    'GitHub Actions 排程觸發器，透過 Cron Triggers 定時觸發 workflow_dispatch。',
                schedules: WORKFLOW_SCHEDULE.map(s => ({
                    workflow: s.workflow,
                    crons: s.crons,
                    hasTimeFilter: typeof s.timeFilter === 'function',
                })),
                endpoints: {
                    '/test?cron=<cron>&force=1':
                        '模擬指定 cron 字串觸發；force=1 略過 timeFilter',
                    '/trigger?workflow=<file.yml>': '直接觸發指定 workflow（一律跳過時點過濾）',
                },
            }),
            {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            }
        );
    },

    /**
     * Cron Trigger 處理器
     * @param {ScheduledEvent} event - 排程事件，包含 scheduledTime 與 cron 字串
     * @param {object} env - 環境變數（KOBE_GITHUB_TOKEN、GITHUB_OWNER_FOR_REALTIME、GITHUB_REPO_FOR_REALTIME）
     * @param {ExecutionContext} ctx
     */
    scheduled(event, env, ctx) {
        // 使用 ctx.waitUntil() 確保所有非同步 I/O（HTTP 呼叫）在 Worker 結束前完成
        // 呼叫模組層級函式 run()，避免 this 綁定不確定性
        ctx.waitUntil(run(event, env));
    },
};
