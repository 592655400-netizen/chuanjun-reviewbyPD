'use strict';

/* 川军战报 · 前端逻辑 */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const state = {
  bootstrap: { heroes: [], items: {} },
  match: null,
  replay: null,
  depth: 'standard',
  analysis: '',
  streaming: false,
  abort: null,
  conversation: [],
  history: readJSON('chuanjun.history', []),
  settings: readJSON('chuanjun.settings', {}),
  health: null,
  bootstrapPromise: null,
};

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}
function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 配额不足时忽略 */
  }
}

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    el.style.transition = '0.3s';
    setTimeout(() => el.remove(), 320);
  }, 4200);
}

function fmtDuration(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function fmtNum(n) {
  if (n == null) return '—';
  if (n >= 10000) return (n / 1000).toFixed(0) + 'k';
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(n);
}

function fmtDate(ts) {
  if (!ts) return '—';
  return new Date(ts * 1000).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const GAME_MODES = {
  0: '未知', 1: '全阵营选择', 2: '队长模式', 3: '随机征召', 4: '单一征召', 5: '全随机',
  11: '随机技能', 12: '教程', 15: '自定义', 16: '队长征召', 18: '技能征召',
  20: '全阵营随机', 21: '新手', 22: '天梯全阵营选择', 23: '加速模式', 25: '事件',
};

function heroById(id) {
  return state.bootstrap.heroes.find((h) => h.id === id) || null;
}
function heroName(id) {
  const h = heroById(id);
  return h ? h.zh || h.en : `英雄#${id}`;
}
function itemById(id) {
  return state.bootstrap.items[String(id)] || null;
}

/* ------------------------------------------------------------------ */
/* 数据                                                                */
/* ------------------------------------------------------------------ */

async function api(path, opts = {}) {
  const res = await fetch(path, opts);
  const type = res.headers.get('content-type') || '';
  if (!type.includes('application/json')) throw new Error(`接口异常（${res.status}）`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
  return data;
}

async function loadBootstrap() {
  if (state.bootstrapPromise) return state.bootstrapPromise;
  state.bootstrapPromise = (async () => {
    try {
      const data = await api('/api/bootstrap');
      state.bootstrap = { heroes: data.heroes || [], items: data.items || {} };
      if (state.match) renderMatch();
    } catch (e) {
      console.warn('bootstrap failed', e);
      toast('英雄/物品数据加载失败，界面将使用基础样式', 'error');
    }
  })();
  return state.bootstrapPromise;
}

async function loadHealth() {
  try {
    state.health = await api('/api/health');
  } catch {
    state.health = null;
  }
  const serverKey = state.health ? state.health.ai : false;
  const configured = serverKey || Boolean(state.settings.apiKey);
  const model = state.settings.model || (state.health && state.health.model) || 'deepseek-v4.1-flash';
  $('#modelChip').textContent = model;
  $('#modelChip').classList.toggle('offline', !configured);
  $('#asideModel').textContent = model;
  $('#statModel').textContent = /v?4\.1/i.test(model) ? 'V4.1' : 'AI';
  const notice = $('#aiNotice');
  if (notice) {
    const mock = Boolean(state.health && state.health.mock);
    notice.hidden = configured && !mock;
    const text = $('#noticeText');
    if (text && mock) {
      text.textContent = '当前为演示模式：AI 输出是内置示例文本。在服务端配置 AI_API_KEY（或右上角填写密钥）后即为真实复盘。';
    }
  }
}

async function loadMatch(id) {
  const matchId = String(id || '').trim();
  if (!/^\d{6,16}$/.test(matchId)) {
    toast('比赛 ID 应为 6–16 位数字', 'error');
    return;
  }
  document.body.style.cursor = 'progress';
  try {
    if (!state.bootstrap.heroes.length) await loadBootstrap();
    const match = await api('/api/match/' + matchId);
    if (!match || !Array.isArray(match.players) || match.players.length === 0) {
      throw new Error('这场比赛没有可用的解析数据（可能尚未被 OpenDota 解析）');
    }
    if (!match.players.some((p) => (p.gold_per_min || 0) > 0)) {
      throw new Error('这场比赛还没有完整解析数据，请换一场或稍后再试');
    }
    state.match = match;
    renderMatch();
    resetAnalysis();
    $('#match').hidden = false;
    $('#analysis').hidden = false;
    $('#matchMetaNote').textContent = `比赛 ${match.match_id} · ${GAME_MODES[match.game_mode] || '模式未知'} · ${fmtDate(match.start_time)}`;
    $('#match').scrollIntoView({ behavior: 'smooth', block: 'start' });
    toast('比赛数据已加载', 'ok');
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    document.body.style.cursor = '';
  }
}

/* ------------------------------------------------------------------ */
/* 渲染：比赛                                                          */
/* ------------------------------------------------------------------ */

function playerRow(p) {
  const hero = heroById(p.hero_id);
  const items = [p.item_0, p.item_1, p.item_2, p.item_3, p.item_4, p.item_5]
    .filter(Boolean)
    .map((id) => {
      const it = itemById(id);
      return it
        ? `<span class="item-icon" title="${esc(it.name)}"><img src="${it.img}" alt="" loading="lazy" /></span>`
        : '';
    })
    .join('');

  return `
    <div class="player-row">
      <div class="hero-face">
        <img src="${hero ? hero.img : ''}" alt="${esc(hero ? hero.zh : '')}" loading="lazy" onerror="this.style.display='none'" />
        <span class="lvl">${p.level || '?'}</span>
      </div>
      <div class="player-main">
        <div class="player-top">
          <span class="player-hero">${esc(hero ? hero.zh || hero.en : '英雄#' + p.hero_id)}</span>
          <span class="player-name">${esc(p.personaname || '匿名玩家')}</span>
          <span class="player-items">${items}</span>
        </div>
        <div class="kda">
          <b class="k">${p.kills || 0}</b><span style="color:var(--muted)"> / </span><b class="d">${p.deaths || 0}</b><span style="color:var(--muted)"> / </span><b class="a">${p.assists || 0}</b>
          <span style="color:var(--muted);margin-left:8px">GPM ${p.gold_per_min || 0} · 补刀 ${p.last_hits || 0}</span>
        </div>
      </div>
      <div class="player-stats">
        <span>经济 ${fmtNum(p.net_worth)}</span>
        <span>伤害 ${fmtNum(p.hero_damage)}</span>
      </div>
    </div>`;
}

function renderMatch() {
  const m = state.match;
  if (!m) return;
  const players = m.players || [];
  const rad = players.filter((p) => p.isRadiant || p.player_slot < 128);
  const dire = players.filter((p) => !(p.isRadiant || p.player_slot < 128));

  $('#radScore').textContent = m.radiant_score ?? rad.reduce((a, p) => a + (p.kills || 0), 0);
  $('#direScore').textContent = m.dire_score ?? dire.reduce((a, p) => a + (p.kills || 0), 0);
  $('#matchDuration').textContent = fmtDuration(m.duration);
  $('#matchMode').textContent = GAME_MODES[m.game_mode] || '模式未知';
  $('#matchDate').textContent = fmtDate(m.start_time);
  $('#winTag').textContent = m.radiant_win ? '天辉获胜' : '夜魇获胜';

  $('#radTotal').textContent = `${rad.reduce((a, p) => a + (p.kills || 0), 0)} 击杀 · ${fmtNum(rad.reduce((a, p) => a + (p.net_worth || 0), 0))} 经济`;
  $('#direTotal').textContent = `${dire.reduce((a, p) => a + (p.kills || 0), 0)} 击杀 · ${fmtNum(dire.reduce((a, p) => a + (p.net_worth || 0), 0))} 经济`;
  $('#radPlayers').innerHTML = rad.map(playerRow).join('');
  $('#direPlayers').innerHTML = dire.map(playerRow).join('');

  renderObjectives(m);
}

const OBJ_LABEL = {
  roshan_kill: '击杀肉山',
  CHAT_MESSAGE_FIRSTBLOOD: '一血',
  CHAT_MESSAGE_AEGIS: '拾取不朽盾',
  aegis_picked_up: '拾取不朽盾',
  CHAT_MESSAGE_COURIER_LOST: '信使阵亡',
};

function renderObjectives(m) {
  const list = (m.objectives || []).filter((o) =>
    ['building_kill', 'roshan_kill', 'CHAT_MESSAGE_FIRSTBLOOD', 'CHAT_MESSAGE_AEGIS', 'aegis_picked_up'].includes(o.type)
  );
  if (!list.length) {
    $('#objectivesBox').hidden = true;
    return;
  }
  const cards = list.slice(0, 18).map((o) => {
    let label = OBJ_LABEL[o.type] || o.type;
    let team = '';
    if (o.type === 'building_kill') {
      const key = String(o.key || '');
      const direBuilding = key.includes('badguys');
      label = direBuilding ? '夜魇建筑被摧毁' : '天辉建筑被摧毁';
      team = direBuilding ? 'radiant' : 'dire';
    } else if (o.team === 2 || (o.player_slot != null && o.player_slot < 128)) {
      team = 'radiant';
    } else if (o.team === 3) {
      team = 'dire';
    }
    return `<div class="obj ${team}"><span class="t">${fmtDuration(o.time)}</span><span class="d">${esc(label)}</span></div>`;
  });
  $('#objTrack').innerHTML = cards.join('');
  $('#objectivesBox').hidden = false;
}

/* ------------------------------------------------------------------ */
/* Markdown                                                            */
/* ------------------------------------------------------------------ */

function mdInline(s) {
  return s
    .replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s（(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
}

function mdToHtml(md) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let listType = null;
  let para = [];

  const flushPara = () => {
    if (para.length) {
      out.push(`<p>${mdInline(esc(para.join(' ')))}</p>`);
      para = [];
    }
  };
  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = null;
    }
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flushPara();
      closeList();
      continue;
    }
    if (/^#{1,4}\s+/.test(line)) {
      flushPara();
      closeList();
      const level = Math.min(3, line.match(/^#+/)[0].length);
      out.push(`<h${level}>${mdInline(esc(line.replace(/^#+\s+/, '')))}</h${level}>`);
      continue;
    }
    if (/^>\s?/.test(line)) {
      flushPara();
      closeList();
      out.push(`<blockquote>${mdInline(esc(line.replace(/^>\s?/, '')))}</blockquote>`);
      continue;
    }
    if (/^[-*]\s+/.test(line)) {
      flushPara();
      if (listType !== 'ul') {
        closeList();
        out.push('<ul>');
        listType = 'ul';
      }
      out.push(`<li>${mdInline(esc(line.replace(/^[-*]\s+/, '')))}</li>`);
      continue;
    }
    if (/^\d+[.、]\s+/.test(line)) {
      flushPara();
      if (listType !== 'ol') {
        closeList();
        out.push('<ol>');
        listType = 'ol';
      }
      out.push(`<li>${mdInline(esc(line.replace(/^\d+[.、]\s+/, '')))}</li>`);
      continue;
    }
    if (/^---+$/.test(line)) {
      flushPara();
      closeList();
      out.push('<hr />');
      continue;
    }
    para.push(line);
  }
  flushPara();
  closeList();
  return out.join('\n');
}

let renderTimer = null;
function scheduleRender() {
  if (renderTimer) return;
  renderTimer = setTimeout(() => {
    renderTimer = null;
    renderAnalysis(state.streaming);
  }, 70);
}

function renderAnalysis(cursor = false) {
  const box = $('#analysisOutput');
  if (!state.analysis) return;
  box.innerHTML = `<div class="prose">${mdToHtml(state.analysis)}${cursor ? '<span class="cursor"></span>' : ''}</div>`;
  if (cursor) {
    const cursorEl = box.querySelector('.cursor');
    const rect = cursorEl ? cursorEl.getBoundingClientRect() : null;
    if (rect && rect.bottom > window.innerHeight - 80 && rect.top < window.innerHeight) {
      window.scrollBy({ top: 90, behavior: 'auto' });
    }
  }
}

function resetAnalysis() {
  state.analysis = '';
  state.conversation = [];
  $('#analysisOutput').innerHTML = `
    <div class="placeholder" id="analysisPlaceholder">
      <svg class="glyph" viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <path d="M10 8h28v32H10z" stroke="currentColor" stroke-width="1.3" />
        <path d="M16 16h16M16 22h16M16 28h10" stroke="currentColor" stroke-width="1.1" opacity=".6" />
      </svg>
      <p>点击「开始复盘」。<br />AI 会结合阵容、经济、出装与关键事件，给出可执行的赛后结论。</p>
    </div>`;
  $('#followup').hidden = true;
  $('#copyBtn').hidden = true;
  $('#downloadBtn').hidden = true;
  setStatus('待命', false);
}

function setStatus(text, live) {
  $('#analysisStatusText').textContent = text;
  $('#analysisStatus').classList.toggle('live', !!live);
}

/* ------------------------------------------------------------------ */
/* 分析                                                                */
/* ------------------------------------------------------------------ */

async function runAnalysis(question = '') {
  if (!state.match) {
    toast('请先加载一场比赛', 'error');
    return;
  }
  if (state.streaming) return;

  const isFollowup = Boolean(question);
  const history = state.conversation.slice(-6);
  const prefix = isFollowup && state.analysis ? state.analysis + `\n\n---\n\n### 追问：${question}\n\n` : '';

  state.streaming = true;
  state.abort = new AbortController();
  $('#analyzeBtn').disabled = true;
  $('#stopBtn').hidden = false;
  $('#followup').hidden = true;
  setStatus('思考中…', true);

  if (!isFollowup) {
    state.analysis = '';
    $('#analysisOutput').innerHTML = '<div class="shimmer"><i></i><i></i><i></i><i></i><i></i><i></i></div>';
  } else {
    state.analysis = prefix;
    renderAnalysis(true);
  }

  const payload = {
    matchId: state.match.match_id,
    replay: state.replay
      ? { filename: state.replay.filename, size: state.replay.size, header: state.replay.header }
      : null,
    depth: state.depth,
    question,
    history,
    config: {
      baseUrl: state.settings.baseUrl || undefined,
      model: state.settings.model || undefined,
      apiKey: state.settings.apiKey || undefined,
    },
  };

  try {
    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: state.abort.signal,
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({ error: `请求失败（${res.status}）` }));
      throw new Error(data.error || '分析失败');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let answer = '';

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
          const raw = line.slice(5).trim();
          if (!raw) continue;
          let evt;
          try {
            evt = JSON.parse(raw);
          } catch {
            continue;
          }
          if (evt.type === 'delta' && evt.text) {
            answer += evt.text;
            state.analysis = prefix + answer;
            setStatus('生成中…', true);
            scheduleRender();
          } else if (evt.type === 'reasoning' && evt.text) {
            setStatus('推理中…', true);
          } else if (evt.type === 'error') {
            throw new Error(evt.message || '模型返回错误');
          } else if (evt.type === 'done') {
            setStatus('完成', false);
          }
        }
      }
    }

    if (!answer.trim()) throw new Error('模型没有返回内容，请检查模型 ID 与接口配置');
    state.analysis = prefix + answer;
    renderAnalysis(false);

    if (isFollowup) {
      state.conversation.push({ role: 'user', content: question });
      state.conversation.push({ role: 'assistant', content: answer });
    } else {
      state.conversation = [{ role: 'assistant', content: answer }];
    }

    $('#followup').hidden = false;
    $('#copyBtn').hidden = false;
    $('#downloadBtn').hidden = false;
    setStatus('完成', false);
    saveHistory();
    toast('复盘完成', 'ok');
  } catch (e) {
    if (e.name === 'AbortError') {
      setStatus('已停止', false);
      toast('已停止生成');
      renderAnalysis(false);
    } else {
      setStatus('出错', false);
      toast(e.message || '分析失败', 'error');
      if (!state.analysis) {
        $('#analysisOutput').innerHTML = `<div class="placeholder"><p>${esc(e.message || '分析失败')}</p></div>`;
      }
    }
  } finally {
    state.streaming = false;
    state.abort = null;
    $('#analyzeBtn').disabled = false;
    $('#stopBtn').hidden = true;
  }
}

/* ------------------------------------------------------------------ */
/* 录像                                                                */
/* ------------------------------------------------------------------ */

function showUploadStatus(file) {
  $('#dropzone').hidden = true;
  $('#uploadStatus').hidden = false;
  $('#fileName').textContent = file.name;
  $('#fileSub').textContent = `${(file.size / 1024 / 1024).toFixed(1)} MB · 等待上传`;
  $('#uploadBar').style.width = '0%';
}

function resetUpload() {
  $('#dropzone').hidden = false;
  $('#uploadStatus').hidden = true;
  $('#matchidFallback').hidden = true;
  $('#fileInput').value = '';
  state.replay = null;
}

function uploadFile(file) {
  if (!file) return;
  if (!/\.dem$/i.test(file.name)) {
    toast('请选择 .dem 格式的 Dota 2 录像', 'error');
    return;
  }
  if (file.size > 512 * 1024 * 1024) {
    toast('文件超过 512MB 上限', 'error');
    return;
  }

  showUploadStatus(file);
  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/replay');
  xhr.setRequestHeader('x-filename', encodeURIComponent(file.name));
  xhr.setRequestHeader('content-type', 'application/octet-stream');

  xhr.upload.onprogress = (e) => {
    if (!e.lengthComputable) return;
    const pct = Math.round((e.loaded / e.total) * 100);
    $('#uploadBar').style.width = pct + '%';
    $('#fileSub').textContent = `${(file.size / 1024 / 1024).toFixed(1)} MB · 上传 ${pct}%`;
  };

  xhr.onload = () => {
    let data = null;
    try {
      data = JSON.parse(xhr.responseText);
    } catch {
      /* ignore */
    }
    if (xhr.status !== 200 || !data) {
      $('#fileSub').textContent = '上传失败';
      toast((data && data.error) || '上传失败', 'error');
      return;
    }
    state.replay = data;
    const header = data.header || {};
    const bits = ['上传完成'];
    if (header.map) bits.push('地图 ' + header.map);
    if (header.build) bits.push('build ' + header.build);
    $('#fileSub').textContent = `${(data.size / 1024 / 1024).toFixed(1)} MB · ${bits.join(' · ')}`;
    $('#uploadBar').style.width = '100%';

    if (data.matchIdFromName) {
      toast('已从文件名识别比赛 ID：' + data.matchIdFromName, 'ok');
      loadMatch(data.matchIdFromName);
    } else {
      $('#matchidFallback').hidden = false;
      $('#fallbackText').textContent = data.hint || '未能识别比赛 ID，请手动填写。';
      $('#fallbackId').focus();
    }
  };

  xhr.onerror = () => {
    $('#fileSub').textContent = '网络错误';
    toast('上传失败，请检查服务是否正常', 'error');
  };

  xhr.send(file);
}

/* ------------------------------------------------------------------ */
/* 历史                                                                */
/* ------------------------------------------------------------------ */

function saveHistory() {
  if (!state.match || !state.analysis) return;
  const m = state.match;
  const rad = (m.players || []).filter((p) => p.isRadiant || p.player_slot < 128);
  const entry = {
    matchId: String(m.match_id),
    date: Date.now(),
    radiantWin: !!m.radiant_win,
    duration: m.duration,
    heroes: rad.slice(0, 5).map((p) => heroName(p.hero_id)),
    score: `${m.radiant_score ?? '?'}:${m.dire_score ?? '?'}`,
    analysis: state.analysis.slice(0, 24000),
  };
  state.history = [entry, ...state.history.filter((h) => h.matchId !== entry.matchId)].slice(0, 18);
  writeJSON('chuanjun.history', state.history);
  renderHistory();
  updateStats();
}

function renderHistory() {
  const box = $('#historyList');
  if (!state.history.length) {
    box.innerHTML = '<div class="history-empty">还没有战报。完成一次复盘后，会自动保存在这里。</div>';
    return;
  }
  box.innerHTML = state.history
    .map(
      (h) => `
      <button class="history-card" type="button" data-match="${esc(h.matchId)}">
        <div class="hc-top">
          <span class="hc-id">${esc(h.matchId)}</span>
          <span class="hc-result">${h.radiantWin ? '天辉胜' : '夜魇胜'} · ${esc(h.score || '')}</span>
        </div>
        <div class="hc-heroes">${esc((h.heroes || []).join(' · '))}</div>
        <div class="hc-time">${new Date(h.date).toLocaleString('zh-CN')} · ${fmtDuration(h.duration)}</div>
      </button>`
    )
    .join('');
}

function updateStats() {
  $('#statCount').textContent = String(state.history.length);
}

/* ------------------------------------------------------------------ */
/* 设置                                                                */
/* ------------------------------------------------------------------ */

function openSettings() {
  $('#cfgBaseUrl').value = state.settings.baseUrl || '';
  $('#cfgModel').value = state.settings.model || '';
  $('#cfgKey').value = state.settings.apiKey || '';
  $('#testResult').textContent = '';
  $('#settingsDialog').showModal();
}

function persistSettings() {
  state.settings = {
    baseUrl: $('#cfgBaseUrl').value.trim(),
    model: $('#cfgModel').value.trim(),
    apiKey: $('#cfgKey').value.trim(),
  };
  writeJSON('chuanjun.settings', state.settings);
  loadHealth();
  toast('设置已保存', 'ok');
}

async function testConnection() {
  const btn = $('#testBtn');
  btn.disabled = true;
  $('#testResult').textContent = '测试中…';
  try {
    const data = await api('/api/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        config: {
          baseUrl: $('#cfgBaseUrl').value.trim(),
          model: $('#cfgModel').value.trim(),
          apiKey: $('#cfgKey').value.trim(),
        },
      }),
    });
    $('#testResult').textContent = data.ok ? `连接正常（${data.model}）` : `失败：${data.message || data.status}`;
  } catch (e) {
    $('#testResult').textContent = '测试失败：' + e.message;
  } finally {
    btn.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* 事件                                                                */
/* ------------------------------------------------------------------ */

function bind() {
  $$('.tabs button').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('.tabs button').forEach((b) => b.classList.toggle('active', b === btn));
      const tab = btn.dataset.tab;
      $('#tab-file').hidden = tab !== 'file';
      $('#tab-id').hidden = tab !== 'id';
      $('#tab-sample').hidden = tab !== 'sample';
    });
  });

  $('#pickBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    $('#fileInput').click();
  });
  $('#dropzone').addEventListener('click', () => $('#fileInput').click());
  $('#dropzone').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') $('#fileInput').click();
  });
  $('#fileInput').addEventListener('change', (e) => uploadFile(e.target.files[0]));
  $('#resetFile').addEventListener('click', resetUpload);

  ['dragenter', 'dragover'].forEach((type) =>
    $('#dropzone').addEventListener(type, (e) => {
      e.preventDefault();
      $('#dropzone').classList.add('drag');
    })
  );
  ['dragleave', 'drop'].forEach((type) =>
    $('#dropzone').addEventListener(type, (e) => {
      e.preventDefault();
      $('#dropzone').classList.remove('drag');
    })
  );
  $('#dropzone').addEventListener('drop', (e) => {
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) uploadFile(file);
  });

  $('#idForm').addEventListener('submit', (e) => {
    e.preventDefault();
    loadMatch($('#matchId').value);
  });
  $('#fallbackForm').addEventListener('submit', (e) => {
    e.preventDefault();
    loadMatch($('#fallbackId').value);
  });
  $('#sampleBtn').addEventListener('click', () => loadMatch('9111965774'));

  $$('.depth-opt').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.depth = btn.dataset.depth;
      $$('.depth-opt').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  $('#analyzeBtn').addEventListener('click', () => runAnalysis());
  $('#stopBtn').addEventListener('click', () => {
    if (state.abort) state.abort.abort();
  });

  $('#copyBtn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(state.analysis);
      toast('已复制到剪贴板', 'ok');
    } catch {
      toast('复制失败，请手动选择文本', 'error');
    }
  });

  $('#downloadBtn').addEventListener('click', () => {
    const blob = new Blob([state.analysis], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `战报-${state.match ? state.match.match_id : 'match'}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  });

  $('#followupForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('#followupInput').value.trim();
    if (!q) return;
    $('#followupInput').value = '';
    runAnalysis(q);
  });

  $('#historyList').addEventListener('click', async (e) => {
    const card = e.target.closest('[data-match]');
    if (!card) return;
    const entry = state.history.find((h) => h.matchId === card.dataset.match);
    await loadMatch(card.dataset.match);
    if (entry && entry.analysis && state.match && String(state.match.match_id) === card.dataset.match) {
      state.analysis = entry.analysis;
      renderAnalysis(false);
      $('#followup').hidden = false;
      $('#copyBtn').hidden = false;
      $('#downloadBtn').hidden = false;
      setStatus('已载入历史战报', false);
    }
  });

  $('#settingsBtn').addEventListener('click', openSettings);
  const noticeBtn = $('#noticeSettings');
  if (noticeBtn) noticeBtn.addEventListener('click', openSettings);
  $('#testBtn').addEventListener('click', testConnection);
  $('#settingsDialog').addEventListener('close', () => {
    if ($('#settingsDialog').returnValue === 'save') persistSettings();
  });

  const params = new URLSearchParams(location.search);
  const id = params.get('match') || (location.hash.match(/match=(\d+)/) || [])[1];
  if (id) setTimeout(() => loadMatch(id), 600);
}

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

(async function init() {
  bind();
  renderHistory();
  updateStats();
  await Promise.all([loadBootstrap(), loadHealth()]);
})();
