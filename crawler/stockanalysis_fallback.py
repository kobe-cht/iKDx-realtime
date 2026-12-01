"""
stockanalysis.com 一次性回補：抓季度 Revenue / Gross Margin / Net Margin (Profit Margin)

用法：
    python crawler/stockanalysis_fallback.py <symbol> revenue_margins
    python crawler/stockanalysis_fallback.py BRK-B revenue_margins

輸出 JSON 到 stdout，格式與 yfinance_fallback.py 一致：
    {'data': {
        'revenue':     [[YYYY-MM-DD, 美元原值], ...],
        'grossMargin': [[YYYY-MM-DD, 百分比], ...],
        'netMargin':   [[YYYY-MM-DD, 百分比], ...],
    }}

註：
- BRK.B 這種 . → -/. 對應：stockanalysis 用 brk.b（小寫、點分隔），本地資料夾用 BRK-B。
  轉換規則：symbol.lower().replace('-', '.') → URL 用；輸出仍用原 symbol。
- 只抓 quarterly 頁面 (?p=quarterly)，回近 5 年 (20 季)。
"""
import sys
import json
import re
import urllib.request
import urllib.error


UA = (
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) '
    'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
)


def _symbol_to_url_slug(symbol):
    """iKDx 本地 symbol → stockanalysis.com URL slug

    BRK-B → brk.b (dot 分隔小寫)
    BRK-A → brk.a
    AAPL  → aapl
    """
    return symbol.lower().replace('-', '.')


def _fetch_html(url):
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read()
    return raw.decode('utf-8', errors='replace')


def _extract_dates(thead_html):
    """從 <thead> 抓 <th id="YYYY-MM-DD"> 序列（左→右為新→舊）"""
    return re.findall(r'<th\s+id="(\d{4}-\d{2}-\d{2})"', thead_html)


def _extract_row(tbody_html, label):
    """
    從 <tbody> 找 label 開頭的 <tr>，回其資料值（去除第一格 label 後的每個 <td> 文字）。
    找不到回 None。
    """
    # 逐 tr 掃
    for tr_match in re.finditer(r'<tr[^>]*>(.*?)</tr>', tbody_html, re.S):
        tr = tr_match.group(1)
        first_td = re.search(r'<td[^>]*>(.*?)</td>', tr, re.S)
        if not first_td:
            continue
        row_label = re.sub(r'<[^>]+>', '', first_td.group(1)).strip()
        if row_label != label:
            continue
        all_tds = re.findall(r'<td[^>]*>(.*?)</td>', tr, re.S)
        values = [re.sub(r'<[^>]+>', '', t).strip() for t in all_tds[1:]]
        return values
    return None


def _parse_number(text):
    """
    stockanalysis 表格數值格式：'93,675'、'-1,234'、'(1,234)'（括號=負）、'28.80%'、'-'、''
    回 float 或 None。
    """
    if text is None:
        return None
    s = text.strip()
    if s in ('', '-', 'N/A', 'n/a'):
        return None
    negative = False
    if s.startswith('(') and s.endswith(')'):
        negative = True
        s = s[1:-1]
    s = s.replace(',', '').replace('%', '').replace('$', '')
    try:
        v = float(s)
    except ValueError:
        return None
    return -v if negative else v


def fetch_revenue_margins(symbol):
    slug = _symbol_to_url_slug(symbol)
    url = f'https://stockanalysis.com/stocks/{slug}/financials/?p=quarterly'

    try:
        html = _fetch_html(url)
    except urllib.error.HTTPError as e:
        return {'error': f'{symbol}: HTTP {e.code} @ {url}'}
    except urllib.error.URLError as e:
        return {'error': f'{symbol}: URL error {e.reason} @ {url}'}

    thead_match = re.search(r'<thead[^>]*>(.*?)</thead>', html, re.S)
    tbody_match = re.search(r'<tbody[^>]*>(.*?)</tbody>', html, re.S)
    if not thead_match or not tbody_match:
        return {'error': f'{symbol}: HTML 缺 thead/tbody (可能頁面改版或不存在)'}

    dates = _extract_dates(thead_match.group(1))
    if not dates:
        return {'error': f'{symbol}: 未從 thead 抓到日期'}

    tbody = tbody_match.group(1)
    revenue_row = _extract_row(tbody, 'Revenue')
    gross_margin_row = _extract_row(tbody, 'Gross Margin')
    profit_margin_row = _extract_row(tbody, 'Profit Margin')

    if not revenue_row:
        return {'error': f'{symbol}: 未找到 Revenue 列'}

    revenue = []
    gross_margin = []
    net_margin = []

    # 日期與資料欄一對一
    for i, date in enumerate(dates):
        if i >= len(revenue_row):
            break

        # Revenue 單位：百萬美元 → 存美元原值 (×1e6)
        rev_m = _parse_number(revenue_row[i])
        if rev_m is not None and rev_m > 0:
            revenue.append([date, int(rev_m * 1_000_000)])

        if gross_margin_row and i < len(gross_margin_row):
            gm = _parse_number(gross_margin_row[i])
            if gm is not None:
                gross_margin.append([date, round(gm, 2)])

        if profit_margin_row and i < len(profit_margin_row):
            nm = _parse_number(profit_margin_row[i])
            if nm is not None:
                net_margin.append([date, round(nm, 2)])

    # 由舊到新
    revenue.sort(key=lambda x: x[0])
    gross_margin.sort(key=lambda x: x[0])
    net_margin.sort(key=lambda x: x[0])

    return {'data': {
        'revenue': revenue,
        'grossMargin': gross_margin,
        'netMargin': net_margin,
    }}


def main():
    if len(sys.argv) < 3:
        print(json.dumps({'error': 'Usage: stockanalysis_fallback.py <symbol> <type>'}))
        sys.exit(1)

    symbol = sys.argv[1].upper()
    data_type = sys.argv[2].lower()

    if data_type == 'revenue_margins':
        result = fetch_revenue_margins(symbol)
    else:
        result = {'error': f'Unknown type: {data_type} (only revenue_margins supported)'}

    print(json.dumps(result))
    if 'error' in result:
        sys.exit(1)


if __name__ == '__main__':
    main()
