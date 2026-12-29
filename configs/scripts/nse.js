// NSE's own daily files, India only. They don't tell of splits: record those by hand
const SYMBOL = '__SYMBOL__';

const get = async day => {
  const [y, m, d] = day.split('-');
  const url = `https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_${d}${m}${y}.csv`;
  const answer = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (answer.status === 404) return null; // a holiday, or today's file is not out yet
  if (!answer.ok) throw new Error(`NSE answered ${answer.status} for ${day}`);
  const rows = (await answer.text()).split('\n').map(line => line.split(',').map(x => x.trim()));
  const close = rows[0].indexOf('CLOSE_PRICE');
  // on a holiday NSE may send the file of the day before, so the date in it counts: 24-Dec-2026
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const date = `${d}-${months[m - 1]}-${y}`;
  const row = rows.find(r => r[0] === SYMBOL && ['EQ', 'BE'].includes(r[1]) && r[2] === date);
  return row ? Number(row[close]) : null;
};

exports.getPrices = async (from, to) => {
  const days = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000)
    if (new Date(t).getUTCDay() % 6) days.push(new Date(t).toISOString().slice(0, 10));
  const prices = {};
  for (let i = 0; i < days.length; i += 5) {
    const some = days.slice(i, i + 5);
    const found = await Promise.all(some.map(get));
    some.forEach((day, j) => found[j] && (prices[day] = found[j]));
  }
  return { currency: 'INR', prices };
};
