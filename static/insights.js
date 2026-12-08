// Loaded only when the Insights panel is first used. Keep its rendering and
// request state private; panels.js bridges shell navigation and HTML handlers.
(function () {
// ── Insights panel ──
// Latest-request generation counter: an older /api/insights response that
// resolves after a newer request must not overwrite the newer render.
let _insightsReqToken = 0;

async function loadInsights(animate) {
  const box = $('insightsContent');
  const refreshBtn = $('insightsRefreshBtn');
  if (!box) return;
  if (animate && refreshBtn) {
    refreshBtn.style.opacity = '0.5';
    refreshBtn.disabled = true;
  }
  const period = ($('insightsPeriod') || {}).value || '30';
  // Re-cap the custom-range pickers on every refresh: a tab left open across
  // midnight otherwise keeps yesterday as `max` and today stays unselectable
  // (greptile P2, 2026-10-15T22:36:54Z, static/panels.js:4604).
  _insightsSyncDateLimits();
  const qs = new URLSearchParams();
  if (period === 'custom') {
    const startEl = $('insightsStart');
    const endEl = $('insightsEnd');
    const startVal = startEl && startEl.value;
    const endVal = endEl && endEl.value;
    // Send RAW YYYY-MM-DD strings, not browser-local epoch seconds: the
    // server interprets them in ITS OWN timezone, so a browser in another
    // timezone can never shift the selected calendar day.
    if (startVal) qs.set('start', startVal);
    if (endVal) qs.set('end', endVal);
  } else {
    qs.set('days', period);
  }
  // Latest-request guard: date inputs fire one load per change; a slower
  // earlier response must never overwrite a newer range.  Each call takes
  // its own token; only the newest token may render.
  const reqToken = ++_insightsReqToken;
  try {
    // The KPI window is the selector's range; the calendar heatmap is always a
    // full year so its shape stays GitHub-like regardless of the selection.
    const [data, heatData] = await Promise.all([
      api(`/api/insights?${qs.toString()}`),
      api('/api/insights?days=365').catch(() => ({ daily_tokens: [] })),
    ]);
    if (reqToken !== _insightsReqToken) return;
    const heatRows = Array.isArray(heatData && heatData.daily_tokens) ? heatData.daily_tokens : [];
    _renderInsights(data, box, heatRows);
  } catch(e) {
    if (reqToken !== _insightsReqToken) return;
    box.innerHTML = `<div style="color:var(--accent);font-size:12px">${esc(t('error_prefix') + e.message)}</div>`;
  } finally {
    // Restore the refresh button when THIS request is the latest, regardless
    // of whether it initiated the animation.  A superseding NON-animated
    // request (e.g. a date change while an animated refresh is in flight)
    // owns the shared control now; gating restoration on `animate` would
    // leave the button permanently disabled after A(superseded)->B(latest).
    if (refreshBtn && reqToken === _insightsReqToken) {
      refreshBtn.style.opacity = '';
      refreshBtn.disabled = false;
    }
  }
}

// A future bound is not a servable window: cap both date controls at today so
// the platform picker cannot offer dates the server will reject (#6970).
// Lives in one helper because the cap must be recomputed whenever it could have
// aged: entering Custom, every refresh, and whenever a picker is opened. Writing
// it only from insightsPeriodChange left a panel that stayed open across
// midnight with yesterday as the cap, so today was unselectable until the user
// detoured through a preset (greptile P2, 2026-10-15T22:36:54Z,
// static/panels.js:4604).
//
// Write `max` ONLY when the value actually changes.  Assigning it
// unconditionally re-set the `<input type="date">` control on every segment
// edit (the inputs run loadInsights() from onchange, which calls this helper),
// and Chromium drops the in-progress segment editor when `max` is written -
// even to the same string - so typing "09012026" into the month/day/year
// segments ended with both fields empty and the request losing its range
// (maintainer re-gate, 2026-10-16T01:48:06Z).
function _insightsSyncDateLimits() {
  const startEl = $('insightsStart');
  const endEl = $('insightsEnd');
  if (!startEl || !endEl) return;
  const today = _toDateLocal(new Date());
  if (startEl.max !== today) startEl.max = today;
  if (endEl.max !== today) endEl.max = today;
}

function insightsPeriodChange() {
  const sel = $('insightsPeriod');
  const customWrap = $('insightsCustomRange');
  if (!sel || !customWrap) return;
  const isCustom = sel.value === 'custom';
  customWrap.style.display = isCustom ? 'flex' : 'none';
  if (isCustom) {
    // Default the range to the last 30 calendar days only when the user
    // hasn't already picked a custom range — so Custom(A/B) → preset →
    // Custom still shows A/B instead of silently erasing it.
    const startEl = $('insightsStart');
    const endEl = $('insightsEnd');
    _insightsSyncDateLimits();
    if (startEl && endEl && !startEl.value && !endEl.value) {
      const end = new Date();
      const start = new Date();
      start.setDate(start.getDate() - 29);  // inclusive: start..today = 30 days
      endEl.value = _toDateLocal(end);
      startEl.value = _toDateLocal(start);
    }
  }
  loadInsights();
}

function insightsRangeInputs() {
  // Each date change is its own request generation; the guard in
  // loadInsights() drops any stale in-flight response.
  _insightsReqToken++;
  loadInsights();
}

function _toDateLocal(d) {
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function _bucketDailyTokensForChart(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const len = rows.length;
  if (len <= 30) return rows;  // per-day resolution for 7/30-day ranges

  // Target <= 52 bars; derive bucket size
  let bucketSize;
  if (len <= 90) {
    bucketSize = 2;
  } else if (len <= 180) {
    bucketSize = 3;
  } else if (len <= 365) {
    bucketSize = 8;  // <=52 bars for 365 days (ceil(365/8)=46)
  } else {
    bucketSize = Math.ceil(len / 52);  // 5-year ≈1826 → 36 → 51 bars, preserves invariant
  }

  const result = [];
  for (let i = 0; i < len; i += bucketSize) {
    const slice = rows.slice(i, i + bucketSize);
    const input_tokens = slice.reduce((s, r) => s + Number(r.input_tokens || 0), 0);
    const output_tokens = slice.reduce((s, r) => s + Number(r.output_tokens || 0), 0);
    const cache_read_tokens = slice.reduce((s, r) => s + Number(r.cache_read_tokens || 0), 0);
    const sessions = slice.reduce((s, r) => s + Number(r.sessions || 0), 0);
    const cost = slice.reduce((s, r) => s + Number(r.cost || 0), 0);

    const firstDate = slice[0].date;
    const lastDate = slice[slice.length - 1].date;

    // Label: short form for axis
    const firstLabel = String(firstDate).slice(5);  // MM-DD
    const lastLabel = String(lastDate).slice(5);
    const label = (firstDate === lastDate) ? firstLabel : (firstLabel + '–' + lastLabel);

    result.push({
      label,
      title: firstDate + (firstDate !== lastDate ? ' – ' + lastDate : ''),
      date: firstDate,
      input_tokens,
      output_tokens,
      cache_read_tokens,
      sessions,
      cost,
    });
  }
  return result;
}

const INSIGHTS_HEAT_RAMP = ['#f1eee8', '#dfece6', '#b9d8cb', '#8cbcab', '#5d9a85'];
const INSIGHTS_HEAT_RAMP_DARK = ['#23261f', '#2b5545', '#3f7f68', '#5aa88c', '#85c9ad'];
let _insightsHeatMode = 'day';
let _insightsHeatRows = [];

function _insightsHeatIso(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function _insightsHeatParse(s) {
  return new Date(s + 'T00:00:00');
}

// Millions → compact Chinese unit, e.g. 1.59 亿 / 6591 万.
function _insightsFmtCn(millions) {
  const v = Number(millions || 0);
  if (v >= 100) return (v / 100).toFixed(2) + ' 亿';
  if (v >= 1) return (v * 100).toFixed(0) + ' 万';
  return (v * 1000).toFixed(0) + ' 千';
}

function _renderInsightsTrend(rows) {
  const data = (Array.isArray(rows) ? rows : []).map(r => ({
    label: r.label !== undefined ? String(r.label) : String(r.date || '').slice(5),
    title: r.title || r.date || '',
    m: (Number(r.input_tokens || 0) + Number(r.output_tokens || 0)) / 1e6,
    sessions: Number(r.sessions || 0),
  })).filter(d => d.label);
  if (!data.length) {
    return `<div class="insights-card"><div class="insights-card-title">${esc(t('insights_daily_tokens'))}</div><div class="insights-empty">${esc(t('insights_no_usage_data'))}</div></div>`;
  }
  const W = 1000, H = 150, base = H - 6;
  const max = Math.max(...data.map(d => d.m), 1);
  const step = (W - 12) / data.length;
  const barW = Math.max(step * 0.62, 2);
  const labelEvery = Math.max(Math.ceil(data.length / 7), 1);
  const labels = data.map((d, i) => (i === 0 || i === data.length - 1 || i % labelEvery === 0)
    ? `<text x="${(6 + i * step + step / 2).toFixed(1)}" y="${H + 10}" font-size="9.5" fill="currentColor" opacity=".55" text-anchor="middle">${esc(d.label)}</text>`
    : '').join('');
  const bars = data.map((d, i) => {
    const h = Math.max((d.m / max) * (H - 22), d.m > 0 ? 1.5 : 0);
    const x = 6 + i * step + (step - barW) / 2;
    const r = Math.min(barW / 2, 3).toFixed(1);
    return `<rect class="bar" data-d="${esc(d.title)}" data-m="${d.m.toFixed(3)}" data-s="${d.sessions}" x="${x.toFixed(1)}" y="${(base - h).toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="${r}" ry="${r}"><title>${esc(`${d.title} · ${d.m.toFixed(1)}M 令牌 · ${d.sessions} 会话`)}</title></rect>`;
  }).join('');
  return `<div class="insights-card insights-trend">
      <div class="insights-card-title">${esc(t('insights_daily_tokens'))} <span class="insights-hint">${esc(t('insights_input_tokens') + ' + ' + t('insights_output_tokens') + ' · M')}</span></div>
      <div class="insights-trend-chart">
        <svg viewBox="0 0 ${W} ${H + 14}" width="100%" preserveAspectRatio="none" aria-hidden="true">
          <line class="axis" x1="0" y1="${base}" x2="${W}" y2="${base}"/>
          ${bars}${labels}
        </svg>
      </div>
      <div class="insights-heat-tip" id="insightsTrendTip"></div>
    </div>`;
}

// Instant dark bubble on the daily histogram — the native <title> tooltip is
// too slow to be useful when scanning bars.
function _initInsightsTrend() {
  const card = document.querySelector('.insights-trend');
  if (!card || card.dataset.tipBound) return;
  card.dataset.tipBound = '1';
  const tip = card.querySelector('#insightsTrendTip');
  if (!tip) return;
  const show = (bar, clientX) => {
    const m = Number(bar.dataset.m || 0);
    const raw = String(bar.dataset.d || '');
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    const d = iso ? `${Number(iso[2])}月${Number(iso[3])}日` : raw;
    tip.innerHTML = `<div class="insights-heat-tip-date">${esc(d)}</div><div><b>${m > 0 ? _insightsFmtCn(m) : '无使用'}</b>${m > 0 ? ` 个 Token <span>· ${esc(bar.dataset.s || '0')} 会话</span>` : ''}</div>`;
    const cr = card.getBoundingClientRect();
    const br = bar.getBoundingClientRect();
    tip.style.left = (clientX - cr.left) + 'px';
    tip.style.top = (br.top - cr.top - 6) + 'px';
    tip.classList.add('on');
  };
  card.addEventListener('mouseover', e => {
    const bar = e.target.closest('rect.bar');
    if (bar) show(bar, e.clientX);
  });
  card.addEventListener('mousemove', e => {
    const bar = e.target.closest('rect.bar');
    if (bar) show(bar, e.clientX);
  });
  card.addEventListener('mouseleave', () => tip.classList.remove('on'));
}

function _renderInsightsHeatmap() {
  return `<div class="insights-card insights-heatmap" id="insightsHeatmap">
      <div class="insights-heat-head">
        <div class="insights-card-title">Token 活动</div>
        <div class="insights-seg" id="insightsHeatSeg" role="group" aria-label="热力图口径">
          <button type="button" data-mode="day">每天</button>
          <button type="button" data-mode="week">每周</button>
          <button type="button" data-mode="total">累计总量</button>
        </div>
      </div>
      <div class="insights-heat-body" id="insightsHeatBody"></div>
      <div class="insights-heat-legend" id="insightsHeatLegend"></div>
      <div class="insights-heat-tip" id="insightsHeatTip"></div>
    </div>`;
}

function _initInsightsHeatmap(rows) {
  _insightsHeatRows = (Array.isArray(rows) ? rows : []).map(r => ({
    date: String((r && r.date) || '').slice(0, 10),
    v: (Number(r && r.input_tokens || 0) + Number(r && r.output_tokens || 0)) / 1e6,
  })).filter(r => r.date).sort((a, b) => a.date < b.date ? -1 : 1);

  const seg = document.getElementById('insightsHeatSeg');
  if (seg) {
    seg.querySelectorAll('button').forEach(b => {
      b.classList.toggle('on', b.dataset.mode === _insightsHeatMode);
      b.addEventListener('click', () => {
        _insightsHeatMode = b.dataset.mode || 'day';
        seg.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
        _paintInsightsHeat();
      });
    });
  }
  _paintInsightsHeat();
}

function _paintInsightsHeat() {
  const body = document.getElementById('insightsHeatBody');
  if (!body) return;
  const rows = _insightsHeatRows;
  if (!rows.length) {
    body.innerHTML = `<div class="insights-empty">${esc(t('insights_no_usage_data'))}</div>`;
    return;
  }
  const byDate = new Map(rows.map(r => [r.date, r.v]));
  const first = _insightsHeatParse(rows[0].date);
  const last = _insightsHeatParse(rows[rows.length - 1].date);
  const gridStart = new Date(first);
  gridStart.setDate(gridStart.getDate() - ((gridStart.getDay() + 6) % 7)); // align to Monday
  const weeks = [];
  for (let cur = new Date(gridStart); cur <= last; cur.setDate(cur.getDate() + 7)) {
    const col = [];
    for (let i = 0; i < 7; i++) { const d = new Date(cur); d.setDate(cur.getDate() + i); col.push(d); }
    weeks.push(col);
  }

  const weekSum = new Map();
  weeks.forEach(col => {
    const sum = col.reduce((a, d) => a + (byDate.get(_insightsHeatIso(d)) || 0), 0);
    col.forEach(d => weekSum.set(_insightsHeatIso(d), sum));
  });
  const cum = new Map();
  let acc = 0;
  rows.forEach(r => { acc += r.v; cum.set(r.date, acc); });

  const valueFor = d => {
    const k = _insightsHeatIso(d);
    if (_insightsHeatMode === 'week') return weekSum.get(k) || 0;
    if (_insightsHeatMode === 'total') return cum.get(k) || 0;
    return byDate.get(k) || 0;
  };

  // Quantile thresholds so the ramp fits the data instead of a fixed scale.
  const vals = [];
  weeks.forEach(col => col.forEach(d => {
    if (d < first || d > last) return;
    const v = valueFor(d);
    if (v > 0) vals.push(v);
  }));
  vals.sort((a, b) => a - b);
  const q = p => vals.length ? vals[Math.min(vals.length - 1, Math.floor(p * (vals.length - 1)))] : 0;
  const th = [q(.3), q(.55), q(.78), q(.93)];
  const ramp = document.documentElement.classList.contains('dark') ? INSIGHTS_HEAT_RAMP_DARK : INSIGHTS_HEAT_RAMP;
  const color = v => {
    if (!(v > 0)) return ramp[0];
    if (v <= th[0]) return ramp[1];
    if (v <= th[1]) return ramp[2];
    if (v <= th[2]) return ramp[3];
    return ramp[4];
  };

  let cells = '';
  weeks.forEach(col => col.forEach(d => {
    if (d < first || d > last) { cells += '<i data-empty></i>'; return; }
    const v = valueFor(d);
    cells += `<i style="background:${color(v)}" data-d="${_insightsHeatIso(d)}" data-v="${v.toFixed(3)}"></i>`;
  }));

  let months = '';
  let prevMonth = -1;
  const starts = [];
  weeks.forEach((col, ci) => {
    const m = col[0].getMonth();
    if (m !== prevMonth) { starts.push([ci, m]); prevMonth = m; }
  });
  starts.forEach(([ci, m], i) => {
    const next = i + 1 < starts.length ? starts[i + 1][0] : weeks.length;
    months += `<span style="grid-column:${ci + 1} / ${next + 1}">${m + 1}月</span>`;
  });

  body.innerHTML = `
    <div class="insights-heat-grid" style="grid-template-columns:repeat(${weeks.length},minmax(0,1fr))">${cells}</div>
    <div class="insights-heat-months" style="grid-template-columns:repeat(${weeks.length},minmax(0,1fr))">${months}</div>`;

  const legend = document.getElementById('insightsHeatLegend');
  if (legend) {
    legend.innerHTML = `<span>少</span>${ramp.map(c => `<i style="background:${c}"></i>`).join('')}<span>多</span>`;
  }

  const card = document.getElementById('insightsHeatmap');
  const tip = document.getElementById('insightsHeatTip');
  if (!card || !tip) return;
  body.onmouseover = e => {
    const cell = e.target.closest('i[data-d]');
    if (!cell) return;
    const d = _insightsHeatParse(cell.dataset.d);
    const v = Number(cell.dataset.v || 0);
    const suffix = _insightsHeatMode === 'week' ? '（该周合计）' : _insightsHeatMode === 'total' ? '（累计）' : '';
    tip.innerHTML = `<div class="insights-heat-tip-date">${d.getMonth() + 1}月${d.getDate()}日</div>` +
      `<div><b>${v > 0 ? _insightsFmtCn(v) : '无使用'}</b>${v > 0 ? ` 个 Token <span>${suffix}</span>` : ''}</div>`;
    const r = cell.getBoundingClientRect();
    const cr = card.getBoundingClientRect();
    tip.style.left = (r.left - cr.left + r.width / 2) + 'px';
    tip.style.top = (r.top - cr.top - 6) + 'px';
    tip.classList.add('on');
  };
  body.onmouseleave = () => tip.classList.remove('on');
}

function _renderInsights(d, box, heatRows) {
  const fmtNum = n => Number(n || 0).toLocaleString();
  const fmtCost = c => {
    const value = Number(c || 0);
    return value > 0 ? '$' + value.toFixed(value < 1 ? 4 : 2) : t('insights_no_cost');
  };
  const fmtTokens = n => {
    const value = Number(n || 0);
    return value >= 1e6 ? (value/1e6).toFixed(1) + 'M' : value >= 1e3 ? (value/1e3).toFixed(1) + 'K' : fmtNum(value);
  };

  // Overview strip — cache hit is the headline number for token spend, so it
  // replaces the always-empty cost card.
  const cachePct = (d.total_cache_hit_percent === null || d.total_cache_hit_percent === undefined)
    ? '—' : Number(d.total_cache_hit_percent) + '%';
  const overviewCards = [
    { label: t('insights_sessions'), value: fmtNum(d.total_sessions), hint: `${d.period_days || 30} 天` },
    { label: t('insights_messages'), value: fmtNum(d.total_messages), hint: d.total_sessions ? Math.round(d.total_messages / d.total_sessions) + ' / 会话' : '' },
    { label: t('insights_tokens'), value: fmtTokens(d.total_tokens), hint: `${t('insights_input_tokens')} ${fmtTokens(d.total_input_tokens)} · ${t('insights_output_tokens')} ${fmtTokens(d.total_output_tokens)}` },
    { label: t('insights_cache_hit'), value: cachePct, hint: `${fmtTokens(d.total_cache_read_tokens)} 来自缓存` },
  ];

  // Daily token trend — a single filled area (input+output per bucket) reads
  // better than the old stacked bars, where the 0.5% output slice vanished.
  const dailyTokens = Array.isArray(d.daily_tokens) ? d.daily_tokens : [];
  const dailyHtml = _renderInsightsTrend(_bucketDailyTokensForChart(dailyTokens));

  // Model mix — a donut reads the 90/5/4 split faster than a table, and the
  // legend keeps the exact numbers one glance away.
  const PIE_COLORS = ['#6f9f96', '#a3c6be', '#c7dcd6', '#e0d8c6', '#d2b295', '#bdb4a6'];
  const pieRows = (Array.isArray(d.models) ? d.models : [])
    .filter(m => Number(m.total_tokens || 0) > 0)
    .sort((a, b) => Number(b.total_tokens || 0) - Number(a.total_tokens || 0));
  let modelsHtml = '';
  if (pieRows.length) {
    const rows = pieRows;
    const totalTok = rows.reduce((sum, m) => sum + Number(m.total_tokens || 0), 0);
    const top = rows.slice(0, 5);
    const restTok = rows.slice(5).reduce((sum, m) => sum + Number(m.total_tokens || 0), 0);
    if (restTok > 0) top.push({ model: '其他', total_tokens: restTok });
    const C = 2 * Math.PI * 58;
    let acc = 0;
    const slices = top.map((m, i) => {
      const v = Number(m.total_tokens || 0);
      const frac = totalTok ? v / totalTok : 0;
      const len = frac * C;
      const dash = `${len.toFixed(2)} ${(C - len).toFixed(2)}`;
      const off = (-acc * C).toFixed(2);
      acc += frac;
      const color = PIE_COLORS[i % PIE_COLORS.length];
      return `<circle class="slice" cx="80" cy="80" r="58" fill="none" stroke="${color}" stroke-width="20" stroke-dasharray="${dash}" stroke-dashoffset="${off}"><title>${esc(m.model)} · ${fmtTokens(v)} · ${(frac * 100).toFixed(0)}%</title></circle>`;
    }).join('');
    const legend = top.map((m, i) => {
      const v = Number(m.total_tokens || 0);
      const share = totalTok ? Math.round((v / totalTok) * 100) : 0;
      const cache = (m.cache_hit_percent === null || m.cache_hit_percent === undefined) ? null : Number(m.cache_hit_percent);
      const tip = `${t('insights_model_cache')}: ${cache === null ? '—' : cache + '%'} · ${t('insights_model_sessions')}: ${Number(m.sessions || 0)}`;
      return `<div class="insights-pie-row" title="${esc(tip)}"><i style="background:${PIE_COLORS[i % PIE_COLORS.length]}"></i><span class="nm" title="${esc(m.model)}">${esc(m.model)}</span><span class="vl">${fmtTokens(v)}</span><span class="sh">${share}%</span></div>`;
    }).join('');
    modelsHtml = `<div class="insights-card insights-models">
        <div class="insights-card-title">${esc(t('insights_models'))} <span class="insights-hint">${esc(t('insights_model_tokens') + ' · ' + t('insights_model_share'))}</span></div>
        <div class="insights-model-pie">
          <div class="insights-pie-wrap">
            <svg viewBox="0 0 160 160" aria-hidden="true"><g transform="rotate(-90 80 80)">${slices}</g></svg>
            <div class="insights-pie-center"><b>${fmtTokens(totalTok)}</b><span>${esc(t('insights_total'))}</span></div>
          </div>
          <div class="insights-pie-legend">${legend}</div>
        </div>
      </div>`;
  } else {
    modelsHtml = `<div class="insights-card"><div class="insights-card-title">${esc(t('insights_models'))}</div><div class="insights-empty">${esc(t('insights_no_usage_data'))}</div></div>`;
  }
  // Token breakdown
  const tokenCards = `
    <div class="insights-card">
      <div class="insights-card-title">${esc(t('insights_token_breakdown'))}</div>
      <div class="insights-token-row">
        <span class="insights-token-label">${esc(t('insights_input_tokens'))}</span>
        <span class="insights-token-value">${fmtTokens(d.total_input_tokens)}</span>
      </div>
      <div class="insights-token-row">
        <span class="insights-token-label">${esc(t('insights_output_tokens'))}</span>
        <span class="insights-token-value">${fmtTokens(d.total_output_tokens)}</span>
      </div>
      <div class="insights-token-row insights-token-total">
        <span class="insights-token-label">${esc(t('insights_total'))}</span>
        <span class="insights-token-value">${fmtTokens(d.total_tokens)}</span>
      </div>
    </div>`;

  const periodSel = $('insightsPeriod');
  // The server tells us which window it ACTUALLY served: "custom" means a
  // real absolute window was queried (after swap/clamp/DST/5yr-cap), while
  // "trailing" means the request fell back to the trailing days-window (e.g.
  // an all-future or fully-invalid custom range).  Never trust the raw
  // selector/inputs for a range that the server rejected and replaced - that
  // would render a future/invalid range while the cards/chart show the
  // trailing query (Greptile P1: 'custom range normalizes to trailing').
  // Selective fall-back disclosure (#6970 UX r1): the selector says "custom"
  // but the server served a trailing window instead (an all-future or
  // fully-invalid range).  Say so right next to the inputs - the footer that
  // carries the served window sits below the fold.
  const fellBack = !!(periodSel && periodSel.value === 'custom' && d.mode !== 'custom');
  const rangeNoteEl = $('insightsRangeNote');
  if (rangeNoteEl) {
    rangeNoteEl.textContent = fellBack
      ? t('insights_range_fallback').replace('{days}', d.period_days)
      : '';
    rangeNoteEl.classList.toggle('is-visible', fellBack);
  }
  for (const dateEl of [$('insightsStart'), $('insightsEnd')]) {
    if (!dateEl) continue;
    if (fellBack) dateEl.setAttribute('aria-invalid', 'true');
    else dateEl.removeAttribute('aria-invalid');
  }
  const isCustomRange = periodSel && periodSel.value === 'custom' && d.mode === 'custom';
  // The server reports the EFFECTIVE calendar window it actually queried
  // (after swap, DST alignment, and the 5-year cap).  Use it verbatim; the
  // trailing footer shows the literal day count instead.
  const effStart = isCustomRange && d.effective_start;
  const effEnd = isCustomRange && d.effective_end;
  const rangeLabel = isCustomRange
    ? (effStart && effEnd ? t('insights_footer_range').replace('{start}', effStart).replace('{end}', effEnd) : t('insights_footer').replace('{days}', d.period_days))
    : t('insights_footer').replace('{days}', d.period_days);
    box.innerHTML = `
      <div class="insights-kpis">
        ${overviewCards.map(c => `<div class="insights-kpi"><div class="insights-kpi-label">${esc(c.label)}</div><div class="insights-kpi-value num">${esc(String(c.value))}</div><div class="insights-kpi-hint">${esc(c.hint || '')}</div></div>`).join('')}
      </div>
      ${dailyHtml}
      ${_renderInsightsHeatmap()}
      <div class="insights-bottom">
        ${modelsHtml}
        ${tokenCards}
      </div>
      <div class="insights-footer">${esc(rangeLabel)}</div>`;
    _initInsightsHeatmap(heatRows);
    _initInsightsTrend();
}

window._insightsPanel = {loadInsights, insightsPeriodChange, insightsRangeInputs, _insightsSyncDateLimits};
})();
