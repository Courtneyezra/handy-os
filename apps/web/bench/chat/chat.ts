import { limitToPlayground } from './limit';
import { readMarkForm, renderCases, renderMarkForm, type CaseConfig } from './cases';
import { renderTimeline, type TimelineRow } from './inspector';
import { renderTurns, turnsOf, type RecordedInspection } from './turns';
import { renderTrace, type TraceView } from './trace';
import {
  renderHousehold,
  renderLinks,
  renderSteps,
  type LinksView,
  type RepairStep,
  type TimelineEntry,
} from './household';
import { NEW_CUSTOMER, switchOptions, totalUnread, whoWrites, type Party } from './parties';
/** Local messaging bench: the customer's WhatsApp, driven against the real intake. */
interface Message {
  id: string;
  at: string;
  from: 'customer' | 'handy';
  body: string;
  channel?: string;
  media?: string;
  mediaUrl?: string;
  status?: number;
  template?: Record<string, unknown>;
}
interface State {
  businessPhone: string;
  customers: string[];
  parties: Party[];
  phone: string;
  messages: Message[];
  handyman: { phone: string; messages: Message[] };
  otherOutbound: Message[];
  calls: unknown[];
  spend: {
    spentPence: number;
    capPence: number;
    stopped: boolean;
    accountingFailure: string | null;
    calls: number;
  };
  media?: { describing: boolean; transcribing?: boolean };
  timeline: TimelineRow[];
  mode: 'scripted' | 'live';
  playground: { commit: string | null; ref: string | null; modified: boolean } | null;
  inspection: RecordedInspection & {
    customer: string;
    coverage: { complete: boolean; droppedSpans: number };
  };
}

function onAsync(element: HTMLElement, event: string, run: (event: Event) => Promise<unknown>): void {
  element.addEventListener(event, (e) => {
    void run(e).catch((error: unknown) => {
      const status = document.getElementById('journeyStatus');
      if (status) status.textContent = String(error);
    });
  });
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
let phone = localStorage.getItem('bench-phone') ?? '';
let last = '';
/** Messages Handy had sent each number when its thread was last open: what is newer counts on the switch. */
const seen: Record<string, number> = JSON.parse(localStorage.getItem('bench-seen') ?? '{}');
let waiting = false;
interface JourneyResult {
  id: string;
  paths: {
    name: string;
    inspection?: RecordedInspection & { customer: string };
    timeline: TimelineRow[];
  }[];
}
let selectedJourney: JourneyResult | null = null;
let selectedPath = 0;
let traceHtml = '';
// Staff read the turn view by default; the raw timeline stays behind Full trace.
let traceMode: 'turns' | 'timeline' | 'full' = 'turns';
let timelineTurn = 0;
let timelineView: TraceView = 'lanes';
let openStep: string | null = null;

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const linkify = (s: string) =>
  esc(s).replace(/https?:\/\/[^\s<]+/g, (u) => {
    const local = u.replace(/^https?:\/\/[^/]+/, location.origin);
    return `<a href="${local}" target="_blank" rel="noopener">${u}</a>`;
  });

function bubble(m: Message): string {
  const tags: string[] = [];
  if (m.from === 'handy' && m.channel === 'sms') tags.push('SMS');
  const t = m.template ?? {};
  if (m.from === 'handy' && (t.contentSid || t.templateName || t.template))
    tags.push(`template ${String(t.templateName ?? t.template ?? t.contentSid)}`);
  if (m.media) tags.push(m.media.startsWith('audio/') ? '🎤 voice note' : `📎 ${m.media}`);
  if (m.from === 'customer' && m.status && m.status !== 200) tags.push(`webhook ${m.status}`);
  const tag = tags.length ? `<span class="tag">${esc(tags.join(' · '))}</span>` : '';
  const url = m.mediaUrl ? esc(m.mediaUrl) : '';
  const shown = !url
    ? ''
    : m.media?.startsWith('image/')
      ? `<img src="${url}" alt="photo sent">`
      : m.media?.startsWith('video/')
        ? `<video src="${url}" controls playsinline></video>`
        : m.media?.startsWith('audio/')
          ? `<audio src="${url}" controls></audio>`
          : '';
  return `<div class="b ${m.from}">${tag}${shown}${linkify(m.body || (m.media ? '' : '(empty)'))}<span class="t">${time(m.at)}${m.from === 'customer' ? ' ✓✓' : ''}</span></div>`;
}

/** Known from the served page before any state arrives: the playground serves neither the Desk nor free chat. */
const playground = document.documentElement.dataset.playground === '1';
async function refresh() {
  const res = await fetch(`/__bench/state${phone ? `?phone=${encodeURIComponent(phone)}` : ''}`);
  if (!res.ok) return;
  const s = (await res.json()) as State;
  if (!phone || !s.customers.includes(phone)) {
    phone = s.phone;
    localStorage.setItem('bench-phone', phone);
  }
  $('biz').textContent = `${s.businessPhone} · WhatsApp (local)`;
  const note = `Local bench: real Handy OS intake, worker and gate; nothing reaches a phone. ${
    s.media?.describing
      ? 'Photos and videos are described by the product (Gemini, through OpenRouter; spends from the budget).'
      : "Photos and videos are not described here (no key for the describer), so they go to Ben's media review."
  } ${
    s.media?.transcribing
      ? 'Voice notes are transcribed by the product (Deepgram; spends from the budget).'
      : 'Voice notes are not transcribed here (no Deepgram key), so the customer is asked to type it out.'
  }`;
  const shown = s.playground
    ? `Playground running ${s.playground.ref ?? 'a checkout'} at commit ${s.playground.commit?.slice(0, 9) ?? 'unknown'}${s.playground.modified ? ' with local changes' : ''}. ${note}`
    : note;
  if ($('note').textContent !== shown) $('note').textContent = shown;
  const open = s.parties.find((p) => p.phone === phone);
  if (open && seen[phone] !== open.sent) {
    seen[phone] = open.sent;
    localStorage.setItem('bench-seen', JSON.stringify(seen));
  }
  $('whoWrites').textContent = whoWrites(open, phone);
  const pick = $<HTMLSelectElement>('writeAs');
  const options = switchOptions(s.parties, phone, seen);
  if (pick.innerHTML !== options) pick.innerHTML = options;
  if (open && open.role !== 'customer') void refreshHousehold(open.phone, open.label);
  else $('hhWho').textContent = 'nobody';
  const unread = totalUnread(s.parties, phone, seen);
  $('newCount').textContent = String(unread);
  $('newCount').hidden = !unread;
  const sp = $('spend');
  sp.textContent = `spend ${s.spend.spentPence.toFixed(1)}p of £${(s.spend.capPence / 100).toFixed(s.spend.capPence % 100 ? 2 : 0)} · ${s.spend.calls} calls`;
  sp.classList.toggle('stop', s.spend.stopped);
  if (s.spend.stopped)
    sp.textContent += s.spend.accountingFailure
      ? ` · STOPPED: ${s.spend.accountingFailure}`
      : ' · CAP REACHED';
  const scriptedMessages =
    selectedJourney?.paths[selectedPath]?.inspection?.checkpoints.at(-1)?.state.messages;
  const shownMessages: Message[] = scriptedMessages
    ? scriptedMessages
        .filter((m) => m.direction === 'inbound' || m.status === 'sent' || m.status === 'delivered')
        .map((m) => ({
          id: m.id,
          at: m.at,
          body: m.body,
          from: m.direction === 'inbound' ? 'customer' : 'handy',
        }))
    : s.messages;
  if (selectedJourney)
    $('whoWrites').textContent =
      `Scripted journey, customer ${selectedJourney.paths[selectedPath]?.inspection?.customer ?? ''}`;
  $<HTMLButtonElement>('send').disabled = s.mode === 'scripted' || !!selectedJourney;
  const lastMsg = shownMessages.at(-1);
  waiting = !!lastMsg && lastMsg.from === 'customer';
  const html =
    shownMessages.map(bubble).join('') + (waiting ? '<div class="typing">waiting for Handy…</div>' : '');
  if (html !== last) {
    const box = $('msgs');
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    box.innerHTML = html;
    if (atBottom || last === '') box.scrollTop = box.scrollHeight;
    last = html;
  }
  const row = (m: Message) =>
    `<div class="row"><code>${time(m.at)} → ${esc((m as unknown as { to?: string }).to ?? '')} ${esc(m.channel ?? '')}</code>\n${linkify(m.body)}</div>`;
  const rows = selectedJourney?.paths[selectedPath]?.timeline ?? s.timeline;
  const recorded = selectedJourney?.paths[selectedPath]?.inspection ?? s.inspection;
  const intro = `<p>${selectedJourney ? 'Scripted golden journey' : 'Synthetic customer journey'} · ${rows.length} steps · ${s.inspection.coverage.complete ? 'all retained spans' : `${s.inspection.coverage.droppedSpans} spans dropped`}. Channel times use the customer clock; spans use execution time.</p>`;
  const source = JSON.stringify(
    selectedJourney ? { journey: selectedJourney.id, path: selectedPath } : { phone: recorded.customer },
  );
  const view =
    traceMode === 'turns'
      ? intro + renderTurns(turnsOf(recorded), source, selectedJourney ? '' : whoWrites(open, phone))
      : traceMode === 'timeline'
        ? intro +
          renderTrace(recorded, turnsOf(recorded), {
            turn: timelineTurn,
            view: timelineView,
            step: openStep,
            source,
          })
        : intro +
          renderTimeline(rows) +
          `<h3>Handyman's phone (${esc(s.handyman.phone)})</h3>${s.handyman.messages.map(row).join('') || '<div class="row">nothing yet</div>'}` +
          `<h3>Other outbound</h3>${s.otherOutbound.map(row).join('') || '<div class="row">nothing</div>'}` +
          `<h3>Calls placed</h3><pre>${esc(JSON.stringify(s.calls, null, 2))}</pre>`;
  if (view !== traceHtml) {
    const opened = new Set(
      Array.from($('trace').querySelectorAll<HTMLDetailsElement>('details[open]')).map((d) => d.dataset.row),
    );
    $('trace').innerHTML = view;
    for (const d of $('trace').querySelectorAll<HTMLDetailsElement>('details'))
      if (opened.has(d.dataset.row)) d.open = true;
    traceHtml = view;
  }
  for (const format of ['json', 'markdown']) {
    const query = selectedJourney
      ? `id=${encodeURIComponent(selectedJourney.id)}&path=${selectedPath}&`
      : `phone=${encodeURIComponent(phone)}&`;
    $<HTMLAnchorElement>(`export-${format}`).href =
      `/__bench/${selectedJourney ? 'journeys/export' : 'export'}?${query}format=${format}`;
  }
}

/** The household pane: what the open party was sent that opens as a page, and the household's record. */
let householdHtml = '';
async function refreshHousehold(who: string, label: string) {
  const [links, timeline] = await Promise.all([
    fetch(`/__bench/links?phone=${encodeURIComponent(who)}`).then(
      (r) => r.json() as Promise<LinksView & { plan: [string, string][] }>,
    ),
    fetch(`/__bench/household/timeline?phone=${encodeURIComponent(who)}`).then(
      (r) => r.json() as Promise<{ entries: TimelineEntry[] }>,
    ),
  ]);
  plan = links.plan;
  $('hhWho').textContent = label;
  const html = renderLinks(links) + renderHousehold(timeline.entries);
  if (html === householdHtml) return;
  householdHtml = html;
  $('hhLinks').innerHTML = renderLinks(links);
  $('hhTimeline').innerHTML = renderHousehold(timeline.entries);
}
let plan: [string, string][] = [];
$('pane-household').addEventListener('click', (e) => {
  const open = (e.target as HTMLElement).closest<HTMLElement>('[data-open]');
  if (open) $<HTMLIFrameElement>('pageFrame').src = open.dataset.open!;
});
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-handyman]'))
  onAsync(button, 'click', async () => {
    const r = await fetch('/__bench/handyman', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone, step: button.dataset.handyman }),
    });
    const body = (await r.json()) as { said?: string; error?: string };
    $('hhStatus').textContent = r.ok ? `The handyman is ${body.said}.` : (body.error ?? 'That step failed.');
    householdHtml = '';
    await refresh();
  });
onAsync($('playRepair'), 'click', async () => {
  const button = $<HTMLButtonElement>('playRepair');
  button.disabled = true;
  $('hhStatus').textContent = 'Playing the repair, step by step…';
  try {
    const r = await fetch('/__bench/repair/play', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone }),
    });
    const body = (await r.json()) as { steps?: RepairStep[]; error?: string };
    if (!body.steps) throw new Error(body.error ?? 'The repair did not play.');
    $('hhSteps').innerHTML = renderSteps(body.steps, plan);
    const failed = body.steps.find((s) => !s.ok);
    $('hhStatus').textContent = failed
      ? `Stopped at step ${plan.findIndex(([id]) => id === failed.id) + 1}, ${failed.label}: ${failed.detail}`
      : 'The whole repair played to the finished visit.';
    householdHtml = '';
    await refresh();
  } finally {
    button.disabled = false;
  }
});

async function send(body: string, media?: { base64: string; contentType: string }) {
  if (playground) return;
  $<HTMLButtonElement>('send').disabled = true;
  try {
    await fetch('/__bench/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone, body, ...(media ? { media } : {}) }),
    });
  } finally {
    $<HTMLButtonElement>('send').disabled = false;
  }
  await refresh();
}

const toBase64 = async (blob: Blob) => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const caption = () => {
  const text = $<HTMLTextAreaElement>('text');
  const value = text.value.trim();
  text.value = '';
  return value;
};

$('form').addEventListener('submit', (e) => {
  e.preventDefault();
  const body = caption();
  if (body) void send(body);
});
$('text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    $<HTMLFormElement>('form').requestSubmit();
  }
});
/** Switching parties opens that party's own thread. */
const writeAs = async (to: string) => {
  selectedJourney = null;
  phone = to;
  if (to === NEW_CUSTOMER) {
    const r = (await (await fetch('/__bench/new-customer', { method: 'POST' })).json()) as { phone: string };
    phone = r.phone;
  }
  localStorage.setItem('bench-phone', phone);
  last = '';
  await refresh();
};
onAsync($('writeAs'), 'change', (e) => writeAs((e.target as HTMLSelectElement).value));
/** A household seeds its own landlord, homes and tenants; the landlord's thread opens first. */
onAsync($('newHousehold'), 'click', async () => {
  const r = (await (await fetch('/__bench/new-household', { method: 'POST' })).json()) as {
    writers: { phone: string }[];
  };
  await writeAs(r.writers[0]!.phone);
  document.querySelector<HTMLButtonElement>('[data-pane=household]')!.click();
});
const sendFile = async (file: File | Blob, type?: string) =>
  send(caption(), {
    base64: await toBase64(file),
    contentType: (type ?? file.type ?? '').split(';')[0] || 'application/octet-stream',
  });
$('attach').addEventListener('click', () => $('file').click());
$('camera').addEventListener('click', () => $('cam').click());
for (const id of ['file', 'cam'])
  onAsync($(id), 'change', async (e) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) await sendFile(file);
  });
// A drawn, synthetic picture of a bare chimney-breast wall: no people, numbers or documents.
onAsync($('wall'), 'click', async () => {
  const c = document.createElement('canvas');
  c.width = 900;
  c.height = 1200;
  const g = c.getContext('2d')!;
  g.fillStyle = '#e8dccb';
  g.fillRect(0, 0, 900, 1200);
  g.fillStyle = '#ded0bc';
  g.fillRect(250, 0, 400, 1200);
  g.fillStyle = '#c9b79f';
  g.fillRect(250, 0, 12, 1200);
  g.fillRect(638, 0, 12, 1200);
  g.fillStyle = '#8a7660';
  g.fillRect(0, 1100, 900, 100);
  g.fillStyle = '#6b5a48';
  g.fillRect(330, 820, 240, 280);
  const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.85));
  await send(caption(), { base64: await toBase64(blob), contentType: 'image/jpeg' });
});
// A real voice note from the microphone. Browsers allow it only on a secure page (HTTPS or localhost).
let recorder: MediaRecorder | null = null;
let ticker: ReturnType<typeof setInterval> | undefined;
const recordButton = $<HTMLButtonElement>('record');
const secureUrl = `https://${location.hostname}:4397${location.pathname}`;
onAsync(recordButton, 'click', async () => {
  if (recorder) return recorder.stop();
  if (
    !window.isSecureContext ||
    !navigator.mediaDevices?.getUserMedia ||
    typeof MediaRecorder === 'undefined'
  ) {
    if (
      confirm(
        `Recording needs the secure page:\n${secureUrl}\n\nOpen it now? (Cancel to choose an audio file instead.)`,
      )
    )
      location.href = secureUrl;
    else $('file').click();
    return;
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    alert(`The microphone is not available: ${String(error)}`);
    return;
  }
  // WhatsApp sends voice notes as Opus in Ogg; take that where the browser can make it.
  const type = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/mp4'].find((t) =>
    MediaRecorder.isTypeSupported(t),
  );
  const chunks: Blob[] = [];
  const active = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  recorder = active;
  active.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };
  active.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    clearInterval(ticker);
    recorder = null;
    recordButton.classList.remove('on');
    recordButton.textContent = '🎤 Record';
    const mime = active.mimeType || type || 'audio/webm';
    if (chunks.length) await sendFile(new Blob(chunks, { type: mime }), mime);
  };
  const started = Date.now();
  active.start();
  recordButton.classList.add('on');
  recordButton.textContent = '⏹ Stop 0s';
  ticker = setInterval(
    () => (recordButton.textContent = `⏹ Stop ${Math.round((Date.now() - started) / 1000)}s`),
    500,
  );
});

for (const tab of document.querySelectorAll<HTMLButtonElement>('[role=tab]'))
  tab.addEventListener('click', () => {
    for (const t of document.querySelectorAll<HTMLButtonElement>('[role=tab]'))
      t.setAttribute('aria-selected', String(t === tab));
    for (const p of document.querySelectorAll<HTMLElement>('.pane'))
      p.classList.toggle('on', p.id === `pane-${tab.dataset.pane}`);
    if (tab.dataset.pane === 'review' && !playground)
      $<HTMLIFrameElement>('reviewFrame').src = '/desk/review';
  });
$('reload').addEventListener('click', () => {
  const desk = $<HTMLIFrameElement>('deskFrame');
  desk.contentWindow?.location.reload();
});
$('toDesk').addEventListener('click', () => $('app').classList.add('show-side'));
$('back').addEventListener('click', () => $('app').classList.remove('show-side'));

void refresh();
setInterval(() => void refresh(), 1500);

async function loadJourneys() {
  const { scenarios } = (await (await fetch('/__bench/journeys')).json()) as {
    scenarios: { id: string; title: string }[];
  };
  $('journey').innerHTML = scenarios
    .map((s) => `<option value="${esc(s.id)}">${esc(s.title)}</option>`)
    .join('');
}
onAsync($('runJourney'), 'click', async () => {
  const button = $<HTMLButtonElement>('runJourney');
  button.disabled = true;
  $('journeyStatus').textContent = 'Running scripted models through intake, worker, guards and gate…';
  try {
    const response = await fetch('/__bench/journeys/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: $<HTMLSelectElement>('journey').value }),
    });
    if (!response.ok) throw new Error(((await response.json()) as { error: string }).error);
    selectedJourney = (await response.json()) as JourneyResult;
    selectedPath = 0;
    $('journeyPath').innerHTML = selectedJourney.paths
      .map((p, i) => `<option value="${i}">${esc(p.name)}</option>`)
      .join('');
    $('journeyStatus').textContent = 'Scripted evidence ready. This proves tracing, not live model quality.';
    traceHtml = '';
    await refresh();
  } catch (error) {
    $('journeyStatus').textContent = String(error);
  } finally {
    button.disabled = false;
  }
});
$('journeyPath').addEventListener('change', () => {
  selectedPath = Number($<HTMLSelectElement>('journeyPath').value);
  traceHtml = '';
  void refresh();
});
void loadJourneys();

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-trace-mode]'))
  button.addEventListener('click', () => {
    traceMode =
      button.dataset.traceMode === 'full'
        ? 'full'
        : button.dataset.traceMode === 'timeline'
          ? 'timeline'
          : 'turns';
    for (const b of document.querySelectorAll<HTMLButtonElement>('[data-trace-mode]'))
      b.setAttribute('aria-pressed', String(b === button));
    traceHtml = '';
    void refresh();
  });

// Mark bad: ask what went wrong, then save the turn as a failing golden case.
async function loadCases(): Promise<CaseConfig> {
  const response = await fetch('/__bench/cases');
  if (!response.ok) throw new Error(`The case list did not load (${response.status}).`);
  const config = (await response.json()) as CaseConfig;
  $('cases').innerHTML = renderCases(config.cases);
  return config;
}
void loadCases().catch((error: unknown) => {
  $('cases').textContent = String(error);
});
// The timeline's own controls: pick a turn, a view or a step, then draw again.
$('trace').addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  const pick = target.closest<HTMLElement>(
    '[data-turn-pick],[data-trace-view],[data-span],[data-close-step]',
  );
  if (!pick) return;
  if (pick.dataset.turnPick) {
    timelineTurn = Number(pick.dataset.turnPick);
    openStep = null;
  } else if (pick.dataset.traceView) timelineView = pick.dataset.traceView as TraceView;
  else if (pick.dataset.span) openStep = pick.dataset.span;
  else openStep = null;
  traceHtml = '';
  void refresh();
});
$('trace').addEventListener('click', (e) => {
  const button = (e.target as HTMLElement).closest<HTMLElement>('[data-mark]');
  if (!button) return;
  const turn = Number(button.dataset.mark);
  const source = JSON.parse(button.dataset.source || '{}') as object;
  const dialog = $<HTMLDialogElement>('markDialog');
  void loadCases().then(
    (config) => {
      dialog.innerHTML = renderMarkForm(
        config,
        turn,
        button.dataset.tick ? { id: button.dataset.tick, value: button.dataset.tickValue } : undefined,
      );
      const form = dialog.querySelector('form')!;
      const error = form.querySelector('.mark-error')!;
      const save = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
      form.querySelector('[data-cancel]')!.addEventListener('click', () => dialog.close());
      form.addEventListener('submit', (submit) => {
        submit.preventDefault();
        save.disabled = true;
        error.textContent = '';
        void (async () => {
          try {
            const response = await fetch('/__bench/cases', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ ...source, turn, ...readMarkForm(form) }),
            });
            const body = (await response.json()) as {
              id?: string;
              error?: string;
              cases?: CaseConfig['cases'];
            };
            if (!response.ok) throw new Error(body.error ?? 'The case was not saved.');
            $('cases').innerHTML = renderCases(body.cases ?? []);
            dialog.close();
          } catch (failure) {
            error.textContent = failure instanceof Error ? failure.message : String(failure);
          } finally {
            save.disabled = false;
          }
        })();
      });
      dialog.showModal();
    },
    (failure: unknown) => {
      $('cases').textContent = String(failure);
    },
  );
});

if (playground) limitToPlayground(document);
