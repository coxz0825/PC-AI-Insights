/**
 * 跨国备件价格自动采集与云端校准引擎 (price_scraper.js)
 * 架构：方案一「直连官网底层 XHR JSON 接口 + Playwright 自动抓包嗅探」+ 联网 API 兜底校准
 * 运行环境：GitHub Actions (Node.js 20 + Playwright Chromium) 或 本地电脑 (支持 HEADLESS=false 可视化抓包)
 *
 * 核心策略：
 *  1. 优先直连云端/内置的官网 XHR JSON 接口 (纯 HTTP fetch，速度快、不依赖页面 DOM 类名)
 *  2. 若 XHR 接口未配置或鉴权/参数过期，自动启动 Playwright 打开官网拦截底层 XHR JSON 报文，
 *     解析真实价格的同时，将探测到的 XHR 接口自动回写云端 `xhrEndpoints` 供下次直连
 *  3. 价格一致自动跳过不重复写入；发现调价或整机促销变动则追加时间锚点；月度全量自动归档已下线机型
 *  4. 铁律：零虚构、官网第一优先级、失败透明记录、人工费仅在官网明确单列时记录
 */

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

// ==========================================
// 1. 环境变量、北京时间与 Firebase REST 工具
// ==========================================
const FIREBASE_DB_URL = (
  process.env.FIREBASE_DB_URL ||
  'https://pc-ai-insights-default-rtdb.asia-southeast1.firebasedatabase.app'
).replace(/\/+$/, '');

const SAFE_APP_ID = (
  process.env.SAFE_APP_ID ||
  '1_676319801033_web_fe725fd11529ebef886718'
).replace(/[^a-zA-Z0-9]/g, '_');

const RAW_MODE = (process.env.SCRAPE_MODE || 'auto').trim();
const TARGET_BRANDS_RAW = (process.env.TARGET_BRANDS || 'all').trim();
const HEADLESS_MODE = process.env.HEADLESS !== 'false';
// 本地演练：--dry-run 或 DRY_RUN=1 时照常抓取/解析/合并，但不写回云端
const normModelName = (s) => String(s || '').replace(/\u00a0/g, ' ').replace(/[\u200b-\u200d\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
const DRY_RUN = /^(1|true|yes|on)$/i.test(String(process.env.DRY_RUN || '').trim()) || process.argv.includes('--dry-run');
// 本地小样本：MAX_API_PER_RUN=3 可把单轮大模型核验压到 3 条，方便快速验证
const MAX_API_OVERRIDE = Number(process.env.MAX_API_PER_RUN || 0) || 0;

// 单轮总预算：到点后不再开启新任务，先把已有结果写回云端。
// 背景：GitHub Actions 到 timeout-minutes 会把 job 直接掐掉，脚本原来只在最后一次性 PUT，
// 于是跑满 60 分钟 = 一条都没存下（2026-12-03 第 10 次运行就是这样被取消的）。
const RUN_BUDGET_MS = Number(process.env.RUN_BUDGET_MS || 45 * 60 * 1000);
const STARTED_AT = Date.now();
const DEADLINE = STARTED_AT + RUN_BUDGET_MS;
const timeLeftMs = () => DEADLINE - Date.now();
const budgetExhausted = () => timeLeftMs() <= 0;
const elapsedSec = () => Math.round((Date.now() - STARTED_AT) / 1000);
// 单个站点 Playwright 嗅探的硬上限，避免一个打不开的官网吃掉整轮预算
const SNIFF_TIMEOUT_MS = Number(process.env.SNIFF_TIMEOUT_MS || 120 * 1000);
const MAX_MODELS_PER_CATEGORY = Number(process.env.MAX_MODELS_PER_CATEGORY || 4);
const MAX_CLICK_CATEGORIES = Number(process.env.MAX_CLICK_CATEGORIES || 4);

const TARGET_BRAND_SET = TARGET_BRANDS_RAW.toLowerCase() === 'all'
  ? null
  : new Set(TARGET_BRANDS_RAW.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean));

function isBrandSelected(brand) {
  return !TARGET_BRAND_SET || TARGET_BRAND_SET.has(brand);
}

function getBeijingDateInfo() {
  const now = new Date();
  const bj = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Shanghai' }));
  const year = bj.getFullYear();
  const month = bj.getMonth() + 1;
  const day = bj.getDate();
  const quarter = `${year}Q${Math.ceil(month / 3)}`;
  const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const timeStr = `${String(bj.getHours()).padStart(2, '0')}:${String(bj.getMinutes()).padStart(2, '0')}:${String(bj.getSeconds()).padStart(2, '0')}`;
  return { year, month, day, quarter, dateStr, timeStr, timestamp: Date.now() };
}

// 所有外网请求都带超时：没有超时的 fetch 是整轮超时的头号元凶（尤其 Gemini 联网搜索）
async function fetchWithTimeout(url, options = {}, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error(`请求超时 ${Math.round(timeoutMs / 1000)}s: ${String(url).slice(0, 120)}`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// 华为目录接口是 JSONP（callback({...})），这里统一剥壳后再解析
async function fetchJsonLoose(url, timeoutMs = 25000) {
  const res = await fetchWithTimeout(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept': 'application/json, text/javascript, */*; q=0.01',
      'Referer': 'https://consumer.huawei.com/'
    }
  }, timeoutMs);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  const i = text.indexOf('(');
  const j = text.lastIndexOf(')');
  return JSON.parse(i >= 0 && j > i ? text.slice(i + 1, j) : text);
}

// Firebase 鉴权：数据库规则收紧为「auth != null」后，脚本用匿名登录换取 idToken 再写
// 说明：Web API Key 本身是公开信息；如需更强隔离，请改用邮箱账号并在规则里校验 uid。
const FIREBASE_API_KEY = process.env.FIREBASE_API_KEY || 'AIzaSyALayTmut_Qt5HHfeDwK-IxUEzLxFujIK8';
let fbIdToken = process.env.FIREBASE_ID_TOKEN || '';

async function ensureFirebaseAuth() {
  if (fbIdToken) return fbIdToken;
  if (String(process.env.FIREBASE_AUTH || '').toLowerCase() === 'off') return '';
  try {
    const res = await fetchWithTimeout(
      `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${FIREBASE_API_KEY}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true }) },
      20000
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    fbIdToken = json.idToken || '';
    if (fbIdToken) console.log('[auth] 已获取 Firebase 匿名令牌（数据库规则收紧时用于写入）');
  } catch (e) {
    console.warn('[auth] 匿名登录失败，若规则已收紧则写入会被拒绝:', e.message.slice(0, 120));
  }
  return fbIdToken;
}

function withAuth(url) {
  if (!fbIdToken) return url;
  return url + (url.includes('?') ? '&' : '?') + 'auth=' + encodeURIComponent(fbIdToken);
}

async function fbGet(path, retries = 4) {
  const url = `${FIREBASE_DB_URL}/${path}.json`;
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetchWithTimeout(url, {}, 20000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      if (i < retries) await new Promise(r => setTimeout(r, 3000));
    }
  }
  throw new Error(`Firebase GET ${path} 失败: ${lastErr && lastErr.message}`);
}

async function fbPut(path, payload) {
  if (DRY_RUN) {
    const size = JSON.stringify(payload).length;
    console.log(`[DRY-RUN] 跳过云端写入: ${path}（约 ${(size / 1024).toFixed(1)} KB，未改动线上数据）`);
    return payload;
  }
  await ensureFirebaseAuth();
  const url = withAuth(`${FIREBASE_DB_URL}/${path}.json`);
  const res = await fetchWithTimeout(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }, 120000);
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firebase PUT ${path} 失败: HTTP ${res.status} ${errText.slice(0, 120)}`);
  }
  return await res.json();
}


// 从官网「设备分类树」自动枚举 SKU：lv2 品类 -> lv3 系列 -> lv4 产品 -> lv5 配置 -> lv6 具体 SKU
async function discoverCatalogSkus(catalogCfg, budget, onLog) {
  const base = String(catalogCfg.baseUrl || '').replace(/\/+$/, '');
  if (!base) return [];
  const qs = catalogCfg.query || 'sparePartFlag=Y&channelCode=WEBSITE&countryCode=CN&langCode=zh-cn&country=CN&language=zh-cn&siteCode=zh_CN';
  const maxRequests = Number(catalogCfg.maxRequests) || 400;
  const maxSkus = Number(process.env.CATALOG_MAX_SKUS) || Number(catalogCfg.maxSkus) || 200;
  let requests = 0;
  const out = [];

  const list = async (level, productId) => {
    if (requests >= maxRequests) return [];
    if (budget && budget()) return [];
    requests++;
    const url = `${base}/queryNewCommodityList/1000?productLevel=${level}&productId=${encodeURIComponent(productId)}&${qs}`;
    try {
      const j = await fetchJsonLoose(url);
      return (j.responseData && j.responseData.productList) || [];
    } catch (e) {
      onLog && onLog(`目录拉取失败 ${level}/${productId}: ${e.message.slice(0, 80)}`, 'warn');
      return [];
    }
  };

  const lv2 = await list('lv2', catalogCfg.rootProductId || 'CMCG10000001');
  const wanted = Array.isArray(catalogCfg.categories) ? catalogCfg.categories : [];
  const cats = wanted.length ? lv2.filter(x => wanted.some(c => String(x.displayName || '').includes(c))) : lv2;
  for (const c of cats) {
    const lv3 = await list('lv3', c.productId);
    for (const s of lv3) {
      const lv4 = await list('lv4', s.productId);
      for (const p of lv4) {
        const lv5 = await list('lv5', p.productId);
        for (const v of lv5) {
          if (out.length >= maxSkus) break;
          const lv6 = await list('lv6', v.productId);
          for (const sku of lv6) {
            // lv6 的 productId 就是官网的 skuCode（如 53014HSC），displayName 是机型 + 颜色
            const display = String(sku.displayName || '').trim();
            const code = String(sku.productId || '').trim();
            if (!code) continue;
            if (out.some(x => x.sku === code)) continue;
            out.push({
              sku: code,
              model: display.replace(/\([^()]*\)\s*$/, '').trim(),
              source: 'catalog',
              discoveredAt: (new Date()).toISOString().slice(0, 10)
            });
            if (out.length >= maxSkus) break;
          }
        }
        if (out.length >= maxSkus) break;
      }
      if (out.length >= maxSkus) break;
    }
    if (out.length >= maxSkus) break;
  }
  onLog && onLog(`[编目] 目录遍历完成：${requests} 次请求，得到 ${out.length} 个 SKU`, 'info');
  return out;
}

// 生成统一主键，确保与前端 index.html 完全一致
function makeRowKey(brand, model, country, part) {
  return `${brand}__${model}__${country}__${part}`.replace(/[.#$\[\]\/]/g, '_');
}

// 把请求体里的 {sku} 占位符替换成具体机型编码（支持对象和字符串两种 body）
function renderSkuBody(body, sku) {
  if (body === undefined || body === null) return body;
  if (typeof body === 'string') return body.split('{sku}').join(String(sku));
  const rendered = JSON.stringify(body).split('{sku}').join(String(sku));
  try { return JSON.parse(rendered); } catch (_) { return body; }
}

// ==========================================
// 2. 五大 XHR 官网目标配置 (华为 / 小米 / OPPO / vivo / Apple)
// ==========================================
const XHR_SITE_PROFILES = [
  {
    id: '华为__中国',
    brand: '华为',
    country: '中国',
    currency: 'CNY',
    fxRate: 1,
    portalUrl: 'https://consumer.huawei.com/cn/support/sparepart-price/',
    defaultDoorFee: 99,
    xhrUrlKeywords: ['sparepart', 'spare-part', 'repair', 'querySpare', 'material', 'productList', 'getPrice', 'icrm'],
    clickCategories: ['平板', '笔记本', '台式机', '显示器', '打印机', '配件'],
    modelSelectors: ['.product-item', '.model-item', '.sparepart-model-item', 'li[data-model]', '.device-item', '.card-item']
  },
  {
    id: '小米__中国',
    brand: '小米',
    country: '中国',
    currency: 'CNY',
    fxRate: 1,
    portalUrl: 'https://www.mi.com/service/materialprice',
    defaultDoorFee: null,
    xhrUrlKeywords: ['material', 'price', 'repair', 'spare', 'product', 'service', 'goods'],
    clickCategories: ['平板', '笔记本', '显示器', '打印机', '路由器', '配件'],
    modelSelectors: ['.product-item', '.model-item', '.item', 'li']
  },
  {
    id: 'OPPO__中国',
    brand: 'OPPO',
    country: '中国',
    currency: 'CNY',
    fxRate: 1,
    portalUrl: 'https://support.oppo.com/cn/spare-parts-price/',
    defaultDoorFee: null,
    xhrUrlKeywords: ['spare', 'parts', 'price', 'repair', 'product', 'model', 'material'],
    clickCategories: ['平板', '配件', '耳机', '手表'],
    modelSelectors: ['.product-item', '.model-item', '.device-card', '.item']
  },
  {
    id: 'vivo__中国',
    brand: 'vivo',
    country: '中国',
    currency: 'CNY',
    fxRate: 1,
    portalUrl: 'https://www.vivo.com.cn/service/accessory',
    defaultDoorFee: null,
    xhrUrlKeywords: ['accessory', 'spare', 'price', 'part', 'product', 'model', 'repair'],
    clickCategories: ['平板', 'Pad', '配件'],
    modelSelectors: ['.product-item', '.model-item', '.device-item', 'li']
  },
  {
    id: 'Apple__中国',
    brand: 'Apple',
    country: '中国',
    currency: 'CNY',
    fxRate: 1,
    portalUrl: 'https://support.apple.com/zh-cn/ipad/repair',
    defaultDoorFee: null,
    xhrUrlKeywords: ['pricing', 'repair', 'estimate', 'service', 'ipad', 'mac', 'matrix'],
    clickCategories: ['iPad', '电池', '屏幕'],
    modelSelectors: ['select option', '.model-selector']
  },
  // ---- 以下品牌官网强依赖 SN/MTM 或为静态价目页：只做「单页 XHR 嗅探」，不盲目点选机型，避免空跑拉长任务时长 ----
  {
    id: '三星__中国',
    brand: '三星',
    country: '中国',
    currency: 'CNY',
    fxRate: 1,
    portalUrl: 'https://www.samsung.com/cn/support/repair/',
    defaultDoorFee: null,
    snRequired: false,
    xhrUrlKeywords: ['repair', 'price', 'spare', 'part', 'service', 'repairPrice', 'support'],
    clickCategories: ['平板', '笔记本'],
    modelSelectors: ['.product-item', '.model-item', 'li[data-model]']
  },
  {
    id: '联想__中国',
    brand: '联想',
    country: '中国',
    currency: 'CNY',
    fxRate: 1,
    portalUrl: 'https://newsupport.lenovo.com.cn/',
    defaultDoorFee: null,
    snRequired: true,
    xhrUrlKeywords: ['spare', 'part', 'price', 'material', 'repair', 'warranty', 'query', 'product'],
    clickCategories: [],
    modelSelectors: []
  },
  {
    id: '惠普__中国',
    brand: '惠普',
    country: '中国',
    currency: 'CNY',
    fxRate: 1,
    portalUrl: 'https://support.hp.com/cn-zh',
    defaultDoorFee: null,
    snRequired: true,
    xhrUrlKeywords: ['part', 'price', 'spare', 'product', 'repair', 'support'],
    clickCategories: [],
    modelSelectors: []
  },
  {
    id: '戴尔__中国',
    brand: '戴尔',
    country: '中国',
    currency: 'CNY',
    fxRate: 1,
    portalUrl: 'https://www.dell.com/support/home/zh-cn',
    defaultDoorFee: null,
    snRequired: true,
    xhrUrlKeywords: ['part', 'price', 'spare', 'product', 'repair', 'support'],
    clickCategories: [],
    modelSelectors: []
  },
  {
    id: '华硕__中国',
    brand: '华硕',
    country: '中国',
    currency: 'CNY',
    fxRate: 1,
    portalUrl: 'https://www.asus.com.cn/support/',
    defaultDoorFee: null,
    snRequired: true,
    xhrUrlKeywords: ['part', 'price', 'spare', 'product', 'repair', 'support'],
    clickCategories: [],
    modelSelectors: []
  },
  {
    id: 'Google__日本',
    brand: 'Google',
    country: '日本',
    currency: 'JPY',
    fxRate: 0.048,
    portalUrl: 'https://store.google.com/jp/repair',
    defaultDoorFee: null,
    snRequired: true,
    xhrUrlKeywords: ['repair', 'price', 'part', 'estimate', 'service'],
    clickCategories: [],
    modelSelectors: []
  },
  {
    id: 'AOC__中国',
    brand: 'AOC',
    country: '中国',
    currency: 'CNY',
    fxRate: 1,
    portalUrl: 'https://www.aocmonitor.com.cn/service/',
    defaultDoorFee: null,
    snRequired: true,
    xhrUrlKeywords: ['service', 'price', 'part', 'repair', 'warranty'],
    clickCategories: [],
    modelSelectors: []
  }
];

const OFFICIAL_PORTALS = {
  '华为': 'https://consumer.huawei.com/cn/support/sparepart-price/',
  '联想': 'https://newsupport.lenovo.com.cn/',
  '惠普': 'https://support.hp.com/cn-zh',
  '戴尔': 'https://www.dell.com/support/home/zh-cn',
  'Apple': 'https://support.apple.com/repair',
  '三星': 'https://www.samsung.com/support/',
  'OPPO': 'https://support.oppo.com/cn/spare-parts-price/',
  'vivo': 'https://www.vivo.com.cn/service/accessory',
  '小米': 'https://www.mi.com/service/materialprice',
  'Google': 'https://store.google.com/repair',
  'AOC': 'https://www.aocmonitor.com.cn/service/',
  '华硕': 'https://www.asus.com.cn/support/'
};

// 与前端 index.html 的 PM_CATEGORY_PARTS 保持一致（tools/check-consistency.js 会校验）
// 采集端按此表逐个部件发起核验，避免只抓「屏幕总成」一条导致覆盖率长期偏低
const CATEGORY_PARTS = {
  '平板': ['屏幕总成', '主板', '电池', '后盖/外壳', '摄像头', '充电口/小板', '硬盘(SSD/存储)', '内存', '扬声器/麦克风'],
  '笔记本': ['屏幕总成', '主板', '电池', '键盘/C壳', '风扇/散热模组', '电源适配器', '硬盘(SSD)', '内存', '后壳/D壳', '摄像头', '扬声器/网卡'],
  '二合一': ['屏幕总成', '主板', '电池', '磁吸键盘', '支架/后盖', '硬盘(SSD)', '内存', '摄像头', '扬声器/麦克风', '充电口/小板', '电源适配器'],
  '台式机': ['主板', '电源模块', '散热器/风扇', '内存', '硬盘(SSD)', '显卡/扩展卡', '机箱/后壳', '扬声器/网卡'],
  '显示器': ['屏幕面板', '驱动主板', '电源板', '底座支架', '后壳/外壳', '摄像头', '接口/线缆'],
  '打印机': ['打印头/喷头', '硒鼓/粉盒', '定影组件', '扫描模组', '进纸组件', '主板', '电源板', '后壳/外壳', '内存'],
  '配件类': ['配件本体换新', '笔尖/替换头', '接收器/线缆', '键帽/转轴']
};

function categoryParts(category) {
  return CATEGORY_PARTS[category] || CATEGORY_PARTS['平板'];
}

// ---- 可选本地配置：不写死在代码里，改 JSON 即可生效 ----
function loadLocalJson(relPath) {
  try {
    const p = path.join(__dirname, relPath);
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    console.warn(`[local-config] 读取 ${relPath} 失败: ${e.message}`);
    return null;
  }
}

// 方案一落地：把浏览器 F12 -> Network 抄到的官网 XHR 接口写进 config/xhr_endpoints.json，
// 键名与 XHR_SITE_PROFILES 的 id 一致（如 华为__中国），脚本会优先直连、不再依赖 Playwright 嗅探。
function loadLocalXhrEndpoints() {
  const raw = loadLocalJson('config/xhr_endpoints.json');
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith('_')) continue;
    if (v && typeof v === 'object' && v.url) out[k] = { ...v, source: 'local-config' };
  }
  return out;
}

// 前端基础机型库导出（tools/export_models.js 生成），让采集端知道全部 40 款在售机型，而不仅是云端自定义机型
function loadBaseModels() {
  const raw = loadLocalJson('config/base_models.json');
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(m => m && m.brand && m.name)
    .map(m => ({
      brand: m.brand,
      category: m.category || '平板',
      name: m.name,
      availableCountries: Array.isArray(m.availableCountries) && m.availableCountries.length ? m.availableCountries : ['中国']
    }));
}

const PRIORITY_API_TARGETS = [
  { brand: '华为', country: '中国', category: '平板', model: 'MatePad Pro 13.2英寸 2025 [12GB+256GB / 曜金黑 / Wi-Fi]', part: '屏幕总成', portal: 'https://consumer.huawei.com/cn/support/sparepart-price/' },
  { brand: '华为', country: '马来西亚', category: '平板', model: 'MatePad Pro 13.2英寸 2025 [12GB+256GB / 曜金黑 / Wi-Fi]', part: '屏幕总成', portal: 'https://consumer.huawei.com/my/support/sparepart-price/' },
  { brand: '华为', country: '中国', category: '笔记本', model: 'MateBook X Pro 2024 酷睿Ultra9 [32GB+2TB / 拂晓粉]', part: '硬盘(SSD)', portal: 'https://consumer.huawei.com/cn/support/sparepart-price/' },
  { brand: '联想', country: '中国', category: '笔记本', model: 'ThinkPad X1 Carbon Gen 12 [Ultra7 / 32GB+1TB]', part: '屏幕总成', portal: 'https://newsupport.lenovo.com.cn/' },
  { brand: '联想', country: '德国', category: '笔记本', model: 'ThinkPad X1 Carbon Gen 12 [Ultra7 / 32GB+1TB]', part: '电池', portal: 'https://pcsupport.lenovo.com/' },
  { brand: '联想', country: '中国', category: '平板', model: '拯救者 Y700 2025 [16GB+512GB / 碳晶黑]', part: '屏幕总成', portal: 'https://newsupport.lenovo.com.cn/' },
  { brand: '惠普', country: '中国', category: '笔记本', model: '战66 七代 14英寸 锐龙版 [16GB+1TB]', part: '电池', portal: 'https://support.hp.com/cn-zh' },
  { brand: '戴尔', country: '中国', category: '笔记本', model: 'XPS 13 9340 [Ultra7 / 16GB+1TB / 石墨灰]', part: '屏幕总成', portal: 'https://www.dell.com/support/home/zh-cn' },
  { brand: 'Apple', country: '中国', category: '平板', model: 'iPad Pro 13英寸 (M4) [256GB / 深空黑 / Wi-Fi]', part: '屏幕总成', portal: 'https://support.apple.com/zh-cn/ipad/repair' },
  { brand: 'Apple', country: '日本', category: '平板', model: 'iPad Pro 13英寸 (M4) [256GB / 深空黑 / Wi-Fi]', part: '屏幕总成', portal: 'https://support.apple.com/ja-jp/ipad/repair' },
  { brand: 'Apple', country: '德国', category: '平板', model: 'iPad Pro 13英寸 (M4) [256GB / 深空黑 / Wi-Fi]', part: '电池', portal: 'https://support.apple.com/de-de/ipad/repair' },
  { brand: '三星', country: '中国', category: '平板', model: 'Galaxy Tab S10 Ultra [12GB+256GB / 月岩灰]', part: '屏幕总成', portal: 'https://www.samsung.com/cn/support/repair/' },
  { brand: '三星', country: '阿联酋', category: '平板', model: 'Galaxy Tab S10 Ultra [12GB+256GB / 月岩灰]', part: '电池', portal: 'https://www.samsung.com/ae/support/repair/' },
  { brand: '小米', country: '中国', category: '平板', model: 'Xiaomi Pad 7 Pro [12GB+256GB / 青杉绿]', part: '屏幕总成', portal: 'https://www.mi.com/service/materialprice' },
  { brand: 'OPPO', country: '中国', category: '平板', model: 'OPPO Pad 3 Pro [12GB+256GB / 夜幕蓝]', part: '屏幕总成', portal: 'https://support.oppo.com/cn/spare-parts-price/' },
  { brand: 'vivo', country: '中国', category: '平板', model: 'vivo Pad3 Pro [12GB+256GB / 春潮蓝]', part: '屏幕总成', portal: 'https://www.vivo.com.cn/service/accessory' },
  { brand: 'Google', country: '日本', category: '平板', model: 'Pixel Tablet [128GB / Porcelain]', part: '屏幕总成', portal: 'https://store.google.com/jp/repair' },
  { brand: '华硕', country: '中国', category: '笔记本', model: '灵耀14 2024 [Ultra7 / 32GB+1TB / 冰川银]', part: '屏幕总成', portal: 'https://www.asus.com.cn/support/' },
  { brand: 'AOC', country: '中国', category: '显示器', model: 'AOC U27U3D 27英寸 4K 专业设计显示器', part: '屏幕面板', portal: 'https://www.aocmonitor.com.cn/service/' }
];

// ==========================================
// 3. 通用部品归类与递归 JSON 备件价目提取器
// ==========================================
function inferCategory(text, fallback = '平板') {
  const s = String(text || '').toLowerCase();
  if (/matebook|macbook|thinkpad|yoga|xps|笔记本|laptop|notebook|book/.test(s)) return '笔记本';
  if (/matestation|imac|台式|desktop|一体机|mini/.test(s)) return '台式机';
  if (/显示器|monitor|mateview|proart|aoc/.test(s)) return '显示器';
  if (/打印|printer|pixlab|laserjet/.test(s)) return '打印机';
  if (/pencil|手写笔|键盘|鼠标|扩展坞|耳机|手表|配件/.test(s)) return '配件类';
  if (/pad|平板|tablet|tab\s|surface/.test(s)) return '平板';
  return fallback;
}

function normalizePartName(rawPart, category) {
  const s = String(rawPart || '').trim();
  if (!s) return '核心备件';
  const cat = category || '平板';

  // 「前壳（不含显示屏）」里带着"显示屏"三个字，必须先于屏幕规则判定；
  // 它不在标准部件表里，原样保留（前端会以「扩展」展示），不要硬塞进屏幕总成/键盘
  if (/前壳|不含显示屏/i.test(s)) return s.slice(0, 24);

  if (/屏幕|显示屏|液晶|oled|lcd|display|screen|面板/i.test(s)) return cat === '显示器' ? '屏幕面板' : '屏幕总成';
  if (/显卡|独显|图形卡|gpu|graphics|\bvga\b|扩展卡|pcie|extension\s*card/i.test(s)) return '显卡/扩展卡';
  if (/驱动板|驱动主板|logic\s*board|主板|mainboard|motherboard|系统板/i.test(s)) return cat === '显示器' ? '驱动主板' : '主板';
  if (/电池|battery/i.test(s)) return cat === '配件类' ? '配件本体换新' : '电池';
  if (/硬盘|固态|ssd|hdd|nvme|emmc|ufs|存储|storage|磁盘/i.test(s)) return cat === '平板' ? '硬盘(SSD/存储)' : '硬盘(SSD)';
  if (/内存|\bram\b|memory|ddr|lpddr/i.test(s)) return '内存';
  if (/键盘|c壳|keyboard|磁吸/i.test(s)) return cat === '二合一' ? '磁吸键盘' : '键盘/C壳';
  if (/后壳|后盖|底壳|外壳|机箱|d壳|下盖|上盖|back\s*cover|housing|rear\s*cover|chassis/i.test(s)) {
    if (cat === '笔记本') return '后壳/D壳';
    if (cat === '平板') return '后盖/外壳';
    if (cat === '台式机') return '机箱/后壳';
    return '后壳/外壳';
  }
  // 华为把「前壳（不含显示屏）」单列，笔记本上它其实就是键盘面（C 壳）；A/B 壳仍交给上面的后壳判定
  if (/前壳/i.test(s)) return cat === '笔记本' || cat === '二合一' ? '键盘/C壳' : '后壳/外壳';
  if (/摄像|镜头|camera|webcam/i.test(s)) return '摄像头';
  if (/散热|风扇|fan|thermal|heatsink/i.test(s)) return cat === '台式机' ? '散热器/风扇' : '风扇/散热模组';
  if (/扬声|喇叭|speaker|麦克|\bmic\b/i.test(s)) return (cat === '平板' || cat === '二合一') ? '扬声器/麦克风' : '扬声器/网卡';
  // 平板/二合一的无线网卡与天线多集成在主板上，按主板归档；其余品类单列「扬声器/网卡」
  if (/网卡|wifi|wi-fi|无线|天线|wwan|lte/i.test(s)) return (cat === '平板' || cat === '二合一') ? '主板' : '扬声器/网卡';
  if (/电源板|电源模块|psu|power\s*supply|电源|适配器|充电器|adapter|charger/i.test(s)) {
    if (cat === '台式机') return '电源模块';
    if (cat === '显示器' || cat === '打印机') return '电源板';
    if (cat === '平板') return '电源适配器';
    if (cat === '配件类') return '配件本体换新';
    return '电源适配器';
  }
  if (/充电口|尾插|小板|usb|type-?c/i.test(s)) return '充电口/小板';
  if (/打印头|喷头|printhead/i.test(s)) return '打印头/喷头';
  if (/硒鼓|粉盒|墨盒|碳粉|toner|ink\s*cartridge/i.test(s)) return '硒鼓/粉盒';
  if (/定影|fuser/i.test(s)) return '定影组件';
  if (/扫描|scanner|adf/i.test(s)) return '扫描模组';
  if (/进纸|搓纸|paper\s*feed|pickup\s*roller/i.test(s)) return '进纸组件';
  if (/底座|支架|stand|支架臂/i.test(s)) return cat === '显示器' ? '底座支架' : '支架/后盖';
  if (/笔尖|替换头|nib|键帽|转轴|hinge/i.test(s)) return /笔尖|替换头|nib/i.test(s) ? '笔尖/替换头' : '键帽/转轴';
  if (/线缆|数据线|接收器|cable|dongle|receiver/i.test(s)) return cat === '显示器' ? '接口/线缆' : '接收器/线缆';
  return s.slice(0, 24);
}

function parseNumericPrice(val) {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0 && val < 200000) return val;
  if (typeof val === 'string') {
    const cleaned = val.replace(/[,，\s¥￥$€£RM]/gi, '');
    const m = cleaned.match(/^(\d+(?:\.\d+)?)$/);
    if (m) {
      const n = Number(m[1]);
      if (n > 0 && n < 200000) return n;
    }
  }
  return null;
}

// 苹果维修估价接口：{ products: [ { product_loc_title, services:[{serviceLabel, price:"RMB 1,629"}], childrenProducts:[...] } ] }
function parseApplePrice(val) {
  let s = String(val || '').replace(/[^\d.,]/g, '');
  if (!s) return null;
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot > -1 && lastComma > -1) {
    // 两种分隔符都有：最后出现的那个是小数点
    s = lastDot > lastComma ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(/,/g, '.');
  } else if (lastDot > -1) {
    const parts = s.split('.');
    // 12.289 / 1.234.567 这种是千分位
    if (parts.length > 2 || (parts[1] && parts[1].length === 3)) s = s.replace(/\./g, '');
  } else if (lastComma > -1) {
    const parts = s.split(',');
    if (parts.length > 2 || (parts[1] && parts[1].length === 3)) s = s.replace(/,/g, '');
    else s = s.replace(/,/, '.');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
function mapAppleService(label, category) {
  const s = String(label || '');
  // 多语言（中/英/法/德/西/意/日/土）
  if (/电池|batter|bater[ií]a|pila|pil servisi|バッテリー|batterie/i.test(s)) return '电池';
  if (/屏幕|显示屏|玻璃|screen|display|écran|ecran|pantalla|schermo|ekran|画面|ディスプレイ/i.test(s)) return category === '显示器' ? '屏幕面板' : '屏幕总成';
  if (/摄像头|camera|caméra|kamera|カメラ|cámara/i.test(s)) return '摄像头';
  if (/键盘|keyboard|clavier|tastatur|tastiera|キーボード|klavye/i.test(s)) return '键盘/C壳';
  if (/背板|后盖|外壳|enclosure|背蓋|背面/i.test(s)) return category === '平板' ? '后盖/外壳' : '后壳/D壳';
  if (/主板|logic board|mainboard|hauptplatine|placa base|scheda madre|マザーボード/i.test(s)) return '主板';
  if (/其他损坏|其他損壞|other damage|autres dommages|otros daños|otro daño|altri danni|diğer hasar|sonstiger schaden|その他の損傷/i.test(s)) return '其他损坏';
  return s.slice(0, 24) || '其他维修';
}
function extractApplePricing(payload, ctx, dateInfo) {
  const out = [];
  const seen = new Set();
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    // 跨国比价用英文标题作为统一机型名（各国本地化标题只作展示），否则同一机型在不同国家会被当成不同型号
    const title = String(node.product_eng_title || node.product_loc_title || '').trim();
    const localTitle = String(node.product_loc_title || '').trim();
    const services = Array.isArray(node.services) ? node.services : [];
    if (title && services.length) {
      const category = /pencil|airpods|watch|remote|adapter|case|keyboard|trackpad|magic mouse/i.test(title) ? '配件类'
        : /ipad|平板/i.test(title) ? '平板'
        : /macbook|笔记本/i.test(title) ? '笔记本'
        : /imac|mac mini|mac studio|mac pro|台式/i.test(title) ? '台式机'
        : /display|显示器/i.test(title) ? '显示器'
        : (ctx.fallbackCategory || '平板');
      for (const svc of services) {
        const price = parseApplePrice(svc.price);
        if (price === null || price <= 0) continue; // 0 元通常是 AC+ 免费服务，不作价格归档
        const part = (ctx.pricePrefix || '') + mapAppleService(svc.serviceLabel, category);
        const dedup = `${title}__${part}`;
        if (seen.has(dedup)) continue;
        seen.add(dedup);
        out.push({
          brand: 'Apple',
          country: ctx.country,
          category,
          model: title,
          modelLocal: localTitle || title,
          modelKey: node.product_tag_id || '',
          part,
          rawPartName: svc.serviceLabel,
          priceCny: Math.round(price * (ctx.fxRate || 1) * 100) / 100,
          origPrice: price,
          currency: ctx.currency || 'CNY',
          taxIncluded: true,
          laborFee: null,
          doorFee: null,
          sourceUrl: ctx.portalUrl,
          note: `Apple ${ctx.priceTypeLabel || '官方保外估价'}（${svc.serviceLabel}）`,
          verifiedAt: dateInfo.dateStr
        });
      }
    }
    (node.childrenProducts || []).forEach(walk);
  };
  (payload.products || []).forEach(walk);
  return out;
}

// 联想「智能故障备件价」接口：{ data: { 屏幕: { machinePriceData: { standard:{media_price,name}, preference, depot }, faultPrice:{price} } } }
// 华为/荣耀目录里混着配件（耳机、手写笔等），统一归到配件类，避免污染平板部件集合
const ACCESSORY_RE = /^HUAWEI (FreeBuds|M-Pencil|M-Pen|Freelace|Eyewear)|^HONOR (Earbuds|Magic-Pencil)|耳机|笔尖|充电盒/i;
function applyAccessoryCategory(item) {
  if (item && item.model && ACCESSORY_RE.test(item.model)) item.category = '配件类';
  return item;
}

function extractLenovoSmartFault(payload, ctx, dateInfo) {
  const data = payload && payload.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const out = [];
  const seen = new Set();
  for (const [category, node] of Object.entries(data)) {
    if (!node || typeof node !== 'object') continue;
    const mp = node.machinePriceData || {};
    // 同一部件可能有 标准/特惠/返厂 三种口径，取第一个有价的，避免同部件多行互相覆盖
    const variant = [['standard', mp.standard], ['preference', mp.preference], ['depot', mp.depot]]
      .find(([, v]) => v && parseNumericPrice(v.media_price) !== null);
    let price = variant ? parseNumericPrice(variant[1].media_price) : null;
    let label = variant ? (variant[1].name || variant[0]) : '';
    if (price === null && node.faultPrice) {
      price = parseNumericPrice(node.faultPrice.price);
      label = '维修价';
    }
    if (price === null) continue;
    const part = normalizePartName(category, ctx.fallbackCategory || '笔记本');
    const model = ctx.fallbackModel || ctx.fallbackSn || category;
    const dedup = `${model}__${part}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    out.push({
      brand: ctx.brand,
      country: ctx.country,
      category: ctx.fallbackCategory || '笔记本',
      model,
      part,
      rawPartName: category,
      priceCny: price,
      origPrice: price,
      currency: 'CNY',
      taxIncluded: true,
      laborFee: null,
      doorFee: null,
      sourceUrl: ctx.portalUrl,
      note: `联想备件价（${label || '标准'}）`,
      verifiedAt: dateInfo.dateStr
    });
  }
  return out;
}

function extractRecordsFromJsonPayload(payload, ctx, dateInfo) {
  const extracted = [];
  const seen = new Set();

  const PART_KEYS = ['sparePartName', 'partName', 'materialName', 'componentName', 'accessoryName', 'repairItem', 'itemName', 'partsName',
    // 华为官网备件查询：部件名写在父节点 sparePartTypeLocalDesc，价格在子节点 serviceItemPrice[].price
    'sparePartTypeLocalDesc', 'sparePartTypeName', 'partTypeName', 'materialTypeName',
    'ssdName', 'diskName', 'memoryName', 'cameraName', 'speakerName', 'gpuName', 'boardName', 'powerName', 'fanName', 'adapterName', 'housingName', 'caseName', 'screenName', 'batteryName', 'keyboardName',
    'name', 'title', 'classifyName'];
  const PRICE_KEYS = ['price', 'sparePartPrice', 'materialPrice', 'guidePrice', 'repairPrice', 'outWarrantyPrice', 'unitPrice', 'amount', 'cost', 'salePrice', 'referencePrice', 'priceCny', 'salePriceCny'];
  const MODEL_KEYS = ['modelName', 'productName', 'deviceName', 'marketingName', 'skuName', 'model', 'product', 'deviceModel', 'productModel', 'mtm'];
  const LABOR_KEYS = ['laborFee', 'labourFee', 'laborCost', 'labourCost', 'manualFee', 'serviceFee', '人工费'];

  function pickFirst(obj, keys) {
    for (const k of keys) {
      if (obj[k] !== undefined && obj[k] !== null && String(obj[k]).trim() !== '') {
        return obj[k];
      }
    }
    return null;
  }

  function walk(node, inheritedModel, inheritedCat, inheritedPart, depth = 0) {
    if (!node || depth > 8) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, inheritedModel, inheritedCat, inheritedPart, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;

    const localModel = pickFirst(node, MODEL_KEYS) || inheritedModel;
    const localCat = inferCategory(localModel || inheritedCat, inheritedCat);

    // 部件名可能写在父节点、价格写在子数组里，所以要像机型一样向下继承
    const rawPart = pickFirst(node, PART_KEYS) || inheritedPart;
    const rawPrice = pickFirst(node, PRICE_KEYS);
    const numericPrice = parseNumericPrice(rawPrice);

    if (rawPart && numericPrice !== null) {
      const partText = String(rawPart).trim();
      const isLikelyPart = partText.length >= 2 && partText.length <= 45 && !/^https?:\/\//i.test(partText);
      const modelName = String(localModel || ctx.fallbackModel || '').trim();

      if (isLikelyPart && modelName) {
        const normalizedPart = normalizePartName(partText, localCat);
        const priceCny = Math.round(numericPrice * (ctx.fxRate || 1) * 100) / 100;
        const rawLabor = pickFirst(node, LABOR_KEYS);
        const laborFee = parseNumericPrice(rawLabor);

        // 同一部件在官网可能列多个价位（如屏幕"优惠价/全新"），只保留第一条，避免覆盖成"价格变动"
        const dedupKey = `${modelName}__${normalizedPart}`;
        if (!seen.has(dedupKey)) {
          seen.add(dedupKey);
          extracted.push({
            brand: ctx.brand,
            country: ctx.country,
            category: localCat,
            model: modelName,
            part: normalizedPart,
            rawPartName: partText,
            priceCny,
            origPrice: numericPrice,
            currency: ctx.currency || 'CNY',
            taxIncluded: true,
            laborFee: laborFee !== null ? laborFee : null,
            doorFee: ctx.defaultDoorFee ?? null,
            sourceUrl: ctx.portalUrl,
            xhrEndpoint: ctx.xhrUrl || ctx.portalUrl,
            sourceLevel: 'official',
            note: `官网底层XHR直采(${partText})`,
            verifiedAt: dateInfo.dateStr
          });
        }
      }
    }

    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') {
        walk(val, localModel, localCat, rawPart ? String(rawPart).trim() : inheritedPart, depth + 1);
      }
    }
  }

  walk(payload, ctx.fallbackModel || '', ctx.fallbackCategory || '平板', '', 0);
  return extracted;
}

// ==========================================
// 4. 引擎一 A：直连已保存的官网 XHR JSON 接口 (纯 HTTP fetch，零浏览器开销)
// ==========================================
async function replaySavedXhrEndpoint(endpointCfg, profile, dateInfo) {
  if (!endpointCfg || !endpointCfg.url) return { ok: false, results: [], reason: '无已保存 XHR 地址' };

  try {
    const method = (endpointCfg.method || 'GET').toUpperCase();
    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Accept': 'application/json, text/plain, */*',
      'Referer': profile.portalUrl,
      ...(endpointCfg.headers || {})
    };

    const fetchOpts = { method, headers };
    if (method !== 'GET' && endpointCfg.body) {
      fetchOpts.body = typeof endpointCfg.body === 'string' ? endpointCfg.body : JSON.stringify(endpointCfg.body);
      if (!headers['Content-Type'] && !headers['content-type']) {
        headers['Content-Type'] = 'application/json';
      }
    }

    const res = await fetchWithTimeout(endpointCfg.url, fetchOpts, 25000);
    if (!res.ok) {
      return { ok: false, results: [], reason: `直连 XHR 返回 HTTP ${res.status}，将回退 Playwright 重新嗅探` };
    }

    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch (_) {
      return { ok: false, results: [], reason: '直连 XHR 返回非 JSON（可能触发风控页），将回退 Playwright' };
    }

    const ctx = {
      brand: profile.brand,
      country: profile.country,
      currency: profile.currency,
      fxRate: profile.fxRate,
      portalUrl: profile.portalUrl,
      xhrUrl: endpointCfg.url,
      defaultDoorFee: profile.defaultDoorFee,
      fallbackModel: endpointCfg.fallbackModel || '',
      fallbackCategory: endpointCfg.fallbackCategory || '',
      pricePrefix: endpointCfg.pricePrefix || '',
      priceTypeLabel: endpointCfg.priceTypeLabel || ''
    };
    let results;
    if (endpointCfg.adapter === 'apple-pricing') results = extractApplePricing(json, ctx, dateInfo);
    else if (endpointCfg.adapter === 'lenovo-smartfault') results = extractLenovoSmartFault(json, ctx, dateInfo);
    else results = extractRecordsFromJsonPayload(json, ctx, dateInfo);

    if (results.length === 0) {
      return { ok: false, results: [], reason: '直连 XHR 响应成功但未解析到价目行，将回退 Playwright 重新嗅探' };
    }

    return { ok: true, results, reason: `纯HTTP直连 XHR 成功提取 ${results.length} 条真实报价` };
  } catch (err) {
    return { ok: false, results: [], reason: `直连 XHR 异常: ${err.message.slice(0, 100)}` };
  }
}

// ==========================================
// 5. 引擎一 B：Playwright 自动抓包嗅探官网底层 XHR JSON 接口
// ==========================================
async function sniffAndScrapeOfficialXhr(profile, dateInfo, customPortalUrl) {
  const results = [];
  const discoveredModels = new Set();
  const discoveredEndpoints = [];
  const discoveredSkus = [];
  const logs = [];
  let status = 'ok';
  let errorReason = '';

  const urlToVisit = customPortalUrl || profile.portalUrl;
  let browser;

  try {
    console.log(`[XHR-Sniffer] 启动 Chromium 访问 ${profile.brand}(${profile.country}): ${urlToVisit}`);
    browser = await chromium.launch({
      headless: HEADLESS_MODE,
      // 本机浏览器版本与 playwright 自带版本不一致时，可用 PW_EXECUTABLE 指定现成的 chrome.exe
      executablePath: process.env.PW_EXECUTABLE || undefined,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-blink-features=AutomationControlled']
    });

    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      locale: profile.country === '中国' ? 'zh-CN' : 'en-US',
      viewport: { width: 1440, height: 900 }
    });

    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    let activeCategoryHint = '平板';
    let activeModelHint = '';

    page.on('response', async (response) => {
      try {
        const req = response.request();
        const rType = req.resourceType();
        if (rType !== 'xhr' && rType !== 'fetch') return;

        const respUrl = response.url();
        const ct = (response.headers()['content-type'] || '').toLowerCase();
        const urlLower = respUrl.toLowerCase();
        const hitKeyword = profile.xhrUrlKeywords.some(kw => urlLower.includes(kw.toLowerCase()));

        if (!ct.includes('json') && !hitKeyword) return;

        const rawText = await response.text().catch(() => '');
        if (!rawText || rawText.length < 20) return;

        // 自动编目：官网按 skuCode 查价，点机型时的请求体里就带着它 —— 记下来，下次不用开浏览器就能批量查
        const postData = req.postData();
        if (postData && activeModelHint) {
          try {
            const reqBody = JSON.parse(postData);
            const sku = reqBody.skuCode || reqBody.skuId || reqBody.materialCode || reqBody.productCode;
            if (sku && !discoveredSkus.some(s => s.sku === String(sku))) {
              discoveredSkus.push({
                sku: String(sku),
                model: activeModelHint.trim().replace(/\s+/g, ' '),
                source: 'page-click',
                discoveredAt: dateInfo.dateStr
              });
            }
          } catch (_) {}
        }

        let json;
        try {
          json = JSON.parse(rawText);
        } catch (_) {
          return;
        }

        const parsed = extractRecordsFromJsonPayload(json, {
          brand: profile.brand,
          country: profile.country,
          currency: profile.currency,
          fxRate: profile.fxRate,
          portalUrl: urlToVisit,
          xhrUrl: respUrl,
          defaultDoorFee: profile.defaultDoorFee,
          fallbackModel: activeModelHint,
          fallbackCategory: activeCategoryHint
        }, dateInfo);

        if (parsed.length > 0) {
          parsed.forEach(item => {
            results.push(item);
            discoveredModels.add(`${item.category}::${item.model}`);
          });
          if (!discoveredEndpoints.some(e => e.url === respUrl)) {
            discoveredEndpoints.push({
              url: respUrl,
              method: req.method(),
              body: req.postData() || null,
              hitCount: parsed.length,
              discoveredAt: dateInfo.dateStr
            });
          }
        }
      } catch (_) {}
    });

    await page.goto(urlToVisit, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(profile.snRequired ? 4500 : 3500);

    // 单站点耗时上限：打不开/被风控的官网最多占 SNIFF_TIMEOUT_MS，超时就带着已抓到的数据返回
    const sniffDeadline = Date.now() + SNIFF_TIMEOUT_MS;
    const sniffTimedOut = () => Date.now() > sniffDeadline;

    // 强依赖 SN/MTM 的官网（联想/惠普/戴尔/华硕/Google/AOC）不做盲目点选：
    // 点也点不出价格，反而把 40 分钟预算烧光，这里只做单页 XHR 观察。
    if (!profile.snRequired) {
      for (const catName of profile.clickCategories.slice(0, MAX_CLICK_CATEGORIES)) {
        if (sniffTimedOut()) { logs.push(`${profile.brand} 单站点超时（${Math.round(SNIFF_TIMEOUT_MS / 1000)}s），提前结束嗅探`); break; }
        try {
          activeCategoryHint = inferCategory(catName, '平板');
          const catEl = page.locator(`text=${catName}`).first();
          if (await catEl.isVisible({ timeout: 2000 })) {
            await catEl.click().catch(() => {});
            await page.waitForTimeout(1800);

            const selectorUnion = profile.modelSelectors.join(', ');
            const modelItems = page.locator(selectorUnion);
            const count = Math.min(await modelItems.count(), MAX_MODELS_PER_CATEGORY);

            for (let i = 0; i < count; i++) {
              if (sniffTimedOut()) break;
              const mText = (await modelItems.nth(i).innerText().catch(() => '')).trim().replace(/\s+/g, ' ');
              if (!mText || mText.length > 60) continue;
              activeModelHint = mText;
              discoveredModels.add(`${activeCategoryHint}::${mText}`);
              await modelItems.nth(i).click().catch(() => {});
              await page.waitForTimeout(1200);
            }
          }
        } catch (catErr) {
          logs.push(`${profile.brand} 品类[${catName}]交互跳过: ${catErr.message.slice(0, 70)}`);
        }
      }
    }

    if (results.length === 0) {
      status = 'failed';
      errorReason = profile.snRequired
        ? `${profile.brand} 官网需 SN/MTM 才出价，单页未拦截到公开价目 XHR（可在前端「批量SN查价」或「官网网址与技术库」补 SN）`
        : `${profile.brand} 官网未拦截到有效价格 XHR（可能被海外机房 IP 风控或需人工点选），建议本地运行 HEADLESS=false 或在前端粘贴官网原文解析`;
      logs.push(`[透明告警] ${errorReason}`);
    } else {
      logs.push(`[XHR抓包成功] ${profile.brand}(${profile.country}) 拦截 ${discoveredEndpoints.length} 个真实接口，提取 ${results.length} 条备件价，覆盖 ${discoveredModels.size} 款机型`);
    }
  } catch (err) {
    status = 'failed';
    errorReason = `Playwright 嗅探异常: ${err.message.slice(0, 120)}`;
    logs.push(`[XHR嗅探失败] ${profile.brand}: ${errorReason}`);
  } finally {
    if (browser) await browser.close();
  }

  return {
    results,
    discoveredModels: Array.from(discoveredModels),
    discoveredEndpoints,
    discoveredSkus,
    status,
    errorReason,
    logs
  };
}

// ==========================================
// 6. 引擎二：调用已配置大模型 (Gemini Search / DeepSeek) 联网核验其余品牌
// ==========================================
async function queryPriceViaLlm(target, apiConfig, dateInfo, extraRequirement, portalMeta) {
  const snHint = portalMeta?.testSn ? `\n- 可用测试 SN / MTM 参考：${portalMeta.testSn}` : '';
  const extraHint = extraRequirement ? `\n- 管理员补充需求说明：${extraRequirement}` : '';

  const prompt = `你是严谨的跨国3C维修备件核价员。今天是 ${dateInfo.dateStr}。
请核查以下备件在目标国家的【官方公开维修/备件指导价】：
- 厂商：${target.brand}
- 国家/地区：${target.country}
- 品类：${target.category}
- 最小机型：${target.model}
- 备件：${target.part}（系统标准名，请以此为归档口径；官网原文叫法写进 note）
- 官方入口参考：${target.portal}${snHint}${extraHint}

【铁律 - 严禁违反】：
1. 必须先核实该机型是否在「${target.country}」正式上市销售。如果未上市，返回 isSoldInCountry: false。
2. 严禁编造任何价格或虚构链接！找不到官网或权威授权公开价时，priceCny 返回 null，并在 missingType 中说明原因（missing_url / missing_sn / dynamic_spa / not_public）。
3. sourceUrl 必须是 http:// 或 https:// 开头的真实存在参考页（官网第一优先级）。
4. 人工费/服务费/远距离上门费/检测费必须分开字段返回；官网未单列人工费时 laborFee 返回 null。
5. 如有上市首发价或近期整机促销降价信息，一并填入 launchPriceCny 与 devicePromoPriceCny。

仅输出纯 JSON：
{"isSoldInCountry":true,"priceCny":null,"origPrice":null,"currency":"CNY","taxIncluded":true,"launchPriceCny":null,"devicePromoPriceCny":null,"laborFee":null,"serviceFee":null,"doorFee":null,"inspectFee":null,"sourceUrl":"${target.portal}","sourceLevel":"official","missingType":"","note":"核验说明"}`;

  let rawText = '';
  if (apiConfig.geminiKey) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiConfig.geminiKey}`;
    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }]
      })
    }, 60000);
    if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
    const json = await res.json();
    rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  } else if (apiConfig.deepseekKey) {
    let endpoint = (apiConfig.deepseekBaseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
    if (!endpoint.endsWith('/chat/completions')) endpoint += '/chat/completions';
    const res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiConfig.deepseekKey}`
      },
      body: JSON.stringify({
        model: apiConfig.priceModel || 'deepseek-chat',
        max_tokens: 1200,
        messages: [{ role: 'user', content: prompt }]
      })
    }, 60000);
    if (!res.ok) throw new Error(`DeepSeek HTTP ${res.status}`);
    const json = await res.json();
    rawText = json?.choices?.[0]?.message?.content || '';
  } else {
    throw new Error('未配置 GEMINI_API_KEY 或 DEEPSEEK_API_KEY');
  }

  let clean = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/```json/gi, '').replace(/```/g, '').trim();
  const f = clean.indexOf('{');
  const l = clean.lastIndexOf('}');
  if (f !== -1 && l !== -1) clean = clean.slice(f, l + 1);
  return JSON.parse(clean);
}

// ==========================================
// 7. 主流程：XHR 直连优先 -> Playwright 嗅探 -> 联网 API -> 云端增量差分归档
// ==========================================
async function main() {
  const dateInfo = getBeijingDateInfo();
  const effectiveMode = RAW_MODE === 'auto' ? (dateInfo.day === 1 ? 'monthly_full' : 'daily_missing') : RAW_MODE;
  console.log(`=== 启动方案一 XHR 直连采集引擎 | 北京时间: ${dateInfo.dateStr} (${dateInfo.quarter}) | 模式: ${effectiveMode} | 品牌范围: ${TARGET_BRANDS_RAW}${DRY_RUN ? ' | DRY-RUN（不写云端）' : ''} ===`);
  console.log(`[预算] 本轮上限 ${Math.round(RUN_BUDGET_MS / 1000)}s，到点先落盘再退出；单站点嗅探上限 ${Math.round(SNIFF_TIMEOUT_MS / 1000)}s；单轮核验上限 ${MAX_API_OVERRIDE || (effectiveMode === 'monthly_full' ? 40 : 12)} 条`);

  let cloudStateLoaded = false;
  const [cloudSettings, existingPm] = await Promise.all([
    fbGet(`artifacts/${SAFE_APP_ID}/settings/config`).catch(() => ({})),
    fbGet(`artifacts/${SAFE_APP_ID}/priceMonitor`)
      .then(v => { cloudStateLoaded = true; return v; })
      .catch(() => null)
  ]);

  // 读不到云端时绝不能继续：本地是空状态，最后的 PUT 会用空数据覆盖整个 priceMonitor（历史价格全没）
  if (!cloudStateLoaded && !DRY_RUN) {
    console.error('❌ 无法读取云端 priceMonitor（网络/权限异常），为避免空数据覆盖历史，本次中止。请稍后重跑。');
    process.exit(2);
  }
  if (!cloudStateLoaded) console.warn('[DRY-RUN] 云端读取失败，按空状态继续演练（不会写回）');

  const apiConfig = {
    geminiKey: (process.env.GEMINI_API_KEY || cloudSettings?.geminiApiKey || '').trim(),
    deepseekKey: (process.env.DEEPSEEK_API_KEY || cloudSettings?.deepseekApiKey || '').trim(),
    deepseekBaseUrl: cloudSettings?.deepseekBaseUrl || 'https://api.deepseek.com',
    deepseekModel: cloudSettings?.deepseekModel || 'deepseek-chat',
    // 备件核价是「短输入、结构化小输出」，必须用非推理模型：
    // 实测 deepseek-v4-pro 单次 55s+ 且 3000 token 全花在 reasoning 上、content 为空（超时/解析必挂），
    // deepseek-chat 同样问题 0.5s 返回 JSON。可用 PRICE_LLM_MODEL 覆盖。
    priceModel: (process.env.PRICE_LLM_MODEL || cloudSettings?.priceLlmModel || 'deepseek-chat').trim()
  };

  const pmState = existingPm && typeof existingPm === 'object' ? existingPm : {};
  const calibratedMap = pmState.calibratedMap && typeof pmState.calibratedMap === 'object' ? { ...pmState.calibratedMap } : {};
  const customModels = Array.isArray(pmState.customModels) ? [...pmState.customModels] : [];
  const offlineModels = Array.isArray(pmState.offlineModels) ? [...pmState.offlineModels] : [];
  const healthOverrides = pmState.healthOverrides && typeof pmState.healthOverrides === 'object' ? { ...pmState.healthOverrides } : {};
  const dailyChecks = pmState.dailyChecks && typeof pmState.dailyChecks === 'object' ? { ...pmState.dailyChecks } : {};
  const portalRegistry = pmState.portalRegistry && typeof pmState.portalRegistry === 'object' ? pmState.portalRegistry : {};
  // 云端已探测到的接口 + 本地 config/xhr_endpoints.json：本地显式配置优先（含 catalog），但保留云端编目
  const cloudEndpoints = pmState.xhrEndpoints && typeof pmState.xhrEndpoints === 'object' ? pmState.xhrEndpoints : {};
  const xhrEndpoints = { ...cloudEndpoints };
  for (const [id, localCfg] of Object.entries(loadLocalXhrEndpoints())) {
    const prev = xhrEndpoints[id] || {};
    const mergedCatalog = [];
    const seenSku = new Set();
    const allCatalog = [
      ...(Array.isArray(prev.skuCatalog) ? prev.skuCatalog : []),
      ...(Array.isArray(localCfg.skuCatalog) ? localCfg.skuCatalog : [])
    ];
    for (const e of allCatalog) {
      if (!e || !e.sku || seenSku.has(e.sku)) continue;
      seenSku.add(e.sku);
      mergedCatalog.push(e);
    }
    xhrEndpoints[id] = { ...prev, ...localCfg, skuCatalog: mergedCatalog };
  }
  const baseModels = loadBaseModels();
  const traverseLogs = Array.isArray(pmState.traverseLogs) ? [...pmState.traverseLogs] : [];
  const unresolvedIssues = Array.isArray(pmState.unresolvedIssues) ? [...pmState.unresolvedIssues] : [];
  const logs = Array.isArray(pmState.logs) ? [...pmState.logs] : [];
  const extraRequirement = pmState.crawlRequirementPrompt || '';

  const getPortalMeta = (brand, country) => portalRegistry[`${brand}__${country}`] || null;
  const getPortalUrl = (brand, country, fallback) => {
    const ov = getPortalMeta(brand, country);
    return (ov && ov.url) ? ov.url : (fallback || OFFICIAL_PORTALS[brand] || 'https://www.google.com');
  };

  let changedCount = 0;
  let unchangedSkipped = 0;
  let failedCount = 0;

  const pushLog = (msg, level = 'info') => {
    const entry = { time: `${dateInfo.dateStr} ${dateInfo.timeStr}`, level, message: msg };
    logs.unshift(entry);
    console.log(`[${level.toUpperCase()}] ${msg}`);
  };

  const pushTraverseLog = (entry) => {
    traverseLogs.unshift({ time: `${dateInfo.dateStr} ${dateInfo.timeStr}`, ...entry });
  };

  const recordUnresolved = (issue) => {
    const existsIdx = unresolvedIssues.findIndex(x => x.rowKey === issue.rowKey);
    const item = { ...issue, updatedAt: `${dateInfo.dateStr} ${dateInfo.timeStr}`, status: 'open' };
    if (existsIdx >= 0) unresolvedIssues[existsIdx] = item;
    else unresolvedIssues.unshift(item);
  };

  // 增量落盘：把当前内存状态写回云端。原来只在最后 PUT 一次，跑满 60 分钟被 GitHub 掐掉就一条不剩。
  const buildPayload = () => ({
    ...pmState,
    calibratedMap,
    customModels,
    offlineModels,
    healthOverrides,
    dailyChecks,
    portalRegistry,
    xhrEndpoints,
    traverseLogs: traverseLogs.slice(0, 150),
    unresolvedIssues: unresolvedIssues.slice(0, 100),
    logs: logs.slice(0, 200),
    lastSyncAt: Date.now(),
    lastSyncMode: effectiveMode
  });
  let lastFlushAt = 0;
  const flushToCloud = async (reason, force = false) => {
    if (!force && Date.now() - lastFlushAt < 60000) return;
    lastFlushAt = Date.now();
    try {
      await fbPut(`artifacts/${SAFE_APP_ID}/priceMonitor`, buildPayload());
      pushLog(`[增量落盘] ${reason} · 已用 ${elapsedSec()}s · 本地累计 ${Object.keys(calibratedMap).length} 条价格`, 'info');
    } catch (e) {
      pushLog(`[增量落盘失败] ${reason}: ${e.message.slice(0, 120)}`, 'error');
    }
  };

  function mergeVerifiedPrice(item) {
    item.model = normModelName(item.model);
    applyAccessoryCategory(item);
    const key = makeRowKey(item.brand, item.model, item.country, item.part);
    const prev = calibratedMap[key];

    if (prev && Number(prev.priceCny) === Number(item.priceCny) && (prev.devicePromoPriceCny || null) === (item.devicePromoPriceCny || null)) {
      calibratedMap[key] = { ...prev, lastCheckedAt: dateInfo.dateStr };
      unchangedSkipped++;
      return 'unchanged';
    }

    const anchors = Array.isArray(prev?.historyAnchors)
      ? [...prev.historyAnchors]
      : (Array.isArray(prev?.h) ? prev.h.map(pair => ({ date: pair[0], priceCny: pair[1], origPrice: pair[1], currency: item.currency || 'CNY' })) : []);
    if (anchors.length === 0 && item.launchPriceCny && Number(item.launchPriceCny) !== Number(item.priceCny)) {
      anchors.push({
        date: '上市首发',
        quarter: '首发基准',
        priceCny: Number(item.launchPriceCny),
        origPrice: Number(item.launchPriceCny),
        currency: item.currency || 'CNY',
        devicePromoPriceCny: null,
        note: '产品上市起始基准价'
      });
    }
    const sameDayAnchor = anchors.find(a => a.date === dateInfo.dateStr);
    if (sameDayAnchor) {
      // 同一天多次抓取只保留一条当日锚点，避免历史数组被重复日期灌满
      sameDayAnchor.priceCny = Number(item.priceCny);
      sameDayAnchor.origPrice = Number(item.origPrice ?? item.priceCny);
      sameDayAnchor.note = prev ? `价格变动 (${prev.priceCny} -> ${item.priceCny})` : (item.note || '首次官网核验归档');
    } else {
      anchors.push({
        date: dateInfo.dateStr,
        quarter: dateInfo.quarter,
        priceCny: Number(item.priceCny),
        origPrice: Number(item.origPrice ?? item.priceCny),
        currency: item.currency || 'CNY',
        devicePromoPriceCny: item.devicePromoPriceCny ? Number(item.devicePromoPriceCny) : null,
        note: prev ? `价格变动 (${prev.priceCny} -> ${item.priceCny})` : (item.note || '首次官网核验归档')
      });
    }

    const allPrices = anchors.map(a => Number(a.priceCny)).filter(v => v > 0);
    // 精简落库：去掉每行冗余字段（xhrEndpoint/verifiedAt/sourceLevel），只留前端真正会用的
    const { xhrEndpoint, verifiedAt, sourceLevel, ...itemSlim } = item;
    calibratedMap[key] = {
      ...prev,
      ...itemSlim,
      priceCny: Number(item.priceCny),
      minPriceCny: allPrices.length ? Math.min(...allPrices) : Number(item.priceCny),
      maxPriceCny: allPrices.length ? Math.max(...allPrices) : Number(item.priceCny),
      lastCheckedAt: dateInfo.dateStr,
      h: (anchors.length > 12 ? [anchors[0], ...anchors.slice(-11)] : anchors).map(a => [a.date, a.priceCny])
    };
    if (Number(item.priceCny) > 0 && Number(item.priceCny) <= 1) calibratedMap[key].priceStatus = 'placeholder';
    delete calibratedMap[key].historyAnchors;
    changedCount++;
    return 'changed';
  }

  function registerDiscoveredModels(brand, country, items) {
    items.forEach(item => {
      mergeVerifiedPrice(item);
      const exists = customModels.find(m => m.brand === brand && m.name === item.model);
      if (exists) {
        // 记录该机型实际有报价的部件，前端只渲染这些槽位（避免 11 类全量空槽）
        const parts = new Set(Array.isArray(exists.parts) ? exists.parts : []);
        parts.add(item.part);
        exists.parts = Array.from(parts);
        return;
      }
      customModels.push({
        id: `xhr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        brand,
        category: item.category,
        name: item.model,
        availableCountries: [country],
        parts: [item.part],
        source: 'xhr_official',
        isOffline: false
      });
    });
  }

  // 步骤 A：直连 XHR（内置 profile + config 里任意 品牌__国家 条目）
  const profilesToRun = [...XHR_SITE_PROFILES];
  for (const [cfgId, cfgEntry] of Object.entries(xhrEndpoints)) {
    if (profilesToRun.some(p => p.id === cfgId)) continue;
    const [cfgBrand, cfgCountry] = String(cfgId).split('__');
    if (!cfgBrand || !cfgCountry) continue;
    profilesToRun.push({
      id: cfgId,
      brand: cfgBrand,
      country: cfgCountry,
      currency: cfgEntry.currency || 'CNY',
      fxRate: Number(cfgEntry.fxRate) || 1,
      portalUrl: (cfgEntry.headers && cfgEntry.headers.Referer) || '',
      defaultDoorFee: null
    });
  }
  const targetCountries = String(process.env.TARGET_COUNTRIES || '').split(',').map(s => s.trim()).filter(Boolean);
  for (const profile of profilesToRun) {
    if (targetCountries.length && !targetCountries.includes(profile.country)) continue;
    if (!isBrandSelected(profile.brand)) continue;
    if (budgetExhausted()) {
      pushLog(`[预算] 已用 ${elapsedSec()}s，跳过剩余 XHR 站点并先落盘`, 'warn');
      break;
    }

    const healthKey = profile.id;
    // 注意：直连 XHR + SKU 批量是「日常刷新」的主路径，必须每天都跑；
    // 只有 Playwright 嗅探才需要根据健康度跳过（见下面的 allowSniff）。
    const allowSniff = effectiveMode === 'monthly_full' || healthOverrides[healthKey]?.status !== 'ok';

    const portalUrl = getPortalUrl(profile.brand, profile.country, profile.portalUrl);
    let savedEndpoint = xhrEndpoints[healthKey];
    let directSuccess = false;

    // 配置了 catalog（官网设备分类树）时，先自动枚举 SKU 并写回云端；之后任何一轮都能批量直连
    if (savedEndpoint && savedEndpoint.catalog) {
      const prev = Array.isArray(savedEndpoint.skuCatalog) ? savedEndpoint.skuCatalog : [];
      const updatedAt = savedEndpoint.catalogUpdatedAt ? new Date(savedEndpoint.catalogUpdatedAt).getTime() : 0;
      const ageDays = updatedAt ? (Date.now() - updatedAt) / 86400000 : 999;
      const refreshDays = Number(savedEndpoint.catalog.refreshDays) || 7;
      const needRefresh = !prev.length || effectiveMode === 'monthly_full' || ageDays > refreshDays;
      if (needRefresh) {
        const found = await discoverCatalogSkus(savedEndpoint.catalog, budgetExhausted, pushLog);
        if (found.length) {
          const merged = [...prev];
          for (const s of found) if (!merged.some(m => m.sku === s.sku)) merged.push(s);
          savedEndpoint = { ...savedEndpoint, skuCatalog: merged, catalogUpdatedAt: dateInfo.dateStr };
          xhrEndpoints[healthKey] = savedEndpoint;
          pushLog(`[编目] ${profile.brand} 目录新增 ${found.length} 个 SKU，累计 ${merged.length}，已写回云端`, 'info');
        }
      } else {
        pushLog(`[编目] ${profile.brand} 目录 ${prev.length} 个 SKU（${savedEndpoint.catalogUpdatedAt} 更新，未到刷新周期）`, 'info');
      }
    }

    if (savedEndpoint && savedEndpoint.url) {
      // 支持两种形态：单次请求；或 body 里写 {sku} + skuCatalog 批量（一次扫多台机型）
      const catalog = Array.isArray(savedEndpoint.skuCatalog)
        ? savedEndpoint.skuCatalog.filter(e => e && e.sku)
        : [];
      const needsSku = JSON.stringify(savedEndpoint.body || '').includes('{sku}')
        || String(savedEndpoint.url || '').includes('{sku}');
      const jobs = [];
      if (!needsSku) jobs.push({ cfg: savedEndpoint, label: savedEndpoint.fallbackModel || '默认' });
      if (needsSku) {
        const maxSkus = Number(savedEndpoint.maxSkusPerRun) || 60;
        // 轮转：最久没查过的 SKU 排前面，保证品类一多也能分批覆盖，而不是永远只查前 N 个
        const lastChecked = savedEndpoint.skuLastChecked || {};
        const ordered = [...catalog].sort((a, b) =>
          String(lastChecked[a.sku] || '').localeCompare(String(lastChecked[b.sku] || ''))
        );
        for (const entry of ordered.slice(0, maxSkus)) {
          const priceTypes = Array.isArray(savedEndpoint.pricingTypes) ? savedEndpoint.pricingTypes : [''];
          for (const pt of priceTypes) {
          const prefix = pt === 'AC+' ? 'AppleCare+·' : '';
          jobs.push({
            sku: entry.sku,
            cfg: {
              ...savedEndpoint,
              url: String(savedEndpoint.url).split('{sku}').join(encodeURIComponent(entry.sku)),
              body: renderSkuBody(savedEndpoint.body, entry.sku),
              fallbackModel: entry.model || savedEndpoint.fallbackModel,
              fallbackCategory: entry.category || savedEndpoint.fallbackCategory,
              pricePrefix: prefix,
              priceTypeLabel: pt === 'AC+' ? 'AppleCare+ 估价' : '官方保外估价',
              url: String(savedEndpoint.url).split('{sku}').join(encodeURIComponent(entry.sku)).split('{pricing}').join(encodeURIComponent(pt || 'OOW'))
            },
            label: (entry.model || entry.sku) + (pt ? ' · ' + pt : '')
          });
          }
        }
        if (!jobs.length) pushLog(`[XHR] ${profile.brand} 配置用了 {sku} 占位符，但 skuCatalog 为空（先在页面点一遍让其自动编目，或手工填 skuCatalog）`, 'warn');
      }

      let okJobs = 0;
      let rowsTotal = 0;
      const failReasons = [];
      const checkedSkus = {};
      for (const job of jobs) {
        if (budgetExhausted()) break;
        const replay = await replaySavedXhrEndpoint(job.cfg, { ...profile, portalUrl }, dateInfo);
        if (job.sku) checkedSkus[job.sku] = dateInfo.dateStr;
        if (replay.ok && replay.results.length > 0) {
          okJobs++;
          rowsTotal += replay.results.length;
          registerDiscoveredModels(profile.brand, profile.country, replay.results);
        } else {
          failReasons.push(`${job.label}: ${replay.reason}`);
        }
      }
      if (Object.keys(checkedSkus).length) {
        savedEndpoint = {
          ...savedEndpoint,
          skuLastChecked: { ...(savedEndpoint.skuLastChecked || {}), ...checkedSkus }
        };
        xhrEndpoints[healthKey] = savedEndpoint;
      }

      if (okJobs > 0) {
        directSuccess = true;
        xhrEndpoints[healthKey] = {
          ...savedEndpoint,
          lastReplayAt: dateInfo.dateStr,
          lastHitCount: rowsTotal,
          status: 'ok'
        };
        healthOverrides[healthKey] = {
          status: 'ok',
          reason: `直连成功 ${okJobs}/${jobs.length} 个机型，共 ${rowsTotal} 条 (${dateInfo.dateStr})`,
          updatedAt: dateInfo.dateStr
        };
        pushLog(`[XHR直连成功] ${profile.brand}(${profile.country}): ${okJobs}/${jobs.length} 个机型，共提取 ${rowsTotal} 条真实报价`, 'info');
        pushTraverseLog({
          brand: profile.brand,
          country: profile.country,
          part: '底层XHR直连全品类',
          url: savedEndpoint.url,
          engine: 'Direct XHR Fetch',
          usedPlaywright: false,
          status: 'ok',
          reason: `${okJobs}/${jobs.length} 个机型，共 ${rowsTotal} 条`,
          savedToCloud: true
        });
      } else if (jobs.length) {
        pushLog(`[XHR直连回退] ${profile.brand}(${profile.country}): ${failReasons.slice(0, 3).join(' | ')}`, 'warn');
      }
    }

    if (!directSuccess && !allowSniff) {
      pushLog(`[跳过嗅探] ${profile.brand}(${profile.country}) 直连未成功，但本周期已有正常记录`, 'info');
    }

    if (!directSuccess && allowSniff) {
      const sniff = await sniffAndScrapeOfficialXhr(profile, dateInfo, portalUrl);
      sniff.logs.forEach(m => pushLog(m, sniff.status === 'ok' ? 'info' : 'warn'));

      // 自动编目：把这次点出来的 skuCode ↔ 机型名存进云端，下一轮就能直接批量查、不用再开浏览器
      if (sniff.discoveredSkus && sniff.discoveredSkus.length) {
        const prevCatalog = Array.isArray(xhrEndpoints[healthKey]?.skuCatalog) ? xhrEndpoints[healthKey].skuCatalog : [];
        const merged = [...prevCatalog];
        let added = 0;
        for (const s of sniff.discoveredSkus) {
          if (!merged.some(m => m.sku === s.sku)) { merged.push(s); added++; }
        }
        xhrEndpoints[healthKey] = { ...(xhrEndpoints[healthKey] || {}), skuCatalog: merged };
        pushLog(`[编目] ${profile.brand} 新识别 ${added} 个 SKU（累计 ${merged.length} 个，下一轮可直接批量直连）`, 'info');
      }

      pushTraverseLog({
        brand: profile.brand,
        country: profile.country,
        part: 'XHR自动抓包嗅探',
        url: portalUrl,
        engine: 'Playwright XHR Sniffer',
        usedPlaywright: true,
        status: sniff.status === 'ok' ? 'ok' : 'error',
        reason: sniff.status === 'ok'
          ? `嗅探到 ${sniff.discoveredEndpoints.length} 个接口，写入 ${sniff.results.length} 条真实报价`
          : sniff.errorReason,
        savedToCloud: sniff.results.length > 0
      });

      if (sniff.results.length > 0) {
        registerDiscoveredModels(profile.brand, profile.country, sniff.results);

        const bestEp = sniff.discoveredEndpoints.sort((a, b) => b.hitCount - a.hitCount)[0];
        if (bestEp) {
          xhrEndpoints[healthKey] = {
            ...(xhrEndpoints[healthKey] || {}),
            url: bestEp.url,
            method: bestEp.method,
            body: bestEp.body,
            lastHitCount: bestEp.hitCount,
            discoveredAt: dateInfo.dateStr,
            status: 'ok'
          };
        }

        healthOverrides[healthKey] = {
          status: 'ok',
          reason: `Playwright XHR 嗅探成功 ${sniff.results.length} 条 (${dateInfo.dateStr})`,
          updatedAt: dateInfo.dateStr
        };

        if (effectiveMode === 'monthly_full' && sniff.discoveredModels.length > 0) {
          const activeNames = new Set(sniff.discoveredModels.map(x => x.split('::')[1]));
          customModels.forEach(m => {
            if (m.brand === profile.brand && m.source === 'xhr_official' && !activeNames.has(m.name) && !m.isOffline) {
              m.isOffline = true;
              m.offlineSince = dateInfo.dateStr;
              if (!offlineModels.some(om => om.brand === m.brand && om.name === m.name)) {
                offlineModels.push({ ...m });
              }
              pushLog(`[下线归档] ${profile.brand} ${m.name} 已在官网下架，历史价格永久保留云端`, 'warn');
            }
          });
        }
      } else {
        failedCount++;
        healthOverrides[healthKey] = {
          status: 'failed',
          reason: sniff.errorReason,
          updatedAt: dateInfo.dateStr
        };
        recordUnresolved({
          rowKey: makeRowKey(profile.brand, '全品类XHR探测', profile.country, '全量部件'),
          brand: profile.brand,
          country: profile.country,
          model: '全品类XHR探测',
          part: '全量部件',
          url: portalUrl,
          missingType: 'dynamic_spa',
          efforts: `已使用 Playwright 监听 ${portalUrl} 的底层 Fetch/XHR 报文`,
          reason: sniff.errorReason
        });
      }
    }
  }

  await flushToCloud(`XHR 直连/嗅探阶段结束（已用 ${elapsedSec()}s）`, true);

  // 步骤 B：其余品牌/海外站点联网 API 补充核验
  if (apiConfig.geminiKey || apiConfig.deepseekKey) {
    const dynamicTargets = PRIORITY_API_TARGETS.filter(t => isBrandSelected(t.brand));

    // 机型全集 = 前端基础机型库(config/base_models.json) + 云端自定义机型，去重后「逐国家 × 逐部件」展开，
    // 保证同一款机型不会只抓屏幕总成一条，而是把它所属品类的全部部件都排进核验队列。
    const modelSeeds = [];
    const seedSeen = new Set();
    for (const m of [...baseModels, ...customModels]) {
      if (!m || !m.brand || !m.name) continue;
      if (m.isOffline || !isBrandSelected(m.brand)) continue;
      const k = `${m.brand}__${m.name}`;
      if (seedSeen.has(k)) continue;
      seedSeen.add(k);
      modelSeeds.push(m);
    }
    for (const seed of modelSeeds) {
      const category = seed.category || '平板';
      const countries = Array.isArray(seed.availableCountries) && seed.availableCountries.length ? seed.availableCountries : ['中国'];
      for (const cName of countries) {
        for (const part of categoryParts(category)) {
          dynamicTargets.push({
            brand: seed.brand,
            country: cName,
            category,
            model: seed.name,
            part,
            portal: OFFICIAL_PORTALS[seed.brand] || 'https://www.google.com'
          });
        }
      }
    }

    // 轮转排序：未核验的优先、最久未核验的靠前，保证每轮都往新的机型/部件推进，而不是永远只跑前 30 条
    const uniqTargets = new Map();
    dynamicTargets.forEach(t => uniqTargets.set(makeRowKey(t.brand, t.model, t.country, t.part), t));
    const orderedTargets = Array.from(uniqTargets.values())
      .map(t => {
        const prev = calibratedMap[makeRowKey(t.brand, t.model, t.country, t.part)];
        return { t, hasPrice: !!(prev && prev.priceCny > 0), last: (prev && prev.lastCheckedAt) || '', notSold: !!(prev && prev.notSold) };
      })
      .filter(x => !x.notSold)
      .sort((a, b) => (a.hasPrice - b.hasPrice) || String(a.last).localeCompare(String(b.last)))
      .map(x => x.t);

    let apiAttempted = 0;
    const maxApiPerRun = MAX_API_OVERRIDE || (effectiveMode === 'monthly_full' ? 40 : 12);
    pushLog(`[队列] 本轮联网核验候选 ${orderedTargets.length} 个（机型 ${modelSeeds.length} 款 × 全部件），上限 ${maxApiPerRun} 个`, 'info');

    let consecutiveFailures = 0;
    for (const target of orderedTargets) {
      if (budgetExhausted()) {
        pushLog(`[预算] 已用 ${elapsedSec()}s，停止新的联网核验并落盘`, 'warn');
        break;
      }
      if (apiAttempted >= maxApiPerRun) break;
      const key = makeRowKey(target.brand, target.model, target.country, target.part);
      const existing = calibratedMap[key];

      if (effectiveMode === 'daily_missing' && existing && existing.priceCny > 0) {
        unchangedSkipped++;
        continue;
      }

      apiAttempted++;
      const portalMeta = getPortalMeta(target.brand, target.country);
      const resolvedPortal = getPortalUrl(target.brand, target.country, target.portal);
      const engineName = apiConfig.geminiKey ? 'Gemini联网API' : 'DeepSeek API';

      try {
        const res = await queryPriceViaLlm({ ...target, portal: resolvedPortal }, apiConfig, dateInfo, extraRequirement, portalMeta);
        const healthKey = `${target.brand}__${target.country}`;

        if (res.isSoldInCountry === false) {
          consecutiveFailures = 0;
          calibratedMap[key] = { notSold: true, note: '经核实该国未上市', lastCheckedAt: dateInfo.dateStr };
          pushTraverseLog({
            brand: target.brand,
            country: target.country,
            part: target.part,
            url: resolvedPortal,
            engine: engineName,
            usedPlaywright: false,
            status: 'skip',
            reason: '核实该国未上市',
            savedToCloud: true
          });
        } else if (res.priceCny && Number(res.priceCny) > 0 && /^https?:\/\//i.test(res.sourceUrl || '')) {
          mergeVerifiedPrice({
            brand: target.brand,
            country: target.country,
            category: target.category,
            model: target.model,
            part: target.part,
            priceCny: Number(res.priceCny),
            origPrice: res.origPrice ? Number(res.origPrice) : Number(res.priceCny),
            currency: res.currency || 'CNY',
            taxIncluded: res.taxIncluded !== false,
            launchPriceCny: res.launchPriceCny ? Number(res.launchPriceCny) : null,
            devicePromoPriceCny: res.devicePromoPriceCny ? Number(res.devicePromoPriceCny) : null,
            laborFee: res.laborFee ? Number(res.laborFee) : null,
            serviceFee: res.serviceFee ? Number(res.serviceFee) : null,
            doorFee: res.doorFee ? Number(res.doorFee) : null,
            inspectFee: res.inspectFee ? Number(res.inspectFee) : null,
            sourceUrl: res.sourceUrl,
            sourceLevel: res.sourceLevel || 'official',
            note: res.note || 'API 联网核验'
          });
          consecutiveFailures = 0;
          healthOverrides[healthKey] = { status: 'ok', reason: `API 核验成功 (${dateInfo.dateStr})`, updatedAt: dateInfo.dateStr };
          pushTraverseLog({
            brand: target.brand,
            country: target.country,
            part: target.part,
            url: res.sourceUrl,
            engine: engineName,
            usedPlaywright: false,
            status: 'ok',
            reason: `核验入库 ¥${res.priceCny}`,
            savedToCloud: true
          });
        } else {
          failedCount++;
          healthOverrides[healthKey] = { status: 'failed', reason: res.note || '官网未公开或未返回有效参考链接', updatedAt: dateInfo.dateStr };
          recordUnresolved({
            rowKey: key,
            brand: target.brand,
            country: target.country,
            model: target.model,
            part: target.part,
            url: resolvedPortal,
            missingType: res.missingType || 'not_public',
            efforts: `已使用 ${engineName} 检索 ${resolvedPortal}`,
            reason: res.note || '官网未公开单件价或需人工提供 SN/准确网址'
          });
        }
      } catch (err) {
        failedCount++;
        consecutiveFailures++;
        pushLog(`[API异常] ${target.brand} ${target.country}: ${err.message}`, 'error');
        // 连续异常（多为 Key 失效 / 网络不通）继续跑只是烧预算，提前收工
        if (consecutiveFailures >= 5) {
          pushLog('[熔断] 连续 5 次联网核验异常，提前结束 API 阶段', 'error');
          break;
        }
      }
      // 每 10 条落一次盘（内部还有 60 秒节流），保证中途超时也不丢已核验结果
      if (apiAttempted % 10 === 0) await flushToCloud(`联网核验 ${apiAttempted}/${orderedTargets.length}`);
    }
  } else {
    pushLog('未检测到 GEMINI_API_KEY / DEEPSEEK_API_KEY，跳过缺失项 API 补抓', 'warn');
  }

  dailyChecks[dateInfo.dateStr] = {
    checked: true,
    mode: effectiveMode,
    changedCount,
    unchangedSkipped,
    failedCount,
    updatedAt: dateInfo.timestamp,
    note: dailyChecks[dateInfo.dateStr]?.note || `${effectiveMode === 'monthly_full' ? '月度全量' : '每日缺漏补抓'}：变动 ${changedCount} 条，无变动跳过 ${unchangedSkipped} 条`
  };

  const nextPayload = buildPayload();

  if (DRY_RUN) {
    console.log(`=== DRY-RUN 结束（未写入云端）| 变动 ${changedCount} | 无变动跳过 ${unchangedSkipped} | 失败入队 ${failedCount} | 本地价格记录 ${Object.keys(calibratedMap).length} 条 | 用时 ${elapsedSec()}s ===`);
    return;
  }

  await fbPut(`artifacts/${SAFE_APP_ID}/priceMonitor`, nextPayload);
  console.log(`=== 云端同步完成（用时 ${elapsedSec()}s）！变动归档: ${changedCount} | 无变动跳过: ${unchangedSkipped} | 透明失败入队: ${failedCount} ===`);
}

main().catch((err) => {
  console.error('价格采集引擎致命错误:', err);
  process.exit(1);
});
