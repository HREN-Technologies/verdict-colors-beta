(function () {
  'use strict';

  var VERSION = '1.0.0-beta';
  var PLUGIN_ID = 'verdict_colors';
  var READY_FLAG = 'verdict_colors_ready';
  var STARTED_FLAG = 'verdict_colors_started';

  // --- Настройки -----------------------------------------------------------
  var CF_SPEED_STORE = 'vc_cf_speed';
  var TS_STORE       = 'vc_ts_stats';
  var DIAG_STORE     = 'vc_diag_log';
  var CF_TTL         = 6 * 60 * 60 * 1000;
  var TS_TTL         = 10 * 60 * 1000;

  // Cloudflare
  var CF_MIN_BYTES  = 3000000;
  var CF_MAX_BYTES  = 24000000;
  var CF_WARMUP_MS  = 600;
  var CF_TIMEOUT_MS = 15000;
  var CF_MIN_MEASURED = 400000;

  // TorrServer
  var TS_URL_DEFAULT = 'http://127.0.0.1:8090';
  var TS_POLL_ACTIVE = 2500;      // пункт 2: активная раздача
  var TS_POLL_IDLE   = 15000;     // пункт 2: нет активных
  var TS_REQUEST_TIMEOUT = 4000;  // пункт 3: тайм-аут запроса
  var TS_WINDOW_MS   = 25000;     // окно статистики
  var TS_MIN_SAMPLES = 4;
  var TS_CACHE_MAX   = 30;
  var EMPTY_LIMIT    = 5;         // пункт 1: единый порог
  var MISSING_LIMIT  = 5;         // пункт 1: отсутствие каждой раздачи отдельно

  // Пороги оценки (не менялись)
  var SAFETY = 0.65;
  var EDGE   = 0.95;
  var SEED_BAD  = 3;
  var SEED_WARN = 8;

  var DEBUG = false;   // панель диагностики включается через ?vc_debug=1

  // --- Диагностика ---------------------------------------------------------
  var MEASURE_STORE = 'vc_measure_log';   // отдельный ключ, не очищается при перезапуске
  var MEASURE_MAX = 200;                  // пункт 5: ограничение 200 записей

  var measureLog = {
    entries: [],
    loaded: false,

    load: function () {
      if (measureLog.loaded) return;
      measureLog.loaded = true;
      try {
        if (!window.localStorage) return;
        var raw = window.localStorage.getItem(MEASURE_STORE);
        if (!raw) return;
        var arr = JSON.parse(raw);
        if (Array.isArray(arr)) measureLog.entries = arr.slice(-MEASURE_MAX);
      } catch (e) { }
    },

    save: function () {
      try {
        if (!window.localStorage) return;
        if (measureLog.entries.length > MEASURE_MAX) {
          measureLog.entries = measureLog.entries.slice(-MEASURE_MAX);
        }
        window.localStorage.setItem(MEASURE_STORE, JSON.stringify(measureLog.entries));
      } catch (e) { }
    },

    // Пункт 2: время, infohash, скорость, битрейт, состояние буфера,
    // медиана и фактический вердикт
    add: function (rec) {
      measureLog.load();
      measureLog.entries.push({
        kind: rec.kind || 'sample',
        ts: new Date().toISOString(),
        sessionStart: window.__vcSessionStart || null,
        hash: rec.hash || null,
        speed: (typeof rec.speed === 'number') ? Math.round(rec.speed * 10) / 10 : null,
        bitrate: (typeof rec.bitrate === 'number') ? rec.bitrate : null,
        buffer: (typeof rec.buffer === 'number') ? rec.buffer : null,
        state: rec.state || null,
        median: (typeof rec.median === 'number') ? rec.median : null,
        verdict: (typeof rec.verdict === 'number') ? rec.verdict : null,
        samples: rec.samples || 0
      });
      measureLog.save();
    },

    clear: function () {
      measureLog.entries = [];
      measureLog.loaded = true;
      try {
        if (window.localStorage) window.localStorage.removeItem(MEASURE_STORE);
      } catch (e) { }
    },

    count: function () {
      measureLog.load();
      return measureLog.entries.length;
    },

    dump: function () {
      measureLog.load();
      return measureLog.entries;
    }
  };

  var diag = {
    lines: [],
    persist: function () {
      try {
        if (window.localStorage) {
          window.localStorage.setItem(DIAG_STORE, JSON.stringify(diag.lines.slice(-60)));
        }
      } catch (e) { }
    },
    push: function (msg) {
      var line = '[' + new Date().toTimeString().slice(0, 8) + '] ' + msg;
      diag.lines.push(line);
      if (diag.lines.length > 80) diag.lines.shift();
      if (DEBUG) { try { console.log('[verdict] ' + msg); } catch (e) { } }
      diag.persist();
    },
    restore: function () {
      try {
        if (!window.localStorage) return null;
        var raw = window.localStorage.getItem(DIAG_STORE);
        if (!raw) return null;
        var arr = JSON.parse(raw);
        return Array.isArray(arr) ? arr : null;
      } catch (e) { return null; }
    },
    text: function () { return diag.lines.join('\n'); }
  };

  var caps = {
    fetch: typeof fetch === 'function',
    abort: typeof AbortController === 'function',
    perf: typeof performance !== 'undefined' && typeof performance.now === 'function',
    mo: typeof MutationObserver === 'function',
    raf: typeof requestAnimationFrame === 'function',
    xhr: typeof XMLHttpRequest === 'function'
  };

  function now() { return caps.perf ? performance.now() : Date.now(); }

  // --- Хранилище -----------------------------------------------------------
  function storeGet(key, def) {
    try {
      if (typeof Lampa !== 'undefined' && Lampa.Storage && Lampa.Storage.get) {
        var v = Lampa.Storage.get(key, def);
        return (v === undefined || v === null) ? def : v;
      }
      if (window.localStorage) {
        var raw = window.localStorage.getItem(key);
        return raw === null ? def : raw;
      }
    } catch (e) { }
    return def;
  }

  function storeSet(key, val) {
    try {
      if (typeof Lampa !== 'undefined' && Lampa.Storage && Lampa.Storage.set) {
        Lampa.Storage.set(key, val); return true;
      }
      if (window.localStorage) { window.localStorage.setItem(key, val); return true; }
    } catch (e) { }
    return false;
  }

  function parseJson(raw) {
    if (!raw) return null;
    try { return typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (e) { return null; }
  }

  // ======================================================================
  //  ЧАСТЬ 1. Замер Cloudflare (без изменений)
  // ======================================================================
  var cfSpeed = null;
  var cfMeasuring = false;
  var cfWaiters = [];

  function loadCf() {
    if (cfSpeed) return cfSpeed;
    var o = parseJson(storeGet(CF_SPEED_STORE, null));
    if (o && typeof o.mbps === 'number' && isFinite(o.mbps) && o.mbps > 0 && o.ts) cfSpeed = o;
    return cfSpeed;
  }

  function cfAge() { var s = loadCf(); return s ? (Date.now() - s.ts) : Infinity; }
  function cfFresh() { return cfAge() < CF_TTL; }
  function cfMbps() { var s = loadCf(); return (s && s.mbps > 0) ? s.mbps : null; }

  function measureCfOnce(bytes, cb) {
    if (!caps.fetch) { cb(null, 'нет fetch'); return; }

    var startedAt = 0, warmupEnd = 0, bytesAfter = 0, done = false;
    var controller = caps.abort ? new AbortController() : null;
    var timer = null;

    function stop(reason) {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (!startedAt) { cb(null, 'не началось'); return; }

      var measureMs = warmupEnd ? (now() - warmupEnd) : 0;
      if (bytesAfter < CF_MIN_MEASURED) { cb(null, 'мало данных: ' + bytesAfter); return; }
      if (measureMs < 200) { cb(null, 'окно короткое'); return; }

      var mbps = (bytesAfter * 8) / (measureMs / 1000) / 1000000;
      cb({ mbps: Math.round(mbps * 10) / 10, ts: Date.now(), bytes: bytesAfter, ms: Math.round(measureMs), source: 'cloudflare' }, null);
    }

    var url = 'https://speed.cloudflare.com/__down?bytes=' + bytes;
    var opts = { cache: 'no-store' };
    if (controller) opts.signal = controller.signal;

    timer = setTimeout(function () {
      if (controller) { try { controller.abort(); } catch (e) { } }
      stop('таймаут');
    }, CF_TIMEOUT_MS);

    startedAt = now();

    try {
      fetch(url, opts).then(function (res) {
        if (!res || !res.ok) { stop('HTTP ' + (res ? res.status : '?')); return; }
        if (!res.body || typeof res.body.getReader !== 'function') {
          return res.arrayBuffer().then(function (b) {
            var len = (b && b.byteLength) ? b.byteLength : 0;
            bytesAfter += len; warmupEnd = now();
          });
        }
        var reader = res.body.getReader();
        function pump() {
          return reader.read().then(function (r) {
            if (r.done) return;
            var len = (r.value && r.value.length) ? r.value.length : 0;
            if (!warmupEnd && (now() - startedAt) >= CF_WARMUP_MS) warmupEnd = now();
            if (warmupEnd) bytesAfter += len;
            return pump();
          });
        }
        return pump();
      }).then(function () { stop(); })
        .catch(function (e) { stop('ошибка'); });
    } catch (e) { stop('исключение'); }
  }

  function measureCf(cb) {
    if (cb) cfWaiters.push(cb);
    if (cfMeasuring) return;
    cfMeasuring = true;
    diag.push('CF: старт');

    var results = [];
    var attempt = 0;

    function next() {
      if (attempt >= 2) { finish(); return; }
      attempt++;
      measureCfOnce(attempt === 1 ? CF_MIN_BYTES : CF_MAX_BYTES, function (res, err) {
        if (res) { results.push(res); diag.push('CF: ' + res.mbps + ' Мбит/с'); }
        else diag.push('CF: ' + err);
        setTimeout(next, 300);
      });
    }

    function finish() {
      cfMeasuring = false;
      var w = cfWaiters.slice(); cfWaiters.length = 0;
      var result = null;
      if (results.length) {
        var vals = results.map(function (r) { return r.mbps; }).sort(function (a, b) { return a - b; });
        var mid = Math.floor(vals.length / 2);
        var median = vals.length % 2 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
        result = { mbps: median, ts: Date.now(), source: 'cloudflare', samples: vals.length };
        cfSpeed = result;
        storeSet(CF_SPEED_STORE, JSON.stringify(result));
        diag.push('CF: итог ' + median + ' Мбит/с');
      } else {
        diag.push('CF: недостоверно');
      }
      for (var i = 0; i < w.length; i++) { try { w[i](result); } catch (e) { } }
      remarkAll();
      paintDiag();
    }

    next();
  }

  // ======================================================================
  //  ЧАСТЬ 2. TorrServer: идентификация, состояние, статистика
  // ======================================================================
  var tsUrl = null;
  function getTsUrl() {
    if (tsUrl) return tsUrl;
    try {
      if (typeof Lampa !== 'undefined' && Lampa.Storage) {
        var u = Lampa.Storage.get('torrserver_url', '');
        if (u && typeof u === 'string') {
          tsUrl = u.replace(/\/+$/, '');
          if (tsUrl.indexOf('http') !== 0) tsUrl = 'http://' + tsUrl;
          return tsUrl;
        }
      }
    } catch (e) { }
    tsUrl = TS_URL_DEFAULT;
    return tsUrl;
  }

  function normTitle(s) {
    return String(s || '')
      .replace(/^\[LAMPA\]\s*/i, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function titleScore(a, b) {
    var wa = normTitle(a).split(' ').filter(Boolean);
    var wb = normTitle(b).split(' ').filter(Boolean);
    if (!wa.length || !wb.length) return 0;
    var setB = {};
    for (var i = 0; i < wb.length; i++) setB[wb[i]] = 1;
    var hit = 0;
    for (var j = 0; j < wa.length; j++) if (setB[wa[j]]) hit++;
    return hit / Math.max(wa.length, wb.length);
  }

  // Статистика: hash -> запись
  var tsStats = {};
  var prevBuffers = {};

  function loadTs() {
    var o = parseJson(storeGet(TS_STORE, null));
    if (!o || typeof o !== 'object') return;
    for (var k in o) {
      if (!Object.prototype.hasOwnProperty.call(o, k)) continue;
      var e = o[k];
      if (!e || !e.ts) continue;
      // Пункт 6: старая статистика восстанавливается как история,
      // но НЕ как текущая скорость: samples обнуляем.
      if ((Date.now() - e.ts) < TS_TTL * 2) {
        tsStats[k] = {
          hash: e.hash || k,
          title: e.title || '',
          size: e.size || 0,
          sessionId: e.sessionId || 0,
          samples: [],
          historical: { mbps: e.historicalMbps || null, ts: e.ts },
          ts: 0,
          state: 'unknown'
        };
      }
    }
  }

  function saveTs() {
    var snap = {};
    var keys = Object.keys(tsStats);
    keys.sort(function (a, b) { return (tsStats[a].ts || 0) - (tsStats[b].ts || 0); });
    if (keys.length > TS_CACHE_MAX) keys = keys.slice(keys.length - TS_CACHE_MAX);
    for (var i = 0; i < keys.length; i++) {
      var s = tsStats[keys[i]];
      var m = tsMetrics(s);
      snap[keys[i]] = {
        hash: s.hash, title: s.title, size: s.size,
        ts: s.ts, sessionId: s.sessionId,
        historicalMbps: (m && m.samples >= TS_MIN_SAMPLES) ? m.median : null
      };
    }
    storeSet(TS_STORE, JSON.stringify(snap));
  }

  // --- Сетевой слой с блокировкой (пункт 3) -------------------------------
  var inFlight = false;

  function fetchList(cb) {
    // Пункт 3: не допускаем параллельных запросов
    if (inFlight) { cb(null, 'busy', 'busy'); return; }
    inFlight = true;

    var finished = false;
    function done(list, err, kind) {
      if (finished) return;
      finished = true;
      inFlight = false;
      cb(list, err, kind);
    }

    var url = getTsUrl() + '/torrents';
    var body = '{"action":"list"}';

    function handle(text) {
      // Пункт 1: различаем корректный пустой ответ и ошибку
      try {
        var arr = JSON.parse(text);
        if (!Array.isArray(arr)) { done(null, 'не массив', 'error'); return; }
        done(arr, null, arr.length ? 'data' : 'empty');
      } catch (e) { done(null, 'разбор', 'error'); }
    }

    if (caps.xhr) {
      try {
        var xhr = new XMLHttpRequest();
        xhr.open('POST', url, true);
        xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.timeout = TS_REQUEST_TIMEOUT;
        xhr.onload = function () {
          if (xhr.status === 200) handle(xhr.responseText);
          else done(null, 'HTTP ' + xhr.status, 'error');
        };
        xhr.onerror = function () { done(null, 'сеть', 'error'); };
        xhr.ontimeout = function () { done(null, 'таймаут', 'timeout'); };
        xhr.send(body);
        return;
      } catch (e) {
        done(null, 'исключение', 'error');
        return;
      }
    }

    if (!caps.fetch) { done(null, 'нет транспорта', 'error'); return; }

    var ctrl = caps.abort ? new AbortController() : null;
    var to = setTimeout(function () {
      if (ctrl) { try { ctrl.abort(); } catch (e) { } }
      done(null, 'таймаут', 'timeout');
    }, TS_REQUEST_TIMEOUT);

    var o = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, cache: 'no-store' };
    if (ctrl) o.signal = ctrl.signal;

    fetch(url, o)
      .then(function (r) {
        clearTimeout(to);
        if (!r.ok) { done(null, 'HTTP ' + r.status, 'error'); return; }
        return r.text().then(handle);
      })
      .catch(function () { clearTimeout(to); done(null, 'сеть', 'error'); });
  }

  // --- Определение состояния (пункт 4) ------------------------------------
  // НЕ используем фиксированный порог "больше 1 МБ = полный".
  // Опираемся только на наблюдаемую динамику и факт загрузки.
  function classifyState(t, prevBuf, nowBuf) {
    var speed = (typeof t.download_speed === 'number') ? t.download_speed : 0;
    var mbps = speed * 8 / 1000000;
    var read = (typeof t.bytes_read === 'number') ? t.bytes_read : 0;

    // Активная загрузка — есть скорость
    if (mbps > 0.5) return 'downloading';

    // Скорости нет. Смотрим, что делает буфер.
    if (prevBuf === null) return 'unknown';

    var delta = nowBuf - prevBuf;
    if (delta < -65536) return 'draining';       // буфер уменьшается — плеер ест быстрее
    if (delta > 65536) return 'filling';         // буфер растёт без скорости — вряд ли
    return 'still';                              // буфер не меняется, загрузки нет
  }

  var EMPTY_STATE = 'unknown';

  // --- Метрики окна (пункт 7) --------------------------------------------
  function tsMetrics(st) {
    if (!st || !st.samples || !st.samples.length) return null;
    var valid = st.samples;
    var arr = valid.map(function (s) { return s.mbps; }).sort(function (a, b) { return a - b; });
    var mid = Math.floor(arr.length / 2);
    var median = arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
    var min = arr[0], max = arr[arr.length - 1];
    var stability = median > 0 ? Math.max(0, Math.min(1, 1 - (max - min) / Math.max(median, 0.01))) : 0;
    var bufferDelta = valid[valid.length - 1].buf - valid[0].buf;
    var activeCount = valid.filter(function (s) { return s.state === 'downloading'; }).length;

    return {
      median: Math.round(median * 10) / 10,
      min: Math.round(min * 10) / 10,
      max: Math.round(max * 10) / 10,
      stability: Math.round(stability * 100) / 100,
      bufferDelta: bufferDelta,
      state: valid[valid.length - 1].state,
      samples: valid.length,
      activeCount: activeCount,
      fresh: (Date.now() - st.ts) < TS_TTL
    };
  }

  // --- Мониторинг с адаптивным setTimeout (пункт 2) -----------------------
  var pollTimer = null;
  var polling = false;
  var emptyStreak = 0;
  var sessionId = Date.now();

  function hasActive() {
    for (var h in tsStats) {
      if (!Object.prototype.hasOwnProperty.call(tsStats, h)) continue;
      if (tsStats[h].state === 'downloading') return true;
    }
    return false;
  }

  function scheduleNext() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    var delay = hasActive() ? TS_POLL_ACTIVE : TS_POLL_IDLE;
    pollTimer = setTimeout(pollOnce, delay);
  }

  function pollOnce() {
    if (polling) return;       // защита от наложения
    polling = true;

    fetchList(function (list, err, kind) {
      polling = false;

      // Пункт 1: сетевая ошибка и тайм-аут НЕ считаются пустым ответом
      if (kind === 'error' || kind === 'timeout') {
        diag.push('TS: ' + (kind === 'timeout' ? 'тайм-аут' : 'ошибка') + ' (' + err + ')');
        scheduleNext();
        return;
      }

      if (kind === 'busy') { scheduleNext(); return; }

      // Корректный пустой ответ
      if (!list || !list.length) {
        emptyStreak++;
        if (emptyStreak >= EMPTY_LIMIT) {
          if (Object.keys(tsStats).length) {
            tsStats = {};
            prevBuffers = {};
            saveTs();
            diag.push('TS: пусто x' + emptyStreak + ' — статистика очищена');
            remarkAll();
            paintDiag();
          }
        }
        scheduleNext();
        return;
      }

      emptyStreak = 0;
      var nowMs = Date.now();
      var seen = {};

      for (var i = 0; i < list.length; i++) {
        var t = list[i];
        if (!t || !t.hash) continue;
        var hash = String(t.hash).toLowerCase();
        seen[hash] = 1;

        var buf = (typeof t.preloaded_bytes === 'number') ? t.preloaded_bytes : 0;
        var prevBuf = prevBuffers[hash] === undefined ? null : prevBuffers[hash];
        var state = classifyState(t, prevBuf, buf);
        prevBuffers[hash] = buf;

        var st = tsStats[hash];
        if (!st) {
          st = tsStats[hash] = {
            hash: hash, title: t.title || '', size: t.torrent_size || 0,
            samples: [], ts: nowMs, state: state, sessionId: sessionId,
            missing: 0, historical: null, bitrate: null
          };
        }

        st.title = t.title || st.title;
        st.size = t.torrent_size || st.size;
        st.state = state;
        st.ts = nowMs;
        st.missing = 0;

        var mbps = ((typeof t.download_speed === 'number' ? t.download_speed : 0) * 8) / 1000000;
        st.samples.push({ t: nowMs, mbps: mbps, buf: buf, state: state });

        // Журнал: запись факта замера (тип 'sample').
        // Пишем не каждый опрос, а только при смене состояния или раз в 10 с —
        // иначе журнал раздувается одинаковыми значениями.
        var lastRec = st.lastSampleRec;
        var stateChanged = !lastRec || lastRec.state !== state;
        var timePassed = !lastRec || (nowMs - lastRec.t) >= 10000;

        if (stateChanged || timePassed) {
          st.lastSampleRec = { state: state, t: nowMs };
          measureLog.add({
            kind: 'sample',
            hash: hash,
            speed: mbps,
            bitrate: null,
            buffer: Math.round(buf / 1048576 * 10) / 10,
            state: state,
            median: null,
            verdict: null,
            samples: st.samples.length
          });
        }

        var cutoff = nowMs - TS_WINDOW_MS;
        while (st.samples.length && st.samples[0].t < cutoff) st.samples.shift();
        if (st.samples.length > 20) st.samples.shift();
      }

      // Пункт 1: отсутствие каждой раздачи отслеживаем отдельно
      for (var h in tsStats) {
        if (!Object.prototype.hasOwnProperty.call(tsStats, h)) continue;
        if (seen[h]) continue;
        tsStats[h].missing = (tsStats[h].missing || 0) + 1;
        if (tsStats[h].missing >= MISSING_LIMIT) {
          diag.push('TS: раздача ' + h.slice(0, 8) + ' отсутствует x' + tsStats[h].missing + ' — удалена');
          delete tsStats[h];
          delete prevBuffers[h];
        }
      }

      saveTs();
      remarkAll();
      paintDiag();
      scheduleNext();
    });
  }

  function startMonitoring() {
    // Пункт 3: один таймер, повторный запуск игнорируется
    if (pollTimer || polling) { diag.push('TS: мониторинг уже идёт'); return; }
    diag.push('TS: мониторинг старт (активно ' + (TS_POLL_ACTIVE / 1000) + 'с / простой ' + (TS_POLL_IDLE / 1000) + 'с)');
    pollOnce();
  }

  function stopMonitoring() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
  }

  // --- Оценка по факту (пункт 4: только достоверные состояния) ------------
  function evaluateByFact(metrics, bitrate) {
    if (!metrics || !metrics.fresh) return null;
    if (metrics.samples < TS_MIN_SAMPLES) return null;
    if (bitrate === null || bitrate <= 0) return null;

    // Пункт 4: если загрузки нет — достоверно оценить нельзя
    if (metrics.state === 'still' || metrics.state === 'unknown') return null;
    if (metrics.state === 'draining') {
      // Буфер истощается — это точно плохо, но не утверждаем про канал
      return 2;
    }

    // state === 'downloading' или 'filling'
    if (metrics.activeCount < TS_MIN_SAMPLES) return null;

    var effective = metrics.median;
    if (metrics.stability < 0.5) effective = metrics.min;
    if (effective <= 0) return null;

    if (bitrate > effective * EDGE) return 2;
    if (bitrate > effective * SAFETY) return 1;
    return 0;
  }

  // ======================================================================
  //  ЧАСТЬ 3. Оценка по каналу
  // ======================================================================
  function num(text) {
    var m = String(text || '').replace(/\u00A0/g, ' ').match(/(\d+(?:[.,]\d+)?)/);
    return m ? parseFloat(m[1].replace(',', '.')) : null;
  }

  function sizeGb(text) {
    var t = String(text || '').replace(/\u00A0/g, ' ');
    var m = t.match(/(\d+(?:[.,]\d+)?)\s*(тб|гб|мб|tb|gb|mb)/i);
    if (!m) return null;
    var v = parseFloat(m[1].replace(',', '.'));
    var u = m[2].toLowerCase();
    if (u === 'тб' || u === 'tb') return v * 1024;
    if (u === 'мб' || u === 'mb') return v / 1024;
    return v;
  }

  function evaluateByChannel(channel, bitrate, seeds, sizeGbVal, runtime) {
    var hasBitrate = (bitrate !== null && bitrate > 0);
    var hasSize = (sizeGbVal !== null && sizeGbVal > 0);
    var hasChannel = (channel !== null && channel > 0);

    if (seeds !== null && seeds === 0) return 2;

    var score = 0, rated = false;

    if (hasChannel) {
      var effective = null;
      if (hasBitrate) effective = bitrate;
      else if (hasSize) {
        var minutes = (runtime !== null && runtime > 0) ? runtime : 120;
        effective = (sizeGbVal * 8 * 1024) / (minutes * 60);
      }
      if (effective !== null && effective > 0) {
        rated = true;
        if (effective > channel * EDGE) score = Math.max(score, 2);
        else if (effective > channel * SAFETY) score = Math.max(score, 1);
      }
    }

    if (seeds !== null && seeds > 0 && seeds < SEED_WARN) score = Math.max(score, 1);

    if (!rated && score === 0) return 3;
    if (!hasChannel && !hasBitrate && !hasSize && seeds === null) return 3;
    return score;
  }

  var LABELS = {
    0: { text: 'Хорошо',     cls: 'vc-good' },
    1: { text: 'На грани',   cls: 'vc-maybe' },
    2: { text: 'Не пойдёт',  cls: 'vc-bad' },
    3: { text: 'Нет данных', cls: 'vc-none' }
  };

  // ======================================================================
  //  ЧАСТЬ 4. Оформление (без изменений)
  // ======================================================================
  var STYLE_ID = 'vc-style';

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var css = [
      '.torrent-item.vc-good{box-shadow:inset 4px 0 0 #2ecc71!important}',
      '.torrent-item.vc-maybe{box-shadow:inset 4px 0 0 #f5c542!important}',
      '.torrent-item.vc-bad{box-shadow:inset 4px 0 0 #e74c3c!important}',
      '.torrent-item.vc-none{box-shadow:inset 4px 0 0 #7f8c8d!important}',
      '.vc-badge{display:inline-block;vertical-align:middle;',
      'font-size:.86em;font-weight:700;line-height:1;',
      'padding:.38em .55em;border-radius:.4em;margin-right:.7em;white-space:nowrap}',
      '.vc-good  .vc-badge{color:#0e2b1a;background:#2ecc71}',
      '.vc-maybe .vc-badge{color:#2b2408;background:#f5c542}',
      '.vc-bad   .vc-badge{color:#2b0d0a;background:#e74c3c}',
      '.vc-none  .vc-badge{color:#e8e8e8;background:#7f8c8d}',
      '.vc-good .torrent-item__bitrate span,.vc-good .torrent-item__seeds span,.vc-good .torrent-item__size{',
      'color:#2ecc71!important;border-color:#2ecc71!important;background:rgba(46,204,113,.12)!important}',
      '.vc-maybe .torrent-item__bitrate span,.vc-maybe .torrent-item__seeds span,.vc-maybe .torrent-item__size{',
      'color:#f5c542!important;border-color:#f5c542!important;background:rgba(245,197,66,.12)!important}',
      '.vc-bad .torrent-item__bitrate span,.vc-bad .torrent-item__seeds span,.vc-bad .torrent-item__size{',
      'color:#e74c3c!important;border-color:#e74c3c!important;background:rgba(231,76,60,.12)!important}',
      '.vc-none .torrent-item__bitrate span,.vc-none .torrent-item__seeds span,.vc-none .torrent-item__size{',
      'color:#95a5a6!important;border-color:#95a5a6!important;background:rgba(127,140,141,.12)!important}',
      '.vc-channel{display:inline-block;font-size:.86em;opacity:.75;margin-left:.6em;white-space:nowrap}',
      '#vc-diag{position:fixed;left:0;bottom:0;max-width:58%;max-height:38%;overflow:hidden;',
      'z-index:99999;background:rgba(0,0,0,.88);color:#9fe6a0;font:11px/1.35 monospace;',
      'padding:6px 8px;border-top-right-radius:6px;display:none;white-space:pre-wrap;pointer-events:none}',
      '#vc-diag.vc-diag--on{display:block}'
    ].join('');
    var s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = css;
    document.head.appendChild(s);
  }

  function paintDiag() {
    // Панель рисуется только при явном запросе ?vc_debug=1 или window.VC_DEBUG.
    // В обычном режиме (DEBUG=false) не создаём DOM-элемент вовсе.
    var wantPanel = DEBUG || /vc_debug=1/.test(location.search) || window.VC_DEBUG;
    if (!wantPanel) return;

    var el = document.getElementById('vc-diag');
    if (!el) {
      el = document.createElement('div');
      el.id = 'vc-diag';
      el.className = 'vc-diag--on';
      document.body.appendChild(el);
    }

    // После перезапуска показываем восстановленный журнал измерений
    var n = measureLog.count();
    var head = 'журнал: ' + n + ' записей (ключ ' + MEASURE_STORE + ')\n' +
               'последняя сессия: ' + (window.__vcSessionStart || '—') + '\n';
    el.textContent = head + diag.text();
  }

  // ======================================================================
  //  ЧАСТЬ 5. Карточки и идентификация (пункт 5)
  // ======================================================================
  function placeBadge(item, badge) {
    var bitrate = item.querySelector('.torrent-item__bitrate');
    if (bitrate && bitrate.parentElement) { bitrate.parentElement.insertBefore(badge, bitrate); return true; }
    var details = item.querySelector('.torrent-item__details');
    if (details) { details.insertBefore(badge, details.firstChild); return true; }
    return false;
  }

  // Пункт 5: при нескольких равных кандидатах НЕ выбираем произвольную
  function findStats(item, title, sizeGbVal) {
    if (sizeGbVal === null) return null;

    var candidates = [];
    for (var h in tsStats) {
      if (!Object.prototype.hasOwnProperty.call(tsStats, h)) continue;
      var st = tsStats[h];
      if (!st.size) continue;

      var gb = st.size / 1073741824;
      if (Math.abs(gb - sizeGbVal) > Math.max(gb * 0.01, 0.05)) continue;

      var score = titleScore(title, st.title);
      if (score >= 0.5) candidates.push({ st: st, score: score });
    }

    if (!candidates.length) return null;

    candidates.sort(function (a, b) { return b.score - a.score; });

    // Если лучший и второй почти равны — это неоднозначно, не выбираем
    if (candidates.length > 1 && Math.abs(candidates[0].score - candidates[1].score) < 0.05) {
      diag.push('TS: неоднозначная привязка (' + candidates.length + ' кандидатов) — пропуск');
      return null;
    }

    return candidates[0].st;
  }

  function markItem(item) {
    var bitrateEl = item.querySelector('.torrent-item__bitrate span');
    var seedsEl = item.querySelector('.torrent-item__seeds span');
    var sizeEl = item.querySelector('.torrent-item__size');
    var titleEl = item.querySelector('.torrent-item__title');

    var bitrate = bitrateEl ? num(bitrateEl.textContent) : null;
    var seeds = seedsEl ? num(seedsEl.textContent) : null;
    var sizeGbVal = sizeEl ? sizeGb(sizeEl.textContent) : null;
    var title = titleEl ? (titleEl.textContent || '') : '';

    if (bitrate === null && seeds === null && sizeGbVal === null) return;

    var preVerdict = evaluateByChannel(cfMbps(), bitrate, seeds, sizeGbVal, null);

    var st = findStats(item, title, sizeGbVal);
    var metrics = st ? tsMetrics(st) : null;
    var factVerdict = (metrics && bitrate !== null) ? evaluateByFact(metrics, bitrate) : null;

    var verdictFinal, factUsed = false;

    if (factVerdict !== null) {
      verdictFinal = factVerdict;
      if (seeds !== null && seeds > 0 && seeds < SEED_WARN) verdictFinal = Math.max(verdictFinal, 1);
      factUsed = true;
    } else {
      verdictFinal = preVerdict;
    }

    var info = LABELS[verdictFinal];
    var sig = [bitrate, seeds, sizeGbVal,
      factUsed ? (metrics.median + '/' + metrics.state + '/' + metrics.samples) : 'pre'
    ].join('|');

    if (item.getAttribute('data-vc-sig') === sig && item.querySelector('.vc-badge')) return;

    item.classList.remove('vc-good', 'vc-maybe', 'vc-bad', 'vc-none');
    item.classList.add(info.cls);

    var badge = item.querySelector('.vc-badge');
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'vc-badge';
      if (!placeBadge(item, badge)) return;
    }

    var text = info.text;
    if (factUsed) {
      text += ' · факт ' + metrics.median;
      if (metrics.state === 'draining') text += ' ↓буфер';
    }
    badge.textContent = text;
    item.setAttribute('data-vc-sig', sig);

    if (factUsed) {
      diag.push('карточка ' + sizeGbVal + ' ГБ ← факт ' + metrics.median +
        ', мин ' + metrics.min + ', стаб ' + metrics.stability + ', ' + metrics.state);
    }

    // Журнал: пишем только при реальной смене вердикта, а не на каждый пересчёт.
    // Иначе remarkAll() раздувает журнал на каждой карточке.
    var prevVerdict = item.getAttribute('data-vc-verdict');
    var prevFact = item.getAttribute('data-vc-fact');
    var curVerdict = String(verdictFinal);
    var curFact = factUsed ? '1' : '0';

    if (prevVerdict !== curVerdict || prevFact !== curFact) {
      item.setAttribute('data-vc-verdict', curVerdict);
      item.setAttribute('data-vc-fact', curFact);

      // Журнал: отдельная запись о смене вердикта (тип 'verdict')
      measureLog.add({
        kind: 'verdict',
        hash: factUsed && st ? st.hash : null,
        speed: factUsed ? metrics.median : null,
        bitrate: bitrate,
        buffer: factUsed && st && st.samples.length
          ? Math.round((st.samples[st.samples.length - 1].buf || 0) / 1048576 * 10) / 10
          : null,
        state: factUsed ? metrics.state : 'pre',
        median: factUsed ? metrics.median : null,
        verdict: verdictFinal,
        samples: factUsed ? metrics.samples : 0
      });
    }
  }

  function renderChannelInfo() {
    var heads = document.querySelectorAll('.torrents__head, .torrents .head');
    if (!heads.length) return;
    var head = heads[0];
    var mbps = cfMbps();
    var old = head.querySelector('.vc-channel');
    if (mbps === null) { if (old && old.parentNode) old.parentNode.removeChild(old); return; }
    if (!old) {
      old = document.createElement('span');
      old.className = 'vc-channel';
      head.appendChild(old);
    }
    var text = 'канал ~' + mbps + ' Мбит/с' + (cfFresh() ? '' : ' (устарело)');
    if (old.textContent !== text) old.textContent = text;
  }

  var lastCount = -1;

  function markAll() {
    var items = document.querySelectorAll('.torrent-item');
    for (var i = 0; i < items.length; i++) markItem(items[i]);
    renderChannelInfo();
    if (items.length !== lastCount) {
      lastCount = items.length;
      diag.push('карточек: ' + items.length);
      paintDiag();
    }
  }

  function remarkAll() {
    var items = document.querySelectorAll('.torrent-item');
    for (var i = 0; i < items.length; i++) items[i].removeAttribute('data-vc-sig');
    markAll();
  }

  var pending = false;
  function schedule() {
    if (pending) return;
    pending = true;
    var run = function () {
      pending = false;
      try { markAll(); } catch (e) { diag.push('markAll: ' + e.message); }
    };
    if (caps.raf) requestAnimationFrame(run); else setTimeout(run, 120);
  }

  function startObserver() {
    if (!caps.mo) {
      diag.push('MO нет — опрос');
      setInterval(function () { try { markAll(); } catch (e) { } }, 1500);
      return;
    }
    var mo = new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        var t = muts[i].target;
        if (t && t.closest && (t.closest('#vc-diag') || t.closest('.vc-badge'))) continue;
        schedule();
        return;
      }
    });
    mo.observe(document.body, { childList: true, subtree: true, characterData: false });
    diag.push('MutationObserver запущен');

    setInterval(function () {
      try {
        var items = document.querySelectorAll('.torrent-item');
        if (!items.length) return;
        for (var i = 0; i < items.length; i++) {
          if (!items[i].querySelector('.vc-badge')) { markAll(); return; }
        }
      } catch (e) { }
    }, 2000);
  }

  // ======================================================================
  //  ЧАСТЬ 6. Запуск
  // ======================================================================
  function registerPlugin() {
    try {
      if (typeof Lampa !== 'undefined') {
        Lampa.Manifest = Lampa.Manifest || {};
        Lampa.Manifest.plugins = Lampa.Manifest.plugins || {};
        Lampa.Manifest.plugins[PLUGIN_ID] = {
          type: 'other',
          name: 'Verdict Colors',
          version: VERSION,
          description: 'Метка на раздаче с учётом реальной скорости интернета.'
        };
      }
    } catch (e) { }
  }

  function start() {
    if (window[STARTED_FLAG]) { diag.push('start() уже был'); return; }
    window[STARTED_FLAG] = true;

    // Метка сессии: по ней видно, переживает ли localStorage перезапуск WebView
    window.__vcSessionStart = new Date().toISOString();

    var saved = diag.restore();
    var measCountBefore = measureLog.count();

    diag.push('=== start() v' + VERSION + ' ===');
    if (saved && saved.length) {
      diag.lines = saved.concat(diag.lines);
      diag.push('--- восстановлено ' + saved.length + ' строк ---');
    }
    // Пункт 3: журнал измерений восстановлен из localStorage
    diag.push('журнал измерений при старте: ' + measCountBefore + ' записей');

    diag.push('среда: fetch=' + caps.fetch + ' xhr=' + caps.xhr +
      ' abort=' + caps.abort + ' perf=' + caps.perf + ' MO=' + caps.mo);

    try {
      injectStyle();
      registerPlugin();
      loadCf();
      loadTs();

      lastCount = -1;
      markAll();
      startObserver();
      paintDiag();

      setTimeout(function () {
        if (!cfFresh()) measureCf(null);
        else markAll();
      }, 1500);

      startMonitoring();

      document.addEventListener('visibilitychange', function () {
        if (!document.hidden) {
          diag.push('возврат в приложение — немедленная проверка');
          if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
          pollOnce();
        }
      });

      diag.push('запуск завершён');
      paintDiag();
    } catch (e) {
      diag.push('ОШИБКА start(): ' + e.message);
      paintDiag();
    }
  }

  // Публичный API
  try {
    window.VerdictColors = window.VerdictColors || {};
    window.VerdictColors.version = VERSION;
    window.VerdictColors.diag = diag;
    window.VerdictColors.caps = caps;
    window.VerdictColors.evaluateByChannel = evaluateByChannel;
    window.VerdictColors.evaluateByFact = evaluateByFact;
    window.VerdictColors.classifyState = classifyState;
    window.VerdictColors.tsMetrics = tsMetrics;
    window.VerdictColors.titleScore = titleScore;
    window.VerdictColors.normTitle = normTitle;
    window.VerdictColors.findStats = findStats;
    window.VerdictColors.getCfSpeed = cfMbps;
    window.VerdictColors.getTsStats = function () { return tsStats; };
    window.VerdictColors.isInFlight = function () { return inFlight; };
    window.VerdictColors.measureCf = measureCf;
    window.VerdictColors.pollOnce = pollOnce;
    window.VerdictColors.startMonitoring = startMonitoring;
    window.VerdictColors.stopMonitoring = stopMonitoring;
    window.VerdictColors.markAll = markAll;
    // Пункт 6: очистка диагностического журнала
    window.VerdictColors.clearMeasureLog = function () {
      measureLog.clear();
      diag.push('журнал измерений очищен вручную');
      paintDiag();
      return true;
    };
    window.VerdictColors.dumpMeasureLog = function () {
      return measureLog.dump();
    };
    window.VerdictColors.measureLogKey = MEASURE_STORE;
    window.VerdictColors.reset = function () {
      cfSpeed = null; tsStats = {}; prevBuffers = {};
      storeSet(CF_SPEED_STORE, '');
      storeSet(TS_STORE, '');
      remarkAll();
    };
  } catch (e) { }

  if (window[READY_FLAG]) { diag.push('плагин уже загружен'); return; }
  window[READY_FLAG] = true;

  function boot() {
    if (typeof Lampa !== 'undefined' && Lampa.Listener && Lampa.Listener.follow) {
      Lampa.Listener.follow('app', function (e) { if (e.type === 'ready') start(); });
      if (window.appready) start();
      else diag.push('ждём app:ready');
    } else {
      setTimeout(boot, 300);
    }
  }

  boot();
})();
