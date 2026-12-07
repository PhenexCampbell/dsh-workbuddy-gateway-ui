/**
 * WorkBuddy 网关管理 —— Host 侧
 *
 * 职责：给客户端卡片提供 Key 的增删改查路由，直接读写网关的 keys.json。
 *
 * 为什么由 Host 代读而不是卡片直接打网关的 /admin：
 *   网关的 /admin 只允许回环访问，浏览器从页面里发请求走的是 localhost，
 *   看似可以，但一旦 DSH 换成远程模式、或卡片在别的机器上打开就被 403 了。
 *   Host 侧是 DSH 进程本身，永远在本机，由它代转最稳，也免得 CORS 折腾。
 *
 * 数据真相只有一份：~/.dsh/workbuddy-gateway/keys.json。
 * 本插件不缓存、不落第二份，读的时候总是现读文件，所以和网关永远一致。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const name = 'workbuddy-gateway-ui';

/** 需要 webServer 注册路由。 */
export const inject = ['webServer'];

const ROUTE_LIST = '/plugins/dsh-workbuddy-gateway-ui/keys';
const ROUTE_SAVE = '/plugins/dsh-workbuddy-gateway-ui/keys/save';
const ROUTE_DELETE = '/plugins/dsh-workbuddy-gateway-ui/keys/delete';
const ROUTE_MODELS = '/plugins/dsh-workbuddy-gateway-ui/models';
const ROUTE_STATUS = '/plugins/dsh-workbuddy-gateway-ui/status';

function readJSON(file, fallback) {
  try {
    // 剥 BOM：用户可能用记事本或 PowerShell 的 Set-Content 改过配置文件
    const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function writeJSONAtomic(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * 时段窗口是否合法。非法就拒绝保存——
 * 宁可保存失败让用户改，也不要存进一个永远算不对的窗口。
 */
/** config.json 的模型可能带 validUntil（限时免费），到期之后就当它不存在。 */
function modelAvailable(m, nowMs) {
  if (!m || typeof m.id !== 'string' || m.id === '') return false;
  if (m.validFrom) {
    const fromMs = typeof m.validFrom === 'number' ? m.validFrom : Date.parse(m.validFrom);
    if (Number.isFinite(fromMs) && nowMs < fromMs) return false;
  }
  if (m.validUntil) {
    const untilMs = typeof m.validUntil === 'number' ? m.validUntil : Date.parse(m.validUntil);
    if (Number.isFinite(untilMs) && nowMs >= untilMs) return false;
  }
  return true;
}

/** 面板能展示/可选的全部模型（已过滤到期项）。 */
function availableModels(cfg, nowMs) {
  const list = Array.isArray(cfg && cfg.models) ? cfg.models : [];
  return list.filter((m) => modelAvailable(m, nowMs));
}

/**
 * 读「WB 代理」（dsh-connect-workbuddy）里勾选的模型 id 列表。
 * 数据源：~/.dsh/profiles/desktop/cordis.patch.yml 的 regions.cn.enabledModelIds。
 * 读不到返回 null（fail-open，展示退回全量）。
 */
function wbEnabledModelIds() {
  try {
    const f = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');
    const y = fs.readFileSync(f, 'utf8');
    const key = 'enabledModelIds:';
    const i = y.indexOf(key);
    if (i < 0) return null;
    const lines = y.slice(i + key.length).split(/\r?\n/);
    const ids = [];
    for (const ln of lines) {
      const m = ln.match(/^\s+-\s+([A-Za-z0-9._-]+)\s*$/);
      if (m) { ids.push(m[1]); continue; }
      if (ln.trim() === '') { if (ids.length) break; else continue; }
      break;
    }
    return ids.length ? ids : null;
  } catch {
    return null;
  }
}

/**
 * 只给面板 / 模型页展示用的列表：把 availableModels 再收敛到「WB 代理里勾选的那几个」，
 * 满足用户「网关部分只显示我 WB 代理勾选的模型、不用显示全部」。
 * 读不到勾选配置时 fail-open 退回全量。
 * ⚠️ 保存 Key 的合法性校验仍用全量 availableModels（见 ROUTE_SAVE），不受此过滤影响。
 */
function displayModels(cfg, nowMs) {
  const all = availableModels(cfg, nowMs);
  const en = wbEnabledModelIds();
  if (!en) return all;
  const set = new Set(en);
  const filtered = all.filter((m) => set.has(m.id));
  return filtered.length > 0 ? filtered : all;
}

function normalizeHours(input) {
  if (input == null) return { ok: true, value: null };
  const list = Array.isArray(input) ? input : [input];
  const out = [];
  for (const w of list) {
    if (!w || typeof w !== 'object') continue;
    const start = String(w.start ?? '').trim();
    const end = String(w.end ?? '').trim();
    if (start === '' && end === '') continue;
    const re = /^([01]\d|2[0-3]):([0-5]\d)$/;
    if (!re.test(start) || !re.test(end)) {
      return { ok: false, error: `时段格式必须是 HH:mm，收到 "${start}"-"${end}"` };
    }
    if (start === end) {
      return { ok: false, error: `时段 ${start}-${end} 起止相同，等于全天禁止` };
    }
    out.push({ start, end });
  }
  return { ok: true, value: out.length > 0 ? out : null };
}

/** 把任意输入收敛成「数字或 null」，避免存进字符串导致比较失效。 */
function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function startOfDayMs(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function hourBucketOf(used, nowMs) {
  const hourStart = Math.floor(nowMs / 3600000) * 3600000;
  const b = used && used.hourBucket;
  if (b && b.atMs === hourStart) return b;
  return { atMs: hourStart, credits: 0, requests: 0, tokens: 0 };
}

/**
 * 时段窗口判断。
 *
 * 与 gateway.cjs 里同名逻辑保持逐字一致的算法，两边算出不同答案会让
 * 面板显示"可用"但请求被拒——那种不一致比没有面板更糟。
 * 支持跨午夜（start > end）。
 */
function checkAllowedHours(allowedHours, nowMs) {
  if (!allowedHours) return { ok: true };
  const windows = Array.isArray(allowedHours) ? allowedHours : [allowedHours];
  const valid = windows.filter((w) => w && typeof w.start === 'string' && typeof w.end === 'string');
  if (valid.length === 0) return { ok: true };

  const d = new Date(nowMs);
  const curMin = d.getHours() * 60 + d.getMinutes();
  const toMin = (hhmm) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
    if (!m) return null;
    const hh = Number(m[1]);
    const mi = Number(m[2]);
    if (hh < 0 || hh > 23 || mi < 0 || mi > 59) return null;
    return hh * 60 + mi;
  };

  let nextOpenAtMs = null;
  for (const w of valid) {
    const s = toMin(w.start);
    const e = toMin(w.end);
    if (s === null || e === null) continue;
    const dayStart = startOfDayMs(nowMs);
    if (s <= e) {
      if (curMin >= s && curMin < e) return { ok: true };
      if (curMin < s) {
        const at = dayStart + s * 60000;
        if (nextOpenAtMs === null || at < nextOpenAtMs) nextOpenAtMs = at;
      } else {
        const at = dayStart + 24 * 3600000 + s * 60000;
        if (nextOpenAtMs === null || at < nextOpenAtMs) nextOpenAtMs = at;
      }
    } else {
      if (curMin >= s || curMin < e) return { ok: true };
      const at = dayStart + s * 60000;
      if (nextOpenAtMs === null || at < nextOpenAtMs) nextOpenAtMs = at;
    }
  }
  return { ok: false, nextOpenAtMs };
}

/**
 * 算出「这个 Key 现在能不能用、什么时候恢复」。
 *
 * 为什么不直接问网关的 /admin/keys：网关可能没启动，那时面板就一片空白，
 * 而用户最需要看面板的时候恰恰是网关出问题的时候。所以这里本地算一份。
 * 算法必须与 gateway.cjs 完全一致，否则会出现"面板说能用、请求被拒"。
 */
function verdictOf(k, nowMs) {
  if (k.enabled === false) {
    return { available: false, reason: 'Key 已停用', code: 403, retryAtMs: null };
  }
  if (k.expiresAt) {
    const expMs = typeof k.expiresAt === 'number' ? k.expiresAt : Date.parse(k.expiresAt);
    if (Number.isFinite(expMs) && nowMs >= expMs) {
      return { available: false, reason: 'Key 已过期', code: 403, retryAtMs: null };
    }
  }

  const hrs = checkAllowedHours(k.allowedHours, nowMs);
  if (!hrs.ok) {
    return {
      available: false,
      reason: '不在允许时段内',
      code: 403,
      retryAtMs: hrs.nextOpenAtMs || null,
    };
  }

  const used = k.used || {};
  const today = new Date(nowMs).toDateString();
  const dayUsed = used.day === today ? used : { credits: 0, requests: 0, tokens: 0 };
  const hour = hourBucketOf(used, nowMs);
  const nextHourMs = hour.atMs + 3600000;
  const nextDayMs = startOfDayMs(nowMs) + 86400000;
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

  const checks = [
    ['creditTotal', used.creditsTotal, null, '总积分额度已用完'],
    ['creditPerHour', hour.credits, nextHourMs, '本小时积分额度已用完'],
    ['creditPerDay', dayUsed.credits, nextDayMs, '今日积分额度已用完'],
    ['requestsTotal', used.requestsTotal, null, '总请求额度已用完'],
    ['requestsPerHour', hour.requests, nextHourMs, '本小时请求额度已用完'],
    ['requestsPerDay', dayUsed.requests, nextDayMs, '今日请求额度已用完'],
    ['tokensTotal', used.tokensTotal, null, '总 token 额度已用完'],
    ['tokensPerHour', hour.tokens, nextHourMs, '本小时 token 额度已用完'],
    ['tokensPerDay', dayUsed.tokens, nextDayMs, '今日 token 额度已用完'],
  ];

  for (const [field, got, retryAtMs, label] of checks) {
    const limit = k[field];
    if (typeof limit === 'number' && (got || 0) >= limit) {
      return {
        available: false,
        reason: `${label}（${r2(got)}/${limit}）`,
        code: 429,
        retryAtMs,
      };
    }
  }

  return { available: true };
}

/**
 * 本机的局域网 IPv4 地址，供生成客户端配置用。
 *
 * 为什么必须由 Host 提供、不能在浏览器里算：
 * DSH 的页面可能跑在打包环境里（window.location.hostname 会是 "app"
 * 之类的假主机名，甚至不是 IP），拿它拼出来的 Base URL 用户根本连不上。
 * Host 侧是真实的 DSH 进程，os.networkInterfaces() 拿到的才是本机真实网卡 IP。
 *
 * 排序偏好：192.168.* > 10.* > 172.16-31.* > 其他，并排除虚拟网卡常见的
 * 192.168.137.1（Windows 热点共享用的固定地址，不是真实对外网段）。
 */
function lanAddresses() {
  const out = [];
  try {
    const ifaces = os.networkInterfaces();
    for (const [name, list] of Object.entries(ifaces)) {
      for (const info of list || []) {
        if (!info || info.family !== 'IPv4' || info.internal) continue;
        const ip = info.address;
        if (ip.startsWith('169.254.')) continue; // 链路本地，不可路由
        out.push({ ip, iface: name });
      }
    }
  } catch {
    /* 拿不到就返回空，上层会退回 127.0.0.1 */
  }
  // 打分：越像「真正的局域网网段」越靠前；热点共享地址降权
  const score = (o) => {
    let s = 0;
    if (o.ip.startsWith('192.168.')) s += 30;
    else if (o.ip.startsWith('10.')) s += 20;
    else if (/^172\.(1[6-9]|2\d|3[01])\./.test(o.ip)) s += 10;
    if (o.ip === '192.168.137.1') s -= 40; // 热点共享固定地址，通常不是用户要的
    if (o.ip.endsWith('.1')) s -= 5; // x.x.x.1 常是网关/内网段头，优先度略低
    return s;
  };
  out.sort((a, b) => score(b) - score(a));
  return out;
}

export function apply(ctx, config) {
  const dshHome =
    (typeof ctx.get === 'function' ? ctx.get('dshHome') : undefined) ??
    process.env.DSH_HOME ??
    path.join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh');
  const gatewayRoot = path.join(dshHome, 'workbuddy-gateway');
  const keysPath = path.join(gatewayRoot, 'keys.json');
  const configPath = path.join(gatewayRoot, 'config.json');

  const ensureOrigin = (req) => {
    const origin = req.headers.origin;
    return origin === undefined || origin.startsWith('http://127.0.0.1') || origin.startsWith('http://localhost');
  };

  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  };

  const readBody = (req) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });

  /** 列表：返回 Key 和可选模型清单，卡片一次拿全。 */
  const disposeList = ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_LIST,
    handler: async (req, res) => {
      if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' });
      if (!ensureOrigin(req)) return json(res, 403, { error: 'origin-not-trusted' });

      const doc = readJSON(keysPath, { keys: [] });
      const cfg = readJSON(configPath, {});
      const nowMs = Date.now();

      const keys = (Array.isArray(doc.keys) ? doc.keys : []).map((k) => ({
        key: k.key,
        name: k.name || '',
        enabled: k.enabled !== false,
        expiresAt: k.expiresAt ?? null,
        allowedHours: k.allowedHours ?? null,
        creditPerHour: k.creditPerHour ?? null,
        creditPerDay: k.creditPerDay ?? null,
        creditTotal: k.creditTotal ?? null,
        requestsPerHour: k.requestsPerHour ?? null,
        requestsPerDay: k.requestsPerDay ?? null,
        requestsTotal: k.requestsTotal ?? null,
        tokensPerHour: k.tokensPerHour ?? null,
        tokensPerDay: k.tokensPerDay ?? null,
        tokensTotal: k.tokensTotal ?? null,
        allowedModels: k.allowedModels ?? null,
        defaultModel: k.defaultModel ?? null,
        used: k.used ?? null,
        // 面板自己算一遍，网关没起也能显示状态
        status: verdictOf(k, nowMs),
      }));

      json(res, 200, {
        ok: true,
        keys,
        // 到期的限时免费模型不再出现：留在这里用户还能勾进白名单，
        // 勾了也只会被网关拒掉，不如一开始就不给选。
        models: displayModels(cfg, nowMs).map((m) => ({
          id: m.id,
          name: m.name,
          creditMultiplier: m.creditMultiplier ?? null,
          contextWindow: m.contextWindow ?? null,
          maxTokens: m.maxTokens ?? null,
          supportsImages: m.supportsImages === true,
          reasoningEfforts: Array.isArray(m.reasoningEfforts) ? m.reasoningEfforts : [],
        })),
        gateway: {
          filesExist: fs.existsSync(keysPath),
          root: gatewayRoot,
          port: cfg.port ?? 8787,
          host: cfg.host ?? '0.0.0.0',
          // 真实局域网 IP 列表（已排序，第一个最适合给客户端用），
          // 浏览器侧不能自己算——页面可能跑在 "app" 这种假主机名下。
          lanIps: lanAddresses(),
        },
        nowMs,
      });
    },
  });

  /** 保存：有 key 就更新，没有就生成一个新的。 */
  const disposeSave = ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_SAVE,
    handler: async (req, res) => {
      if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
      if (!ensureOrigin(req)) return json(res, 403, { error: 'origin-not-trusted' });

      let body;
      try {
        body = JSON.parse(await readBody(req));
      } catch {
        return json(res, 400, { error: 'body must be JSON' });
      }
      if (!body || typeof body !== 'object') return json(res, 400, { error: 'body must be an object' });

      const hours = normalizeHours(body.allowedHours);
      if (!hours.ok) return json(res, 400, { error: hours.error });

      // 模型白名单也要校验：不存在的模型 id 存进去只会让用户调不通
      let allowedModels = null;
      if (Array.isArray(body.allowedModels) && body.allowedModels.length > 0) {
        const cfg = readJSON(configPath, {});
        // 两种「不认」要分开处理：
        //   · 配置里根本没有这个 id → 用户填错了，400 让他改
        //   · 配置里有但已过期（限时免费结束）→ 悄悄从白名单摘掉，不拦保存。
        //     否则用户只想改个备注，却被一条到期记录挡住，是另一种脾气不好的设计。
        const all = new Set((Array.isArray(cfg.models) ? cfg.models : []).map((m) => m.id));
        const live = new Set(availableModels(cfg, Date.now()).map((m) => m.id));
        const bad = body.allowedModels.filter((id) => !all.has(id));
        if (bad.length > 0) return json(res, 400, { error: `未知模型：${bad.join(', ')}` });
        allowedModels = body.allowedModels.filter((id) => live.has(id));
      }

      const doc = readJSON(keysPath, { keys: [] });
      const list = Array.isArray(doc.keys) ? doc.keys : [];
      const isNew = !body.key;
      const keyValue = body.key || `sk-wb-${crypto.randomBytes(24).toString('base64url')}`;

      const existing = list.find((k) => k.key === keyValue);
      // 新建时 used 从零开始；更新时保留原有用量（不能因为改个备注就把用量清零）
      const used = existing ? existing.used ?? null : null;

      const next = {
        key: keyValue,
        name: typeof body.name === 'string' ? body.name : existing?.name || '',
        enabled: body.enabled !== false,
        expiresAt: body.expiresAt === null || body.expiresAt === '' ? null : body.expiresAt ?? null,
        allowedHours: hours.value,
        creditPerHour: numOrNull(body.creditPerHour),
        creditPerDay: numOrNull(body.creditPerDay),
        creditTotal: numOrNull(body.creditTotal),
        requestsPerHour: numOrNull(body.requestsPerHour),
        requestsPerDay: numOrNull(body.requestsPerDay),
        requestsTotal: numOrNull(body.requestsTotal),
        tokensPerHour: numOrNull(body.tokensPerHour),
        tokensPerDay: numOrNull(body.tokensPerDay),
        tokensTotal: numOrNull(body.tokensTotal),
        allowedModels,
        defaultModel: body.defaultModel || null,
        used,
      };

      if (existing) {
        const idx = list.indexOf(existing);
        list[idx] = next;
      } else {
        list.push(next);
      }

      fs.mkdirSync(gatewayRoot, { recursive: true });
      writeJSONAtomic(keysPath, Object.assign({}, doc, { keys: list }));
      json(res, 200, { ok: true, key: keyValue, created: isNew });
    },
  });

  const disposeDelete = ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_DELETE,
    handler: async (req, res) => {
      if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
      if (!ensureOrigin(req)) return json(res, 403, { error: 'origin-not-trusted' });

      let body;
      try {
        body = JSON.parse(await readBody(req));
      } catch {
        return json(res, 400, { error: 'body must be JSON' });
      }
      const doc = readJSON(keysPath, { keys: [] });
      const before = Array.isArray(doc.keys) ? doc.keys.length : 0;
      doc.keys = (Array.isArray(doc.keys) ? doc.keys : []).filter((k) => k.key !== body.key);
      writeJSONAtomic(keysPath, doc);
      json(res, 200, { ok: true, removed: before - doc.keys.length });
    },
  });

  const disposeModels = ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_MODELS,
    handler: async (req, res) => {
      if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' });
      if (!ensureOrigin(req)) return json(res, 403, { error: 'origin-not-trusted' });
      const cfg = readJSON(configPath, {});
      json(res, 200, {
        ok: true,
        models: displayModels(cfg, Date.now()),
        defaultModel: cfg.defaultModel ?? null,
      });
    },
  });

  /** 网关进程是否活着（卡片顶部显示状态用）。 */
  const disposeStatus = ctx.webServer.register({
    kind: 'exact',
    path: ROUTE_STATUS,
    handler: async (req, res) => {
      if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' });
      if (!ensureOrigin(req)) return json(res, 403, { error: 'origin-not-trusted' });

      const cfg = readJSON(configPath, {});
      const port = cfg.port ?? 8787;
      const host = cfg.host ?? '0.0.0.0';
      let alive = false;
      let accounts = 0;
      try {
        const ctl = AbortSignal.timeout(3000);
        const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: ctl });
        if (r.ok) {
          const j = await r.json().catch(() => ({}));
          alive = true;
          accounts = typeof j.accounts === 'number' ? j.accounts : 0;
        }
      } catch {
        /* 网关没起就是 false */
      }
      json(res, 200, { ok: true, alive, accounts, port, host, filesExist: fs.existsSync(keysPath) });
    },
  });

  ctx.effect(() => () => {
    disposeList?.();
    disposeSave?.();
    disposeDelete?.();
    disposeModels?.();
    disposeStatus?.();
  });
}
