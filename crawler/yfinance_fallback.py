"""
yfinance 備援抓取腳本
用於 Alpha Vantage API 達到限額時的備用資料來源
用法: python3 yfinance_fallback.py <symbol> <type>
type 可為: eps | dividend | roe | per | fcf | revenue_margins
輸出: JSON 字串到 stdout，格式與 Alpha Vantage 轉換後一致
"""
import sys
import json
import traceback

def main():
    if len(sys.argv) < 3:
        print(json.dumps({'error': 'Usage: yfinance_fallback.py <symbol> <type>'}))
        sys.exit(1)

    symbol = sys.argv[1].upper()
    data_type = sys.argv[2].lower()

    try:
        import yfinance as yf
    except ImportError:
        print(json.dumps({'error': 'yfinance not installed. Run: pip install yfinance'}))
        sys.exit(1)

    try:
        ticker = yf.Ticker(symbol)

        if data_type == 'eps':
            result = fetch_eps(ticker, symbol)
        elif data_type == 'dividend':
            result = fetch_dividend(ticker, symbol)
        elif data_type == 'roe':
            result = fetch_roe(ticker, symbol)
        elif data_type == 'per':
            result = fetch_per(ticker, symbol)
        elif data_type == 'fcf':
            result = fetch_fcf(ticker, symbol)
        elif data_type == 'revenue_margins':
            result = fetch_revenue_margins(ticker, symbol)
        else:
            result = {'error': f'Unknown type: {data_type}'}

        print(json.dumps(result))
    except Exception as e:
        print(json.dumps({'error': str(e), 'trace': traceback.format_exc()}))
        sys.exit(1)


def fetch_eps(ticker, symbol):
    """抓取季度 EPS，格式 [[date, value], ...]（由舊到新）"""
    try:
        earnings = ticker.quarterly_earnings
        if earnings is None or earnings.empty:
            # 嘗試 income_stmt（季報），仍無則退而使用年報（新上市股常只有年報）
            income = ticker.quarterly_income_stmt
            if income is None or income.empty:
                income = ticker.income_stmt
            if income is None or income.empty:
                return {'error': f'{symbol}: no earnings data'}
            # 從 income statement 取 Basic EPS
            eps_row = None
            for label in ['Basic EPS', 'Diluted EPS', 'EPS']:
                if label in income.index:
                    eps_row = income.loc[label]
                    break
            if eps_row is None:
                return {'error': f'{symbol}: no EPS row in income_stmt'}
            data = []
            for col in eps_row.index:
                val = eps_row[col]
                if val is not None and str(val) not in ('nan', 'None', '<NA>'):
                    try:
                        data.append([str(col.date()), float(val)])
                    except Exception:
                        pass
            data.sort(key=lambda x: x[0])
            return {'data': data}

        data = []
        for date, row in earnings.iterrows():
            try:
                eps = float(row.get('EPS', row.iloc[0]))
                data.append([str(date.date()) if hasattr(date, 'date') else str(date)[:10], eps])
            except Exception:
                pass
        data.sort(key=lambda x: x[0])
        return {'data': data}
    except Exception as e:
        return {'error': f'{symbol} EPS: {e}'}


def fetch_dividend(ticker, symbol):
    """抓取股息，格式與台股 dividend.json 相容的物件陣列"""
    try:
        divs = ticker.dividends
        if divs is None or divs.empty:
            return {'data': []}

        from datetime import datetime, timedelta, timezone
        ten_years_ago = (datetime.now(timezone.utc) - timedelta(days=365 * 10)).date()

        data = []
        for date, amount in divs.items():
            try:
                d = date.date() if hasattr(date, 'date') else date
                if d < ten_years_ago:
                    continue
                date_str = str(d)
                data.append({
                    'CashDividendPaymentDate': date_str,
                    'CashEarningsDistribution': float(amount),
                    'CashExDividendTradingDate': date_str,
                    'StockEarningsDistribution': 0,
                    'StockExDividendTradingDate': '',
                    'date': date_str,
                })
            except Exception:
                pass
        data.sort(key=lambda x: x['date'])
        return {'data': data}
    except Exception as e:
        return {'error': f'{symbol} Dividend: {e}'}


def fetch_roe(ticker, symbol):
    """計算季度 ROE = 淨利 / 股東權益，格式 [[date, roe], ...]"""
    try:
        income = ticker.quarterly_income_stmt
        if income is None or income.empty:
            income = ticker.income_stmt  # 年報退路（新上市股常只有年報）
        balance = ticker.quarterly_balance_sheet
        if balance is None or balance.empty:
            balance = ticker.balance_sheet  # 年報退路

        if income is None or income.empty or balance is None or balance.empty:
            return {'error': f'{symbol}: no financial statements'}

        # 找淨利列
        net_income_row = None
        for label in ['Net Income', 'Net Income Common Stockholders']:
            if label in income.index:
                net_income_row = income.loc[label]
                break
        if net_income_row is None:
            return {'error': f'{symbol}: no Net Income row'}

        # 找股東權益列
        equity_row = None
        for label in ['Stockholders Equity', 'Total Stockholders Equity',
                      'Common Stock Equity']:
            if label in balance.index:
                equity_row = balance.loc[label]
                break
        if equity_row is None:
            return {'error': f'{symbol}: no Equity row'}

        data = []
        for col in net_income_row.index:
            try:
                ni = float(net_income_row[col])
                eq = float(equity_row[col]) if col in equity_row.index else None
                if eq and eq > 0:
                    roe = round((ni / eq) * 100, 2)
                    date_str = str(col.date()) if hasattr(col, 'date') else str(col)[:10]
                    data.append([date_str, roe])
            except Exception:
                pass
        data.sort(key=lambda x: x[0])
        return {'data': data}
    except Exception as e:
        return {'error': f'{symbol} ROE: {e}'}


def fetch_per(ticker, symbol):
    """計算最新 PER = 股價 / TTM EPS，格式 [[date, per]]"""
    try:
        info = ticker.fast_info
        price = getattr(info, 'last_price', None)
        if price is None:
            info_full = ticker.info
            price = info_full.get('currentPrice') or info_full.get('regularMarketPrice')
        if not price:
            return {'error': f'{symbol}: no price data'}

        # 取最近 EPS
        eps_result = fetch_eps(ticker, symbol)
        if 'error' in eps_result:
            return {'error': f'{symbol} PER: {eps_result["error"]}'}
        eps_data = eps_result.get('data', [])
        if len(eps_data) < 4:
            return {'error': f'{symbol} PER: not enough EPS data'}

        ttm_eps = sum(v for _, v in eps_data[-4:])
        if ttm_eps <= 0:
            return {'error': f'{symbol} PER: TTM EPS <= 0'}

        per = round(float(price) / ttm_eps, 2)
        last_date = eps_data[-1][0]
        return {'data': [[last_date, per]]}
    except Exception as e:
        return {'error': f'{symbol} PER: {e}'}


def fetch_fcf(ticker, symbol):
    """計算季度 FCF = 營業現金流 - 資本支出，格式 [[date, fcf_million], ...]"""
    try:
        cashflow = ticker.quarterly_cashflow
        if cashflow is None or cashflow.empty:
            cashflow = ticker.cashflow  # 年報退路（新上市股常只有年報）
        if cashflow is None or cashflow.empty:
            return {'error': f'{symbol}: no cashflow data'}

        # 找營業現金流
        ocf_row = None
        for label in ['Operating Cash Flow', 'Cash From Operations']:
            if label in cashflow.index:
                ocf_row = cashflow.loc[label]
                break

        # 找資本支出
        capex_row = None
        for label in ['Capital Expenditure', 'Capital Expenditures']:
            if label in cashflow.index:
                capex_row = cashflow.loc[label]
                break

        if ocf_row is None or capex_row is None:
            return {'error': f'{symbol}: missing OCF or CapEx rows'}

        import math
        data = []
        for col in ocf_row.index:
            try:
                ocf = float(ocf_row[col])
                capex = float(capex_row[col]) if col in capex_row.index else 0.0
                if math.isnan(ocf) or math.isnan(capex):
                    continue
                fcf = round((ocf - abs(capex)) / 1_000_000, 2)
                date_str = str(col.date()) if hasattr(col, 'date') else str(col)[:10]
                data.append([date_str, fcf])
            except Exception:
                pass
        data.sort(key=lambda x: x[0])
        return {'data': data}
    except Exception as e:
        return {'error': f'{symbol} FCF: {e}'}


def fetch_revenue_margins(ticker, symbol):
    """從 quarterly_income_stmt 一次取季度 Revenue / Gross Margin / Net Margin

    回傳格式:
        {'data': {
            'revenue':     [[YYYY-MM-DD, 美元原值], ...],
            'grossMargin': [[YYYY-MM-DD, 百分比], ...],
            'netMargin':   [[YYYY-MM-DD, 百分比], ...],
        }}
    日期升冪排序。任一行缺失時，只跳過該指標的該季，其他仍寫入。
    """
    try:
        income = ticker.quarterly_income_stmt
        if income is None or income.empty:
            income = ticker.income_stmt  # 年報退路（新上市股常只有年報）
        if income is None or income.empty:
            return {'error': f'{symbol}: no income_stmt'}

        def find_row(labels):
            for lb in labels:
                if lb in income.index:
                    return income.loc[lb]
            return None

        rev_row = find_row(['Total Revenue', 'Revenue', 'Operating Revenue'])
        gross_row = find_row(['Gross Profit'])
        ni_row = find_row(['Net Income', 'Net Income Common Stockholders'])

        if rev_row is None:
            return {'error': f'{symbol}: no revenue row in income_stmt'}

        revenue = []
        gross_margin = []
        net_margin = []

        for col in rev_row.index:
            try:
                date_str = str(col.date()) if hasattr(col, 'date') else str(col)[:10]
                rev = float(rev_row[col])
                if str(rev) in ('nan', 'None', '<NA>') or rev <= 0:
                    continue

                revenue.append([date_str, rev])

                if gross_row is not None and col in gross_row.index:
                    gp_raw = gross_row[col]
                    if gp_raw is not None and str(gp_raw) not in ('nan', 'None', '<NA>'):
                        gp = float(gp_raw)
                        gross_margin.append([date_str, round(gp / rev * 100, 2)])

                if ni_row is not None and col in ni_row.index:
                    ni_raw = ni_row[col]
                    if ni_raw is not None and str(ni_raw) not in ('nan', 'None', '<NA>'):
                        ni = float(ni_raw)
                        net_margin.append([date_str, round(ni / rev * 100, 2)])
            except (ValueError, TypeError):
                # 單一儲存格解析失敗只跳過該季，不中斷整批
                pass

        revenue.sort(key=lambda x: x[0])
        gross_margin.sort(key=lambda x: x[0])
        net_margin.sort(key=lambda x: x[0])

        return {'data': {
            'revenue': revenue,
            'grossMargin': gross_margin,
            'netMargin': net_margin,
        }}
    except Exception as e:
        return {'error': f'{symbol} Revenue/Margins: {e}'}


if __name__ == '__main__':
    main()
