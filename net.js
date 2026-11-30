/* =====================================================================
   Сеть: зрители и второй игрок подключаются к хосту напрямую (WebRTC через
   PeerJS). Сервера у нас нет — GitHub Pages только раздаёт файлы, поэтому
   используется бесплатный сервер знакомства PeerJS.

   Хост принимает подключения двух ролей:
     'spec' — зритель (только смотрит),
     'p2'   — второй игрок (шлёт своё положение и действия).
   Пока хост не вызвал start() (игра не началась), подключённые ждут в
   «комнате ожидания» и не получают ни кадра игры.
   ===================================================================== */

let libPromise = null;
function loadPeerLib() {
  if (window.Peer) return Promise.resolve();
  if (!libPromise) {
    libPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js';
      s.onload = resolve;
      s.onerror = () => reject(new Error('Не удалось загрузить PeerJS'));
      document.head.appendChild(s);
    });
  }
  return libPromise;
}

const ALPH = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function randCode(n = 6) {
  let s = '';
  for (let i = 0; i < n; i++) s += ALPH[Math.floor(Math.random() * ALPH.length)];
  return s;
}

/** Хост: { code, started, start(), send(obj), count(), counts(), sendP2(obj) } */
export async function startHost({ onPeople, onP2Data, onError, started = false } = {}) {
  await loadPeerLib();
  let code = '';
  try { code = localStorage.getItem('kd_host_code') || ''; } catch (e) { /* ignore */ }
  if (!/^[A-Z0-9]{6}$/.test(code)) code = randCode();

  return new Promise((resolve, reject) => {
    const conns = new Map();          // conn -> { role, active }
    let p2conn = null;
    const api = {
      code: '',
      started,
      send(obj) { for (const [c, m] of conns) { if (m.active && c.open) { try { c.send(obj); } catch (e) { /* ignore */ } } } },
      sendP2(obj) { if (p2conn && p2conn.open) { try { p2conn.send(obj); } catch (e) { /* ignore */ } } },
      counts() {
        let spec = 0, p2 = 0, waiting = 0;
        for (const [, m] of conns) { if (!m.active) waiting++; if (m.role === 'p2') p2++; else spec++; }
        return { spec, p2, waiting };
      },
      count() { let n = 0; for (const [, m] of conns) if (m.active) n++; return n; },
      start() {
        api.started = true;
        for (const [c, m] of conns) { if (!m.active) { m.active = true; try { c.send({ t: 'start' }); } catch (e) { /* ignore */ } } }
        notify();
      },
    };
    const notify = () => { if (onPeople) onPeople(api.counts()); };
    const attempt = (c, n) => {
      const peer = new window.Peer('kd-' + c);
      peer.on('open', () => {
        try { localStorage.setItem('kd_host_code', c); } catch (e) { /* ignore */ }
        api.code = c;
        resolve(api);
      });
      peer.on('connection', (conn) => {
        conn.on('data', (msg) => {
          if (!msg || typeof msg !== 'object') return;
          if (msg.t === 'hello') {
            if (conns.has(conn)) return;
            const role = msg.r === 'p2' ? 'p2' : 'spec';
            if (role === 'p2' && p2conn && p2conn.open) { try { conn.send({ t: 'full' }); } catch (e) { /* ignore */ } setTimeout(() => conn.close(), 400); return; }
            if (role === 'p2') p2conn = conn;
            conns.set(conn, { role, active: api.started });
            try { conn.send({ t: api.started ? 'start' : 'wait', r: role }); } catch (e) { /* ignore */ }
            notify();
            return;
          }
          if (conns.get(conn) && conns.get(conn).role === 'p2' && onP2Data) onP2Data(msg);
        });
        const drop = () => { if (conn === p2conn) p2conn = null; conns.delete(conn); notify(); };
        conn.on('close', drop);
        conn.on('error', drop);
      });
      peer.on('error', (err) => {
        if (err && err.type === 'unavailable-id' && n < 3) { peer.destroy(); attempt(randCode(), n + 1); return; }
        if (onError) onError(err);
        reject(err);
      });
    };
    attempt(code, 0);
  });
}

/** Зритель / второй игрок. role: 'spec' | 'p2'. Возвращает { send(obj) }.
    onStatus('open'|'wait'|'start'|'full'|'closed'|'nohost'|'timeout'|'error') */
export async function startGuest(code, { role = 'spec', onData, onStatus }) {
  await loadPeerLib();
  const api = { send() { /* появится после подключения */ } };
  const peer = new window.Peer();
  peer.on('open', () => {
    const conn = peer.connect('kd-' + String(code).toUpperCase(), { serialization: 'json', reliable: true });
    conn.on('open', () => {
      api.send = (obj) => { if (conn.open) { try { conn.send(obj); } catch (e) { /* ignore */ } } };
      conn.send({ t: 'hello', r: role });
      onStatus('open');
    });
    conn.on('data', (d) => {
      if (d && d.t === 'wait') onStatus('wait');
      else if (d && d.t === 'start') onStatus('start');
      else if (d && d.t === 'full') onStatus('full');
      else onData(d);
    });
    conn.on('close', () => onStatus('closed'));
    conn.on('error', () => onStatus('error'));
    setTimeout(() => { if (!conn.open) onStatus('timeout'); }, 12000);
  });
  peer.on('error', (e) => onStatus(e && e.type === 'peer-unavailable' ? 'nohost' : 'error'));
  return api;
}
