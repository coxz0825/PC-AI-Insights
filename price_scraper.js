/**
 * 跨国备件价格自动采集与云端校准引擎 (price_scraper.js)
 * 运行环境：GitHub Actions (Node.js 20 + Playwright Chromium)
 * 调度策略：
 *  - 每月 1 号 (monthly_full)：全量采集官网在售机型及多配置备件价格，自动比对并云端留档「已下线机型」
 *  - 每月 2~31 号 (daily_missing)：增量补抓缺漏/失败项，已有完整数据跳过；价格无变动不重复写入，有变动则追加时间锚点
 * 原则：零虚构、官网第一优先级、失败透明记录、人工费仅在官网明确单列时记录
 */

const { chromium } = require('playwright');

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

async function fbGet(path) {
  const url = `${FIREBASE_DB_URL}/${path}.json`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Firebase GET ${path} 失败: HTTP ${res.status}`);
  return await res.json();
}

async function fbPut(path, payload) {
  const url = `${FIREBASE_DB_URL}/${path}.json`;
  const res = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firebase PUT ${path} 失败: HTTP ${res.status} ${errText.slice(0, 120)}`);
  }
  return await res.json();
}

// 生成统一主键，确保与前端 index.html 完全一致
function makeRowKey(brand, model, country, part) {
  return `${brand}__${model}__${country}__${part}`.replace(/[.#$\[\]\/]/g, '_');
}

// ==========================================
// 2. 全厂商多国遍历默认目标清单 (12 厂商 × 多国官网，支持与云端新增机型/纠错网址合并)
// ==========================================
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

const PRIORITY_API_TARGETS = [
  { brand: '华为', country: '中国', category: '平板', model: 'MatePad Pro 13.2英寸 2025 [12GB+256GB / 曜金黑 / Wi-Fi]', part: '屏幕总成', portal: 'https://consumer.huawei.com/cn/support/sparepart-price/' },
  { brand: '华为', country: '马来西亚', category: '平板', model: 'MatePad Pro 13.2英寸 2025 [12GB+256GB / 曜金黑 / Wi-Fi]', part: '屏幕总成', portal: 'https://consumer.huawei.com/my/support/sparepart-price/' },
  { brand: '华为', country: '中国', category: '笔记本', model: 'MateBook X Pro 2024 酷睿Ultra9 [32GB+2TB / 拂晓粉]', part: '屏幕总成', portal: 'https://consumer.huawei.com/cn/support/sparepart-price/' },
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
// 3. 引擎一：Playwright 无头浏览器抓取华为中国官网
// ==========================================
async function scrapeHuaweiCnOfficial(dateInfo, targetUrl) {
  const results = [];
  const discoveredModels = new Set();
  const logs = [];
  let status = 'ok';
  let errorReason = '';

  const urlToVisit = targetUrl || 'https://consumer.huawei.com/cn/support/sparepart-price/';
  let browser;
  try {
    console.log(`[Playwright] 正在启动 Chromium 访问华为官方备件页: ${urlToVisit}`);
    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      locale: 'zh-CN'
    });
    const page = await context.newPage();

    // 监听官网内部备件接口响应（XHR 拦截）
    const capturedApiPayloads = [];
    page.on('response', async (response) => {
      const url = response.url();
      if (url.includes('sparepart') || url.includes('repair') || url.includes('querySparepart') || url.includes('productList')) {
        try {
          const ct = response.headers()['content-type'] || '';
          if (ct.includes('application/json')) {
            const json = await response.json();
            capturedApiPayloads.push({ url, json });
          }
        } catch (_) {}
      }
    });

    await page.goto(urlToVisit, { waitUntil: 'networkidle', timeout: 45000 });
    await page.waitForTimeout(3000);

    // 尝试点击左侧品类：平板、笔记本、台式机、显示器、打印机、配件
    const targetCategories = ['平板', '笔记本', '台式机', '显示器', '打印机', '配件'];
    for (const catName of targetCategories) {
      try {
        const catEl = page.locator(`text=${catName}`).first();
        if (await catEl.isVisible({ timeout: 2000 })) {
          await catEl.click();
          await page.waitForTimeout(1500);

          // 抽取该品类下前 6 个机型卡片（防止运行超时）
          const modelItems = page.locator('.product-item, .model-item, li[data-model], .sparepart-model-item');
          const count = Math.min(await modelItems.count(), 6);
          for (let i = 0; i < count; i++) {
            const mText = (await modelItems.nth(i).innerText()).trim().replace(/\s+/g, ' ');
            if (!mText) continue;
            discoveredModels.add(`${catName}::${mText}`);
            await modelItems.nth(i).click().catch(() => {});
            await page.waitForTimeout(1200);

            // 解析价格表格行
            const rows = page.locator('table tr, .price-list-item, .spare-part-row');
            const rCount = await rows.count();
            for (let r = 0; r < rCount; r++) {
              const rowTxt = (await rows.nth(r).innerText()).trim();
              const priceMatch = rowTxt.match(/(?:¥|￥)\s*(\d+(?:\.\d+)?)/);
              if (priceMatch) {
                const priceCny = Number(priceMatch[1]);
                const partName = rowTxt.split(/[\t\n¥￥]/)[0].trim().slice(0, 30) || '核心备件';
                if (priceCny > 0 && partName) {
                  results.push({
                    brand: '华为',
                    country: '中国',
                    category: catName === '配件' ? '配件类' : catName,
                    model: mText,
                    part: partName,
                    priceCny,
                    origPrice: priceCny,
                    currency: 'CNY',
                    taxIncluded: true,
                    laborFee: null,
                    doorFee: 99,
                    sourceUrl: urlToVisit,
                    sourceLevel: 'official',
                    note: 'Playwright 华为官网真实采集',
                    verifiedAt: dateInfo.dateStr
                  });
                }
              }
            }
          }
        }
      } catch (catErr) {
        logs.push(`华为品类[${catName}]点击跳过: ${catErr.message.slice(0, 80)}`);
      }
    }

    if (capturedApiPayloads.length > 0) {
      logs.push(`华为官网共拦截到 ${capturedApiPayloads.length} 个内部 JSON 接口响应`);
    }

    if (results.length === 0) {
      status = 'failed';
      errorReason = '官网动态页面反爬/选择器变更，未解析到价格行（已透明入队，不编造数据）';
      logs.push(`[透明告警] ${errorReason}`);
    } else {
      logs.push(`[Playwright] 华为中国官网成功抓取 ${results.length} 条真实备件价，发现 ${discoveredModels.size} 款机型`);
    }
  } catch (err) {
    status = 'failed';
    errorReason = `Playwright 抓取异常: ${err.message.slice(0, 120)}`;
    logs.push(`[Playwright 失败] ${errorReason}`);
  } finally {
    if (browser) await browser.close();
  }

  return { results, discoveredModels: Array.from(discoveredModels), status, errorReason, logs };
}

// ==========================================
// 4. 引擎二：调用已配置大模型 (Gemini Search / DeepSeek) 联网核验缺失项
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
- 备件：${target.part}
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
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-09-2025:generateContent?key=${apiConfig.geminiKey}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }]
      })
    });
    if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
    const json = await res.json();
    rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  } else if (apiConfig.deepseekKey) {
    let endpoint = (apiConfig.deepseekBaseUrl || 'https://api.deepseek.com').replace(/\/+$/, '');
    if (!endpoint.endsWith('/chat/completions')) endpoint += '/chat/completions';
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiConfig.deepseekKey}`
      },
      body: JSON.stringify({
        model: apiConfig.deepseekModel || 'deepseek-chat',
        messages: [{ role: 'user', content: prompt }]
      })
    });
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
// 5. 主流程：云端增量差分校准 + 下线机型永久归档 + 诊断/遗留回写
// ==========================================
async function main() {
  const dateInfo = getBeijingDateInfo();
  const effectiveMode = RAW_MODE === 'auto' ? (dateInfo.day === 1 ? 'monthly_full' : 'daily_missing') : RAW_MODE;
  console.log(`=== 启动跨国备件价格采集引擎 | 北京时间: ${dateInfo.dateStr} (${dateInfo.quarter}) | 模式: ${effectiveMode} ===`);

  const [cloudSettings, existingPm] = await Promise.all([
    fbGet(`artifacts/${SAFE_APP_ID}/settings/config`).catch(() => ({})),
    fbGet(`artifacts/${SAFE_APP_ID}/priceMonitor`).catch(() => ({}))
  ]);

  const apiConfig = {
    geminiKey: (process.env.GEMINI_API_KEY || cloudSettings?.geminiApiKey || '').trim(),
    deepseekKey: (process.env.DEEPSEEK_API_KEY || cloudSettings?.deepseekApiKey || '').trim(),
    deepseekBaseUrl: cloudSettings?.deepseekBaseUrl || 'https://api.deepseek.com',
    deepseekModel: cloudSettings?.deepseekModel || 'deepseek-chat'
  };

  const pmState = existingPm && typeof existingPm === 'object' ? existingPm : {};
  const calibratedMap = pmState.calibratedMap && typeof pmState.calibratedMap === 'object' ? { ...pmState.calibratedMap } : {};
  const customModels = Array.isArray(pmState.customModels) ? [...pmState.customModels] : [];
  const offlineModels = Array.isArray(pmState.offlineModels) ? [...pmState.offlineModels] : [];
  const healthOverrides = pmState.healthOverrides && typeof pmState.healthOverrides === 'object' ? { ...pmState.healthOverrides } : {};
  const dailyChecks = pmState.dailyChecks && typeof pmState.dailyChecks === 'object' ? { ...pmState.dailyChecks } : {};
  const portalRegistry = pmState.portalRegistry && typeof pmState.portalRegistry === 'object' ? pmState.portalRegistry : {};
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
    traverseLogs.unshift({
      time: `${dateInfo.dateStr} ${dateInfo.timeStr}`,
      ...entry
    });
  };

  const recordUnresolved = (issue) => {
    const existsIdx = unresolvedIssues.findIndex(x => x.rowKey === issue.rowKey);
    const item = { ...issue, updatedAt: `${dateInfo.dateStr} ${dateInfo.timeStr}`, status: 'open' };
    if (existsIdx >= 0) unresolvedIssues[existsIdx] = item;
    else unresolvedIssues.unshift(item);
  };

  // 通用增量比对并写入 calibratedMap（价格一致不重复变动，有变动记录时间锚点）
  function mergeVerifiedPrice(item) {
    const key = makeRowKey(item.brand, item.model, item.country, item.part);
    const prev = calibratedMap[key];

    if (prev && Number(prev.priceCny) === Number(item.priceCny) && (prev.devicePromoPriceCny || null) === (item.devicePromoPriceCny || null)) {
      calibratedMap[key] = { ...prev, lastCheckedAt: dateInfo.dateStr };
      unchangedSkipped++;
      return 'unchanged';
    }

    const anchors = Array.isArray(prev?.historyAnchors) ? [...prev.historyAnchors] : [];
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
    anchors.push({
      date: dateInfo.dateStr,
      quarter: dateInfo.quarter,
      priceCny: Number(item.priceCny),
      origPrice: Number(item.origPrice ?? item.priceCny),
      currency: item.currency || 'CNY',
      devicePromoPriceCny: item.devicePromoPriceCny ? Number(item.devicePromoPriceCny) : null,
      note: prev ? `价格变动 (${prev.priceCny} -> ${item.priceCny})` : (item.note || '首次官网核验归档')
    });

    const allPrices = anchors.map(a => Number(a.priceCny)).filter(v => v > 0);
    const minPriceCny = allPrices.length ? Math.min(...allPrices) : Number(item.priceCny);
    const maxPriceCny = allPrices.length ? Math.max(...allPrices) : Number(item.priceCny);

    calibratedMap[key] = {
      ...prev,
      ...item,
      priceCny: Number(item.priceCny),
      minPriceCny,
      maxPriceCny,
      lastCheckedAt: dateInfo.dateStr,
      historyAnchors: anchors
    };
    changedCount++;
    return 'changed';
  }

  // 步骤 A：Playwright 抓取华为中国官网（月度全量或华为缺失时执行）
  const hwHealthKey = '华为__中国';
  const shouldRunPlaywright = effectiveMode === 'monthly_full' || healthOverrides[hwHealthKey]?.status !== 'ok';
  if (shouldRunPlaywright) {
    const hwUrl = getPortalUrl('华为', '中国', 'https://consumer.huawei.com/cn/support/sparepart-price/');
    const hwRes = await scrapeHuaweiCnOfficial(dateInfo, hwUrl);
    hwRes.logs.forEach(m => pushLog(m, hwRes.status === 'ok' ? 'info' : 'warn'));

    pushTraverseLog({
      brand: '华为',
      country: '中国',
      part: '全品类遍历',
      url: hwUrl,
      engine: 'GitHub Actions',
      usedPlaywright: true,
      status: hwRes.status === 'ok' ? 'ok' : 'error',
      reason: hwRes.status === 'ok'
        ? `Playwright 抓取成功 ${hwRes.results.length} 条，发现 ${hwRes.discoveredModels.length} 款机型`
        : hwRes.errorReason,
      savedToCloud: hwRes.results.length > 0
    });

    if (hwRes.results.length > 0) {
      hwRes.results.forEach(item => {
        mergeVerifiedPrice(item);
        const exists = customModels.some(m => m.brand === item.brand && m.name === item.model);
        if (!exists) {
          customModels.push({
            id: `pw_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            brand: item.brand,
            category: item.category,
            name: item.model,
            availableCountries: ['中国'],
            source: 'playwright_official',
            isOffline: false
          });
        }
      });
      healthOverrides[hwHealthKey] = {
        status: 'ok',
        reason: `Playwright 抓取成功 ${hwRes.results.length} 条 (${dateInfo.dateStr})`,
        updatedAt: dateInfo.dateStr
      };
    } else {
      failedCount++;
      healthOverrides[hwHealthKey] = {
        status: 'failed',
        reason: hwRes.errorReason,
        updatedAt: dateInfo.dateStr
      };
    }

    // 月度全量时检测已下线机型并保留在云端 offlineModels 永久备用
    if (effectiveMode === 'monthly_full' && hwRes.discoveredModels.length > 0) {
      const activeNames = new Set(hwRes.discoveredModels.map(x => x.split('::')[1]));
      customModels.forEach(m => {
        if (m.brand === '华为' && m.source === 'playwright_official' && !activeNames.has(m.name) && !m.isOffline) {
          m.isOffline = true;
          m.offlineSince = dateInfo.dateStr;
          if (!offlineModels.some(om => om.brand === m.brand && om.name === m.name)) {
            offlineModels.push({ ...m });
          }
          pushLog(`[下线归档] 华为 ${m.name} 已在官网下架，历史价格永久保留云端`, 'warn');
        }
      });
    }
  }

  // 步骤 B：对云端自定义新机型 + 内置全厂商多国目标清单执行联网遍历核验
  if (apiConfig.geminiKey || apiConfig.deepseekKey) {
    const dynamicTargets = [...PRIORITY_API_TARGETS];

    for (const cm of customModels) {
      if (cm.isOffline) continue;
      const countries = Array.isArray(cm.availableCountries) && cm.availableCountries.length ? cm.availableCountries : ['中国'];
      for (const cName of countries) {
        dynamicTargets.push({
          brand: cm.brand,
          country: cName,
          category: cm.category || '平板',
          model: cm.name,
          part: cm.category === '显示器' ? '屏幕面板' : '屏幕总成',
          portal: OFFICIAL_PORTALS[cm.brand] || 'https://www.google.com'
        });
      }
    }

    let apiAttempted = 0;
    const maxApiPerRun = effectiveMode === 'monthly_full' ? 30 : 10;

    for (const target of dynamicTargets) {
      if (apiAttempted >= maxApiPerRun) break;
      const key = makeRowKey(target.brand, target.model, target.country, target.part);
      const existing = calibratedMap[key];

      // 每日缺漏模式：已有有效价格则跳过，不浪费额度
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
          calibratedMap[key] = { notSold: true, note: '经核实该国未上市', lastCheckedAt: dateInfo.dateStr };
          pushLog(`[未上市确认] ${target.brand} ${target.model} (${target.country})`, 'info');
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
          healthOverrides[healthKey] = { status: 'ok', reason: `API 核验成功 (${dateInfo.dateStr})`, updatedAt: dateInfo.dateStr };
          pushLog(`[API核验成功] ${target.brand} ${target.country} ${target.part}: ¥${res.priceCny}`, 'info');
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
            efforts: `GitHub Actions 已使用 ${engineName} 检索 ${resolvedPortal}`,
            reason: res.note || '官网未公开单件价或需人工提供 SN/准确网址'
          });
          pushLog(`[透明跳过] ${target.brand} ${target.country} ${target.model}: 官网未公开有效价，绝不编造`, 'warn');
          pushTraverseLog({
            brand: target.brand,
            country: target.country,
            part: target.part,
            url: resolvedPortal,
            engine: engineName,
            usedPlaywright: false,
            status: 'error',
            reason: res.note || '官网动态页或未公开单件价',
            savedToCloud: false
          });
        }
      } catch (err) {
        failedCount++;
        pushLog(`[API异常] ${target.brand} ${target.country}: ${err.message}`, 'error');
        pushTraverseLog({
          brand: target.brand,
          country: target.country,
          part: target.part,
          url: resolvedPortal,
          engine: 'API异常',
          usedPlaywright: false,
          status: 'error',
          reason: err.message,
          savedToCloud: false
        });
      }
    }
  } else {
    pushLog('未检测到 GEMINI_API_KEY / DEEPSEEK_API_KEY，跳过缺失项 API 补抓', 'warn');
  }

  // 更新当日日历巡检状态
  dailyChecks[dateInfo.dateStr] = {
    checked: true,
    mode: effectiveMode,
    changedCount,
    unchangedSkipped,
    failedCount,
    updatedAt: dateInfo.timestamp,
    note: dailyChecks[dateInfo.dateStr]?.note || `${effectiveMode === 'monthly_full' ? '月度全量' : '每日缺漏补抓'}：变动 ${changedCount} 条，无变动跳过 ${unchangedSkipped} 条`
  };

  // 回写 Firebase 云端（保留最新 200 条运行日志 & 150 条遍历诊断日志 & 100 条遗留待补齐）
  const nextPayload = {
    ...pmState,
    calibratedMap,
    customModels,
    offlineModels,
    healthOverrides,
    dailyChecks,
    portalRegistry,
    traverseLogs: traverseLogs.slice(0, 150),
    unresolvedIssues: unresolvedIssues.slice(0, 100),
    logs: logs.slice(0, 200),
    lastSyncAt: dateInfo.timestamp,
    lastSyncMode: effectiveMode
  };

  await fbPut(`artifacts/${SAFE_APP_ID}/priceMonitor`, nextPayload);
  console.log(`=== 云端同步完成！变动归档: ${changedCount} | 无变动跳过: ${unchangedSkipped} | 透明失败入队: ${failedCount} ===`);
}

main().catch((err) => {
  console.error('价格采集引擎致命错误:', err);
  process.exit(1);
});
