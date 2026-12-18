/* IT-Covilhã Christmas Quiz: live quiz with a projected host screen and phones as controllers.
   Realtime messages go through a public MQTT broker (no server of our own needed).
   Host:   open the page with no parameters.
   Player: the QR code opens the page with ?g=<game code>&b=<broker>.
   Testing with another broker: add ?broker=wss://your.broker/mqtt to the host URL. */
(() => {
  'use strict';

  const NS = 'itcv-xmasquiz/v1';
  // Port 443 first: many university/office networks block the other ports.
  const BROKERS = [
    { url: 'wss://public.cloud.shiftr.io', username: 'public', password: 'public' },
    { url: 'wss://broker.emqx.io:8084/mqtt' },
    { url: 'wss://broker.hivemq.com:8884/mqtt' }
  ];
  const params = new URLSearchParams(location.search);
  const CUSTOM = params.get('broker');
  const CUSTOM_B = CUSTOM ? { url: CUSTOM } : null;
  // Questions are either in QUIZ.questions (plain) or encrypted in QUIZ.enc (unlocked on the host with a password).
  // Phones never read them from the files: the host sends each question when it is shown and its answer at the reveal.
  const prep = qs => qs.map((q, i) => ({ ...q, i, time: q.time || QUIZ.defaultTime || 20, multi: q.correct.length > 1 || !!q.multi }));
  let QS = Array.isArray(QUIZ.questions) ? prep(QUIZ.questions) : [];
  let N = QS.length;
  // Scoring: every right answer is worth PTS_CORRECT, plus a small speed bonus (up to PTS_SPEED).
  // With 1000 + 50 over 18 questions, the speed bonus can never outweigh one more right answer:
  // more right answers always ranks higher, speed only separates people with the same number right.
  const PTS_CORRECT = (QUIZ.points && QUIZ.points.correct) || 1000;
  const PTS_SPEED = QUIZ.points && QUIZ.points.speedBonus != null ? QUIZ.points.speedBonus : 50;
  const b64 = t => Uint8Array.from(atob(t), c => c.charCodeAt(0));
  async function decryptQuiz(pw) {
    const e = QUIZ.enc;
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64(e.salt), iterations: e.iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(e.iv) }, key, b64(e.data));
    return JSON.parse(new TextDecoder().decode(plain));
  }
  const app = document.getElementById('app');

  /* ---------- helpers ---------- */
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }
  };
  const rid = (n, abc = 'abcdefghijkmnpqrstuvwxyz23456789') => {
    const a = new Uint32Array(n); crypto.getRandomValues(a);
    return Array.from(a, x => abc[x % abc.length]).join('');
  };
  const parse = buf => { try { const t = buf.toString(); return t ? JSON.parse(t) : null; } catch (e) { return undefined; } };
  const ordinal = n => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
  const fmt = n => Number(n || 0).toLocaleString('en-US');
  const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));
  let toastT;
  const toast = msg => {
    const t = document.getElementById('toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600);
  };
  const confirmBox = (title, text, okLabel) => new Promise(res => {
    const m = document.createElement('div'); m.className = 'modal';
    m.innerHTML = `<div role="dialog" aria-modal="true"><h3>${esc(title)}</h3><p>${esc(text)}</p>
      <div class="btns"><button class="ghost" data-v="0">Cancel</button><button class="primary" data-v="1">${esc(okLabel)}</button></div></div>`;
    document.body.appendChild(m);
    m.querySelector('[data-v="1"]').focus();
    const done = v => { m.remove(); document.removeEventListener('keydown', onKey, true); res(v); };
    const onKey = e => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
    document.addEventListener('keydown', onKey, true);
    m.addEventListener('click', e => { const b = e.target.closest('button'); if (b) done(b.dataset.v === '1'); else if (e.target === m) done(false); });
  });

  const SHAPES = [
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.3l2.95 6.1 6.7.8-4.95 4.6 1.3 6.6L12 17.1l-6 3.3 1.3-6.6-4.95-4.6 6.7-.8z"/></svg>',
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1.8l10.2 10.2L12 22.2 1.8 12z"/></svg>',
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9.6" y="1.2" width="4.8" height="3.6" rx="1.2"/><circle cx="12" cy="14" r="8.6"/></svg>',
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1.5l8.8 14.8H14.2v5.9H9.8v-5.9H3.2z"/></svg>'
  ];
  const TREE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1l2 3.2h-1.3l3.6 5.3h-1.7l4.4 6.6H13.6V22h-3.2v-5.9H5l4.4-6.6H7.7l3.6-5.3H10z"/></svg>';
  const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  const CROSS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>';

  function mqttConnect(b, onMsg, onConn) {
    const o = { clientId: 'itq_' + rid(12), keepalive: 30, reconnectPeriod: 2000, connectTimeout: 9000, clean: true };
    if (b.username) { o.username = b.username; o.password = b.password; }
    const c = mqtt.connect(b.url, o);
    c.on('connect', () => onConn('on'));
    c.on('reconnect', () => onConn('connecting'));
    c.on('offline', () => onConn('off'));
    c.on('error', () => onConn('off'));
    c.on('message', onMsg);
    return c;
  }

  const gParam = (params.get('g') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  if (gParam) initPlayer(gParam); else initHost();

  /* ======================================================================
     HOST (projected screen)
     ====================================================================== */
  async function initHost() {
    document.body.classList.add('host');
    document.title = QUIZ.title + ' · host';
    if (QS.length || !QUIZ.enc) return startHost();
    const tryPw = async pw => { const qs = await decryptQuiz(pw); QS = prep(qs); N = QS.length; store.set('itq_pw', pw); };
    const remembered = store.get('itq_pw');
    if (remembered) { try { await tryPw(remembered); return startHost(); } catch (e) { store.del('itq_pw'); } }
    if (!window.crypto || !crypto.subtle) { app.innerHTML = '<p class="boot">Open this page from its https:// address to unlock the questions.</p>'; return; }
    app.innerHTML = `<section class="lock"><form id="lf" novalidate>
        <div class="brand">${TREE}<h1>${esc(QUIZ.title)}</h1><p>${esc(QUIZ.subtitle || '')}</p></div>
        <label for="pw">Quiz password</label>
        <input id="pw" type="password" autocomplete="current-password" required>
        <p class="err" id="perr" hidden>Wrong password. Try again.</p>
        <button class="primary big" type="submit">Unlock the questions</button>
        <p class="fine">Only needed once on this computer.</p>
      </form></section>`;
    const f = document.getElementById('lf'), pw = document.getElementById('pw'), err = document.getElementById('perr');
    pw.focus();
    pw.addEventListener('input', () => { err.hidden = true; });
    f.addEventListener('submit', async e => {
      e.preventDefault();
      try { await tryPw(pw.value); startHost(); }
      catch (x) { err.hidden = false; pw.select(); }
    });
  }

  function startHost() {
    const H = { code: '', b: 0, ph: 'lobby', q: -1, endAt: 0, cut: [], kick: [], players: {}, client: null, restored: false, conn: 'connecting' };
    let base = '', tickInt = 0, raf = 0, pubDebounce = 0, autoRevealT = 0;

    const saved = store.get('itq_host');
    const fresh = !saved || !saved.code || Date.now() - (saved.at || 0) > 4 * 3600e3 || (saved.custom || '') !== (CUSTOM || '');
    if (fresh) newCode(); else { H.code = saved.code; H.b = saved.b || 0; }

    function newCode() { H.code = rid(5, 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'); H.b = 0; }
    function saveHost() { store.set('itq_host', { code: H.code, b: H.b, at: Date.now(), custom: CUSTOM || '' }); }

    function joinURL() {
      const q = `?g=${H.code}` + (CUSTOM ? `&broker=${encodeURIComponent(CUSTOM)}` : `&b=${H.b}`);
      if (/^https?:$/.test(location.protocol)) return location.origin + location.pathname + q;
      return QUIZ.publicUrl ? QUIZ.publicUrl.replace(/[?#].*$/, '') + q : '';
    }

    /* --- connection with broker fallback --- */
    function connect() {
      const urls = CUSTOM_B ? [CUSTOM_B] : BROKERS;
      let i = H.b % urls.length, tries = 0;
      const attempt = () => {
        let up = false;
        tries++;
        const bt = document.querySelector('.boot');
        if (bt && tries > 1) bt.textContent = tries > urls.length
          ? 'Still trying to reach the live server… This network may be blocking it. Try another connection, such as a phone hotspot.'
          : `Connecting to the live server (attempt ${tries})…`;
        const c = mqttConnect(urls[i], onMsg, st => {
          if (st === 'on' && !up) { up = true; clearTimeout(fail); H.client = c; H.b = i; saveHost(); onFirstConnect(); }
          setConn(st);
        });
        const fail = setTimeout(() => { if (!up) { c.end(true); i = (i + 1) % urls.length; attempt(); } }, 9500);
      };
      attempt();
    }
    function onFirstConnect() {
      base = `${NS}/${H.code}`;
      H.client.subscribe(base + '/p/+', { qos: 1 });
      if (!H.restored && !fresh) {
        H.client.subscribe(base + '/s', { qos: 1 });
        setTimeout(finishRestore, 1800);
      } else finishRestore();
    }
    function finishRestore() {
      if (H.restored) return;
      H.restored = true;
      if (H.client) H.client.unsubscribe(base + '/s');
      render();
      pubState();
    }
    function setConn(st) {
      H.conn = st;
      const el = document.getElementById('conn');
      if (el) el.innerHTML = connHTML();
    }
    const connHTML = () => ({ on: '<span class="dot on"></span>Live', off: '<span class="dot off"></span>Offline: reconnecting', connecting: '<span class="dot"></span>Connecting…' }[H.conn]);

    function onMsg(topic, buf) {
      if (topic === base + '/s') {
        if (H.restored) return;
        const s = parse(buf);
        if (s && typeof s.ph === 'string' && s.q < N) {
          H.ph = s.ph; H.q = s.q | 0; H.cut = Array.isArray(s.cut) ? s.cut : []; H.kick = Array.isArray(s.kick) ? s.kick : [];
          if (H.ph === 'q') H.endAt = Date.now() + Math.max(3000, s.left | 0);
        }
        finishRestore();
        return;
      }
      if (!topic.startsWith(base + '/p/')) return;
      const pid = topic.slice(base.length + 3);
      if (!/^[a-z0-9]{6,16}$/.test(pid)) return;
      const d = parse(buf);
      if (d === undefined) return;
      if (!d || H.kick.includes(pid)) { delete H.players[pid]; }
      else {
        const name = String(d.n || '').replace(/\s+/g, ' ').trim().slice(0, 24);
        if (!name) return;
        H.players[pid] = { name, a: d.a && typeof d.a === 'object' ? d.a : {} };
      }
      onPlayers();
    }

    /* --- scoring --- */
    function answerOf(p, qi) {
      const q = QS[qi], r = p.a[qi];
      if (!Array.isArray(r) || !Array.isArray(r[0])) return null;
      const ch = [...new Set(r[0].map(Number))].filter(x => Number.isInteger(x) && x >= 0 && x < q.options.length);
      const ms = Number(r[1]);
      const limit = (H.cut[qi] != null ? H.cut[qi] : q.time * 1000) + 1500;
      if (!ch.length || !(ms >= 0) || ms > limit || (!q.multi && ch.length > 1)) return null;
      return { ch, ms };
    }
    function pointsOf(p, qi) {
      const a = answerOf(p, qi);
      if (!a) return { pts: 0, ok: false, ans: false };
      const q = QS[qi], T = q.time * 1000, ok = sameSet(a.ch, q.correct);
      return { pts: ok ? Math.round(PTS_CORRECT + PTS_SPEED * (1 - Math.min(a.ms, T) / T)) : 0, ok, ans: true };
    }
    const doneUpTo = () => (['rev', 'board', 'end'].includes(H.ph) ? H.q : H.q - 1);
    function standings(upTo) {
      const list = Object.entries(H.players).map(([pid, p]) => {
        let total = 0, last = { pts: 0, ok: false, ans: false };
        for (let i = 0; i <= upTo; i++) { const r = pointsOf(p, i); total += r.pts; if (i === upTo) last = r; }
        return { pid, name: p.name, total, last };
      }).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
      list.forEach((r, i) => { r.rank = i && list[i - 1].total === r.total ? list[i - 1].rank : i + 1; });
      return list;
    }
    function counts(qi) {
      const c = QS[qi].options.map(() => 0); let n = 0;
      for (const p of Object.values(H.players)) { const a = answerOf(p, qi); if (a) { n++; a.ch.forEach(j => c[j]++); } }
      return { c, n };
    }

    /* --- state broadcast (retained, so late joiners get it) --- */
    function pubState() {
      if (!H.client || !H.restored) return;
      const q = QS[H.q];
      const s = { ph: H.ph, q: H.q, n: N, dur: q ? q.time * 1000 : 0, left: H.ph === 'q' ? Math.max(0, H.endAt - Date.now()) : 0, cut: H.cut, kick: H.kick, t: Date.now() };
      if (q && H.ph !== 'lobby') {
        s.qd = { q: q.q, o: q.options, m: q.multi ? 1 : 0 };
        if (QUIZ.phoneImages && q.img) s.qd.img = q.img;
        if (H.ph !== 'q') s.k = q.correct;
      }
      if (['rev', 'board', 'end'].includes(H.ph)) {
        s.res = {};
        for (const r of standings(H.q)) s.res[r.pid] = [r.total, r.rank, r.last.pts, r.last.ok ? 1 : 0];
        s.np = Object.keys(H.players).length;
      }
      H.client.publish(base + '/s', JSON.stringify(s), { qos: 1, retain: true });
    }
    const pubSoon = () => { clearTimeout(pubDebounce); pubDebounce = setTimeout(pubState, 350); };

    /* --- flow --- */
    let lastAct = 0;
    const tooSoon = () => { const t = Date.now(); if (t - lastAct < 700) return true; lastAct = t; return false; };
    function go() {
      if (document.querySelector('.modal') || tooSoon()) return;
      if (H.ph === 'lobby') { H.q = 0; startQuestion(); }
      else if (H.ph === 'q') reveal();
      else if (H.ph === 'rev') { H.ph = H.q === N - 1 ? 'end' : 'board'; afterChange(); }
      else if (H.ph === 'board') { H.q++; startQuestion(); }
      else if (H.ph === 'end') newGame();
    }
    // One step back: undo an accidental click (results shown too early, skipped a screen, started the next question).
    function back() {
      if (document.querySelector('.modal') || H.ph === 'lobby' || tooSoon()) return;
      if (H.ph === 'rev') {
        const T = QS[H.q].time * 1000, used = H.cut[H.q] != null ? H.cut[H.q] : T;
        H.cut[H.q] = null; H.ph = 'q'; H.endAt = Date.now() + Math.max(5000, T - used);
      } else if (H.ph === 'board' || H.ph === 'end') H.ph = 'rev';
      else if (H.ph === 'q') {
        H.cut[H.q] = null;
        if (H.q === 0) { H.q = -1; H.ph = 'lobby'; } else { H.q--; H.ph = 'board'; }
      }
      afterChange();
      toast('Went back one step');
    }
    function startQuestion() {
      H.ph = 'q'; H.cut[H.q] = null; H.endAt = Date.now() + QS[H.q].time * 1000;
      afterChange(); onPlayers();
    }
    function reveal() {
      if (H.ph !== 'q') return;
      const T = QS[H.q].time * 1000;
      H.cut[H.q] = Math.min(T, Math.max(0, T - (H.endAt - Date.now())));
      H.ph = 'rev'; afterChange();
    }
    function afterChange() { saveHost(); render(); pubState(); }
    async function newGame() {
      if (!(await confirmBox('Start a new game?', 'Everyone will need to scan the new QR code. Current scores are cleared.', 'New game'))) return;
      if (H.client) {
        H.client.publish(base + '/s', '', { qos: 1, retain: true });
        Object.keys(H.players).forEach(pid => H.client.publish(base + '/p/' + pid, '', { qos: 1, retain: true }));
        H.client.unsubscribe(base + '/p/+');
      }
      newCode(); H.ph = 'lobby'; H.q = -1; H.cut = []; H.kick = []; H.players = {};
      base = `${NS}/${H.code}`; saveHost();
      if (H.client) H.client.subscribe(base + '/p/+', { qos: 1 });
      render(); pubState();
    }
    async function kick(pid) {
      const p = H.players[pid]; if (!p) return;
      if (!(await confirmBox(`Remove ${p.name}?`, 'They will be taken out of the game and can rejoin with another name.', 'Remove'))) return;
      H.kick.push(pid); delete H.players[pid];
      if (H.client) H.client.publish(base + '/p/' + pid, '', { qos: 1, retain: true });
      onPlayers(); pubState();
    }

    function onPlayers() {
      if (H.ph === 'lobby') renderChips();
      else if (H.ph === 'q') {
        const { n } = counts(H.q), total = Object.keys(H.players).length;
        const a = document.getElementById('acount'), t = document.getElementById('ptotal');
        if (a) a.textContent = n; if (t) t.textContent = total;
        clearTimeout(autoRevealT);
        if (total > 0 && n >= total) autoRevealT = setTimeout(() => { if (counts(H.q).n >= Object.keys(H.players).length) reveal(); }, 900);
      } else if (H.ph === 'rev') { updateRevealCounts(); pubSoon(); }
      else pubSoon();
    }

    /* --- rendering --- */
    function render() {
      cancelAnimationFrame(raf); clearInterval(tickInt);
      document.querySelector('.confetti')?.remove();
      if (!H.restored) { app.innerHTML = '<p class="boot">Connecting to the live server…</p>'; return; }
      if (H.ph === 'lobby') renderLobby();
      else if (H.ph === 'q' || H.ph === 'rev') renderQuestion();
      else if (H.ph === 'board') renderBoard();
      else renderEnd();
    }
    const bar = (label, disabled) => `<footer class="hostbar"><span id="conn">${connHTML()}</span><span>Game <b>${esc(H.code)}</b></span><button class="ghost" id="fs" title="Full screen (F)">Full screen</button><button class="ghost" id="ng">New game</button><span class="grow"></span><span>→ next · ← back</span>${H.ph !== 'lobby' ? '<button class="ghost" id="bk" title="Go back one step (←)">Back</button>' : ''}<button class="primary" id="go"${disabled ? ' disabled' : ''}>${esc(label)}</button></footer>`;
    function wire() {
      document.getElementById('go')?.addEventListener('click', go);
      document.getElementById('bk')?.addEventListener('click', back);
      document.getElementById('ng')?.addEventListener('click', newGame);
      document.getElementById('fs')?.addEventListener('click', toggleFS);
    }

    function renderLobby() {
      const url = joinURL();
      let qr = '';
      if (url && window.qrcode) { const g = qrcode(0, 'M'); g.addData(url); g.make(); qr = g.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); }
      app.innerHTML = `
        <section class="screen lobby">
          <div class="l-left">
            <p class="sub">${esc(QUIZ.subtitle || '')}</p>
            <h1>${esc(QUIZ.title)}</h1>
            <div class="scan"><div class="qrcard">${qr}</div><p>Scan with your phone camera to join</p></div>
            ${url ? `<p class="joinurl">Or open <b>${esc(url.replace(/^https?:\/\//, ''))}</b></p>` : '<p class="warn">Open this page from its web address (not as a local file) so phones can join.</p>'}
          </div>
          <div class="l-right">
            <div class="l-head"><h2>Players</h2><span class="count" id="pcount">0</span></div>
            <div class="wm" aria-hidden="true"><i></i></div>
            <ul class="chips" id="plist"></ul>
            <p class="hint" id="phint"></p>
          </div>
        </section>${bar('Start quiz')}`;
      wire(); renderChips();
    }
    function renderChips() {
      const ul = document.getElementById('plist'); if (!ul) return;
      const have = new Set([...ul.children].map(li => li.dataset.pid));
      const ids = Object.keys(H.players);
      [...ul.children].forEach(li => { if (!H.players[li.dataset.pid]) li.remove(); });
      ids.forEach(pid => {
        if (have.has(pid)) { ul.querySelector(`[data-pid="${pid}"] button`).textContent = H.players[pid].name; return; }
        const li = document.createElement('li'); li.dataset.pid = pid;
        const b = document.createElement('button'); b.textContent = H.players[pid].name; b.title = 'Click to remove';
        b.addEventListener('click', () => kick(pid));
        li.appendChild(b); ul.appendChild(li);
      });
      ul.dataset.size = ids.length > 70 ? 'xs' : ids.length > 45 ? 's' : ids.length > 24 ? 'm' : '';
      document.getElementById('pcount').textContent = ids.length;
      document.getElementById('phint').textContent = ids.length ? 'Click a name to remove it. Press Start when everyone is in.' : 'Waiting for players to join…';
    }

    function imgHTML(q) {
      return `<figure class="qimg">${q.img ? `<img src="${esc(q.img)}" alt="" onerror="this.parentNode.innerHTML=window.__ph(${q.i})">` : window.__ph(q.i)}</figure>`;
    }
    window.__ph = i => `<div class="ph">${TREE}<span>Question ${i + 1}</span></div>`;

    function renderQuestion() {
      const q = QS[H.q], rev = H.ph === 'rev';
      const long = q.options.some(o => o.length > 42);
      const { c, n } = counts(H.q), total = Object.keys(H.players).length;
      const R = 52, C = 2 * Math.PI * R;
      app.innerHTML = `
        <section class="screen qs">
          <header class="qhead">
            <span class="pill">Question ${H.q + 1} of ${N}</span>
            ${q.multi ? '<span class="pill multi">Select all that apply</span>' : ''}
            <span class="ans"><b id="acount">${n}</b> / <span id="ptotal">${total}</span> answered</span>
            ${rev ? '' : `<div class="timer" id="timer"><svg viewBox="0 0 120 120"><circle class="bgc" cx="60" cy="60" r="${R}"/><circle class="fg" id="tfg" cx="60" cy="60" r="${R}" stroke-dasharray="${C}" stroke-dashoffset="0"/></svg><span id="tsec">${q.time}</span></div>`}
          </header>
          <div class="qbody">${imgHTML(q)}<h1 class="qtext${q.q.length > 90 ? ' long' : ''}">${esc(q.q)}</h1></div>
          <div class="tiles n${q.options.length}${long ? ' long' : ''}" id="tiles">
            ${q.options.map((o, j) => {
              const ok = q.correct.includes(j);
              return `<div class="tile c${j}${rev ? (ok ? ' ok' : ' no') : ''}">${rev ? '<span class="bar"></span>' : ''}<span class="sh">${SHAPES[j]}</span><span class="tx">${esc(o)}</span>${rev ? `<span class="ct">${c[j]}</span><span class="mk">${ok ? CHECK : CROSS}</span>` : ''}</div>`;
            }).join('')}
          </div>
        </section>${bar(rev ? (H.q === N - 1 ? 'Final results' : 'Leaderboard') : 'Show results')}`;
      wire();
      if (rev) requestAnimationFrame(() => requestAnimationFrame(updateRevealCounts));
      else {
        const fg = document.getElementById('tfg'), sec = document.getElementById('tsec'), tm = document.getElementById('timer');
        const T = q.time * 1000;
        const frame = () => {
          const left = Math.max(0, H.endAt - Date.now());
          fg.setAttribute('stroke-dashoffset', String(C * (1 - left / T)));
          sec.textContent = Math.ceil(left / 1000);
          tm.classList.toggle('low', left < 5000);
          if (left <= 0) { reveal(); return; }
          raf = requestAnimationFrame(frame);
        };
        frame();
        tickInt = setInterval(pubState, 1000);
        if (QS[H.q + 1]?.img) { const im = new Image(); im.src = QS[H.q + 1].img; }
      }
    }
    function updateRevealCounts() {
      const tiles = document.querySelectorAll('#tiles .tile'); if (!tiles.length) return;
      const { c, n } = counts(H.q), max = Math.max(1, ...c);
      tiles.forEach((t, j) => { t.querySelector('.bar').style.width = (c[j] / max * 100) + '%'; t.querySelector('.ct').textContent = c[j]; });
      const a = document.getElementById('acount'); if (a) a.textContent = n;
    }

    function renderBoard() {
      const now = standings(H.q), prev = standings(H.q - 1);
      const prevRank = Object.fromEntries(prev.map(r => [r.pid, r.rank]));
      const top = now.slice(0, 5), max = Math.max(1, top[0]?.total || 1);
      app.innerHTML = `
        <section class="screen board">
          <h1>Leaderboard after question ${H.q + 1}</h1>
          ${top.length ? `<ol class="rows">${top.map((r, i) => {
            const up = prevRank[r.pid] && prevRank[r.pid] > r.rank ? ` <span class="gain">▲ ${prevRank[r.pid] - r.rank}</span>` : '';
            return `<li class="row" style="animation-delay:${i * 0.12}s"><span class="fill" style="width:${r.total / max * 100}%"></span><span class="rk">${r.rank}</span><span class="nm">${esc(r.name)}${up}</span><span class="pts">${r.last.pts ? `<span class="gain">+${fmt(r.last.pts)}</span>` : ''}${fmt(r.total)}</span></li>`;
          }).join('')}</ol>` : '<p class="empty">No players yet.</p>'}
        </section>${bar(H.q === N - 1 ? 'Final results' : 'Next question')}`;
      wire();
      if (QS[H.q + 1]?.img) { const im = new Image(); im.src = QS[H.q + 1].img; }
    }

    function renderEnd() {
      const all = standings(N - 1);
      const pod = all.slice(0, 3), rest = all.slice(3, 15);
      app.innerHTML = `
        <section class="screen end">
          <h1>And the winners are…</h1>
          <div class="podium">${pod.map((r, i) => `<div class="pod p${i + 1}"><span class="who">${esc(r.name)}</span><span class="sc">${fmt(r.total)} pts</span><div class="blk">${r.rank}</div></div>`).join('') || '<p class="empty">No players this time.</p>'}</div>
          ${rest.length ? `<ol class="rest">${rest.map(r => `<li><b>${r.rank}</b>${esc(r.name)} · ${fmt(r.total)}</li>`).join('')}</ol>` : '<span></span>'}
        </section>${bar('New game')}`;
      wire();
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const box = document.createElement('div'); box.className = 'confetti';
        const cols = ['#ffc443', '#e5384f', '#17a362', '#2d7fe3', '#fff7ec'];
        box.innerHTML = Array.from({ length: 90 }, () => `<i style="left:${Math.random() * 100}vw;background:${cols[Math.random() * 5 | 0]};animation-duration:${3 + Math.random() * 3}s;animation-delay:${1.6 + Math.random() * 2.5}s"></i>`).join('');
        document.body.appendChild(box);
      }
    }

    function toggleFS() {
      try { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen(); } catch (e) { /* not allowed */ }
    }
    document.addEventListener('keydown', e => {
      if (e.target.closest('input,textarea') || document.querySelector('.modal') || e.repeat) return;
      if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowRight' || e.key === 'PageDown') {
        if (e.target.closest('button') && e.target.id !== 'go' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const b = document.getElementById('go'); if (b && !b.disabled) go();
      } else if (e.key === 'ArrowLeft' || e.key === 'Backspace' || e.key === 'PageUp') {
        e.preventDefault(); back();
      } else if (e.key === 'f' || e.key === 'F') toggleFS();
    });

    render();
    connect();
  }

  /* ======================================================================
     PLAYER (phone)
     ====================================================================== */
  function initPlayer(code) {
    document.body.classList.add('player');
    const key = 'itq_p_' + code;
    const saved = store.get(key) || {};
    const P = { pid: saved.pid || '', name: saved.name || '', a: saved.a || {}, st: null, start: {}, endAt: 0, view: '', sel: [], client: null, conn: 'connecting', waitT: 0 };
    const base = `${NS}/${code}`;
    const url = CUSTOM_B || BROKERS[Math.min(BROKERS.length - 1, Math.max(0, parseInt(params.get('b') || '0', 10) || 0))];
    let raf = 0;
    const save = () => store.set(key, { pid: P.pid, name: P.name, a: P.a });

    function connect() {
      if (P.client) return;
      P.client = mqttConnect(url, onMsg, st => {
        P.conn = st;
        if (st === 'on') { P.client.subscribe(base + '/s', { qos: 1 }); publishMe(); }
        const d = document.getElementById('pdot'); if (d) d.className = 'dot ' + (st === 'on' ? 'on' : st === 'off' ? 'off' : '');
      });
      clearTimeout(P.waitT);
      P.waitT = setTimeout(() => { if (!P.st) { P.slow = true; render(true); } }, 7000);
    }
    function publishMe() {
      if (P.client && P.pid) P.client.publish(`${base}/p/${P.pid}`, JSON.stringify({ n: P.name, a: P.a }), { qos: 1, retain: true });
    }
    function onMsg(topic, buf) {
      if (topic !== base + '/s') return;
      const s = parse(buf);
      if (s === undefined) return;
      if (s === null) { P.st = { ph: 'gone' }; render(); return; }
      if (Array.isArray(s.kick) && s.kick.includes(P.pid)) { kicked(); return; }
      P.st = s;
      if (s.ph === 'q') {
        const now = Date.now();
        P.start[s.q] = now - Math.max(0, (s.dur | 0) - (s.left | 0));
        P.endAt = now + (s.left | 0);
      }
      render();
    }
    function kicked() {
      P.client?.publish(`${base}/p/${P.pid}`, '', { qos: 1, retain: true });
      P.pid = ''; P.a = {}; P.st = null; store.del(key);
      P.view = 'kicked';
      shell(`<div class="center"><div class="big-ic no">${CROSS}</div><h2>You were removed</h2><p>The host removed your name. You can join again with a different one.</p><button class="primary" id="again">Join again</button></div>`);
      document.getElementById('again').addEventListener('click', () => { P.view = ''; renderName(); });
    }

    function myRes() { return P.st && P.st.res && P.st.res[P.pid]; }
    function shell(inner, cls = '') {
      const r = myRes();
      app.innerHTML = `<header class="ptop"><span id="pdot" class="dot ${P.conn === 'on' ? 'on' : P.conn === 'off' ? 'off' : ''}"></span><span class="me">${esc(P.name)}</span><span class="psc">${r ? fmt(r[0]) + ' pts' : ''}</span></header><section class="pbody ${cls}">${inner}</section>`;
    }

    function viewKey() {
      const s = P.st; if (!s) return 'wait0';
      if (s.ph === 'q') {
        if (P.a[s.q]) return 'locked:' + s.q;
        return (Date.now() >= P.endAt ? 'timeup:' : 'q:') + s.q;
      }
      return s.ph + ':' + s.q + ':' + JSON.stringify(myRes() || 0);
    }
    function render(force) {
      if (!P.pid) return;
      const k = viewKey();
      if (k === P.view && !force) return;
      P.view = k;
      cancelAnimationFrame(raf);
      const s = P.st;
      if (!s) return renderWait();
      if (s.ph === 'gone') return shell(`<div class="center"><div class="big-ic tree">${TREE}</div><h2>This game has ended</h2><p>Thanks for playing! Scan the new code on the big screen to join another game.</p></div>`);
      if (s.ph === 'lobby') return renderWait();
      const q = qFromState(s); if (!q) return renderWait();
      if (s.ph === 'q') {
        if (P.a[s.q]) return renderLocked(q);
        if (Date.now() >= P.endAt) return shell(`<div class="center"><div class="big-ic">${clock()}</div><h2>Time's up!</h2><p>Look at the big screen for the answer.</p></div>`);
        return renderQ(q);
      }
      if (s.ph === 'rev' || s.ph === 'board') return renderResult(q, s.ph === 'board');
      if (s.ph === 'end') return renderEnd();
    }
    function qFromState(s) {
      const d = s.qd;
      if (!d || !Array.isArray(d.o) || !d.o.length) return null;
      return {
        i: s.q | 0, q: String(d.q || ''), options: d.o.slice(0, 4).map(String), multi: !!d.m,
        time: Math.max(1, (s.dur | 0) / 1000), correct: Array.isArray(s.k) ? s.k.map(Number) : [],
        img: typeof d.img === 'string' && /^img\/[\w.-]+$/.test(d.img) ? d.img : null
      };
    }
    const clock = () => '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';

    function renderName() {
      app.innerHTML = `<section class="pbody pjoin">
        <div class="brand">${TREE}<h1>${esc(QUIZ.title)}</h1><p>${esc(QUIZ.subtitle || '')}</p></div>
        <form id="jf" novalidate>
          <label for="nm">Your name</label>
          <input id="nm" name="nm" maxlength="20" autocomplete="nickname" autocapitalize="words" enterkeyhint="go" placeholder="Type your name" required>
          <p class="err" id="err" hidden>Please enter your name to join.</p>
          <button class="primary big" type="submit">Join the quiz</button>
        </form>
        <p class="fine">Game ${esc(code)}</p>
      </section>`;
      const f = document.getElementById('jf'), nm = document.getElementById('nm'), err = document.getElementById('err');
      if (P.name) nm.value = P.name;
      nm.addEventListener('input', () => { err.hidden = true; nm.classList.remove('bad'); });
      f.addEventListener('submit', e => {
        e.preventDefault();
        const name = nm.value.replace(/\s+/g, ' ').trim().slice(0, 20);
        if (!name) { err.hidden = false; nm.classList.add('bad'); nm.focus(); return; }
        P.name = name; P.pid = rid(10); P.a = {}; save();
        nm.blur();
        P.view = ''; render(true);
        if (P.client && P.client.connected) publishMe(); else connect();
      });
    }

    function renderWait() {
      const slow = P.slow;
      shell(`<div class="center"><div class="big-ic tree swing">${TREE}</div><h2>You're in!</h2>
        <p>${P.st ? 'Look at the big screen. The quiz starts soon.' : (slow ? 'Still connecting… Make sure the quiz is open on the big screen and you have internet.' : 'Connecting…')}</p>
        <button class="link" id="chg">Not ${esc(P.name)}? Change name</button></div>`);
      document.getElementById('chg').addEventListener('click', () => {
        if (P.client && P.pid) P.client.publish(`${base}/p/${P.pid}`, '', { qos: 1, retain: true });
        P.pid = ''; store.del(key); renderName();
      });
    }

    function renderQ(q) {
      P.sel = [];
      shell(`<div class="pqhead"><span>Question ${q.i + 1} of ${P.st.n | 0}</span>${q.multi ? '<span class="pill multi">Select all that apply</span>' : ''}</div>
        <div class="tbar" id="tbar"><i id="tfill"></i></div>
        ${q.img && QUIZ.phoneImages ? `<img class="pimg" src="${esc(q.img)}" alt="" onerror="this.remove()">` : ''}
        <p class="pqt">${esc(q.q)}</p>
        <div class="opts n${q.options.length}" id="opts">${q.options.map((o, j) => `<button class="opt c${j}" data-j="${j}"${q.multi ? ' aria-pressed="false"' : ''}><span class="sh">${SHAPES[j]}</span><span class="tx">${esc(o)}</span>${q.multi ? `<span class="tick">${CHECK}</span>` : ''}</button>`).join('')}</div>
        ${q.multi ? '<button class="primary big" id="send" disabled>Submit answer</button>' : ''}`);
      document.getElementById('opts').addEventListener('click', e => {
        const b = e.target.closest('.opt'); if (!b) return;
        const j = +b.dataset.j;
        if (!q.multi) return submit(q, [j]);
        const on = b.getAttribute('aria-pressed') !== 'true';
        b.setAttribute('aria-pressed', String(on));
        P.sel = on ? [...P.sel, j] : P.sel.filter(x => x !== j);
        document.getElementById('send').disabled = !P.sel.length;
      });
      if (q.multi) document.getElementById('send').addEventListener('click', () => { if (P.sel.length) submit(q, [...P.sel].sort()); });
      const fill = document.getElementById('tfill'), tb = document.getElementById('tbar'), T = q.time * 1000;
      const frame = () => {
        const left = Math.max(0, P.endAt - Date.now());
        fill.style.width = (left / T * 100) + '%';
        tb.classList.toggle('low', left < 5000);
        if (left <= 0) { render(); return; }
        raf = requestAnimationFrame(frame);
      };
      frame();
    }
    function submit(q, ch) {
      if (P.a[q.i] || Date.now() > P.endAt + 300) return;
      const ms = Math.max(0, Date.now() - (P.start[q.i] ?? Date.now()));
      P.a[q.i] = [ch, ms]; save(); publishMe();
      try { navigator.vibrate && navigator.vibrate(30); } catch (e) { /* ignore */ }
      render();
    }
    function chosenHTML(q, ch) { return `<div class="chosen">${ch.map(j => `<span class="c${j}">${esc(q.options[j])}</span>`).join('')}</div>`; }
    function renderLocked(q) {
      shell(`<div class="center"><div class="big-ic">${CHECK}</div><h2>Answer locked in</h2>${chosenHTML(q, P.a[q.i][0])}<p>Waiting for the others…</p></div>`);
    }
    function renderResult(q, board) {
      const r = myRes(), mine = P.a[q.i];
      if (!r) return shell(`<div class="center"><div class="big-ic tree">${TREE}</div><h2>Get ready</h2><p>You'll score from the next question.</p></div>`);
      const [total, rank, pts, ok] = r, np = P.st.np || 0;
      if (board) return shell(`<div class="center"><div class="big-ic tree">${TREE}</div><h2>You're ${ordinal(rank)}</h2><div class="stat"><span><b>${fmt(total)}</b> points</span><span>${np} players</span></div><p>Next question coming up…</p></div>`);
      const right = `<p>Correct answer${q.correct.length > 1 ? 's' : ''}:</p>${chosenHTML(q, q.correct)}`;
      shell(`<div class="center">
        <div class="big-ic ${ok ? 'ok' : 'no'}">${ok ? CHECK : CROSS}</div>
        <h2>${ok ? 'Correct!' : mine ? 'Not this time' : 'No answer'}</h2>
        ${ok ? `<div class="gainbig">+${fmt(pts)}</div>` : right}
        <div class="stat"><span><b>${fmt(total)}</b> points</span><span>You're <b>${ordinal(rank)}</b></span></div>
      </div>`);
    }
    function renderEnd() {
      const r = myRes();
      if (!r) return shell(`<div class="center"><div class="big-ic tree">${TREE}</div><h2>That's a wrap!</h2><p>Thanks for playing.</p></div>`);
      const [total, rank] = r;
      shell(`<div class="center"><div class="big-ic ${rank <= 3 ? 'tree' : ''}">${rank <= 3 ? TREE : CHECK}</div>
        <h2>${rank === 1 ? 'You won!' : rank <= 3 ? 'On the podium!' : "That's a wrap!"}</h2>
        <div class="stat"><span>Final place <b>${ordinal(rank)}</b> of ${P.st.np || 0}</span><span><b>${fmt(total)}</b> points</span></div>
        <p>Merry Christmas and thanks for playing!</p></div>`);
    }

    if (P.pid && P.name) { render(true); connect(); }
    else renderName();
  }
})();
