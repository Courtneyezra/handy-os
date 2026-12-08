/**
 * The lock-screen story's player. It draws a phone into one element and plays the usual way and then
 * the plan on it. It is plain DOM, not React: messages drop in and push older ones down by measuring
 * where each one was, which React's rendering would fight. Words come from the page's content; nothing
 * here is typed in.
 */
import type { Story, StoryMessage } from './config';
import { createStorySound, type StoryTone } from './story-sound';

export type PhoneStyle = 'ios' | 'android';
export type PhoneLayout = 'phone' | 'desktop';

export interface StoryImages {
  tap: string;
  fitted: string;
  hand: string;
  tenant: string;
}

export interface StoryPlayer {
  /** Starts the story from the top. */
  play(): void;
  /** Redraws the phone for another style or layout and carries on from the same message. */
  setLook(look: { style?: PhoneStyle; layout?: PhoneLayout }): void;
  destroy(): void;
}

interface Step {
  seconds: number;
  run: () => void;
}

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// The seconds a message holds the screen: slow at first so a visitor reads it, quicker as the pile grows.
const SECONDS_PER_MESSAGE = 0.95;
// The fix's five steps hold for a multiple of this; the price and the tap get longer.
const FIX_WEIGHT = [1, 1.2, 1, 1.2, 1.3];
const MAX_STACK = 4;

const svg = (box: string, body: string, width = 2) =>
  `<svg viewBox="${box}" fill="none" stroke="currentColor" stroke-width="${width}">${body}</svg>`;

const ICON = {
  wrench: svg(
    '0 0 24 24',
    '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94z"/>',
  ),
  done: svg('0 0 24 24', '<circle cx="12" cy="12" r="10"/><path d="m8 12 3 3 5-6"/>', 2.4),
  chat: '<svg viewBox="0 0 24 24"><path d="M12 3C6.5 3 2 6.6 2 11c0 2.4 1.3 4.6 3.4 6L4.5 21l4.3-2.3c1 .2 2.1.3 3.2.3 5.5 0 10-3.6 10-8s-4.5-8-10-8z"/></svg>',
  phone: svg(
    '0 0 24 24',
    '<path d="M8 2h8v4l-2 4v11a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1V10L8 6z"/><path d="M8 6h8"/>',
  ),
  camera: svg(
    '0 0 24 24',
    '<path d="M4 7h3l2-3h6l2 3h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="4"/>',
  ),
  signal:
    '<svg viewBox="0 0 17 11"><rect y="7" width="3" height="4" rx="1"/><rect x="4.5" y="5" width="3" height="6" rx="1"/><rect x="9" y="2.5" width="3" height="8.5" rx="1"/><rect x="13.5" width="3" height="11" rx="1"/></svg>',
  wifi: '<svg viewBox="0 0 16 11"><path d="M8 11 5.6 8.6a3.4 3.4 0 0 1 4.8 0zM3.4 6.4a6.5 6.5 0 0 1 9.2 0L11.2 7.8a4.5 4.5 0 0 0-6.4 0zM1.1 4.1a9.7 9.7 0 0 1 13.8 0l-1.4 1.4a7.7 7.7 0 0 0-11 0z"/></svg>',
  battery:
    '<svg viewBox="0 0 27 12"><rect x=".5" y=".5" width="23" height="11" rx="3.5" fill="none" stroke="#fff" stroke-opacity=".5"/><rect x="2" y="2" width="15" height="8" rx="2"/><path d="M25 4v4a2 2 0 0 0 0-4z" fill-opacity=".5"/></svg>',
  // An invented business logo for the tradesperson; it is no real company's.
  trade:
    '<svg viewBox="0 0 38 38"><rect width="38" height="38" fill="#1d4ed8"/><path d="M19 7c-4 5.5-7 9.2-7 13a7 7 0 0 0 14 0c0-3.8-3-7.5-7-13z" fill="#fff"/><path d="M15.5 21.5a3.6 3.6 0 0 0 3.5 3.4" fill="none" stroke="#1d4ed8" stroke-width="1.8"/><rect y="29" width="38" height="9" fill="#fbbf24"/></svg>',
  speaker:
    '<svg viewBox="0 0 24 24"><path d="M11 5 6 9H3v6h3l5 4z"/><path class="w" d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/><path class="x" d="m16 9 6 6m0-6-6 6"/></svg>',
};

function escape(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
}

function html(markup: string): HTMLElement {
  const holder = document.createElement('div');
  holder.innerHTML = markup.trim();
  return holder.firstElementChild as HTMLElement;
}

export function createStoryPlayer(options: {
  /** The empty element the story draws into. */
  root: HTMLElement;
  story: Story;
  images: StoryImages;
  style: PhoneStyle;
  layout: PhoneLayout;
  /** Called when the story reaches the visitor's tap, for the numbers beside it. */
  onTap(): void;
  onStart(): void;
  onFinish(): void;
  onReplay(): void;
}): StoryPlayer {
  const { root, story, images } = options;
  const sound = createStorySound();
  let style = options.style;
  let layout = options.layout;
  let timers: number[] = [];
  let reached = 0;
  let instant = false;
  let finished = false;

  root.innerHTML =
    '<div class="htop"></div><div data-view></div><div class="hcap dim" data-cap>&nbsp;</div>' +
    `<div class="hfoot"><button type="button" class="hsnd" data-snd aria-pressed="false"></button>` +
    `<button type="button" class="hreplay" data-replay hidden>${escape(story.controls.replay)}</button></div>`;
  const top = root.querySelector<HTMLElement>('.htop')!;
  const view = root.querySelector<HTMLElement>('[data-view]')!;
  const caption = root.querySelector<HTMLElement>('[data-cap]')!;
  const replay = root.querySelector<HTMLButtonElement>('[data-replay]')!;
  const soundButton = root.querySelector<HTMLButtonElement>('[data-snd]')!;
  view.setAttribute('aria-hidden', 'true');

  const count = html(
    `<div class="hcount" aria-hidden="true"><b data-count>0</b><span data-count-label>${escape(story.count.messages)}</span></div>`,
  );
  const countNumber = count.querySelector<HTMLElement>('[data-count]')!;
  const countLabel = count.querySelector<HTMLElement>('[data-count-label]')!;

  const wait = (run: () => void, ms: number) => {
    if (instant) run();
    else timers.push(window.setTimeout(run, ms));
  };
  const tone = (name: StoryTone) => {
    if (!instant) sound.play(name, style);
  };

  function showSound(): void {
    const on = sound.isOn();
    soundButton.setAttribute('aria-pressed', String(on));
    soundButton.innerHTML = `${ICON.speaker}<span>${escape(on ? story.controls.soundOn : story.controls.soundOff)}</span>`;
  }

  function setCount(value: number, tint: '' | 'hot' | 'cool', label?: string): void {
    countNumber.textContent = String(value);
    countNumber.className = tint;
    if (label) countLabel.textContent = label;
  }

  function say(line: string): void {
    caption.classList.add('dim');
    wait(() => {
      caption.textContent = line;
      caption.classList.remove('dim');
    }, 150);
  }

  function countDown(from: number): void {
    let n = from;
    const tick = () => {
      n--;
      if (n <= 0 || instant) {
        setCount(0, 'cool', story.count.taps);
        return;
      }
      setCount(n, '');
      timers.push(window.setTimeout(tick, 40));
    };
    tick();
  }

  const who = (m: StoryMessage) => story.people[m.from];

  function notification(
    kind: string,
    attrs: string,
    avatar: string,
    name: string,
    stamp: string,
    body: string,
    side: string,
    full?: string,
  ): string {
    return (
      `<div class="hn ${kind}"${attrs}><div class="row"><span class="av">${avatar}</span>` +
      `<div class="tx"><div class="hd"><span>${name}</span><small>${stamp}</small></div>${body}</div>${side}</div>` +
      `${full ? `<div class="full">${full}</div>` : ''}</div>`
    );
  }

  function usualNotification(m: StoryMessage): string {
    const mine = m.from === 'you';
    const other = mine ? m.to : m.from;
    const avatar =
      (other === 'tenant' ? `<img src="${images.tenant}" alt="">` : ICON.trade) + `<i>${ICON.chat}</i>`;
    const name = mine
      ? `${escape(story.people.you.name)}, to ${escape(story.people[m.to].toName)}`
      : escape(who(m).name);
    const photo = m.photo ? `<img class="th" src="${images.tap}" alt="${escape(m.photo)}">` : '';
    return notification(
      mine ? 'out' : m.from === 'tenant' ? 'tenant' : 'trade',
      ` data-t="${m.time}" data-d="${m.day}"`,
      avatar,
      name,
      (mine ? '<span class="tick">✓✓</span>' : '') + '<span data-ts></span>',
      `<p>${m.photo ? ICON.camera.replace('<svg', '<svg class="ci"') : ''}${escape(m.text)}</p>`,
      photo,
    );
  }

  function handyNotification(body: string, full: string): string {
    return notification(
      'handy',
      '',
      `<img src="${images.hand}" alt="">`,
      escape(story.handy.name),
      '',
      body,
      '',
      full,
    );
  }

  const priceBlock = () => {
    const { price } = story.handy;
    return (
      `<div class="hprice"><div class="r"><span class="ic">${ICON.wrench}</span><span class="t">${escape(price.job)}` +
      `<small>${escape(price.label)}</small></span></div></div>` +
      `<div class="act"><span class="y">${escape(price.yes)}</span><span class="n">${escape(price.no)}</span></div>`
    );
  };

  // The phone for the current style and layout. Returns what the steps need to drive it.
  function draw() {
    const ios = style === 'ios';
    const wide = layout === 'desktop';
    view.innerHTML =
      `<div class="hv-lock"><div class="hph"><i class="hglow r"></i><i class="hglow a"></i>` +
      `<div class="hdev ${style}" aria-label="${escape(story.phoneLabel)}"><i class="hbtn b1"></i><i class="hbtn b2"></i><i class="hbtn b3"></i><i class="hbtn b4"></i>` +
      `<div class="hscr sleep" data-scr><i class="hcalm"></i><div class="hstat"><i class="hisland"></i>` +
      `<span class="r">${ICON.signal}${ICON.wifi}${ios ? '' : '<span>78%</span>'}${ICON.battery}</span></div>` +
      `<div class="hlock-top" data-top><span class="hlock-day" data-day></span><span class="hlock-time" data-time>07:00</span></div>` +
      `<span class="hplan-pill" data-pill hidden><img src="${images.hand}" alt="">${escape(story.handy.plan.before)} <b>${escape(story.handy.plan.name)}</b></span>` +
      `<div class="hstack" data-stack></div>` +
      `<div class="hdock"><span class="hdk">${ICON.phone}</span><span class="hdk">${ICON.camera}</span></div>` +
      `<i class="hhome"></i><i class="hdim"></i></div></div></div>` +
      `${wide ? '<div class="hwk" data-wk></div>' : ''}</div>`;

    const q = <T extends HTMLElement>(selector: string) => view.querySelector<T>(selector)!;
    const device = q('.hdev');
    const screen = q('[data-scr]');
    const stack = q('[data-stack]');
    const lockTop = q('[data-top]');
    const day = q('[data-day]');
    const time = q('[data-time]');
    const pill = q('[data-pill]');
    const redGlow = q('.hglow.r');
    const week = view.querySelector<HTMLElement>('[data-wk]');

    if (week) {
      week.innerHTML =
        '<div class="hwk-b">' +
        WEEK.map(
          (d) => `<div class="hwk-row" data-row="${d}"><span>${d}</span><div class="hwk-pips"></div></div>`,
        ).join('') +
        `<p class="hwk-key"><i></i>${escape(story.weekKey)}</p></div>`;
    }
    // The count sits beside the phone on a wide screen, above it on a narrow one.
    (week ?? top).insertBefore(count, (week ?? top).firstChild);

    const setDay = (d: string) => {
      day.textContent = story.days[d]?.[style] ?? d;
    };
    setDay('Mon');

    const wake = () => screen.classList.remove('sleep', 'rest');
    const dim = (level: 'sleep' | 'rest' = 'sleep') => {
      screen.classList.remove('sleep', 'rest');
      screen.classList.add(level);
    };
    const buzz = () => {
      if (instant) return;
      device.classList.remove('buzz');
      void device.offsetWidth;
      device.classList.add('buzz');
    };

    const stamps = (today: string) => {
      stack.querySelectorAll<HTMLElement>('.hn').forEach((el, i) => {
        const t = el.getAttribute('data-t');
        const d = el.getAttribute('data-d');
        if (!t) return;
        el.querySelectorAll<HTMLElement>('[data-ts]').forEach((ts) => {
          ts.textContent = i === 0 ? 'now' : d === today ? t : (d ?? '');
        });
      });
    };

    // How many of the newest notifications fit the stack; the rest fold into "n earlier messages".
    const fits = (items: HTMLElement[], room: number) => {
      let used = 0;
      let kept = 0;
      for (let i = 0; i < items.length; i++) {
        used += (items[i]?.offsetHeight ?? 0) + 7;
        if (i > 0 && (used > room || i >= MAX_STACK)) break;
        kept++;
      }
      return kept;
    };
    const fold = () => {
      const items = Array.from(stack.querySelectorAll<HTMLElement>('.hn'));
      let more = stack.querySelector<HTMLElement>('.hmore');
      if (more) more.style.display = 'none';
      items.forEach((el) => (el.style.display = ''));
      let kept = fits(items, stack.clientHeight);
      if (kept < items.length) kept = fits(items, stack.clientHeight - 44);
      const hidden = items.length - kept;
      items.forEach((el, i) => {
        if (i >= kept) el.style.display = 'none';
        el.classList.toggle('last', !!hidden && i === kept - 1);
      });
      if (hidden) {
        if (!more) {
          more = html('<span class="hmore"></span>');
          stack.appendChild(more);
        }
        more.style.display = '';
        more.textContent = `${hidden} earlier ${hidden === 1 ? 'message' : 'messages'}`;
      }
    };
    // New notifications go on top and slide the older ones down from where they were.
    const drop = (markup: string) => {
      const before = Array.from(stack.querySelectorAll<HTMLElement>('.hn, .hmore'));
      const tops = before.map((el) => el.getBoundingClientRect().top);
      stack.insertBefore(html(markup), stack.firstChild);
      fold();
      if (instant) return;
      before.forEach((el, i) => {
        const shift = (tops[i] ?? 0) - el.getBoundingClientRect().top;
        if (shift && el.style.display !== 'none') {
          el.style.transition = 'none';
          el.style.transform = `translateY(${shift}px)`;
        }
      });
      void stack.offsetWidth;
      before.forEach((el) => {
        el.style.transition = '';
        el.style.transform = '';
      });
    };

    return {
      usual(m: StoryMessage, index: number, total: number, seconds: number, next?: StoryMessage) {
        const hour = Number(m.time.slice(0, 2));
        const night = hour >= 20 || hour < 7;
        wake();
        setDay(m.day);
        time.textContent = m.time;
        drop(usualNotification(m));
        stamps(m.day);
        redGlow.style.opacity = String(0.15 + (0.85 * (index + 1)) / total);
        if (m.from !== 'you') buzz();
        tone(m.from === 'you' ? 'out' : night ? 'night' : 'in');
        // The screen sleeps overnight, when the next message is on another day.
        if (next && next.day !== m.day) wait(() => dim(), seconds * 600);
        if (week) {
          week.querySelectorAll('.hwk-row').forEach((row) => {
            row.classList.toggle('on', row.getAttribute('data-row') === m.day);
          });
          week
            .querySelector(`[data-row="${m.day}"] .hwk-pips`)
            ?.appendChild(html(`<i${night ? ' class="night"' : ''}></i>`));
        }
      },
      endUsual() {
        wake();
        screen.classList.add('over');
        if (!instant) {
          device.classList.remove('buzz', 'shake');
          void device.offsetWidth;
          device.classList.add('shake');
        }
        tone('over');
        week?.querySelectorAll('.hwk-row').forEach((row) => row.classList.remove('on'));
      },
      fixStart() {
        screen.classList.remove('over');
        redGlow.style.opacity = '0';
        dim();
        stack.querySelectorAll<HTMLElement>('.hn, .hmore').forEach((el, i) => {
          el.style.transitionDelay = `${i * 60}ms`;
          el.classList.add('away');
        });
        const board = week?.querySelector<HTMLElement>('.hwk-b');
        if (board) board.style.opacity = '0';
        wait(() => {
          lockTop.classList.add('gone');
          pill.hidden = false;
          stack.innerHTML = `<div class="hturn"><span class="hlogo"><img src="${images.hand}" alt=""></span><p>${escape(story.handy.turn.quiet)}</p></div>`;
          wake();
          (view.firstElementChild as HTMLElement).classList.add('calm');
          tone('relief');
          if (board) {
            board.innerHTML =
              `<h3>${escape(story.handy.part.heading)}</h3><ul class="hpart">` +
              story.handy.part.items
                .map((item, i) => `<li data-p="${[1, 2, 4][i]}">${escape(item)}</li>`)
                .join('') +
              '</ul>';
            board.style.opacity = '';
          }
        }, 650);
      },
      fix(step: number) {
        if (step === 1) {
          wake();
          stack.innerHTML = '';
          drop(handyNotification(`<p>${escape(story.handy.priceText)}</p>`, priceBlock()));
          buzz();
          tone('handy');
        }
        if (step === 2) {
          const yes = stack.querySelector<HTMLElement>('.act .y');
          if (yes) {
            yes.classList.add('pressed');
            if (!instant) yes.appendChild(html('<i class="hrip"></i>'));
          }
          tone('tap');
          stack
            .querySelector('.hn.handy .full')
            ?.appendChild(html(`<p class="hyes">${escape(story.handy.yesSaid)}</p>`));
        }
        if (step === 3) {
          const card = stack.querySelector<HTMLElement>('.hn.handy');
          if (card) {
            card.querySelectorAll('.tx p, .full').forEach((el) => el.remove());
            card
              .querySelector('.tx')!
              .appendChild(html(`<p class="hyes">${escape(story.handy.yesSaidLong)}</p>`));
          }
          wait(() => dim('rest'), 600);
        }
        if (step === 4) {
          wake();
          drop(
            handyNotification(
              `<p>${escape(story.handy.doneText)}</p>`,
              `<img class="pic" src="${images.fitted}" alt="${escape(story.handy.doneAlt)}"><div class="hkept">${ICON.done}${escape(story.handy.kept)}</div>`,
            ),
          );
          buzz();
          tone('done');
        }
        week?.querySelector(`[data-p="${step}"]`)?.classList.add('on');
      },
    };
  }

  type Phone = ReturnType<typeof draw>;
  let phone: Phone;

  function steps(): Step[] {
    const list: Step[] = [];
    const messages = story.usual.messages;
    messages.forEach((m, i) => {
      const seconds = SECONDS_PER_MESSAGE * (i < 3 ? 1.5 : i < 8 ? 1 : 0.72);
      list.push({
        seconds,
        run() {
          phone.usual(m, i, messages.length, seconds, messages[i + 1]);
          setCount(i + 1, 'hot');
          if (m.caption) say(m.caption);
        },
      });
    });
    list.push({
      seconds: 1.6,
      run() {
        phone.endUsual();
        say(story.usual.over);
      },
    });
    list.push({
      seconds: 3,
      run() {
        phone.fixStart();
        caption.classList.add('dim');
        wait(() => {
          countDown(messages.length);
          say(story.handy.turn.caption);
        }, 650);
      },
    });
    const hold = SECONDS_PER_MESSAGE * 1.9;
    story.handy.captions.forEach((line, i) => {
      list.push({
        seconds: hold * (FIX_WEIGHT[i] ?? 1),
        run() {
          phone.fix(i);
          if (i === 2) {
            setCount(1, 'cool', story.count.tap);
            options.onTap();
          }
          say(line);
        },
      });
    });
    list.push({
      seconds: 0,
      run() {
        replay.hidden = false;
        if (!instant) {
          finished = true;
          options.onFinish();
        }
      },
    });
    return list;
  }

  const clear = () => {
    timers.forEach(clearTimeout);
    timers = [];
  };

  // Builds the phone, then plays steps `from` onward: the ones before it at once, the rest on the clock.
  function run(from: number): void {
    clear();
    finished = false;
    root.classList.toggle('is-phone', layout === 'phone');
    phone = draw();
    setCount(0, '', story.count.messages);
    caption.textContent = ' ';
    caption.classList.add('dim');
    replay.hidden = true;
    reached = 0;
    const list = steps();
    instant = true;
    root.classList.add('hinstant');
    list.slice(0, from).forEach((step) => step.run());
    void root.offsetWidth;
    root.classList.remove('hinstant');
    instant = false;
    reached = from;
    let at = 0;
    list.slice(from).forEach((step, offset) => {
      timers.push(
        window.setTimeout(() => {
          step.run();
          reached = from + offset + 1;
        }, at * 1000),
      );
      at += step.seconds;
    });
  }

  soundButton.addEventListener('click', () => {
    sound.enable(!sound.isOn());
    showSound();
    if (sound.isOn()) sound.play('tap', style);
  });
  replay.addEventListener('click', () => {
    options.onReplay();
    run(0);
  });

  // Until the story is asked to play, the phone sits asleep with the count at 0.
  let started = false;
  const resetToSleep = () => {
    clear();
    root.classList.toggle('is-phone', layout === 'phone');
    phone = draw();
    setCount(0, '', story.count.messages);
    replay.hidden = true;
    reached = 0;
  };
  showSound();
  resetToSleep();

  return {
    play() {
      started = true;
      options.onStart();
      run(0);
    },
    setLook(look) {
      const changed = (look.style ?? style) !== style || (look.layout ?? layout) !== layout;
      if (!changed) return;
      style = look.style ?? style;
      layout = look.layout ?? layout;
      if (!started) {
        resetToSleep();
        return;
      }
      // Redraw to the message the story had reached, and carry on from there.
      const at = finished ? steps().length : reached;
      run(at);
    },
    destroy() {
      clear();
    },
  };
}
