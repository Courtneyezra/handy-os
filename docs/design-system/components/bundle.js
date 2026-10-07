/* @ds-bundle: {"format":4,"namespace":"HandyOS","components":[{"name":"Screen"},{"name":"TopBar"},{"name":"Wordmark"},{"name":"Button"},{"name":"Chip"},{"name":"Card"},{"name":"QuotePrice"},{"name":"SlotPicker"},{"name":"Avatar"},{"name":"Photos"},{"name":"OfferClock"},{"name":"TimeStepper"},{"name":"ProgressSteps"},{"name":"CheckItem"},{"name":"Timeline"},{"name":"Meter"},{"name":"Message"},{"name":"ExceptionCard"},{"name":"Kpi"},{"name":"Funnel"},{"name":"KeyValue"},{"name":"TabBar"}]} */
(function () {
  var R = window.React, h = R.createElement;
  function cx() { return Array.prototype.filter.call(arguments, Boolean).join(" "); }
  function omit(p, keys) { var o = {}; for (var k in p) if (keys.indexOf(k) < 0) o[k] = p[k]; return o; }

  /* Screen: the surface. surface = customer | internal | dark */
  /* layout: column = one centred column on wide containers (customer, handyman); wide = cards flow into columns (Ben's desk, founder) */
  function Screen(p) {
    var s = p.surface || "internal", l = p.layout || "column";
    return h("div", { className: cx("hs", "hs-screen", "hs-l-" + l, s === "customer" ? "hs-cust" : "hs-int", s === "dark" && "hs-dark", p.className), style: p.style },
      p.children);
  }
  function Body(p) { return h("div", { className: cx("hs-body", p.className), style: p.style }, p.children); }

  function Wordmark(p) {
    return h("span", { className: cx("hs-logo", p.onLight && "hs-logo-onlight", p.className), role: "img", "aria-label": "Handy Services" },
      "Handy", h("i", null, "Services"));
  }

  /* TopBar: eyebrow, title, sub, optional right slot and children */
  function TopBar(p) {
    return h("div", { className: cx("hs-top", p.surface === "customer" && "hs-top-cust", p.className) }, h("div", { className: "hs-in" },
      p.logo ? h(Wordmark, null) : null,
      p.eyebrow ? h("div", { className: "hs-ey", style: p.logo ? { marginTop: 12 } : null }, p.eyebrow) : null,
      h("div", { className: "hs-row hs-sp", style: { alignItems: "flex-end", marginTop: 2 } },
        p.title ? h("div", { className: "hs-big hs-grow" }, p.title) : null,
        p.right ? h("div", { style: { flex: "none" } }, p.right) : null),
      p.sub ? h("div", { className: "hs-tiny", style: p.surface === "customer" ? { opacity: .8 } : { color: "var(--slate-400)", marginTop: 2 } }, p.sub) : null,
      p.children));
  }

  function Button(p) {
    var rest = omit(p, ["variant", "size", "block", "busy", "className", "children"]);
    if (p.busy) { rest["aria-busy"] = "true"; rest.disabled = true; }
    return h("button", Object.assign({ type: "button" }, rest, {
      className: cx("hs-btn", "hs-btn-" + (p.variant || "amber"), p.size === "sm" && "hs-btn-sm", p.size === "lg" && "hs-btn-lg", p.block !== false && "hs-grow", p.className)
    }), p.children);
  }

  /* tone: a amber, g green, r red, s slate, d dark */
  function Chip(p) { return h("span", { className: cx("hs-chip", "hs-chip-" + (p.tone || "s"), p.className), style: p.style }, p.children); }

  /* tone: plain | total | decision | limit | note | ask | quiet | input */
  function Card(p) {
    var t = p.tone && p.tone !== "plain" ? "hs-card-" + p.tone : null;
    return h(p.as || "div", { className: cx("hs-card", t, p.span && "hs-span", p.className), style: p.style }, p.children);
  }

  function money(n) { return "£" + n; }
  /* QuotePrice: the navy price block */
  function QuotePrice(p) {
    return h("div", { className: "hs-price" },
      p.eyebrow ? h("div", { className: "hs-ey", style: { color: "var(--amber)" } }, p.eyebrow) : null,
      h("div", { className: "hs-amt", style: { marginTop: 6 } }, typeof p.amount === "number" ? money(p.amount) : p.amount),
      h("div", { className: "hs-tiny", style: { opacity: .8, marginTop: 6 } }, p.note || "Fixed price. Labour and materials included."));
  }

  /* SlotPicker: real slots from his diary; slots [{day, window}], value index */
  function SlotPicker(p) {
    var slots = p.slots || [];
    return h("div", { className: "hs-slots", role: "group", "aria-label": p.label || "Pick a time" },
      slots.map(function (s, i) {
        return h("button", { key: i, type: "button", className: "hs-slot", "aria-pressed": p.value === i ? "true" : "false", onClick: function () { if (p.onChange) p.onChange(i); } },
          h("b", null, s.day), h("div", { className: "hs-tiny" }, s.window));
      }));
  }

  function Avatar(p) {
    var size = p.size || 42;
    return h("div", { className: "hs-av", "aria-hidden": "true", style: { width: size, height: size, fontSize: size < 40 ? 12 : undefined, background: p.bg, color: p.color } }, p.initials);
  }

  /* Photos: [{src, alt}] or [{label}] for a placeholder */
  function Photos(p) {
    var sz = p.size ? { width: p.size, height: p.size } : null;
    return h("div", { className: "hs-thumbs" }, (p.items || []).map(function (it, i) {
      return it.src ? h("img", { key: i, src: it.src, alt: it.alt || "", style: sz }) : h("div", { key: i, className: "hs-ph", style: sz }, it.label);
    }));
  }

  function words(s) {
    var m = Math.floor(s / 60), r = s % 60;
    return m + (m === 1 ? " minute " : " minutes ") + r + (r === 1 ? " second left" : " seconds left");
  }
  /* OfferClock: ring of the 30 minutes, digits, title and line */
  function OfferClock(p) {
    var s = Math.max(0, Math.floor(p.seconds || 0)), total = p.total || 1800;
    var C = 2 * Math.PI * 34, on = Math.round(C * (p.paused ? 1 : s / total));
    var mm = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
    var mins = Math.floor(s / 60);
    return h("div", { className: cx("hs-clock", p.className) },
      h("svg", { viewBox: "0 0 80 80", width: 84, height: 84, role: "img", "aria-label": p.paused ? "Paused until 8am" : words(s) },
        h("circle", { className: "track", cx: 40, cy: 40, r: 34, fill: "none", strokeWidth: 8 }),
        h("circle", { className: "arc", cx: 40, cy: 40, r: 34, fill: "none", strokeWidth: 8, strokeLinecap: "round", strokeDasharray: on + " " + Math.round(C), transform: "rotate(-90 40 40)" }),
        h("text", { x: 40, y: 45, textAnchor: "middle", fontSize: 16, fontWeight: 800 }, mm)),
      h("div", null,
        h("b", { style: { fontSize: 15 } }, p.paused ? "Paused until 8am" : "Yours for " + mins + " more minute" + (mins === 1 ? "" : "s")),
        h("div", { className: "hs-tiny hs-mut" }, p.paused ? "The offer is still yours. The clock starts at 8am." : "Then it goes to the next handyman. Saying no costs you nothing.")));
  }

  function fmt(min) {
    var hr = Math.floor(min / 60), m = min % 60;
    return (hr ? hr + "h" : "") + (hr && m ? " " : "") + (m || !hr ? m + "m" : "");
  }
  /* TimeStepper: one task; three positions by default (one step less, AI, one step more) */
  function TimeStepper(p) {
    var step = p.step || 15, ai = p.aiMinutes, v = p.minutes != null ? p.minutes : ai;
    var min = p.min != null ? p.min : ai - step, max = p.max != null ? p.max : ai + step;
    var pos = []; for (var x = min; x <= max; x += step) pos.push(x);
    var set = function (n) { if (p.onChange) p.onChange(n); };
    var atMax = v >= max;
    var sub = v === ai ? h("div", { className: "hs-tiny" }, "AI estimate")
      : atMax ? h("div", { className: "hs-tiny hs-limit" }, fmt(v - ai) + " more than the AI · the most you can add")
      : h("div", { className: "hs-tiny" }, v > ai ? fmt(v - ai) + " more than the AI" : fmt(ai - v) + " less than the AI");
    return h(Card, { tone: atMax ? "limit" : "plain" },
      h("b", null, p.title),
      h("div", { className: "hs-stp", role: "group", "aria-label": (p.title || "Time") + ": " + fmt(v), style: { marginTop: 10 } },
        h("button", { type: "button", className: "hs-stp-b", "aria-label": "Less time", disabled: v <= min, onClick: function () { set(v - step); } }, "−"),
        h("div", { className: "hs-stp-v", "aria-live": "polite" }, fmt(v), sub),
        h("button", { type: "button", className: "hs-stp-b", "aria-label": "More time", disabled: atMax, onClick: function () { set(v + step); } }, "+")),
      h("div", { className: "hs-dots", "aria-hidden": "true" }, pos.map(function (q) { return h("i", { key: q, className: q === v ? "on" : null }); })),
      h("div", { className: "hs-row hs-sp hs-tiny hs-mut" }, pos.map(function (q) { return h("span", { key: q }, (q === ai && v !== ai ? "AI " : "") + fmt(q)); })),
      atMax && p.onAskBen ? h(Card, { tone: "ask", style: { marginTop: 10 } },
        h("b", null, "Need longer than " + fmt(max) + "?"), " Tell Ben why and he decides. The quote waits until he does.",
        h(Button, { variant: "dark", size: "sm", block: false, style: { marginTop: 8 }, onClick: p.onAskBen }, "Ask Ben for more time")) : null,
      p.children);
  }

  /* ProgressSteps: On my way / Arrived / Complete on the dark job screen; current index */
  function ProgressSteps(p) {
    var steps = p.steps || ["On my way", "Arrived", "Complete"], c = p.current || 0;
    return h("div", { className: "hs-steps3" }, steps.map(function (s, i) {
      return h("div", { key: i, className: i < c ? "done" : i === c ? "now" : null, "aria-current": i === c ? "step" : null }, s);
    }));
  }

  function CheckItem(p) {
    return h("div", { className: "hs-ck", style: p.style },
      h("i", { className: p.done ? "y" : null, role: "img", "aria-label": p.done ? "Done" : "Not done" }),
      h("div", null, p.title ? h("b", null, p.title) : null, p.children, p.note ? h("div", { className: "hs-tiny hs-mut" }, p.note) : null));
  }

  /* Timeline: the suggested day; items [{time, title, pay, meta, chip:{tone,text}, open}], legs [string] between */
  function Timeline(p) {
    var out = [];
    (p.items || []).forEach(function (it, i) {
      out.push(h("div", { key: "t" + i, className: "t" }, it.time));
      out.push(h(Card, { key: "c" + i, tone: it.open ? "decision" : "plain" },
        h("div", { className: "hs-row hs-sp" }, h("b", null, it.title), h("b", null, it.pay)),
        h("div", { className: "hs-tiny hs-mut" }, it.meta),
        it.chip ? h(Chip, { tone: it.chip.tone, style: { marginTop: 6 } }, it.chip.text) : null));
      if (p.legs && p.legs[i]) out.push(h("div", { key: "l" + i, className: "leg" }, p.legs[i]));
    });
    return h("div", { className: "hs-tl" }, out);
  }

  function Meter(p) {
    var pct = Math.max(0, Math.min(100, p.value / (p.max || 1) * 100));
    return h("div", { className: "hs-meter", role: "meter", "aria-valuenow": p.value, "aria-valuemin": 0, "aria-valuemax": p.max, "aria-label": p.label, style: p.style },
      h("i", { style: { width: pct + "%" } }));
  }

  /* Message: from = me | them | ai | held */
  function Message(p) {
    return h("div", { className: cx("hs-msg", "hs-msg-" + (p.from || "them")) }, p.children, p.meta ? h("small", null, p.meta) : null, p.footer || null);
  }

  /* ExceptionCard: one item on Ben's queue */
  var KIND = { complaint: ["r", "r", "Complaint"], unassigned: ["a", "a", "Unassigned"], range: ["a", "a", "Quote out of range"], quality: ["s", "s", "Quality check"] };
  function ExceptionCard(p) {
    var k = KIND[p.kind] || KIND.quality;
    return h("div", { className: cx("hs-card", "hs-ex", "hs-ex-" + k[0], p.className) },
      h("div", { className: "hs-row hs-sp" },
        h("div", { className: "hs-row", style: { gap: 8 } }, h("div", { className: "hs-rank", "aria-label": "Rank " + p.rank }, p.rank), h(Chip, { tone: k[1] }, p.label || k[2])),
        h("span", { className: "hs-tiny hs-mut" }, p.waited)),
      h("b", { style: { display: "block", marginTop: 8 } }, p.title),
      p.detail ? h("div", { className: "hs-tiny hs-mut" }, p.detail) : null,
      p.children,
      p.actions ? h("div", { className: "hs-row", style: { marginTop: 10 } }, p.actions) : null);
  }

  function Kpi(p) {
    return h("div", { className: cx("hs-kpi", p.hot && "hs-kpi-hot") },
      h("div", { className: cx("hs-tiny", !p.hot && "hs-mut") }, p.label),
      h("div", { className: "v" }, p.value),
      p.note ? h("div", { className: cx("hs-tiny", p.hot ? "hs-note" : "hs-mut") }, p.note) : null);
  }

  /* Funnel: rows [{label, value}], widths relative to the first */
  function Funnel(p) {
    var rows = p.rows || [], top = rows.length ? rows[0].value : 1;
    return h("div", { className: "hs-fun" }, rows.map(function (r, i) {
      return h("div", { key: i, className: "r" }, h("span", null, r.label), h("div", { className: "bar", style: { width: Math.round(r.value / top * 100) + "%" } }), h("b", null, r.value));
    }));
  }

  function KeyValue(p) {
    var out = []; (p.rows || []).forEach(function (r, i) { out.push(h("span", { key: "k" + i }, r[0])); out.push(h("b", { key: "v" + i }, r[1])); });
    return h("div", { className: "hs-kv", style: p.style }, out);
  }

  function TabBar(p) {
    return h("nav", { className: "hs-tabbar", "aria-label": p.label || "Sections" }, h("div", { className: "hs-in" }, (p.tabs || []).map(function (t, i) {
      return h("button", { key: i, type: "button", className: "hs-tab", "aria-current": p.current === i ? "page" : null, onClick: function () { if (p.onChange) p.onChange(i); } }, t);
    })));
  }

  window.HandyOS = Object.assign(window.HandyOS || {}, {
    Screen: Screen, Body: Body, TopBar: TopBar, Wordmark: Wordmark, Button: Button, Chip: Chip, Card: Card, QuotePrice: QuotePrice,
    SlotPicker: SlotPicker, Avatar: Avatar, Photos: Photos, OfferClock: OfferClock, TimeStepper: TimeStepper, ProgressSteps: ProgressSteps,
    CheckItem: CheckItem, Timeline: Timeline, Meter: Meter, Message: Message, ExceptionCard: ExceptionCard, Kpi: Kpi, Funnel: Funnel,
    KeyValue: KeyValue, TabBar: TabBar
  });
})();
