// Launch Radar dashboard. Everything it shows comes from window.RADAR, the data.js that main.ts
// writes beside dashboard/ from the same board it hands in: the page and board.json cannot drift.
// No network, no framework: filter, sort and the per-protocol detail are plain DOM work below.
(function () {
  'use strict';
  var D = window.RADAR;
  if (!D) return;
  var app = document.getElementById('app');
  var sub = document.getElementById('subline');
  sub.textContent =
    'Snapshot ' + D.as_of + ' · ' + String(D.source).split(' http')[0] + ' · model ' + D.model_version +
    '. Every house-watchlist protocol is ranked; the funnel adds early finds and removes the products of tokens that already trade.';

  var state = { tab: 'board', q: '', category: 'all', chain: 'all', sort: 'implied', watchOnly: false, selected: D.rows.length ? D.rows[0].slug : null };

  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function usd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function pct(n) {
    if (n === null || n === undefined) return '<span class="neg">n/a</span>';
    return '<span class="' + (n >= 0 ? 'pos' : 'neg') + '">' + (n >= 0 ? '+' : '') + n.toFixed(1) + '%</span>';
  }
  function age(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 730) return (days / 365.25).toFixed(1) + 'y';
    if (days >= 60) return Math.round(days / 30.44) + 'mo';
    return days + 'd';
  }
  function bar(v) {
    return '<span class="bar"><i style="width:' + Math.round(v * 100) + '%"></i></span>';
  }

  var categories = [];
  var chains = [];
  D.rows.forEach(function (r) {
    if (r.category && categories.indexOf(r.category) < 0) categories.push(r.category);
    r.chains.forEach(function (c) { if (chains.indexOf(c) < 0) chains.push(c); });
  });
  categories.sort();
  chains.sort();

  function visibleRows() {
    var rows = D.rows.filter(function (r) {
      if (state.watchOnly && !r.on_watchlist) return false;
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) return false;
      if (state.q && (r.name + ' ' + r.slug).toLowerCase().indexOf(state.q.toLowerCase()) < 0) return false;
      return true;
    });
    var key = {
      implied: function (r) { return r.implied_value_usd; },
      tvl: function (r) { return r.tvl_usd; },
      score: function (r) { return r.score; },
      growth: function (r) { return r.change_7d === null ? -1e9 : r.change_7d; },
      age: function (r) { return r.age_days === null ? -1 : r.age_days; },
    }[state.sort];
    rows.sort(function (a, b) { return key(b) - key(a) || (a.slug < b.slug ? -1 : 1); });
    return rows;
  }

  function detailHtml(r) {
    if (!r) return '';
    var steps = r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    var flags = r.flags.length ? '<p class="flags">Watch-outs: ' + r.flags.map(esc).join(' · ') + '</p>' : '';
    return (
      '<section class="detail" id="detail"><h2>' + esc(r.name) + (r.on_watchlist ? '<span class="badge">watchlist</span>' : '<span class="badge">early find</span>') + '</h2>' +
      '<p class="facts">' + esc(r.category || 'Uncategorised') + ' · ' + esc(r.chains.join(', ') || 'no chains recorded') +
      ' · TVL ' + usd(r.tvl_usd) + ' · 7d ' + (r.change_7d === null ? 'n/a' : (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') +
      ' · listed ' + age(r.age_days) + ' ago · implied value <b>' + usd(r.implied_value_usd) + '</b> · model score ' + r.score.toFixed(3) + '</p>' +
      '<div class="comp"><span>Scale &amp; momentum</span>' + bar(r.components.scale_momentum) + '<span>' + r.components.scale_momentum.toFixed(2) + '</span></div>' +
      '<div class="comp"><span>Category strength</span>' + bar(r.components.category_strength) + '<span>' + r.components.category_strength.toFixed(2) + '</span></div>' +
      '<div class="comp"><span>Launch window</span>' + bar(r.components.launch_window) + '<span>' + r.components.launch_window.toFixed(2) + '</span></div>' +
      '<p class="reason">' + esc(r.reason) + '</p>' + flags +
      '<h3>Farm plan</h3><ol class="steps">' + steps + '</ol></section>'
    );
  }

  function boardHtml() {
    var rows = visibleRows();
    var sel = null;
    rows.forEach(function (r) { if (r.slug === state.selected) sel = r; });
    if (!sel && rows.length) { sel = rows[0]; state.selected = sel.slug; }
    var head =
      '<tr><th class="num">Rank</th><th>Protocol</th><th class="hide-m">Category</th><th class="num">TVL</th>' +
      '<th class="num hide-m">7d</th><th class="num hide-m">Age</th><th>Score</th><th class="num">Implied value</th></tr>';
    var body = rows.map(function (r) {
      return (
        '<tr data-slug="' + esc(r.slug) + '"' + (sel && r.slug === sel.slug ? ' class="sel"' : '') + '>' +
        '<td class="num">' + r.rank + '</td><td><span class="name">' + esc(r.name) + '</span>' +
        (r.on_watchlist ? '<span class="badge">watchlist</span>' : '') + '</td>' +
        '<td class="hide-m">' + esc(r.category || '—') + '</td><td class="num">' + usd(r.tvl_usd) + '</td>' +
        '<td class="num hide-m">' + pct(r.change_7d) + '</td><td class="num hide-m">' + age(r.age_days) + '</td>' +
        '<td>' + bar(r.score) + ' ' + r.score.toFixed(2) + '</td><td class="num"><b>' + usd(r.implied_value_usd) + '</b>' +
        '<span class="mult">' + (r.tvl_usd > 0 ? (r.implied_value_usd / r.tvl_usd).toFixed(2) + '× TVL' : '') + '</span></td></tr>'
      );
    }).join('');
    return (
      '<div class="controls">' +
      '<input type="search" id="q" placeholder="Search protocols…" value="' + esc(state.q) + '">' +
      '<select id="cat"><option value="all">All categories</option>' +
      categories.map(function (c) { return '<option' + (state.category === c ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('') + '</select>' +
      '<select id="chn"><option value="all">All chains</option>' +
      chains.map(function (c) { return '<option' + (state.chain === c ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('') + '</select>' +
      '<select id="srt">' +
      [['implied', 'Sort: implied value'], ['tvl', 'Sort: TVL'], ['score', 'Sort: model score'], ['growth', 'Sort: 7d growth'], ['age', 'Sort: age']]
        .map(function (o) { return '<option value="' + o[0] + '"' + (state.sort === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') +
      '</select>' +
      '<label><input type="checkbox" id="wo"' + (state.watchOnly ? ' checked' : '') + '> Watchlist only</label>' +
      '<span class="live-note">' + rows.length + ' of ' + D.board_size + ' rows shown · click a row for its detail and farm plan</span></div>' +
      '<table><thead>' + head + '</thead><tbody>' + (body || '<tr><td colspan="8" class="empty">No protocol matches the filter.</td></tr>') + '</tbody></table>' +
      detailHtml(sel) + auditHtml()
    );
  }

  function liveHtml() {
    var body = D.live.map(function (r) {
      return (
        '<tr><td><span class="name">' + esc(r.name) + '</span></td><td class="hide-m">' + esc(r.category || '—') + '</td>' +
        '<td class="num">' + usd(r.tvl_usd) + '</td><td class="num"><b>' + usd(r.mcap_usd) + '</b></td>' +
        '<td class="num hide-m">' + pct(r.change_7d) + '</td></tr>'
      );
    }).join('');
    return (
      '<p class="live-note">These protocols already trade a token, so the radar does not rank them: it shows the market\u2019s own market cap beside their TVL, as the contrast the board is measured against.</p>' +
      '<table><thead><tr><th>Protocol</th><th class="hide-m">Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num hide-m">7d</th></tr></thead><tbody>' + body + '</tbody></table>'
    );
  }

  // The four funnel layers, with the run's own counts: every number below is computed from the
  // snapshot by the same code that built the board, so the picture cannot drift from the ranking.
  function funnelHtml() {
    var counts = {};
    (D.exclusion_counts || []).forEach(function (c) { counts[c.reason] = c.count; });
    var family = (counts['product-line'] || 0) + (counts['family-of-token'] || 0) + (counts['family-member'] || 0) + (counts['child-protocol'] || 0);
    var derivative = D.excluded_size - family;
    function layer(n, title, big, text) {
      return '<div class="layer"><p class="layer-n">LAYER ' + n + '</p><h3>' + title + '</h3>' +
        '<p class="layer-big">' + big + '</p><p>' + text + '</p></div>';
    }
    return (
      '<section class="funnel-wrap"><h2>How ' + D.universe_size + ' protocols become a board of ' + D.board_size + '</h2>' +
      '<div class="funnel">' +
      layer(1, 'Token evidence split', D.live_total + ' set aside',
        'A record carrying a market cap, CoinGecko id or symbol already trades: it leaves the board and becomes the contrast tab. ' + (D.watchlist_size + D.candidate_size) + ' tokenless records remain.') +
      layer(2, 'Family &amp; product lines', family + ' removed',
        'Children with a recorded parent, brand families of tokens that already trade, and product lines a name gives away (a curator desk, a perps arm, a stablecoin ticker): the launch belongs to the brand, not the product.') +
      layer(3, 'Derivatives &amp; versions', derivative + ' removed',
        'Wrapped / staked / bridged products and wrapper categories, versioned pools of other protocols, exchange products and centralised exchanges: their asset is someone else\u2019s token.') +
      layer(4, 'Exclusion audit', D.excluded_size + ' logged',
        'Every removal keeps its slug and reason (audit below). ' + D.survivor_size + ' survivors join the ' + D.watchlist_size + ' watchlist protocols — coverage is a hard gate, so watchlist rows are never filtered — and the ' + D.board_size + ' are ranked together.') +
      '</div>' +
      '<p class="score-line"><b>The score:</b> percentile ranks over the whole pool, so heavy tails cannot buy the top — scale &amp; momentum (' + D.weights.a + '), category strength: size inside its category blended with how normal a token is there (' + D.weights.b + '), launch window: an inverted U over age plus multi-chain spread (' + D.weights.d + ') — combined as a weighted geometric mean, so a hopeless group cannot be bought back. Implied value = TVL × a multiple rising with the score, 0.04× to about 0.54×. ' + D.early_size + ' of the ' + D.board_size + ' rows are early finds below the watchlist\u2019s $' + (D.floor_usd / 1e6) + 'M floor: the watchlist is the floor, never the ceiling.</p>' +
      '<p class="degrade"><b>Honest degradation:</b> this snapshot has no fees, revenue, user, domain or Twitter fields. Nothing here invents them: the fee/user signals are dropped and their weight redistributed to the three groups above, category strength uses size and token propensity instead of fees, and domain/Twitter family clustering stays off until a feed carries those fields (the parent-protocol layer already runs whenever the field is present).</p></section>'
    );
  }

  function auditHtml() {
    var counts = D.exclusion_counts || [];
    var max = counts.length ? counts[0].count : 1;
    var bars = counts.map(function (c) {
      return '<div class="comp audit-row"><span>' + esc(c.reason) + '</span>' +
        '<span class="bar"><i style="width:' + Math.round((c.count / max) * 100) + '%"></i></span>' +
        '<span>' + c.count + '</span></div>';
    }).join('');
    // One sample per reason first, so the audit shows every rule at work, not one rule twelve times.
    var seen = {};
    var samples = [];
    (D.exclusions || []).forEach(function (e) {
      var key = e.reason.split(':')[0];
      if (!seen[key]) { seen[key] = true; samples.push(e); }
    });
    (D.exclusions || []).forEach(function (e) { if (samples.length < 10 && samples.indexOf(e) < 0) samples.push(e); });
    var rows = samples.slice(0, 10).map(function (e) {
      return '<tr><td><span class="name">' + esc(e.slug) + '</span></td><td>' + esc(e.reason) + '</td></tr>';
    }).join('');
    return (
      '<section class="audit" id="audit"><h2>Exclusion audit — ' + D.excluded_size + ' removals, every one with a reason</h2>' +
      '<p class="live-note">Counts by rule for this snapshot, then sample entries from the log. A removal is a claim a reader can check: the slug, the rule, and why it fired.</p>' +
      bars +
      '<table class="audit-table"><thead><tr><th>Removed slug</th><th>Reason logged</th></tr></thead><tbody>' + rows + '</tbody></table></section>'
    );
  }

  function render() {
    app.setAttribute('aria-busy', 'false');
    app.innerHTML =
      '<div class="stats">' +
      '<div class="stat"><b>' + D.board_size + '</b><span>protocols ranked</span></div>' +
      '<div class="stat"><b>' + D.watchlist_size + '</b><span>on the watchlist</span></div>' +
      '<div class="stat"><b>' + D.early_size + '</b><span>early finds below the floor</span></div>' +
      '<div class="stat"><b>' + D.excluded_size + '</b><span>removed by the funnel</span></div>' +
      '<div class="stat"><b>' + D.live_size + '</b><span>already trading, set aside</span></div></div>' +
      funnelHtml() +
      '<div class="tabs"><button id="tab-board" class="' + (state.tab === 'board' ? 'on' : '') + '">Launch board</button>' +
      '<button id="tab-live" class="' + (state.tab === 'live' ? 'on' : '') + '">Already trading</button></div>' +
      (state.tab === 'board' ? boardHtml() : liveHtml());
    wire();
  }

  function wire() {
    var tb = document.getElementById('tab-board');
    var tl = document.getElementById('tab-live');
    if (tb) tb.addEventListener('click', function () { state.tab = 'board'; render(); });
    if (tl) tl.addEventListener('click', function () { state.tab = 'live'; render(); });
    if (state.tab !== 'board') return;
    var q = document.getElementById('q');
    q.addEventListener('input', function () {
      state.q = q.value;
      var pos = q.selectionStart;
      render();
      var q2 = document.getElementById('q');
      q2.focus();
      q2.setSelectionRange(pos, pos);
    });
    document.getElementById('cat').addEventListener('change', function (e) { state.category = e.target.value; render(); });
    document.getElementById('chn').addEventListener('change', function (e) { state.chain = e.target.value; render(); });
    document.getElementById('srt').addEventListener('change', function (e) { state.sort = e.target.value; render(); });
    document.getElementById('wo').addEventListener('change', function (e) { state.watchOnly = e.target.checked; render(); });
    Array.prototype.forEach.call(app.querySelectorAll('tbody tr[data-slug]'), function (tr) {
      tr.addEventListener('click', function () {
        state.selected = tr.getAttribute('data-slug');
        render();
        var d = document.getElementById('detail');
        if (d) d.scrollIntoView({ block: 'nearest' });
      });
    });
  }

  render();
})();
