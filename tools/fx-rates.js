// 汇率：1 单位外币折合人民币（CNY）。来源 open.er-api.com，基准 CNY，更新时间：Mon, 28 Dec 2026 00:02:31 +0000
// 由 tools/fx-rates 统一读取；如汇率变动较大，可重新运行 tools/update-fx-rates.js 更新。
'use strict';
const FX_TO_CNY = {
  "CNY": 1,
  "AED": 1.820479,
  "SAR": 1.782855,
  "EUR": 7.151797,
  "PHP": 0.1044,
  "JPY": 0.041272,
  "MXN": 0.3375,
  "COP": 0.001965,
  "MYR": 1.609899,
  "TRY": 0.1296,
  "RUB": 0.0815,
  "INR": 0.07191,
  "GBP": 8.546351,
  "CAD": 4.657011,
  "AUD": 4.349112,
  "SGD": 5.144986,
  "CHF": 7.744374,
  "SEK": 0.637575,
  "HKD": 0.852732,
  "TWD": 0.2024,
  "KRW": 0.005011,
  "NZD": 3.600982,
  "PLN": 1.618401,
  "CZK": 0.2924,
  "HUF": 0.019586,
  "RON": 1.3361,
  "DKK": 0.957917,
  "NOK": 0.674051,
  "IDR": 0.000363,
  "THB": 0.197279,
  "VND": 0.000257,
  "EGP": 0.124091,
  "USD": 6.685699,
  "BGN": 3.656641
};
function fxRate(currency, fallback) {
  const c = String(currency || '').toUpperCase();
  return Object.prototype.hasOwnProperty.call(FX_TO_CNY, c) ? FX_TO_CNY[c] : (fallback || 1);
}
function toCny(amount, currency, fallback) {
  const v = Number(amount);
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * fxRate(currency, fallback) * 100) / 100;
}
module.exports = { FX_TO_CNY, fxRate, toCny, ratesUpdatedAt: "Mon, 28 Dec 2026 00:02:31 +0000" };
