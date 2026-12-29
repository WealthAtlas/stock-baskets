# Data sources

All free, no key. Checked from this Mac on 29 December 2026 by calling them. Only what is under "Seen" was checked.

| Need | Source | Seen |
|---|---|---|
| Prices, India and US | Yahoo Finance through the Python library `yfinance`. India: symbol + `.NS` | 2 years of daily closes for 39 of 40 random Nifty 500 stocks, in 8 seconds. AAPL: 10 years |
| P/E, price to book, debt to equity, return on equity, growth, sector | `yfinance`, `Ticker.info` | The same 40 stocks, 4 at a time, 8 seconds, no refusals. Price 39, P/E 37, debt to equity 36, return on equity 38, profit growth 38, sales growth 39 |
| Accounts | `yfinance` | RELIANCE, TATAELXSI, AAPL: 4-5 years yearly, 5-6 quarters |
| Results dates | `yfinance`, `Ticker.calendar` | Same three stocks. Marked as estimates |
| Index | Yahoo `^CRSLDX` (Nifty 500), `^GSPC` (S&P 500) | Both answer |
| List of Indian stocks | NSE `https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv` | Name, industry, symbol |
| All Indian prices of one day | NSE `https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_DDMMYYYY.csv` | 24 Dec 2026 and 24 Dec 2020 |
| The same, older | NSE `https://nsearchives.nseindia.com/content/historical/EQUITIES/2017/DEC/cm22DEC2017bhav.csv.zip` | That one day |
| Headlines | Google News RSS `https://news.google.com/rss/search?q=<name>+when:2d&hl=en-IN&gl=IN&ceid=IN:en` | Answers for one company |
| US accounts, long history | SEC `https://data.sec.gov/api/xbrl/...` | Apple's net income, back to 2007 |
| Alerts to a phone | [ntfy](https://docs.ntfy.sh/publish/) | Documentation only. No message sent |

## Watch out for

- **Yahoo is not an official API** and `yfinance` can break without notice. Keep it behind one adapter. Its P/E address refuses a plain request (401); the library handles that.
- **Closes:** ask for them unadjusted for dividends (`auto_adjust=False`), or past values come out too low. They are still adjusted for splits: see "Growth" in `architecture.md`. Both confirmed on 29 December 2026: NVDA's 10-for-1 (10 June 2024) and RELIANCE's 2-for-1 (28 October 2024) are in the closes before them, and MSFT's dividend of 15 August 2024 is not. `Ticker.history` gives closes and splits in one answer.
- **One of the 40 (BAGMANE) was not found.** Not looked into. A stock without data must be shown as such.
- **500 stocks at the speed seen would take about 2 minutes.** Not tried; Yahoo may slow or refuse that many.
- **P/E rules can't be tested properly on Indian history with this:** 4-5 years of accounts, as they read today and not as first published. Price rules can.
- **Test price rules on the NSE daily files, not on today's Nifty 500 list.** That list leaves out companies that failed or fell out, which flatters every result.
- **Index figures leave out dividends**, so count the basket's dividends apart when comparing.
- **Terms of use** of Yahoo, NSE and Google News for personal use were not read.
- **ntfy topics are readable by anyone who knows the name.** Use a long random one, and send no amounts or quantities.
