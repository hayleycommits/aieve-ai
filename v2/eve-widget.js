// Talk to EVE voice widget, shared by every page. Any [data-talk] button opens it and starts a call.
// The microphone is asked for before a call is created, so a blocked mic never starts a call.
// There is no Vapi key in this page: our server starts the call (fixed assistant, its own limits)
// and returns the room to join. The Vapi SDK is only used to join that room.
import Vapi from 'https://esm.sh/@vapi-ai/web@3.0.0';

const START_URL = 'https://eve-portal.vercel.app/api/public/eve-web-call';
const MAX_SECS = 180;
const CONNECT_TIMEOUT_MS = 60000; // slow mobile connections can take 30s+ to join
const NOTE = 'Recorded AI demo. We record and transcribe this call to run the demo and follow up if you ask. Please don&rsquo;t share sensitive information. <a href="/privacy-policy.html">Privacy policy</a>';
const bars = '<span></span>'.repeat(10);

document.body.insertAdjacentHTML('beforeend', `
<button class="vw-pill" id="vwPill" type="button"><span class="vw-pill-dot">EVE</span><span>Talk to EVE</span></button>
<div class="vw" id="vw" role="dialog" aria-label="Talk to EVE">
  <button class="vw-close" id="vwClose" type="button" aria-label="Close">×</button>
  <div class="vw-header">
    <div class="vw-ava" id="vwAva">EVE</div>
    <div><div class="vw-name">Talk to EVE</div><div class="vw-sub" id="vwSub" role="status" aria-live="polite">Live AI voice demo</div></div>
  </div>
  <div class="vw-bars">
    <div class="vw-bar-row"><span class="vw-bar-label you">YOU</span><div class="vw-bar-track you" id="vwBarUser">${bars}</div></div>
    <div class="vw-bar-row"><span class="vw-bar-label eve">EVE</span><div class="vw-bar-track eve" id="vwBarEve">${bars}</div></div>
  </div>
  <div class="vw-transcript" id="vwTranscript"></div>
  <div class="vw-timer" id="vwTimer"></div>
  <button class="vw-btn vw-btn-start" id="vwStart" type="button"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A15 15 0 0 1 3 6a2 2 0 0 1 2-2Z"/></svg>Start call</button>
  <button class="vw-btn vw-btn-end" id="vwEnd" type="button" style="display:none"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12h8"/></svg>End call</button>
  <form class="vw-back" id="vwBack" novalidate hidden>
    <p class="vw-back-h">Want us to ring you about EVE?</p>
    <label>Your name<input name="name" autocomplete="name" maxlength="80"></label>
    <label>Phone number<input name="phone" type="tel" inputmode="tel" autocomplete="tel" maxlength="30"></label>
    <label>Venue <span>(optional)</span><input name="venue" autocomplete="organization" maxlength="90"></label>
    <input class="vw-hp" name="hp_field2" tabindex="-1" autocomplete="off" aria-hidden="true">
    <button class="vw-btn vw-btn-back" type="submit">Ring me back</button>
    <p class="vw-back-msg" id="vwBackMsg" role="status" aria-live="polite"></p>
    <p class="vw-note">We use these details only to ring you about EVE. <a href="/privacy-policy.html">Privacy policy</a></p>
  </form>
  <p class="vw-note" id="vwNote">${NOTE}</p>
</div>`);

const $ = (id) => document.getElementById(id);
const vwPill = $('vwPill'), vw = $('vw'), vwAva = $('vwAva'), vwSub = $('vwSub');
const vwBarUser = $('vwBarUser'), vwBarEve = $('vwBarEve'), vwTranscript = $('vwTranscript');
const vwTimer = $('vwTimer'), vwStart = $('vwStart'), vwEnd = $('vwEnd');
const vapi = new Vapi(''); // no key: it never calls the Vapi API, it only joins the room our server made

// The floating pill stays off the Book page and out of the way while the home page's own Talk box is on screen.
const page = document.body.dataset.page;
if (page === 'book') vwPill.style.display = 'none';
else document.body.classList.add('has-pill');
const hero = document.querySelector('.evebox');
if (hero && 'IntersectionObserver' in window) {
  new IntersectionObserver(([e]) => vwPill.classList.toggle('away', e.isIntersecting)).observe(hero);
}

let state = 'idle', timerInterval = null, connectTimer = null, secs = 0, endNote = '', attempt = 0;
let audioCtx = null, micStream = null, rafId = null, partialLine = null;
const fmt = (s) => String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');

function openWidget() { vwPill.classList.add('hidden'); vw.classList.add('open'); }
function closeWidget() { const live = state === 'active' && secs >= 5 && !backDone; stopCall(); if (live) return; vw.classList.remove('open'); vwPill.classList.remove('hidden'); }

function resetBars() {
  vwBarUser.querySelectorAll('span').forEach((b) => (b.style.height = '3px'));
  vwBarEve.querySelectorAll('span').forEach((b) => (b.style.height = '3px'));
}

function startMicViz() {
  if (!micStream) return;
  try {
    audioCtx = new AudioContext();
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 32;
    audioCtx.createMediaStreamSource(micStream).connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount), spans = vwBarUser.querySelectorAll('span');
    (function tick() {
      analyser.getByteFrequencyData(data);
      spans.forEach((b, i) => { b.style.height = Math.max(3, Math.round(((data[Math.floor((i * data.length) / spans.length)] || 0) / 255) * 24)) + 'px'; });
      rafId = requestAnimationFrame(tick);
    })();
  } catch (e) { /* the visualiser is decoration only */ }
}

function releaseMic() {
  if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
  if (micStream) { micStream.getTracks().forEach((t) => t.stop()); micStream = null; }
  if (audioCtx) { audioCtx.close(); audioCtx = null; }
  resetBars();
}

// Ring-me-back box: offered once a real conversation has ended (30 Nov 2026). Same service as the Get started form.
const vwBack = $('vwBack'), vwBackMsg = $('vwBackMsg');
let backDone = false;
function offerBack(show) { vwBack.hidden = !show; $('vwNote').hidden = show; vw.classList.toggle('after', show); }
vwBack.addEventListener('submit', async (e) => {
  e.preventDefault();
  const d = Object.fromEntries(new FormData(vwBack));
  if (!d.name.trim() || d.phone.replace(/\D/g, '').length < 9) { vwBackMsg.textContent = 'Please add your name and phone number.'; return; }
  d.venue = d.venue.trim() || 'Venue not given';
  d.when = 'Just talked to EVE on the website';
  const b = vwBack.querySelector('button'); b.disabled = true; vwBackMsg.textContent = 'Sending…';
  try {
    const r = await fetch(START_URL.replace('eve-web-call', 'callback'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.ok) { backDone = true; vwBack.reset(); offerBack(false); vwSub.className = 'vw-sub'; vwSub.textContent = 'Thank you. We’ll ring you soon.'; }
    else vwBackMsg.textContent = j.error || 'Sorry, that didn’t send. Please email hello@aieve.ai.';
  } catch (err) { vwBackMsg.textContent = 'Sorry, that didn’t send. Please email hello@aieve.ai.'; }
  b.disabled = false;
});

function setState(next, message) {
  const talked = state === 'active' && secs >= 5;
  state = next;
  if (next === 'idle') { if (talked && !backDone) { vwBackMsg.textContent = ''; offerBack(true); } } else offerBack(false);
  vwAva.className = next === 'idle' ? 'vw-ava' : 'vw-ava ringing';
  vwStart.style.display = next === 'idle' ? 'flex' : 'none';
  vwEnd.style.display = next === 'idle' ? 'none' : 'flex';
  vwSub.className = 'vw-sub' + (next === 'active' ? ' live' : message ? ' warn' : '');
  if (next === 'idle') {
    vwSub.textContent = message || 'Live AI voice demo';
    clearInterval(timerInterval); clearTimeout(connectTimer); timerInterval = connectTimer = null;
    vwTimer.textContent = ''; secs = 0;
    releaseMic();
    vwTranscript.replaceChildren(); partialLine = null;
    vwTranscript.classList.remove('visible');
  }
  if (next === 'asking') vwSub.textContent = 'Allow your microphone to start…';
  if (next === 'connecting') {
    vwSub.textContent = 'Connecting…';
    setTimeout(() => { if (state === 'connecting') vwSub.textContent = 'Still connecting… nearly there'; }, 12000);
  }
  if (next === 'active') {
    vwSub.textContent = '● Live call';
    clearTimeout(connectTimer); connectTimer = null;
    timerInterval = setInterval(() => {
      vwTimer.textContent = fmt(++secs);
      if (secs >= MAX_SECS) { endNote = 'Demo ended. Book a time to hear more.'; vapi.stop(); }
    }, 1000);
    startMicViz();
    vwTranscript.classList.add('visible');
  }
}

function addLine(role, text, partial) {
  const make = (cls) => {
    const line = document.createElement('div'), who = document.createElement('span'), t = document.createElement('span');
    line.className = 'vw-tx-line'; who.className = 'vw-tx-who ' + role; who.textContent = role.toUpperCase(); t.className = cls;
    line.append(who, t); vwTranscript.appendChild(line); return line;
  };
  if (partial) {
    if (!partialLine) partialLine = make('vw-tx-text partial');
    partialLine.querySelector('.vw-tx-text').textContent = text;
  } else {
    if (partialLine) { partialLine.remove(); partialLine = null; }
    make('vw-tx-text').querySelector('.vw-tx-text').textContent = text;
  }
  vwTranscript.scrollTop = vwTranscript.scrollHeight;
}

// Guard against bots: automated browsers, and more than 3 call starts from one browser in 10 minutes.
const RATE_KEY = 'eveDemoStarts', RATE_MAX = 3, RATE_WINDOW_MS = 10 * 60 * 1000;
function recentStarts() {
  try { return JSON.parse(localStorage.getItem(RATE_KEY) || '[]').filter((t) => Date.now() - t < RATE_WINDOW_MS); } catch (e) { return []; }
}
function noteStart() {
  try { localStorage.setItem(RATE_KEY, JSON.stringify([...recentStarts(), Date.now()])); } catch (e) { /* storage blocked: skip */ }
}

const BUSY = 'EVE’s demo line is busy today. Ring her on 020 3928 4107, or press Get started and we’ll ring you.';
const REGION = 'Sorry, EVE’s live demo isn’t available in your region. Email hello@aieve.ai and we’ll be glad to help.';
const waitNote = (mins) => 'Thanks for trying EVE! Please wait ' + mins + (mins === 1 ? ' minute' : ' minutes') + ' before calling again, or ring her on 020 3928 4107.';

async function startCall(ev) {
  if (state !== 'idle') return;
  if (navigator.webdriver || (ev && ev.isTrusted === false)) return;
  if (recentStarts().length >= RATE_MAX) {
    openWidget();
    vwSub.className = 'vw-sub warn';
    const mins = Math.max(1, Math.ceil((RATE_WINDOW_MS - (Date.now() - recentStarts()[0])) / 60000));
    vwSub.textContent = waitNote(mins);
    return;
  }
  setState('asking');
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  } catch (e) {
    setState('idle', 'Please allow microphone access to talk to EVE (click the lock icon in the address bar).');
    return;
  }
  if (state !== 'asking') { releaseMic(); return; }
  noteStart();
  const mine = ++attempt;
  setState('connecting');
  connectTimer = setTimeout(() => { if (state === 'connecting') stopCall('EVE couldn’t connect just now. Please try again.'); }, CONNECT_TIMEOUT_MS);
  try {
    const from = (() => { try { const u = new URL(document.referrer); return u.origin === location.origin ? '' : u.hostname; } catch { return ''; } })();
    const utm = new URLSearchParams(location.search).get('utm_source') || '';
    const r = await fetch(START_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ page: location.pathname, from, utm }), signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) });
    const call = await r.json().catch(() => ({}));
    if (state !== 'connecting' || mine !== attempt) return; // ended or timed out while waiting
    if (call.error === 'region') { stopCall(REGION); return; }
    if (r.status === 429) {
      stopCall(call.error === 'busy' ? BUSY : waitNote(Math.min(60, Math.max(1, Math.ceil((call.retryAfterSecs || 600) / 60)))));
      return;
    }
    if (!r.ok || !call.webCallUrl) throw new Error('start failed');
    await vapi.reconnect({ id: call.id, webCallUrl: call.webCallUrl, ...(call.callToken ? { transport: { callToken: call.callToken } } : {}) });
    if (state === 'idle') { try { vapi.stop(); } catch (e) { /* already stopped */ } } // ended while joining
  } catch (e) {
    if (mine === attempt) stopCall('EVE couldn’t connect just now. Please try again.');
  }
}

function stopCall(message) {
  if (state === 'idle') return;
  try { vapi.stop(); } catch (e) { /* already stopped */ }
  setState('idle', message);
}

vwPill.addEventListener('click', openWidget);
$('vwClose').addEventListener('click', closeWidget);
vwStart.addEventListener('click', startCall);
vwEnd.addEventListener('click', () => stopCall());
document.querySelectorAll('[data-talk]').forEach((b) => b.addEventListener('click', (ev) => { openWidget(); startCall(ev); }));

vapi.on('call-start', () => { if (state === 'connecting') setState('active'); });
vapi.on('call-end', () => { const note = endNote; endNote = ''; setState('idle', note); });
vapi.on('message', (msg) => {
  if (msg.type !== 'transcript') return;
  addLine(msg.role === 'assistant' ? 'eve' : 'you', msg.transcript, msg.transcriptType === 'partial');
});
vapi.on('volume-level', (vol) => {
  vwBarEve.querySelectorAll('span').forEach((b, i) => { b.style.height = Math.max(3, Math.round(vol * 26 * (0.5 + 0.5 * Math.sin(i * 0.9)))) + 'px'; });
});
vapi.on('error', (e) => {
  // EVE hanging up arrives as an 'ejected / Meeting has ended' error: that is a normal goodbye, not a fault.
  if (/ejected|Meeting has ended/i.test(JSON.stringify(e || {}))) { stopCall(endNote || 'Call ended. Thanks for talking to EVE.'); endNote = ''; return; }
  stopCall('Something went wrong with the call. Please try again.');
});
