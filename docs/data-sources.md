# Data sources

All free, no key. Checked from this Mac on 29 December 2026 by calling them. Only what is under "Seen" was checked. `yfinance` is the library that was used then; the app now calls the same addresses
through the runner, and on 30 December 2026 it read the same 896 figures of 36 stocks.

| Need | Source | Seen |
|---|---|---|
| Prices, all three markets | Yahoo `https://query1.finance.yahoo.com/v8/finance/chart/<symbol>`, from a price script. India `.NS`, London `.L` | RELIANCE, TCS, AAPL, BRK-B, VOD, SHEL, REL, 0.2 seconds each. Splits in the same answer |
| Screener, all three markets | `yfinance.screen` | Filters on 13 figures. 3,655 stocks on NSE. 250 stocks with figures and 2 years of prices in about 17 seconds |
| Every stock with its name | `yfinance.screen` without filters, 250 a page | NSE 3,655 in 5 seconds, London 3,364 in 4, US 7,267 in 9 |
| Industry as a filter | `yfinance.screen` | Auto parts and car makers on NSE: 121 |
| P/E, price to book, debt to equity, return on equity, growth, sector | `yfinance`, `Ticker.info` | The same 40 stocks, 4 at a time, 8 seconds, no refusals. Price 39, P/E 37, debt to equity 36, return on equity 38, profit growth 38, sales growth 39 |
| What analysts expect of the next year, and their profit estimate 90 days ago | Yahoo `quoteSummary`, module `earningsTrend` | 2 January 2027, 36 large and mid-size stocks of each market. Profit estimates: US 34, India 33, London 15, Xetra 10; 3 or more analysts: 32, 26, 13, 10 |
| Accounts | `yfinance` | RELIANCE, TATAELXSI, AAPL: 4-5 years yearly, 5-6 quarters |
| Results dates | `yfinance`, `Ticker.calendar` | Same three stocks. Marked as estimates |
| Exchange rates | Yahoo `GBPUSD=X`, `GBPEUR=X`, `GBPINR=X`, from the same address as prices | Daily. No rate on 25 December |
| Germany (Xetra) | Yahoo `.DE`, screener region `de`, exchange `GER` | 2,377 stocks, US and UK companies among them. ASML is `ASME.DE`, LVMH `MOH.DE` |
| Index | Yahoo `^CRSLDX` (Nifty 500), `^GSPC` (S&P 500), `^FTAS` (FTSE All-Share) | All answer |
| List of Indian stocks | NSE `https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv` | Name, industry, symbol |
| All Indian prices of one day | NSE `https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_DDMMYYYY.csv` | 24 Dec 2026 and 24 Dec 2020 |
| The same, older | NSE `https://nsearchives.nseindia.com/content/historical/EQUITIES/2017/DEC/cm22DEC2017bhav.csv.zip` | That one day |
| Headlines | Google News RSS `https://news.google.com/rss/search?q=<name>+when:2d&hl=en-IN&gl=IN&ceid=IN:en` | Answers for one company |
| US accounts, long history | SEC `https://data.sec.gov/api/xbrl/...` | Apple's net income, back to 2007 |

## Watch out for

- **Yahoo is not an official API** and can change without notice. Prices depend on it only through a template that the user can replace; the rest is in `web/src/local/yahoo.ts`, behind `sources.ts` (`architecture.md`, "Where the figures come from"). There is no checked replacement for the screener, nor for the figures of India and the UK. Its P/E address refuses a plain request (401): the runner gets the session that it wants.
- **The runner keeps Yahoo's answers for an hour** (`yahooCalls.ts`): figures, the screener, and the prices that a scan reads. Never quotes, the figures of one stock that Claude Code asks for, or a price script's calls.
- **Yahoo's closes are divided by every later split**, but not by dividends. Confirmed on 29 December 2026: NVDA's 10-for-1 (10 June 2024) and RELIANCE's 2-for-1 (28 October 2024).
  The template multiplies them back, so it must ask up to today to see every split.
- **Accounts in another currency than the price** (Shell, some Indian IT): Yahoo divides one by the other without converting, so price to book, EV to EBITDA and cash yield are left out for them.
- **London is quoted in pence** (`GBp`). London also lists foreign shares in other currencies (such as `0R2V.L`): the screener leaves them out.
- **NSE's daily file on a holiday** can be the one of the day before (25 December 2026 was): go by the date in it. It doesn't tell of splits.
- **The screener's percentages are in percent**, `quoteSummary` mixes fractions and percent; `yahoo.ts` turns all into percent. Growth is of 12 months in the first, of a quarter in the second.
- **Refused from this Mac:** Stooq (403) and Nasdaq's own API. Alpha Vantage needs a free key and was not tried with one.
- **One of the 40 (BAGMANE) was not found.** Not looked into. A stock without data must be shown as such.
- **500 stocks at the speed seen would take about 2 minutes.** Not tried; Yahoo may slow or refuse that many.
- **P/E rules can't be tested properly on Indian history with this:** 4-5 years of accounts, as they read today and not as first published. Price rules can.
- **Test price rules on the NSE daily files, not on today's Nifty 500 list.** That list leaves out companies that failed or fell out, which flatters every result.
- **Index figures leave out dividends**, so count the basket's dividends apart when comparing.
- **Terms of use** of Yahoo, NSE and Google News for personal use were not read.
