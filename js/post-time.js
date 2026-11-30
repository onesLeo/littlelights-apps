// "Best time to post" helpers for Studio Insights (studio/studio.js) and tests/post-time.mjs.
// Pure functions over anonymous hourly counts. Nothing about any visitor is read or kept here.
// Hours come from the database in UTC (day 'YYYY-MM-DD' + hour 0-23) and are shown in WITA, WIB or US Eastern.
(function (root) {
  'use strict';
  var ZONES = [
    { id: 'wita', label: 'WITA (UTC+8)', short: 'WITA', tz: 'Asia/Makassar' },
    { id: 'wib', label: 'WIB (UTC+7)', short: 'WIB', tz: 'Asia/Jakarta' },
    { id: 'et', label: 'US Eastern', short: 'US Eastern', tz: 'America/New_York' }
  ];
  var DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  var BANDS = [[0, 6, '00–06'], [6, 12, '06–12'], [12, 18, '12–18'], [18, 24, '18–24']];
  // About 50 events per six-hour band (4 bands) before the heatmap is read as a schedule.
  var NEED_TOTAL = 200, NEED_PER_BAND = 50;
  var fmts = {};
  function zone(id) { for (var i = 0; i < ZONES.length; i++) if (ZONES[i].id === id) return ZONES[i]; return ZONES[0]; }
  function fmt(z) {
    return fmts[z.id] || (fmts[z.id] = new Intl.DateTimeFormat('en-GB', { timeZone: z.tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
  }
  // The weekday (0 = Mon … 6 = Sun) and hour (0-23) on the wall clock of a zone, for a UTC instant (ms).
  function localSlot(ms, zoneId) {
    var parts = fmt(zone(zoneId)).formatToParts(new Date(ms)), out = {};
    for (var i = 0; i < parts.length; i++) out[parts[i].type] = parts[i].value;
    return { dow: DAYS.indexOf(out.weekday), hour: +out.hour % 24 };
  }
  // UTC instant of an hour bucket.
  function bucketMs(day, hour) { var p = String(day).split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2], +hour); }
  // "Tue 3 Nov, 08:00 WITA" for a UTC instant.
  function when(ms, zoneId) {
    var z = zone(zoneId);
    var d = new Intl.DateTimeFormat('en-GB', { timeZone: z.tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms));
    return d.replace(',', '') + ' ' + z.short;
  }

  // rows: [[day, hour, weight], …] (weight = page loads or events in that UTC hour).
  // Returns a 7 × 24 grid (rows Mon…Sun) in the chosen zone, and whether there is enough to read it.
  function heatmap(rows, zoneId) {
    var grid = [], bands = [0, 0, 0, 0], total = 0, max = 0, d, h;
    for (d = 0; d < 7; d++) { grid.push([]); for (h = 0; h < 24; h++) grid[d].push(0); }
    (rows || []).forEach(function (r) {
      var n = Number(r[2]) || 0; if (n <= 0) return;
      var s = localSlot(bucketMs(r[0], r[1]), zoneId);
      if (s.dow < 0) return;
      grid[s.dow][s.hour] += n; total += n;
    });
    for (d = 0; d < 7; d++) for (h = 0; h < 24; h++) {
      if (grid[d][h] > max) max = grid[d][h];
      for (var b = 0; b < BANDS.length; b++) if (h >= BANDS[b][0] && h < BANDS[b][1]) bands[b] += grid[d][h];
    }
    var topBand = bands.indexOf(Math.max.apply(null, bands));
    var hours = [];
    for (h = 0; h < 24; h++) { var t = 0; for (d = 0; d < 7; d++) t += grid[d][h]; hours.push(t); }
    var topHours = hours.map(function (n, i) { return { hour: i, n: n }; }).filter(function (x) { return x.n > 0; }).sort(function (a, b) { return b.n - a.n || a.hour - b.hour; }).slice(0, 3);
    var days = []; for (d = 0; d < 7; d++) days.push(grid[d].reduce(function (s, v) { return s + v; }, 0));
    var topDay = days.indexOf(Math.max.apply(null, days));
    return {
      grid: grid, total: total, max: max, bands: bands, bandLabels: BANDS.map(function (b) { return b[2]; }),
      topBand: total ? topBand : -1, topHours: topHours, topDay: total ? topDay : -1, dayTotals: days,
      enough: total >= NEED_TOTAL && Math.max.apply(null, bands) >= NEED_PER_BAND, needTotal: NEED_TOTAL, needPerBand: NEED_PER_BAND
    };
  }
  // Colour level 0-5 for a cell (0 = none). Square-root scale so one busy hour doesn't hide the rest.
  function level(n, max) { if (!n || !max) return 0; return Math.max(1, Math.min(5, Math.ceil(Math.sqrt(n / max) * 5))); }

  // Count of events in the chosen metric. 'plays' = started, 'reads' = read_end. The kind of post doesn't matter.
  var METRIC_EVENTS = { plays: ['started'], reads: ['read_end'] };
  // events: [[post_id, day, hour, country, event, count], …] -> [[day, hour, count], …]
  function eventRows(events, metric) {
    var want = METRIC_EVENTS[metric] || [], out = [];
    (events || []).forEach(function (e) { if (want.indexOf(e[4]) >= 0) out.push([e[1], e[2], e[5]]); });
    return out;
  }
  // pages: [[day, hour, country, views], …] -> [[day, hour, views], …]
  function pageRows(pages) { return (pages || []).map(function (p) { return [p[0], p[1], p[3]]; }); }
  // Only the last `days` UTC days (today included).
  function lastDays(rows, days, nowMs) {
    var t = new Date(nowMs); var today = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
    var from = today - (days - 1) * 86400000;
    return (rows || []).filter(function (r) { var ms = bucketMs(r[0], 0); return ms >= from && ms < today + 86400000; });
  }

  // Each post's publish time against its first 48 hours.
  //   posts:  [{ keys: ['reel:slug', …], title, kind, publishAt: ms }]  (publishAt in the past)
  //   hourly: [[post_id, day, hour, country, event, count], …]  (exact hours; the publish hour itself is included)
  //   daily:  [[post_id, day, event, count], …]  (fallback while hourly counts don't exist: whole UTC days, approximate)
  // Events before the post was published are never counted.
  function first48(posts, hourly, daily, nowMs) {
    // Hourly counts only exist from the day the database update was applied. A post published before then falls
    // back to whole UTC days (marked approximate), as long as those exist.
    var hourlyFrom = Infinity;
    (hourly || []).forEach(function (e) { var ms = bucketMs(e[1], e[2]); if (ms < hourlyFrom) hourlyFrom = ms; });
    return (posts || []).map(function (p) {
      var keys = {}; (p.keys || []).forEach(function (k) { keys[k] = 1; });
      var c = { started: 0, finished: 0, read_end: 0, love: 0, unlove: 0, share: 0, save: 0 }, n = 0;
      var start = Math.floor(p.publishAt / 3600000) * 3600000, end = p.publishAt + 48 * 3600000, approx = false;
      if (start >= hourlyFrom || !daily || !daily.length) {
        (hourly || []).forEach(function (e) {
          if (!keys[e[0]]) return;
          var ms = bucketMs(e[1], e[2]);
          if (ms >= start && ms < end) { c[e[4]] = (c[e[4]] || 0) + e[5]; n += e[5]; }
        });
      } else {
        approx = true;
        var d0 = Math.floor(p.publishAt / 86400000) * 86400000, d1 = d0 + 86400000;
        (daily || []).forEach(function (e) {
          if (!keys[e[0]]) return;
          var ms = bucketMs(e[1], 0);
          if (ms >= d0 && ms <= d1) { c[e[2]] = (c[e[2]] || 0) + e[3]; n += e[3]; }
        });
      }
      var loves = Math.max(0, c.love - c.unlove);
      return {
        title: p.title, kind: p.kind, publishAt: p.publishAt, plays: c.started, finished: c.finished, reads: c.read_end, loves: loves, shares: c.share,
        engagement: c.started + c.read_end + loves + c.share, events: n,
        complete: nowMs >= end, hoursSince: Math.max(0, Math.floor((nowMs - p.publishAt) / 3600000)), approx: approx
      };
    }).sort(function (a, b) { return b.publishAt - a.publishAt; });
  }

  root.LL_PT = { ZONES: ZONES, DAYS: DAYS, BANDS: BANDS, NEED_TOTAL: NEED_TOTAL, NEED_PER_BAND: NEED_PER_BAND, zone: zone, localSlot: localSlot, bucketMs: bucketMs, when: when,
    heatmap: heatmap, level: level, eventRows: eventRows, pageRows: pageRows, lastDays: lastDays, first48: first48 };
})(typeof window !== 'undefined' ? window : globalThis);
