'use strict';

/**
 * 川军战报 · Dota 2 录像 AI 复盘
 * 零依赖 Node 服务：静态站点 + OpenDota 代理 + 录像上传 + DeepSeek 流式分析
 */

const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');
const TMP_DIR = path.join(os.tmpdir(), 'chuanjun-replays');
const MAX_UPLOAD = 512 * 1024 * 1024; // 512MB

const AI_BASE_URL = (process.env.AI_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, '');
const AI_MODEL = process.env.AI_MODEL || 'deepseek-v4.1-flash';
const AI_API_KEY = process.env.AI_API_KEY || '';
const MOCK_AI = process.env.MOCK_AI === '1';

const CACHE = new Map();
const CACHE_TTL = {
  bootstrap: 6 * 60 * 60 * 1000,
  match: 3 * 60 * 1000,
};

function cacheGet(key) {
  const hit = CACHE.get(key);
  if (!hit) return null;
  if (Date.now() > hit.exp) {
    CACHE.delete(key);
    return null;
  }
  return hit.value;
}
function cacheSet(key, value, ttl) {
  CACHE.set(key, { value, exp: Date.now() + ttl });
}

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
  });
  res.end(body);
}

async function fetchJson(url, timeout = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const r = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'user-agent': 'chuanjun-review/1.0', accept: 'application/json' },
    });
    if (!r.ok) throw new Error(`上游返回 ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* 静态资源                                                            */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

async function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/') rel = '/index.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    return json(res, 403, { error: '禁止访问' });
  }
  try {
    const stat = await fsp.stat(filePath);
    if (stat.isDirectory()) return json(res, 404, { error: '未找到' });
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
    });
    fs.createReadStream(filePath).pipe(res);
  } catch {
    // SPA 回退
    try {
      const html = await fsp.readFile(path.join(PUBLIC_DIR, 'index.html'));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
      res.end(html);
    } catch {
      json(res, 404, { error: '未找到页面' });
    }
  }
}

/* ------------------------------------------------------------------ */
/* 基础数据（英雄 / 物品）                                              */
/* ------------------------------------------------------------------ */

async function getBootstrap() {
  const cached = cacheGet('bootstrap');
  if (cached) return cached;

  const base = {
    heroes: [],
    items: {},
    model: AI_MODEL,
    aiConfigured: Boolean(AI_API_KEY) || MOCK_AI,
    updatedAt: new Date().toISOString(),
  };

  const [heroRes, itemRes, zhRes, itemZhRes] = await Promise.allSettled([
    fetchJson('https://api.opendota.com/api/heroes'),
    fetchJson('https://raw.githubusercontent.com/odota/dotaconstants/master/build/item_ids.json'),
    fetchJson('https://www.dota2.com/datafeed/herolist?language=schinese', 12000),
    fetchJson('https://www.dota2.com/datafeed/itemlist?language=schinese', 12000),
  ]);

  const itemZh = {};
  if (itemZhRes.status === 'fulfilled') {
    try {
      for (const it of itemZhRes.value.result.data.itemabilities) itemZh[it.id] = it.name_loc;
    } catch { /* ignore */ }
  }

  const zh = {};
  if (zhRes.status === 'fulfilled') {
    try {
      for (const h of zhRes.value.result.data.heroes) zh[h.id] = h.name_loc;
    } catch { /* ignore */ }
  }

  if (heroRes.status === 'fulfilled' && Array.isArray(heroRes.value)) {
    base.heroes = heroRes.value.map((h) => ({
      id: h.id,
      name: h.name,
      en: h.localized_name,
      zh: zh[h.id] || h.localized_name,
      img: `https://cdn.cloudflare.steamstatic.com/apps/dota2/images/dota_react/heroes/${h.name.replace('npc_dota_hero_', '')}.png`,
    }));
  }

  const itemDisplay = { ...itemZh };
  if (!Object.keys(itemDisplay).length) {
    // Valve 中文列表不可用时，退回 dotaconstants 的英文展示名
    try {
      const itemsJson = await fetchJson('https://raw.githubusercontent.com/odota/dotaconstants/master/build/items.json', 15000);
      for (const v of Object.values(itemsJson)) {
        if (v && v.id != null && v.dname) itemDisplay[v.id] = v.dname;
      }
    } catch { /* ignore */ }
  }

  if (itemRes.status === 'fulfilled' && itemRes.value) {
    const raw = itemRes.value;
    const out = {};
    for (const [id, name] of Object.entries(raw)) {
      if (!name || name.startsWith('recipe_')) continue;
      out[id] = {
        name: itemDisplay[id] || name,
        slug: name,
        img: `https://cdn.cloudflare.steamstatic.com/apps/dota2/images/dota_react/items/${name}.png`,
      };
    }
    base.items = out;
  }

  const zhOk = Object.keys(zh).length > 0 && Object.keys(itemZh).length > 0;
  if (base.heroes.length) cacheSet('bootstrap', base, zhOk ? CACHE_TTL.bootstrap : 5 * 60 * 1000);
  return base;
}

/* ------------------------------------------------------------------ */
/* 录像文件                                                            */
/* ------------------------------------------------------------------ */

function readVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const b = buf[pos++];
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { value: result, next: pos };
    shift += 7n;
    if (shift > 63n) break;
  }
  return null;
}

/** 尽力解析 Source 2 录像头（CDemoFileHeader），失败不影响主流程 */
function parseDemoHeader(buf) {
  const meta = { magic: null, magicOk: false, map: null, build: null, server: null, game: null, startTime: null };
  if (buf.length < 16) return meta;
  const magic = buf.subarray(0, 8).toString('latin1').replace(/\0/g, '');
  meta.magic = magic;
  meta.magicOk = magic.startsWith('PBDEMS');
  if (!meta.magicOk) return meta;

  const size = readVarint(buf, 8);
  if (!size) return meta;
  const start = size.next;
  const len = Number(size.value);
  if (!Number.isFinite(len) || len <= 0 || start + len > buf.length) return meta;

  // 极简 protobuf 解析
  let pos = start;
  const end = start + len;
  const strings = [];
  const ints = [];
  while (pos < end) {
    const key = readVarint(buf, pos);
    if (!key) break;
    pos = key.next;
    const field = Number(key.value >> 3n);
    const wire = Number(key.value & 7n);
    if (wire === 0) {
      const v = readVarint(buf, pos);
      if (!v) break;
      pos = v.next;
      ints.push([field, Number(v.value)]);
    } else if (wire === 2) {
      const l = readVarint(buf, pos);
      if (!l) break;
      pos = l.next;
      const n = Number(l.value);
      if (!Number.isFinite(n) || n < 0 || pos + n > end) break;
      strings.push([field, buf.subarray(pos, pos + n).toString('utf8')]);
      pos += n;
    } else if (wire === 1) {
      pos += 8;
    } else if (wire === 5) {
      pos += 4;
    } else {
      break;
    }
  }

  const byField = new Map(strings);
  meta.map = byField.get(5) || null;
  meta.server = byField.get(3) || null;
  const intMap = new Map(ints);
  meta.build = intMap.get(13) || null;
  meta.game = intMap.get(14) || null;
  meta.startTime = intMap.get(15) || null;

  // 兜底启发式
  if (!meta.map) {
    const cand = strings.map(([, s]) => s).find((s) => /^[a-z0-9_]{3,32}$/.test(s) && /(dota|map|start|hero)/i.test(s));
    if (cand) meta.map = cand;
  }
  return meta;
}

async function handleUpload(req, res) {
  let filename = 'replay.dem';
  try {
    filename = decodeURIComponent(String(req.headers['x-filename'] || 'replay.dem'));
  } catch {
    /* 非法编码时使用默认名 */
  }
  filename = filename.replace(/[^\w.\-\u4e00-\u9fa5]/g, '_').slice(0, 120);
  if (!/\.dem$/i.test(filename)) {
    return json(res, 400, { error: '只支持 .dem 录像文件（Dota 2 回放）' });
  }
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > MAX_UPLOAD) return json(res, 413, { error: '文件太大（上限 512MB）' });

  await fsp.mkdir(TMP_DIR, { recursive: true });
  const token = crypto.randomBytes(9).toString('hex');
  const filePath = path.join(TMP_DIR, token + '.dem');
  const hash = crypto.createHash('sha1');
  let total = 0;
  let head = Buffer.alloc(0);

  await new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(filePath);
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_UPLOAD) {
        req.destroy();
        ws.destroy();
        reject(new Error('文件超过 512MB 上限'));
        return;
      }
      if (head.length < 65536) head = Buffer.concat([head, chunk]).subarray(0, 65536);
      hash.update(chunk);
      if (!ws.write(chunk)) req.pause();
    });
    ws.on('drain', () => req.resume());
    req.on('end', () => {
      ws.end(() => resolve());
    });
    req.on('error', reject);
    ws.on('error', reject);
  });

  const header = parseDemoHeader(head);
  const nameMatch = filename.match(/^(\d{6,16})\.dem$/i);
  const matchIdFromName = nameMatch ? nameMatch[1] : null;
  const sha1 = hash.digest('hex');

  cacheSet('replay:' + token, { filePath, filename, sha1, size: total, header }, 6 * 60 * 60 * 1000);

  json(res, 200, {
    token,
    filename,
    size: total,
    sha1,
    header,
    matchIdFromName,
    hint: matchIdFromName
      ? null
      : '未能从文件名识别比赛 ID。Dota 2 回放通常以比赛 ID 命名（例如 9111965774.dem），也可以手动填写。',
  });
}

function handleReplayFile(req, res, token) {
  if (!/^[a-f0-9]{18}$/.test(token)) return json(res, 400, { error: '无效的录像标识' });
  const meta = cacheGet('replay:' + token);
  if (!meta) return json(res, 404, { error: '录像已过期，请重新上传' });
  const stat = fs.statSync(meta.filePath);
  const safeName = String(meta.filename).replace(/[^\w.\-]/g, '_');
  res.writeHead(200, {
    'content-type': 'application/octet-stream',
    'content-length': stat.size,
    'content-disposition': `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(meta.filename)}`,
  });
  fs.createReadStream(meta.filePath).pipe(res);
}

/* ------------------------------------------------------------------ */
/* 比赛数据                                                            */
/* ------------------------------------------------------------------ */

async function handleMatch(res, id) {
  if (!/^\d{6,16}$/.test(id)) return json(res, 400, { error: '比赛 ID 格式不正确' });
  const key = 'match:' + id;
  const cached = cacheGet(key);
  if (cached) return json(res, 200, cached);
  try {
    const data = await fetchJson(`https://api.opendota.com/api/matches/${id}`, 20000);
    cacheSet(key, data, CACHE_TTL.match);
    json(res, 200, data);
  } catch (e) {
    json(res, 502, { error: '获取比赛数据失败：' + e.message });
  }
}

/* ------------------------------------------------------------------ */
/* 分析                                                                */
/* ------------------------------------------------------------------ */

const GAME_MODES = {
  0: '未知', 1: '全阵营选择', 2: '队长模式', 3: '随机征召', 4: '单一征召', 5: '全随机',
  11: '随机技能', 12: '教程', 13: '教程', 14: '教程', 15: '自定义', 16: '队长征召',
  18: '技能征召', 19: '事件', 20: '全阵营随机', 21: '新手', 22: '天梯全阵营选择',
  23: '加速模式', 24: '教程', 25: '事件',
};

const LOBBY_TYPES = {
  0: '普通', 1: '练习', 2: '锦标赛', 3: '教程', 4: '合作', 5: '团队匹配', 6: '联赛',
  7: '天梯', 8: '教程', 9: '教程',
};

const OBJ_TEXT = {
  building_kill: '摧毁建筑',
  CHAT_MESSAGE_FIRSTBLOOD: '一血',
  CHAT_MESSAGE_COURIER_LOST: '信使阵亡',
  CHAT_MESSAGE_AEGIS: '拾取不朽盾',
  roshan_kill: '击杀肉山',
  aegis_picked_up: '拾取不朽盾',
  aegis_denied: '抢盾失败',
  CHAT_MESSAGE_AEGIS_GIVEN: '赠送不朽盾',
};

function fmtTime(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function heroName(list, id) {
  const h = list.find((x) => x.id === id);
  return h ? h.zh || h.en : `英雄#${id}`;
}

function buildContext(match, replay, bootstrap) {
  const heroes = bootstrap.heroes || [];
  const items = bootstrap.items || {};
  const players = Array.isArray(match.players) ? match.players : [];
  const rad = players.filter((p) => p.isRadiant || p.player_slot < 128);
  const dire = players.filter((p) => !(p.isRadiant || p.player_slot < 128));

  const lines = [];
  const win = match.radiant_win ? '天辉' : '夜魇';
  lines.push('## 比赛数据（来自 OpenDota 解析）');
  lines.push(`- 比赛 ID：${match.match_id}`);
  lines.push(`- 开始时间：${new Date((match.start_time || 0) * 1000).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}`);
  lines.push(`- 时长：${fmtTime(match.duration)}　比分：天辉 ${match.radiant_score ?? '?'} : ${match.dire_score ?? '?'} 夜魇　获胜方：${win}`);
  lines.push(`- 模式：${GAME_MODES[match.game_mode] || match.game_mode || '未知'}　大厅：${LOBBY_TYPES[match.lobby_type] || match.lobby_type || '未知'}`);
  if (match.patch) lines.push(`- 版本号（patch id）：${match.patch}`);
  if (replay && replay.header) {
    const h = replay.header;
    lines.push(`- 录像文件：${replay.filename || '未知'}（${(replay.size / 1024 / 1024).toFixed(1)} MB）${h.map ? '　地图：' + h.map : ''}${h.build ? '　客户端 build：' + h.build : ''}`);
  }

  const fmtTeam = (name, arr) => {
    lines.push('');
    lines.push(`### ${name}`);
    for (const p of arr) {
      const itemsArr = [p.item_0, p.item_1, p.item_2, p.item_3, p.item_4, p.item_5, p.item_neutral]
        .filter(Boolean)
        .map((id) => (items[String(id)] ? items[String(id)].name : ''));
      const LANE_ROLE = { 1: '优势路', 2: '中路', 3: '劣势路', 4: '野区' };
      const lane = p.lane_role ? (LANE_ROLE[p.lane_role] || `分路${p.lane_role}`) : '';
      lines.push(
        `- ${heroName(heroes, p.hero_id)}（${p.personaname || '匿名'}）：` +
        `${p.kills || 0}/${p.deaths || 0}/${p.assists || 0}，等级${p.level || '?'}，` +
        `GPM ${p.gold_per_min || 0}，XPM ${p.xp_per_min || 0}，补刀 ${p.last_hits || 0}/${p.denies || 0}，` +
        `正补经济 ${p.net_worth || 0}，英雄伤害 ${p.hero_damage || 0}，建筑伤害 ${p.tower_damage || 0}，治疗 ${p.hero_healing || 0}` +
        (lane ? `，${lane}` : '') +
        (itemsArr.length ? `，装备：${itemsArr.join('、')}` : '')
      );
    }
  };
  fmtTeam('天辉（Radiant）', rad);
  fmtTeam('夜魇（Dire）', dire);

  const goldAdv = Array.isArray(match.radiant_gold_adv) ? match.radiant_gold_adv : [];
  if (goldAdv.length > 3) {
    const marks = [5, 10, 15, 20, 25, 30, 40, 50].filter((m) => m < goldAdv.length);
    lines.push('');
    lines.push('### 经济曲线（天辉 − 夜魇，单位金币）');
    lines.push('- ' + marks.map((m) => `${m}分钟 ${goldAdv[m] > 0 ? '+' : ''}${goldAdv[m]}`).join('，'));
    const maxR = Math.max(...goldAdv);
    const maxD = Math.min(...goldAdv);
    lines.push(`- 天辉最大领先 ${maxR}，夜魇最大领先 ${Math.abs(maxD)}`);
  }

  const picks = Array.isArray(match.picks_bans) ? match.picks_bans : [];
  if (picks.length) {
    lines.push('');
    lines.push('### BP 顺序');
    for (const pb of picks) {
      lines.push(`- ${pb.is_pick ? '选人' : '禁用'}：${heroName(heroes, pb.hero_id)}（${pb.team === 0 ? '天辉' : '夜魇'}）`);
    }
  }

  const objectives = Array.isArray(match.objectives) ? match.objectives : [];
  if (objectives.length) {
    lines.push('');
    lines.push('### 关键事件时间线');
    const relevant = objectives
      .filter((o) => ['building_kill', 'roshan_kill', 'CHAT_MESSAGE_FIRSTBLOOD', 'CHAT_MESSAGE_AEGIS', 'aegis_picked_up', 'CHAT_MESSAGE_COURIER_LOST'].includes(o.type))
      .slice(0, 40);
    for (const o of relevant) {
      const t = fmtTime(o.time);
      if (o.type === 'building_kill') {
        const k = String(o.key || '');
        const side = k.includes('badguys') ? '夜魇建筑' : k.includes('goodguys') ? '天辉建筑' : '建筑';
        const tier = (k.match(/tower(\d)/) || [])[1];
        const kind = k.includes('rax') ? '兵营' : k.includes('tower') ? `防御塔${tier || ''}` : '建筑';
        lines.push(`- ${t}：${side}的${kind}被摧毁（${k}）`);
      } else if (o.type === 'roshan_kill') {
        lines.push(`- ${t}：肉山被击杀`);
      } else {
        lines.push(`- ${t}：${OBJ_TEXT[o.type] || o.type}`);
      }
    }
  }

  const tf = Array.isArray(match.teamfights) ? match.teamfights : [];
  if (tf.length) {
    lines.push('');
    lines.push('### 团战');
    const fights = tf.map((f, i) => {
      const deaths = Array.isArray(f.deaths) ? f.deaths : [];
      const radDeaths = deaths.slice(0, 5).reduce((a, b) => a + (b || 0), 0);
      const direDeaths = deaths.slice(5, 10).reduce((a, b) => a + (b || 0), 0);
      return { i: i + 1, start: f.start, end: f.end, radDeaths, direDeaths };
    });
    for (const f of fights.slice(0, 10)) {
      lines.push(`- 第${f.i}波 ${fmtTime(f.start)}–${fmtTime(f.end)}：天辉阵亡 ${f.radDeaths}，夜魇阵亡 ${f.direDeaths}`);
    }
  }

  if (match.od_data && match.od_data.has_parsed) {
    lines.push('');
    lines.push('（该场次已由 OpenDota 完整解析，含有分路与团战数据。）');
  }
  return lines.join('\n');
}

const DEPTH = {
  quick: { label: '快速', words: 700, tokens: 1800, sections: '4 个小节' },
  standard: { label: '标准', words: 1400, tokens: 3600, sections: '6 个小节' },
  deep: { label: '深度', words: 2400, tokens: 6000, sections: '8 个小节' },
};

function buildMessages({ match, replay, depth, question, history }, bootstrap) {
  const d = DEPTH[depth] || DEPTH.standard;
  const context = buildContext(match, replay, bootstrap);

  const system = [
    '你是一位资深的 Dota 2 教练兼数据分析师，擅长把一场比赛的客观数据翻译成可执行的复盘结论。',
    '你只依据用户提供的比赛数据说话；数据缺失时明确说明“数据未提供”，绝不编造英雄、装备、时间点或选手行为。',
    '语言：简体中文。语气：专业、直接、像赛后复盘会议，不空泛吹捧。',
    '输出使用 Markdown：二级标题、要点列表、必要的加粗数字。不要输出代码块，不要输出表格。',
    `篇幅约 ${d.words} 字，${d.sections}。`,
    '结构要求：',
    '1. 「一句话结论」：谁赢、赢在哪、如果重来一次最该改什么。',
    '2. 「阵容与分路」：双方阵容的强势期、开团/反手、推塔与带线能力；若有 BP 顺序与分路数据则一并点评对线匹配。',
    '3. 「对线与前中期」：结合补刀、等级、KDA、一血与首塔时间，指出哪一路裂开、为什么。',
    '4. 「关键转折」：用给定的时间线事件（塔、肉山、团战）和经济曲线复盘 2–3 个转折点，说明决策得失；引用具体分钟数。',
    '5. 「经济与出装」：比较核心位 GPM/正补/净经济，点评关键装备是否匹配局势。',
    '6. 「双方改进建议」：天辉 2–3 条、夜魇 2–3 条，必须具体到“谁、什么时间、做什么”。',
    '7. 「本场 MVP」：给出人选与理由（用数据支撑）。',
    '8. 深度模式下，额外给每个位置一句点评。',
  ].join('\n');

  const user = [context, '', `请按「${d.label}」深度完成复盘。`].join('\n');

  const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
  if (Array.isArray(history)) {
    for (const m of history.slice(-6)) {
      if (m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') {
        messages.push({ role: m.role, content: m.content.slice(0, 4000) });
      }
    }
  }
  if (question) {
    messages.push({ role: 'user', content: `基于上面这场比赛的复盘，回答这个问题：${question}` });
  }
  return messages;
}

function sse(res, obj) {
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}

async function handleAnalyze(req, res, body) {
  const { matchId, match: clientMatch, replay, depth, question, history, config } = body;
  const bootstrap = await getBootstrap();

  let match = clientMatch;
  if (!match && matchId) {
    const cached = cacheGet('match:' + matchId);
    if (cached) match = cached;
    else {
      try {
        match = await fetchJson(`https://api.opendota.com/api/matches/${matchId}`, 20000);
      } catch (e) {
        return json(res, 502, { error: '获取比赛数据失败：' + e.message });
      }
    }
  }
  if (!match || !Array.isArray(match.players) || match.players.length < 2) {
    return json(res, 400, { error: '缺少可分析的比赛数据，请先加载一场已解析的比赛' });
  }

  const apiKey = (config && config.apiKey) || AI_API_KEY;
  const baseUrl = ((config && config.baseUrl) || AI_BASE_URL).replace(/\/+$/, '');
  const model = (config && config.model) || AI_MODEL;

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    'access-control-allow-origin': '*',
  });
  res.write(': connected\n\n');

  if (!apiKey) {
    if (!MOCK_AI) {
      sse(res, { type: 'error', message: '服务端未配置 AI 密钥。请在右上角“设置”里填写，或在 Render 配置 AI_API_KEY。' });
      res.end();
      return;
    }
    const text = mockAnalysis(match, bootstrap);
    for (let i = 0; i < text.length; i += 24) {
      sse(res, { type: 'delta', text: text.slice(i, i + 24) });
      await new Promise((r) => setTimeout(r, 12));
    }
    sse(res, { type: 'done', model: 'mock' });
    res.end();
    return;
  }

  const messages = buildMessages({ match, replay, depth, question, history }, bootstrap);

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 180000);
  res.on('close', () => ctrl.abort());

  try {
    const upstream = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        temperature: 0.6,
        max_tokens: (DEPTH[depth] || DEPTH.standard).tokens,
      }),
    });

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => '');
      sse(res, { type: 'error', message: `模型接口返回 ${upstream.status}：${errText.slice(0, 300)}` });
      res.end();
      return;
    }

    const ctype = upstream.headers.get('content-type') || '';
    if (!ctype.includes('text/event-stream')) {
      // 兼容不支持流式的服务商
      const data = await upstream.json().catch(() => ({}));
      const content = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
      sse(res, { type: 'start', model });
      if (content) sse(res, { type: 'delta', text: content });
      sse(res, { type: 'done', model });
      res.end();
      return;
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    sse(res, { type: 'start', model });

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        for (const line of chunk.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try {
            const obj = JSON.parse(payload);
            const delta = obj.choices && obj.choices[0] && obj.choices[0].delta;
            if (!delta) continue;
            if (delta.reasoning_content) sse(res, { type: 'reasoning', text: delta.reasoning_content });
            if (delta.content) sse(res, { type: 'delta', text: delta.content });
          } catch { /* 忽略不完整分片 */ }
        }
      }
    }
    sse(res, { type: 'done', model });
  } catch (e) {
    if (e.name !== 'AbortError') sse(res, { type: 'error', message: '分析中断：' + e.message });
  } finally {
    clearTimeout(timer);
    res.end();
  }
}

function mockAnalysis(match, bootstrap) {
  const heroes = bootstrap.heroes || [];
  const players = match.players || [];
  const rad = players.filter((p) => p.isRadiant || p.player_slot < 128);
  const dire = players.filter((p) => !(p.isRadiant || p.player_slot < 128));
  const best = [...players].sort((a, b) => (b.gold_per_min || 0) - (a.gold_per_min || 0))[0];
  return `## 一句话结论
这是一场典型的“前中期节奏 vs 后期容错”的对抗，${match.radiant_win ? '天辉' : '夜魇'}把优势转化成了地图控制。若重来一次，落后方最该改的是 **第一座外塔掉之前的资源交换**，而不是后期的一波团。

## 阵容与分路
- 天辉：${rad.map((p) => heroName(heroes, p.hero_id)).join('、')}
- 夜魇：${dire.map((p) => heroName(heroes, p.hero_id)).join('、')}
- 双方都有明确的先手点与反手点，胜负手在于谁先把对方的核心逼到不能舒服补经济的位置。

## 对线与前中期
- 一血与首塔的时间决定了前 10 分钟的主动权；落后方在这段时间的补刀差被滚成了装备差。
- 中路等级领先的一方更早动起来，边路的塔因此被换掉。

## 关键转折
1. 第一波肉山前后的视野布置，直接决定了地图半边野区的归属。
2. 二塔告破后，落后方被迫在高地前接团，阵型被先手撕开。

## 经济与出装
- 核心位 GPM 差距是结果不是原因，真正的差距来自 **安全补刀时间**。
- 关键装备（BKB / 跳刀 / 大鞋）如果晚 3–5 分钟，团战容错会明显下降。

## 双方改进建议
- 天辉：把优势期的视野做成“可撤退的进攻”，别为了一个人头交掉两座塔。
- 夜魇：落后时优先换边路资源，不要在没视野的河道接第一波团。

## 本场 MVP
${best ? `${heroName(heroes, best.hero_id)}（${best.personaname || '匿名'}）` : '数据不足'}：GPM ${best ? best.gold_per_min : '-'}、参战与输出都在线，是把优势兑现成胜势的关键。

> 演示文本：配置 AI_API_KEY 后即可获得真实模型复盘。`;
}

/* ------------------------------------------------------------------ */
/* 路由                                                                */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  try {
    if (req.method === 'GET' && pathname === '/api/health') {
      return json(res, 200, {
        ok: true,
        ai: Boolean(AI_API_KEY),
        model: AI_MODEL,
        mock: MOCK_AI,
      });
    }

    if (req.method === 'GET' && pathname === '/api/bootstrap') {
      const data = await getBootstrap();
      return json(res, 200, data);
    }

    if (req.method === 'GET' && pathname.startsWith('/api/match/')) {
      return handleMatch(res, pathname.split('/').pop());
    }

    if (req.method === 'POST' && pathname === '/api/replay') {
      return handleUpload(req, res);
    }

    if (req.method === 'GET' && pathname.startsWith('/api/replays/')) {
      return handleReplayFile(req, res, pathname.split('/').pop());
    }

    if (req.method === 'POST' && pathname === '/api/analyze') {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 2_000_000) throw new Error('请求体过大');
      }
      let body;
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        return json(res, 400, { error: '请求格式错误' });
      }
      return handleAnalyze(req, res, body);
    }

    if (req.method === 'POST' && pathname === '/api/test') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { /* ignore */ }
      const apiKey = (body.config && body.config.apiKey) || AI_API_KEY;
      const baseUrl = ((body.config && body.config.baseUrl) || AI_BASE_URL).replace(/\/+$/, '');
      const model = (body.config && body.config.model) || AI_MODEL;
      if (!apiKey) return json(res, 200, { ok: false, message: '未配置密钥' });
      try {
        const r = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 4 }),
        });
        const text = await r.text();
        return json(res, 200, { ok: r.ok, status: r.status, model, message: r.ok ? '连接正常' : text.slice(0, 300) });
      } catch (e) {
        return json(res, 200, { ok: false, message: e.message });
      }
    }

    if (pathname.startsWith('/api/')) {
      return json(res, 404, { error: '接口不存在' });
    }

    return serveStatic(req, res, pathname);
  } catch (e) {
    console.error('[error]', e);
    if (!res.headersSent) json(res, 500, { error: '服务器错误：' + e.message });
    else res.end();
  }
});

server.listen(PORT, () => {
  console.log(`川军战报 running: http://localhost:${PORT}`);
  console.log(`AI model: ${AI_MODEL} | configured: ${Boolean(AI_API_KEY) || MOCK_AI}`);
});
