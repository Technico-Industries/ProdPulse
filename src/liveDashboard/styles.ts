// src/liveDashboard/styles.ts
//
// CSS of the web Live Dashboard (injected by LiveDashboardView). Dark,
// TV-first control-room look, designed at 1920×1080: the root font-size is
// 16px there and scales with the tighter of width/height.
// Series colours were checked with the dataviz palette validator against the
// panel surface (all pairs, normal + colour-blind vision): production
// #3987e5, rejections #d95926, loss #199e70. Status colours (live / stopped /
// efficiency bands) are separate and always shown with a text label.

export const LIVE_DASHBOARD_CSS = `
.ld {
  --bg: #0b0f13; --surface: #141a20; --surface-2: #1b232b; --border: #26303a; --border-strong: #354250;
  --text: #eef1f4; --text-2: #b4bdc6; --muted: #7f8b96;
  --good: #3987e5; --plan: #c3c2b7; --hour-plan: #f2b632; --reject: #d95926; --rej-line: #ff3b3b; --loss: #199e70;
  --ok: #0ca30c; --ok-text: #3cc63c; --warn: #fab219; --crit: #d03b3b; --crit-text: #f07272;
  position: fixed; inset: 0; z-index: 10; box-sizing: border-box;
  font-size: min(0.8333vw, 1.4815vh);
  display: flex; flex-direction: column; gap: 0.9em;
  padding: 1em 1.25em 1.25em; overflow: hidden;
  background:
    radial-gradient(60em 30em at 15% -10%, rgba(57,135,229,0.16), transparent 70%),
    radial-gradient(50em 30em at 100% 0%, rgba(25,158,112,0.08), transparent 70%),
    var(--bg);
  color: var(--text); font-family: 'Inter', 'Segoe UI', system-ui, -apple-system, Roboto, sans-serif;
  font-variant-numeric: tabular-nums; -webkit-font-smoothing: antialiased;
}
.ld *, .ld *::before, .ld *::after { box-sizing: border-box; }
.ld h1, .ld h2, .ld p, .ld ol { margin: 0; }

/* ── Header ── */
.ld-header { display: flex; align-items: center; justify-content: space-between; gap: 1.5em; animation: ld-fade 0.6s ease both; }
.ld-brand { display: flex; align-items: center; gap: 0.8em; }
.ld-brand__logo { display: grid; place-items: center; width: 2.6em; height: 2.6em; font-size: 1.15em; border-radius: 0.6em; color: #fff;
  background: linear-gradient(135deg, #3987e5, #1c5fb0); box-shadow: 0 0 1.2em rgba(57,135,229,0.45); }
.ld-brand__name { font-size: 1.75em; font-weight: 800; letter-spacing: 0.01em; }
.ld-brand__name span { color: var(--text-2); font-weight: 600; margin-left: 0.25em; }
.ld-brand__scope { color: var(--muted); font-size: 1.05em; margin-top: 0.1em; }
.ld-header__right { display: flex; align-items: center; gap: 1.1em; }
.ld-updated { color: var(--muted); font-size: 1em; }
.ld-filters { display: flex; align-items: center; gap: 0.6em; }
.ld-select { font: inherit; font-size: 1em; color: var(--text); background: var(--surface-2); border: 1px solid var(--border);
  border-radius: 0.5em; padding: 0.45em 0.7em; cursor: pointer; }
.ld-select:hover, .ld-select:focus { border-color: var(--good); outline: none; }
.ld-select.is-set { border-color: var(--good); color: var(--good); }
.ld-live { display: inline-flex; align-items: center; gap: 0.5em; font-weight: 800; letter-spacing: 0.12em; font-size: 0.95em;
  padding: 0.38em 0.9em; border-radius: 999px; border: 1px solid var(--border-strong); color: var(--text-2); }
.ld-live i { position: relative; width: 0.7em; height: 0.7em; border-radius: 50%; background: var(--muted); }
.ld-live--on { color: var(--ok-text); border-color: rgba(12,163,12,0.7); background: rgba(12,163,12,0.08); }
.ld-live--on i { background: var(--ok); }
.ld-live--on i::after { content: ''; position: absolute; inset: 0; border-radius: 50%; background: var(--ok); animation: ld-ping 1.8s ease-out infinite; }
.ld-live--off { color: var(--crit-text); border-color: var(--crit); background: rgba(208,59,59,0.1); }
.ld-live--off i { background: var(--crit); animation: ld-blink 1s steps(2) infinite; }
.ld-clock { font-size: 2.2em; font-weight: 700; min-width: 5.2em; text-align: right; letter-spacing: 0.02em; }
.ld-iconbtn { display: inline-grid; place-items: center; width: 2.4em; height: 2.4em; font-size: 1.1em; cursor: pointer;
  background: var(--surface-2); color: var(--text); border: 1px solid var(--border-strong); border-radius: 0.5em; transition: border-color 0.2s, background 0.2s; }
.ld-iconbtn:hover { border-color: var(--good); background: #1f2a35; }

/* ── Banners ── */
.ld-banners { display: grid; gap: 0.4em; }
.ld-banners:empty { display: none; }
.ld-banner { display: flex; align-items: center; gap: 0.7em; padding: 0.5em 0.9em; border-radius: 0.5em; font-size: 1.05em; font-weight: 600; border: 1px solid;
  animation: ld-slide 0.4s ease both; }
.ld-banner b { display: inline-grid; place-items: center; width: 1.4em; height: 1.4em; border-radius: 50%; color: #111; flex: none; }
.ld-banner--critical { border-color: var(--crit); color: var(--crit-text); background: rgba(208,59,59,0.12); }
.ld-banner--critical b { background: var(--crit); color: #fff; }
.ld-banner--warning { border-color: var(--warn); color: var(--warn); background: rgba(250,178,25,0.1); }
.ld-banner--warning b { background: var(--warn); }
.ld-banner--info { border-color: var(--border-strong); color: var(--text-2); background: var(--surface); }
.ld-banner--info b { background: var(--text-2); }

/* ── KPI tiles ── */
.ld-kpis { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 0.9em; }
.ld-kpi { position: relative; overflow: hidden; min-width: 0; height: 10.6em;
  background: linear-gradient(180deg, rgba(255,255,255,0.025), transparent 40%), var(--surface);
  border: 1px solid var(--border); border-radius: 0.8em; padding: 0.85em 1.1em 0;
  display: flex; flex-direction: column; gap: 0.2em;
  animation: ld-rise 0.6s cubic-bezier(.2,.8,.2,1) both; transition: border-color 0.4s, box-shadow 0.4s; }
.ld-kpi:nth-child(2) { animation-delay: 0.05s; } .ld-kpi:nth-child(3) { animation-delay: 0.1s; }
.ld-kpi:nth-child(4) { animation-delay: 0.15s; } .ld-kpi:nth-child(5) { animation-delay: 0.2s; } .ld-kpi:nth-child(6) { animation-delay: 0.25s; }
.ld-kpi::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 0.25em; background: var(--good); opacity: 0.9; }
.ld-kpi--reject::before { background: var(--reject); }
.ld-kpi--loss::before { background: var(--loss); }
.ld-kpi.is-updated { border-color: rgba(57,135,229,0.8); box-shadow: 0 0 0 1px rgba(57,135,229,0.5), 0 0 1.6em rgba(57,135,229,0.35); }
.ld-kpi--alert { border-color: var(--crit); box-shadow: 0 0 1.4em rgba(208,59,59,0.25); }
.ld-kpi__label { font-size: 0.9em; font-weight: 700; color: var(--text-2); text-transform: uppercase; letter-spacing: 0.08em;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; position: relative; z-index: 1; }
.ld-kpi__value { font-size: 2.75em; font-weight: 800; line-height: 1.05; white-space: nowrap; position: relative; z-index: 1; letter-spacing: -0.01em; }
.ld-kpi__value small { font-size: 0.4em; font-weight: 600; color: var(--muted); margin-left: 0.35em; letter-spacing: 0.04em; }
.ld-kpi__sub { font-size: 0.95em; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; position: relative; z-index: 1; }
.ld-kpi__sub b { color: var(--text-2); font-weight: 700; }
.ld-spark { position: absolute; left: 0; right: 0; bottom: 0; height: 3.4em; opacity: 0.9; pointer-events: none; }
.ld-running { display: inline-flex; align-items: center; gap: 0.45em; color: var(--crit-text); font-weight: 700; }
.ld-running i { width: 0.6em; height: 0.6em; border-radius: 50%; background: var(--crit); animation: ld-blink 1s steps(2) infinite; }

/* ── Gauge ── */
.ld-gauge { position: relative; flex: 1; min-height: 0; display: flex; align-items: flex-end; justify-content: center; margin-top: -0.2em; }
.ld-gauge svg { height: 100%; max-height: 6.2em; width: auto; overflow: visible; }
.ld-gauge__track { fill: none; stroke: var(--surface-2); stroke-width: 14; stroke-linecap: round; }
.ld-gauge__value { fill: none; stroke-width: 14; stroke-linecap: round; transition: stroke 0.6s; }
.ld-gauge__tick { stroke: var(--bg); stroke-width: 2.5; }
.ld-gauge__num { fill: var(--text); font-size: 30px; font-weight: 800; }
.ld-band { position: absolute; right: 0; top: 0.1em; font-size: 0.8em; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase;
  padding: 0.15em 0.6em; border: 1px solid; border-radius: 999px; background: rgba(0,0,0,0.25); }

/* ── Panels ── */
.ld-grid { flex: 1; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); grid-template-rows: minmax(0, 1.1fr) minmax(0, 1fr);
  gap: 0.9em; min-height: 0; }
.ld-span2 { grid-column: span 2; }
.ld-panel { position: relative; min-height: 0; min-width: 0; display: flex; flex-direction: column; gap: 0.4em;
  background: linear-gradient(180deg, rgba(255,255,255,0.02), transparent 30%), var(--surface);
  border: 1px solid var(--border); border-radius: 0.8em; padding: 0.85em 1em;
  animation: ld-rise 0.7s cubic-bezier(.2,.8,.2,1) both; }
.ld-grid > :nth-child(2) { animation-delay: 0.1s; } .ld-grid > :nth-child(3) { animation-delay: 0.18s; }
.ld-grid > :nth-child(4) { animation-delay: 0.26s; } .ld-grid > :nth-child(5) { animation-delay: 0.34s; }
.ld-panel__head { display: flex; align-items: baseline; justify-content: space-between; gap: 1em; }
.ld-panel__title { font-size: 1.3em; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ld-panel__meta { color: var(--muted); font-size: 1em; white-space: nowrap; }
.ld-panel__meta b { color: var(--text); }
.ld-legend { display: inline-flex; gap: 1.4em; color: var(--text-2); font-size: 1.05em; white-space: nowrap; }
.ld-legend span { display: inline-flex; align-items: center; gap: 0.5em; }
.ld-sw { display: inline-block; width: 1.6em; height: 0; border-top: 3px solid; }
.ld-sw--good { border-color: var(--good); box-shadow: 0 0 0.5em rgba(57,135,229,0.8); }
.ld-sw--plan { border-color: var(--plan); border-top-style: dashed; }
.ld-sw--hourplan { border-color: var(--hour-plan); border-top-width: 6px; }
.ld-sw--rej { border-color: var(--rej-line); border-top-width: 2px; }
.ld-sw--today { width: 0.9em; height: 0.9em; border: 2.5px solid var(--good); border-radius: 50%; }

/* ── Charts ── */
.ld-chart { flex: 1; min-height: 0; position: relative; }
.ld-chart svg { position: absolute; inset: 0; overflow: visible; font-size: 1em; }
.ld-gridline { stroke: var(--border); stroke-width: 1; stroke-dasharray: 2 6; }
.ld-baseline { stroke: var(--border-strong); stroke-width: 1.5; }
.ld-tick, .ld-unit { fill: var(--muted); font-size: 0.85em; }
.ld-xlabel { fill: var(--text-2); font-size: 0.95em; font-weight: 600; transition: fill 0.2s; }
.ld-xlabel.is-today { fill: var(--text); font-weight: 800; }
.ld-rowlabel { fill: var(--muted); font-size: 0.85em; font-weight: 600; }
.ld-rowvalue { fill: var(--text-2); font-size: 0.95em; font-weight: 600; transition: fill 0.2s; }
.ld-rowvalue.is-today { fill: var(--text); font-weight: 800; }
.ld-xlabel.is-hover, .ld-rowvalue.is-hover { fill: #fff; }
.ld-compact .ld-xlabel, .ld-compact .ld-rowvalue { font-size: 0.82em; }
.ld-hit { fill: transparent; cursor: crosshair; }
.ld-crosshair { stroke: rgba(255,255,255,0.35); stroke-width: 1; stroke-dasharray: 3 4; pointer-events: none; }
.ld-line { fill: none; stroke-linejoin: round; stroke-linecap: round; }
.ld-line--good { stroke: var(--good); stroke-width: 4; }
.ld-line--plan { stroke: var(--plan); stroke-dasharray: 7 7; stroke-width: 2; opacity: 0.85; animation: ld-dash 1.4s linear infinite; }
/* Hourly chart: plan is wider and underneath, so it still shows where actual equals plan. */
.ld-line--hourplan { stroke: var(--hour-plan); stroke-width: 7; }
.ld-line--houractual { stroke: var(--good); stroke-width: 3; }
.ld-line--houractual { filter: drop-shadow(0 0 5px rgba(57,135,229,0.75)); }
/* Light running left to right along the hourly lines. */
.ld-flow { fill: none; stroke: #fff; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: 5 95; pointer-events: none;
  animation: ld-flow 4s linear infinite; }
.ld-flow--plan { stroke: #fff3cf; stroke-width: 4; opacity: 0.8; animation-delay: -2s; }
.ld-flow--actual { stroke: #d6e8ff; stroke-width: 3; }
@keyframes ld-flow { from { stroke-dashoffset: 5; } to { stroke-dashoffset: -100; } }
.ld-dot--pop { transform-box: fill-box; transform-origin: center; animation: ld-dotpop 0.5s cubic-bezier(.3,1.6,.5,1) backwards; }
@keyframes ld-dotpop { from { transform: scale(0); } to { transform: scale(1); } }
.ld-pulse--hour { pointer-events: none; }
.ld-pulse--late { animation-delay: 1s; }
@media (prefers-reduced-motion: reduce) { .ld-flow, .ld-pulse--hour { display: none; } .ld-dot--pop { animation: none; } }
.ld-line--subtle { opacity: 0.5; }
.ld-line--rej { stroke: var(--rej-line); stroke-width: 1.75; }
.ld-dot { fill: var(--good); stroke: var(--surface); stroke-width: 2.5; transition: r 0.2s; }
.ld-dot--today { fill: var(--surface); stroke: var(--good); stroke-width: 3.5; }
.ld-pulse { fill: var(--good); opacity: 0.5; transform-box: fill-box; transform-origin: center; animation: ld-ring 2s ease-out infinite; }
.ld-dot--rej { fill: var(--rej-line); stroke-width: 1; }
.ld-dot--rejtoday { fill: var(--surface); stroke: var(--rej-line); stroke-width: 2; }
.ld-todayband { fill: rgba(57,135,229,0.09); }
.ld-direct { fill: var(--text); font-size: 1.05em; font-weight: 800; paint-order: stroke; stroke: var(--surface); stroke-width: 5px; stroke-linejoin: round; }
.ld-tick--rej { fill: #ff7b7b; }
.ld-axistitle { font-size: 0.9em; font-weight: 700; }
.ld-axistitle--good { fill: #6ba6ee; }
.ld-axistitle--rej { fill: #ff7b7b; }
.ld-avg { stroke: var(--text-2); stroke-width: 1.5; stroke-dasharray: 5 6; opacity: 0.55; }
.ld-avg__label { fill: var(--muted); font-size: 0.85em; font-weight: 600; }
.ld-bar { transition: filter 0.2s, opacity 0.2s; }
.ld-bar.is-hover { filter: brightness(1.25); }
.ld-bar--today { animation: ld-breathe 2.4s ease-in-out infinite; }

.ld-tip { position: absolute; z-index: 5; pointer-events: none; min-width: 13em; padding: 0.6em 0.8em; border-radius: 0.6em;
  background: rgba(14,19,24,0.94); border: 1px solid var(--border-strong); box-shadow: 0 0.6em 1.8em rgba(0,0,0,0.45);
  backdrop-filter: blur(6px); animation: ld-fade 0.15s ease both; }
.ld-tip__title { font-weight: 800; margin-bottom: 0.35em; }
.ld-tip__row { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 0.55em; color: var(--text-2); font-size: 0.95em; line-height: 1.6; }
.ld-tip__row i { width: 0.7em; height: 0.7em; border-radius: 0.15em; }
.ld-tip__row span { grid-column: 2; }
.ld-tip__row b { color: var(--text); text-align: right; }

/* ── Downtime reasons ── */
.ld-reasons { list-style: none; padding: 0; display: grid; gap: 0.7em; align-content: space-evenly; flex: 1; margin-top: 0.3em; }
.ld-reasons li { display: grid; grid-template-columns: 1.6em 10em minmax(0, 1fr) 4.6em 3em; align-items: center; gap: 0.6em; font-size: 1.05em;
  animation: ld-slide 0.5s ease both; }
.ld-reasons li:nth-child(2) { animation-delay: 0.06s; } .ld-reasons li:nth-child(3) { animation-delay: 0.12s; }
.ld-reasons li:nth-child(4) { animation-delay: 0.18s; } .ld-reasons li:nth-child(5) { animation-delay: 0.24s; } .ld-reasons li:nth-child(6) { animation-delay: 0.3s; }
.ld-reasons__rank { display: grid; place-items: center; width: 1.5em; height: 1.5em; border-radius: 0.35em; font-size: 0.85em; font-weight: 800;
  background: var(--surface-2); color: var(--text-2); }
.ld-reasons li:first-child .ld-reasons__rank { background: var(--loss); color: #fff; }
.ld-reasons__label { color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ld-reasons__track { height: 1.05em; background: var(--surface-2); border-radius: 0.3em; overflow: hidden; }
.ld-reasons__fill { display: block; height: 100%; border-radius: 0.3em;
  background: linear-gradient(90deg, rgba(25,158,112,0.55), var(--loss)); box-shadow: 0 0 0.8em rgba(25,158,112,0.35); }
.ld-reasons__value { text-align: right; font-weight: 800; }
.ld-reasons__share { text-align: right; color: var(--muted); font-size: 0.9em; }
.ld-reasons__more { color: var(--muted); font-size: 0.95em !important; display: block !important; padding-left: 2.2em; }

.ld-empty { flex: 1; display: grid; place-items: center; color: var(--muted); font-size: 1.1em; text-align: center; }
.ld-empty--good { color: var(--ok-text); }

/* ── States ── */
.ld-state { margin: auto; width: min(60em, 100%); text-align: center; display: grid; justify-items: center; gap: 1em;
  background: var(--surface); border: 1px solid var(--border); border-radius: 1em; padding: 3em 2.5em; animation: ld-rise 0.5s ease both; }
.ld-state--critical { border-color: var(--crit); }
.ld-state__mark { width: 1.4em; height: 1.4em; border-radius: 50%; background: var(--crit); }
.ld-state__title { font-size: 2.2em; }
.ld-state__body { color: var(--text-2); font-size: 1.3em; max-width: 46em; }
.ld-spinner { width: 3.5em; height: 3.5em; border-radius: 50%; border: 0.35em solid var(--border-strong); border-top-color: var(--good);
  animation: ld-spin 0.9s linear infinite; }

/* ── Panel extras ── */
.ld-grid > :nth-child(6) { animation-delay: 0.42s; } .ld-grid > :nth-child(7) { animation-delay: 0.5s; }
.ld-panel__sub { color: var(--muted); font-size: 1em; margin-top: -0.2em; }
.ld-panel__sub b { color: var(--text); }
.ld-accent { color: var(--good) !important; }
.ld-crit { color: var(--crit-text) !important; }
.ld-ok { color: var(--ok-text) !important; }
.ld-panel--alert { border-color: rgba(208,59,59,0.7); box-shadow: inset 0 0 0 1px rgba(208,59,59,0.25), 0 0 1.4em rgba(208,59,59,0.18); }
.ld-legend--sm { font-size: 0.95em; gap: 1em; }
.ld-sw--box { width: 0.85em; height: 0.85em; border: 0; border-radius: 0.2em; }
.ld-sw--planbox { background: var(--plan); opacity: 0.45; }
.ld-sw--goodbox { background: var(--good); }
.ld-bar--plan { fill: var(--plan); fill-opacity: 0.32; }
.is-hover .ld-bar { filter: brightness(1.25); }
.ld-future { fill: var(--border-strong); font-size: 1.1em; }
.ld-note { color: var(--muted); font-size: 0.85em; text-align: right; }

/* Stopped lines */
.ld-stopped { list-style: none; margin: 0.2em 0 0; padding: 0; display: grid; gap: 0.55em; align-content: start; flex: 1; min-height: 0; overflow: hidden; }
.ld-stopped li { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 0.7em;
  padding: 0.55em 0.75em; border-radius: 0.6em; border: 1px solid rgba(208,59,59,0.45);
  background: linear-gradient(90deg, rgba(208,59,59,0.18), rgba(208,59,59,0.04)); animation: ld-slide 0.4s ease both; }
.ld-stopped__dot { width: 0.8em; height: 0.8em; border-radius: 50%; background: var(--crit); box-shadow: 0 0 0.8em var(--crit); animation: ld-blink 1.2s steps(2) infinite; }
.ld-stopped__main { display: flex; flex-direction: column; min-width: 0; }
.ld-stopped__main b { font-size: 1.15em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ld-stopped__main span { color: var(--crit-text); font-size: 0.92em; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ld-stopped__timer { font-size: 1.45em; font-weight: 800; color: #fff; letter-spacing: 0.02em; }
.ld-allrun { flex: 1; display: grid; place-items: center; align-content: center; gap: 0.4em; text-align: center; }
.ld-allrun__icon { display: grid; place-items: center; width: 3em; height: 3em; border-radius: 50%; font-size: 1.4em; font-weight: 900;
  color: var(--ok-text); border: 2px solid var(--ok); box-shadow: 0 0 1.4em rgba(12,163,12,0.35); animation: ld-rise 0.5s ease both; }
.ld-allrun__title { font-size: 1.35em; font-weight: 800; color: var(--ok-text); }
.ld-allrun__sub { color: var(--muted); }

/* Types of rejection */
.ld-stages { display: flex; flex-wrap: wrap; gap: 0.4em 0.9em; color: var(--muted); font-size: 0.92em; }
.ld-stages b { color: var(--text-2); font-weight: 700; }
.ld-types { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.5em; align-content: space-evenly; flex: 1; min-height: 0; }
.ld-types li { display: grid; grid-template-columns: minmax(0, 9.5em) minmax(0, 1fr) 3em 2.6em; align-items: center; gap: 0.55em; font-size: 0.98em;
  animation: ld-slide 0.45s ease both; }
.ld-types li:nth-child(2) { animation-delay: 0.05s; } .ld-types li:nth-child(3) { animation-delay: 0.1s; } .ld-types li:nth-child(4) { animation-delay: 0.15s; }
.ld-types li:nth-child(5) { animation-delay: 0.2s; } .ld-types li:nth-child(6) { animation-delay: 0.25s; } .ld-types li:nth-child(7) { animation-delay: 0.3s; }
.ld-types__label { display: flex; flex-direction: column; min-width: 0; color: var(--text-2); line-height: 1.15; }
.ld-types__label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ld-types__label em { font-style: normal; font-size: 0.75em; color: var(--muted); text-transform: uppercase; letter-spacing: 0.06em; }
.ld-types__track { height: 0.95em; background: var(--surface-2); border-radius: 0.3em; overflow: hidden; }
.ld-types__fill { display: block; height: 100%; border-radius: 0.3em; background: linear-gradient(90deg, rgba(217,89,38,0.55), var(--reject));
  box-shadow: 0 0 0.8em rgba(217,89,38,0.3); }
.ld-types__value { text-align: right; font-weight: 800; }
.ld-types__share { text-align: right; color: var(--muted); font-size: 0.88em; }

/* Rotating panel */
.ld-dots { display: inline-flex; gap: 0.4em; }
.ld-dots button { width: 0.6em; height: 0.6em; padding: 0; border-radius: 50%; border: 0; background: var(--border-strong); cursor: pointer; transition: background 0.3s, transform 0.3s; }
.ld-dots button.is-on { background: var(--loss); transform: scale(1.25); }
.ld-rotate { flex: 1; min-height: 0; display: flex; flex-direction: column; animation: ld-fade 0.6s ease both; }
.ld-progress { position: absolute; left: 0; bottom: 0; height: 2px; width: 100%; transform-origin: left; background: var(--loss); opacity: 0.6;
  border-radius: 0 0 0.8em 0.8em; animation-name: ld-progress; animation-timing-function: linear; animation-fill-mode: both; }
@keyframes ld-progress { from { transform: scaleX(0); } to { transform: scaleX(1); } }
.ld-grid .ld-reasons li { grid-template-columns: 1.5em minmax(0, 8.5em) minmax(0, 1fr) 4.4em 2.6em; font-size: 0.98em; }

/* ── Pages (swipe) ── */
.ld-tabs { display: inline-flex; padding: 0.25em; gap: 0.25em; border-radius: 999px; background: var(--surface); border: 1px solid var(--border); }
.ld-tabs button { font: inherit; font-size: 1em; font-weight: 700; color: var(--text-2); background: transparent; border: 0; cursor: pointer;
  padding: 0.4em 1.1em; border-radius: 999px; transition: background 0.3s, color 0.3s; }
.ld-tabs button:hover { color: var(--text); }
.ld-tabs button.is-on { background: var(--good); color: #fff; box-shadow: 0 0 1em rgba(57,135,229,0.45); }
.ld-pager { position: relative; flex: 1; min-height: 0; overflow: hidden; touch-action: pan-y; }
.ld-pager.is-dragging { cursor: grabbing; user-select: none; }
.ld-track { display: flex; height: 100%; transition: transform 0.55s cubic-bezier(.22,.9,.25,1); will-change: transform; }
.ld-pager.is-dragging .ld-track { transition: none; }
.ld-page { flex: 0 0 100%; min-width: 0; height: 100%; display: flex; flex-direction: column; gap: 0.9em; padding-bottom: 0.9em; }
.ld-pagedots { position: absolute; left: 50%; bottom: 0; transform: translateX(-50%); display: flex; gap: 0.45em; pointer-events: none; }
.ld-pagedots i { width: 0.5em; height: 0.5em; border-radius: 999px; background: var(--border-strong); transition: width 0.3s, background 0.3s; }
.ld-pagedots i.is-on { width: 1.6em; background: var(--good); }

/* ── Running lines page ── */
.ll { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 0.8em; }
.ll-summary { display: flex; align-items: center; gap: 1.4em; flex-wrap: wrap; animation: ld-fade 0.5s ease both; }
.ll-summary__title { font-size: 1.5em; font-weight: 800; }
.ll-summary__title span { color: var(--muted); font-weight: 600; font-size: 0.7em; margin-left: 0.4em; }
.ll-summary__chips { display: flex; gap: 0.6em; }
.ll-chip { display: inline-flex; align-items: center; gap: 0.45em; padding: 0.3em 0.9em; border-radius: 999px; font-weight: 600; color: var(--text-2);
  border: 1px solid color-mix(in srgb, var(--st) 60%, transparent); background: color-mix(in srgb, var(--st) 12%, transparent);
  transition: box-shadow 0.4s, transform 0.4s; }
.ll-chip.is-updated { box-shadow: 0 0 1.2em color-mix(in srgb, var(--st) 60%, transparent); transform: scale(1.06); }
.ll-chip i { width: 0.6em; height: 0.6em; border-radius: 50%; background: var(--st); box-shadow: 0 0 0.6em var(--st); }
.ll-chip b { color: var(--text); font-size: 1.15em; }
.ll-legend { margin-left: auto; display: flex; gap: 1.2em; color: var(--muted); font-size: 0.92em; align-items: center; }
.ll-legend span { display: inline-flex; align-items: center; gap: 0.45em; }

.ll-grid { flex: 1; min-height: 0; display: grid; gap: 0.8em; overflow-x: hidden; overflow-y: auto;
  scrollbar-width: thin; scrollbar-color: var(--border-strong) transparent; overscroll-behavior: contain; }
/* More lines than fit: scroll by whole rows, so a row at rest is never cut. */
.ll-grid--scroll { scrollbar-gutter: stable; scroll-snap-type: y mandatory; }
.ll-grid--scroll .ll-card { scroll-snap-align: start; min-height: var(--row-min, 0); }
.ll-grid::-webkit-scrollbar { width: 0.45em; }
.ll-grid::-webkit-scrollbar-thumb { background: var(--border-strong); border-radius: 999px; }
.ll-card { position: relative; min-height: 0; min-width: 0; overflow: hidden; display: flex; flex-direction: column; gap: 0.45em;
  padding: 0.85em 1em 0.75em; border-radius: 0.9em; border: 1px solid var(--border);
  background:
    radial-gradient(28em 10em at 0% 0%, color-mix(in srgb, var(--st) 14%, transparent), transparent 70%),
    linear-gradient(180deg, rgba(255,255,255,0.02), transparent 40%), var(--surface);
  animation: ll-in 0.6s cubic-bezier(.2,.8,.2,1) both; transition: border-color 0.4s, box-shadow 0.4s; }
.ll-card__accent { position: absolute; left: 0; top: 0; right: 0; height: 0.28em; background: var(--st); }
.ll-card--running .ll-card__accent {
  background: linear-gradient(90deg, transparent, var(--st), color-mix(in srgb, var(--st) 40%, #fff), var(--st), transparent);
  background-size: 200% 100%; animation: ll-flow 2.8s linear infinite; }
.ll-card--stopped { border-color: color-mix(in srgb, var(--st) 70%, transparent); animation: ll-in 0.6s cubic-bezier(.2,.8,.2,1) both, ll-alarm 1.8s ease-in-out 0.6s infinite; }
.ll-card.is-updated { border-color: rgba(57,135,229,0.85); box-shadow: 0 0 1.8em rgba(57,135,229,0.4); }
.ll-card--dense { font-size: 0.86em; }
.ll-card__head { display: flex; align-items: center; justify-content: space-between; gap: 0.6em; }
.ll-card__name { font-size: 1.4em; font-weight: 800; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ll-status { display: inline-flex; align-items: center; gap: 0.4em; flex: none; font-size: 0.82em; font-weight: 800; text-transform: uppercase;
  letter-spacing: 0.06em; color: var(--st); padding: 0.22em 0.65em; border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--st) 60%, transparent); background: color-mix(in srgb, var(--st) 12%, transparent); }
.ll-status i { position: relative; width: 0.6em; height: 0.6em; border-radius: 50%; background: var(--st); }
.ll-status i::after { content: ''; position: absolute; inset: 0; border-radius: 50%; background: var(--st); animation: ld-ping 1.8s ease-out infinite; }
.ll-card--stopped .ll-status i::after { animation-duration: 0.9s; }
.ll-card__meta { color: var(--muted); font-size: 0.95em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: -0.2em; }

.ll-card__body { display: flex; align-items: center; gap: 0.9em; }
.ll-ring { position: relative; flex: none; width: 4.6em; height: 4.6em; }
.ll-ring svg { width: 100%; height: 100%; transform: rotate(-90deg); }
.ll-ring__track { fill: none; stroke: var(--surface-2); stroke-width: 6; }
.ll-ring__value { fill: none; stroke-width: 6; stroke-linecap: round; transition: stroke 0.6s; }
.ll-ring__num { position: absolute; inset: 0; display: grid; place-items: center; font-weight: 800; font-size: 0.95em; }
.ll-card__figures { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.35em; }
.ll-card__actual { display: flex; align-items: baseline; gap: 0.45em; min-width: 0; white-space: nowrap; }
.ll-big { font-size: 2.4em; font-weight: 800; line-height: 1; letter-spacing: -0.01em; }
.ll-of { color: var(--muted); font-size: 0.95em; }
.ll-var { margin-left: auto; font-weight: 800; font-size: 0.95em; }
.ll-up { color: var(--ok-text); }
.ll-down { color: var(--crit-text); }
.ll-shift { display: flex; align-items: center; gap: 0.6em; color: var(--muted); font-size: 0.85em; white-space: nowrap; }
.ll-shift__track { flex: 1; height: 0.4em; border-radius: 999px; background: var(--surface-2); overflow: hidden; }
.ll-shift__fill { height: 100%; border-radius: inherit; background: linear-gradient(90deg, #1c5fb0, var(--good)); box-shadow: 0 0 0.6em rgba(57,135,229,0.5); }

/* Hourly dots */
.ll-hours { position: relative; flex: 1; min-height: 3.4em; display: flex; flex-direction: column; justify-content: center; padding: 0 0.2em; }
.ll-hours--empty { color: var(--muted); font-size: 0.9em; align-items: center; }
.ll-hours__track { position: absolute; left: calc(100% / var(--n) / 2); right: calc(100% / var(--n) / 2); top: calc(50% - 0.9em);
  height: 0.22em; border-radius: 999px; background: var(--border); }
.ll-hours__fill { height: 100%; border-radius: inherit; background: linear-gradient(90deg, #2f8a52, #3cc63c); box-shadow: 0 0 0.6em rgba(60,198,60,0.55); }
.ll-hours__dots { position: relative; list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(var(--n), minmax(0, 1fr)); }
.ll-hours__dots li { display: flex; flex-direction: column; align-items: center; gap: 0.35em; min-width: 0; }
.ll-dot { position: relative; display: grid; place-items: center; width: 1.85em; height: 1.85em; border-radius: 50%; flex: none;
  border: 2px solid var(--border-strong); background: var(--bg); }
.ll-dot--completed { background: radial-gradient(circle at 35% 30%, #6fe36f, #22a83a 70%); border-color: #3cc63c;
  box-shadow: 0 0 0.7em rgba(60,198,60,0.6); animation: ll-pop 0.55s cubic-bezier(.3,1.6,.5,1) both; }
.ll-dot--completed svg { width: 72%; height: 72%; fill: none; stroke: #062b0f; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round;
  stroke-dasharray: 14; stroke-dashoffset: 14; animation: ll-check 0.45s ease-out 0.25s forwards; }
.ll-dot--current { border-color: var(--good); background: var(--bg); animation: ll-beacon 1.6s ease-out infinite; }
.ll-dot--awaiting { border-color: var(--warn); border-style: dashed; background: var(--bg); }
.ll-dot--awaiting b { color: var(--warn); font-size: 0.8em; font-weight: 900; line-height: 1; }
.ll-dot--upcoming { border-color: var(--border-strong); background: var(--bg); }
.ll-dot--mini { width: 0.95em; height: 0.95em; border-width: 1.5px; animation: none !important; box-shadow: none; }
.ll-dot__label { color: var(--text-2); font-size: 0.85em; font-weight: 700; white-space: nowrap; }
.ll-dot__label.is-now { color: var(--good); font-weight: 800; }

.ll-card__stats { display: flex; justify-content: space-between; margin: 0; font-size: 0.95em; }
.ll-card__stats div { display: flex; gap: 0.35em; }
.ll-card__stats dt { color: var(--muted); }
.ll-card__stats dd { margin: 0; font-weight: 800; }
.ll-strip { display: flex; justify-content: space-between; gap: 0.6em; padding: 0.32em 0.7em; border-radius: 0.5em; font-weight: 700;
  white-space: nowrap; overflow: hidden; animation: ld-slide 0.4s ease both; }
.ll-strip span { overflow: hidden; text-overflow: ellipsis; }
.ll-strip--stopped { background: linear-gradient(90deg, #b52a2a, var(--crit)); color: #fff; box-shadow: 0 0 1em rgba(208,59,59,0.35); }
.ll-note-awaiting { display: flex; align-items: center; gap: 0.5em; color: var(--warn); font-weight: 700; font-size: 0.95em;
  white-space: nowrap; overflow: hidden; }
.ll-note-awaiting span { overflow: hidden; text-overflow: ellipsis; }
.ll-note-awaiting i { flex: none; width: 0.6em; height: 0.6em; border-radius: 50%; background: var(--warn); }

/* Scale only: a card sliding in from below would briefly overflow the grid. */
@keyframes ll-in { from { opacity: 0; transform: scale(0.96); } to { opacity: 1; transform: none; } }
@keyframes ll-flow { from { background-position: 200% 0; } to { background-position: 0 0; } }
@keyframes ll-alarm { 0%, 100% { box-shadow: 0 0 0.8em rgba(208,59,59,0.18); } 50% { box-shadow: 0 0 2em rgba(208,59,59,0.45); } }
@keyframes ll-pop { 0% { transform: scale(0.3); opacity: 0; } 100% { transform: scale(1); opacity: 1; } }
@keyframes ll-check { to { stroke-dashoffset: 0; } }
@keyframes ll-beacon { 0% { box-shadow: 0 0 0 0 rgba(57,135,229,0.7); } 100% { box-shadow: 0 0 0 0.75em rgba(57,135,229,0); } }

/* ── Clickable cards → detail view ── */
.is-clickable { cursor: pointer; }
.is-clickable:hover { border-color: var(--border-strong); box-shadow: 0 0 0 1px rgba(57,135,229,0.35), 0 0.6em 1.6em rgba(0,0,0,0.35); }
.is-clickable:focus-visible { outline: 2px solid var(--good); outline-offset: 2px; }
.ld-kpi.is-clickable::after, .ld-panel.is-clickable::after { content: '↗'; position: absolute; right: 0.6em; top: 0.55em; z-index: 2;
  font-size: 0.95em; font-weight: 800; color: var(--muted); opacity: 0; transition: opacity 0.2s; pointer-events: none; }
.ld-panel.is-clickable .ld-panel__head { padding-right: 1.2em; }
.is-clickable:hover::after, .is-clickable:focus-visible::after { opacity: 1; }

.ld-detail { position: absolute; inset: 0; z-index: 30; display: flex; flex-direction: column; gap: 0.9em; padding: 1em 1.25em 1.25em;
  background: rgba(11,15,19,0.97); backdrop-filter: blur(8px); animation: ld-fade 0.25s ease both; }
.ld-detail__head { display: flex; align-items: center; gap: 1.2em; animation: ld-slide 0.35s ease both; }
.ld-detail__back { display: inline-flex; align-items: center; gap: 0.35em; font: inherit; font-size: 1.1em; font-weight: 700; cursor: pointer;
  padding: 0.5em 1em 0.5em 0.7em; border-radius: 0.6em; color: var(--text); background: var(--surface-2); border: 1px solid var(--border-strong);
  transition: border-color 0.2s, background 0.2s; }
.ld-detail__back:hover, .ld-detail__back:focus-visible { border-color: var(--good); background: #1f2a35; outline: none; }
.ld-detail__titles { min-width: 0; flex: 1; }
.ld-detail__title { font-size: 2em; font-weight: 800; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ld-detail__scope { color: var(--muted); font-size: 1.05em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ld-detail__hint { color: var(--muted); font-size: 0.95em; white-space: nowrap; }
.ld-detail__body { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 0.9em; padding-right: 0.3em; }

.ld-dstats { display: grid; grid-template-columns: repeat(auto-fit, minmax(14em, 1fr)); gap: 0.9em; }
.ld-dstat { position: relative; overflow: hidden; display: flex; flex-direction: column; gap: 0.15em; min-width: 0;
  padding: 0.8em 1.1em; border-radius: 0.8em; border: 1px solid var(--border); background: var(--surface); animation: ld-rise 0.45s ease both; }
.ld-dstat::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 0.25em; background: var(--good); }
.ld-dstat.ld-kpi--reject::before { background: var(--reject); }
.ld-dstat.ld-kpi--loss::before { background: var(--loss); }
.ld-dstat__label { font-size: 0.85em; font-weight: 700; color: var(--text-2); text-transform: uppercase; letter-spacing: 0.08em; }
.ld-dstat__value { font-size: 1.9em; font-weight: 800; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ld-dstat__sub { color: var(--muted); font-size: 0.95em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* Panels are as tall as their content. Half-width panels sit in two balanced
   columns (DetailView Columns); the last panel of each column grows so both
   columns end level, with the same 0.9em gap everywhere. */
.ld-dgrid { display: flex; flex-direction: column; gap: 0.9em; }
.ld-drun { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.9em; align-items: stretch; }
.ld-dcol { display: flex; flex-direction: column; gap: 0.9em; min-width: 0; }
.ld-ditem { display: flex; flex-direction: column; min-width: 0; }
.ld-dcol > .ld-ditem:last-child { flex: 1; }
.ld-ditem > .ld-dpanel { flex: 1; }
.ld-dpanel { animation-delay: 0.05s; }
.ld-dpanel--chart { height: 26em; }
.ld-ditem > .ld-dpanel--chart { flex: none; }
.ld-dpanel .ld-empty { flex: none; }
.ld-dempty { padding: 1.2em 0; }

.ld-table { overflow-x: auto; }
.ld-table table { width: 100%; border-collapse: collapse; font-size: 1em; }
.ld-table th { text-align: right; color: var(--muted); font-weight: 700; font-size: 0.85em; text-transform: uppercase; letter-spacing: 0.06em;
  padding: 0.5em 0.7em; border-bottom: 1px solid var(--border-strong); white-space: nowrap; }
.ld-table td { text-align: right; padding: 0.5em 0.7em; border-bottom: 1px solid var(--border); white-space: nowrap; color: var(--text-2); }
.ld-table th:first-child, .ld-table td:first-child { text-align: left; color: var(--text); font-weight: 600; }
.ld-table tbody tr:hover td { background: rgba(255,255,255,0.03); }
.ld-table tr.is-today td { background: rgba(57,135,229,0.08); color: var(--text); }
.ld-table tr.is-alert td { background: rgba(208,59,59,0.1); }
.ld-table tfoot td { font-weight: 800; color: var(--text); border-top: 1px solid var(--border-strong); border-bottom: 0; }

.ld-hbars { list-style: none; margin: 0.2em 0 0; padding: 0; display: grid; gap: 0.6em; }
.ld-hbars li { display: grid; grid-template-columns: 1.6em minmax(0, 13em) minmax(0, 1fr) 6.5em 3em; align-items: center; gap: 0.6em; animation: ld-slide 0.4s ease both; }
.ld-hbars__rank { display: grid; place-items: center; width: 1.5em; height: 1.5em; border-radius: 0.35em; font-size: 0.85em; font-weight: 800; background: var(--surface-2); color: var(--text-2); }
.ld-hbars__label { display: flex; flex-direction: column; min-width: 0; color: var(--text); line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ld-hbars__label em { font-style: normal; font-size: 0.8em; color: var(--muted); overflow: hidden; text-overflow: ellipsis; }
.ld-hbars__track { height: 1em; background: var(--surface-2); border-radius: 0.3em; overflow: hidden; }
.ld-hbars__fill { display: block; height: 100%; border-radius: 0.3em; background: var(--hb); transition: width 0.8s cubic-bezier(.2,.8,.2,1); }
.ld-hbars__value { text-align: right; font-weight: 800; white-space: nowrap; }
.ld-hbars__share { text-align: right; color: var(--muted); font-size: 0.9em; }
.ld-hbars--good { --hb: linear-gradient(90deg, rgba(57,135,229,0.55), var(--good)); }
.ld-hbars--reject { --hb: linear-gradient(90deg, rgba(217,89,38,0.55), var(--reject)); }
.ld-hbars--loss { --hb: linear-gradient(90deg, rgba(25,158,112,0.55), var(--loss)); }
.ld-hbars--good li:first-child .ld-hbars__rank { background: var(--good); color: #fff; }
.ld-hbars--reject li:first-child .ld-hbars__rank { background: var(--reject); color: #fff; }
.ld-hbars--loss li:first-child .ld-hbars__rank { background: var(--loss); color: #fff; }
.ld-detail .ld-reasons { flex: none; }

/* ── Detail motion: staggered cards and rows ── */
.ld-dgrid > :nth-child(1) { animation-delay: 0.04s; } .ld-dgrid > :nth-child(2) { animation-delay: 0.1s; }
.ld-dgrid > :nth-child(3) { animation-delay: 0.16s; } .ld-dgrid > :nth-child(4) { animation-delay: 0.22s; }
.ld-dgrid > :nth-child(n+5) { animation-delay: 0.28s; }
.ld-dgrid > .ld-ditem, .ld-drun { animation: ld-rise 0.55s cubic-bezier(.2,.8,.2,1) both; }
.ld-dstats > :nth-child(2) { animation-delay: 0.05s; } .ld-dstats > :nth-child(3) { animation-delay: 0.1s; }
.ld-dstats > :nth-child(4) { animation-delay: 0.15s; } .ld-dstats > :nth-child(5) { animation-delay: 0.2s; }
.ld-dstat::after { content: ''; position: absolute; inset: 0; pointer-events: none;
  background: linear-gradient(105deg, transparent 35%, rgba(255,255,255,0.07) 50%, transparent 65%); background-size: 250% 100%;
  animation: ld-sheen 1.4s ease-out 0.3s both; }
@keyframes ld-sheen { from { background-position: 120% 0; } to { background-position: -120% 0; } }
.ld-table tbody tr { animation: ld-slide 0.4s ease both; }
.ld-hbars__fill { transition: none; box-shadow: 0 0 0.8em color-mix(in srgb, var(--hbc) 35%, transparent); }
.ld-hbars--good { --hbc: var(--good); } .ld-hbars--reject { --hbc: var(--reject); } .ld-hbars--loss { --hbc: var(--loss); }

/* ── Donut ── */
.ld-donut { display: grid; grid-template-columns: minmax(9em, 13em) minmax(0, 1fr); align-items: center; gap: 1.2em; padding: 0.3em 0; }
.ld-donut svg { width: 100%; height: auto; overflow: visible; }
.ld-donut--good { --dc: var(--good); } .ld-donut--reject { --dc: var(--reject); } .ld-donut--loss { --dc: var(--loss); }
.ld-donut__track { fill: none; stroke: var(--surface-2); stroke-width: 14; }
.ld-donut__seg { fill: none; stroke: var(--dc); stroke-width: 14; cursor: default; transition: stroke-width 0.25s, filter 0.25s;
  filter: drop-shadow(0 0 3px color-mix(in srgb, var(--dc) 45%, transparent)); }
.ld-donut__seg.is-hover { stroke-width: 18; filter: drop-shadow(0 0 6px var(--dc)) brightness(1.15); }
.ld-donut__value { fill: var(--text); font-size: 17px; font-weight: 800; }
.ld-donut__label { fill: var(--muted); font-size: 7.5px; font-weight: 600; letter-spacing: 0.04em; }
.ld-donut__legend { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.45em; min-width: 0; }
.ld-donut__legend li { display: grid; grid-template-columns: 0.85em minmax(0, 1fr) auto 2.8em; align-items: center; gap: 0.55em;
  padding: 0.25em 0.45em; border-radius: 0.4em; transition: background 0.2s; animation: ld-slide 0.4s ease both; }
.ld-donut__legend li.is-hover { background: var(--surface-2); }
.ld-donut__legend i { width: 0.85em; height: 0.85em; border-radius: 0.2em; background: var(--dc); }
.ld-donut__legend span { color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ld-donut__legend b { font-weight: 800; white-space: nowrap; }
.ld-donut__legend em { font-style: normal; color: var(--muted); text-align: right; font-size: 0.9em; }

/* ── Heatmap ── */
.ld-heat { display: grid; gap: 0.3em; overflow-x: auto; }
.ld-heat--good { --hc: var(--good); } .ld-heat--reject { --hc: var(--reject); } .ld-heat--loss { --hc: var(--loss); }
.ld-heat__row { display: grid; grid-template-columns: minmax(7em, 12em) repeat(var(--cols), minmax(4.2em, 1fr)); gap: 0.3em; align-items: stretch; }
.ld-heat__row--head span { color: var(--muted); font-size: 0.85em; font-weight: 700; text-align: center; padding-bottom: 0.2em; white-space: nowrap; }
.ld-heat__row--head span.is-today { color: var(--text); }
.ld-heat__label { color: var(--text); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; align-self: center; }
.ld-heat__cell { display: grid; place-items: center; min-height: 2.3em; border-radius: 0.4em; font-size: 0.9em; font-weight: 700; white-space: nowrap;
  color: var(--text); background: color-mix(in srgb, var(--hc) calc(var(--k) * 100%), var(--surface-2));
  animation: ld-cell 0.5s cubic-bezier(.3,1.5,.5,1) both; transition: background 0.6s, transform 0.2s; }
.ld-heat__cell:hover { transform: scale(1.08); box-shadow: 0 0 0.9em color-mix(in srgb, var(--hc) 60%, transparent); z-index: 1; }
.ld-heat__cell.is-empty { background: transparent; border: 1px dashed var(--border); }
.ld-heat__cell.is-today { outline: 1.5px solid rgba(255,255,255,0.35); outline-offset: -1.5px; }
@keyframes ld-cell { from { opacity: 0; transform: scale(0.4); } to { opacity: 1; transform: none; } }

/* ── Live ticker (dashboard bottom) ── */
.ld-ticker { position: relative; display: flex; align-items: center; gap: 0.9em; flex: none; height: 2.6em; overflow: hidden;
  border: 1px solid var(--border); border-radius: 0.7em; background: var(--surface); animation: ld-rise 0.7s cubic-bezier(.2,.8,.2,1) 0.5s both; }
.ld-ticker__tag { flex: none; display: inline-flex; align-items: center; gap: 0.45em; height: 100%; padding: 0 0.9em; font-weight: 800;
  letter-spacing: 0.1em; font-size: 0.85em; color: #fff; background: linear-gradient(90deg, #1c5fb0, var(--good)); }
.ld-ticker__tag i { width: 0.55em; height: 0.55em; border-radius: 50%; background: #fff; animation: ld-blink 1.2s steps(2) infinite; }
.ld-ticker__view { flex: 1; min-width: 0; overflow: hidden;
  mask-image: linear-gradient(90deg, transparent, #000 4%, #000 96%, transparent); -webkit-mask-image: linear-gradient(90deg, transparent, #000 4%, #000 96%, transparent); }
.ld-ticker__track { display: inline-flex; gap: 2.4em; white-space: nowrap; padding-left: 100%; animation: ld-marquee linear infinite; }
.ld-ticker:hover .ld-ticker__track { animation-play-state: paused; }
.ld-ticker__item { display: inline-flex; align-items: center; gap: 0.5em; color: var(--text-2); }
.ld-ticker__item b { color: var(--text); }
.ld-ticker__item time { color: var(--muted); font-size: 0.9em; }
.ld-ticker__dot { width: 0.6em; height: 0.6em; border-radius: 50%; flex: none; }
.ld-ticker__dot--stop { background: var(--crit); box-shadow: 0 0 0.6em var(--crit); }
.ld-ticker__dot--reject { background: var(--reject); }
.ld-ticker__calm { color: var(--ok-text); font-weight: 700; padding-left: 0.2em; }
@keyframes ld-marquee { from { transform: translateX(0); } to { transform: translateX(-100%); } }

/* ── Motion ── */
@keyframes ld-spin { to { transform: rotate(360deg); } }
@keyframes ld-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes ld-rise { from { opacity: 0; transform: translateY(0.8em); } to { opacity: 1; transform: none; } }
@keyframes ld-slide { from { opacity: 0; transform: translateX(-0.8em); } to { opacity: 1; transform: none; } }
@keyframes ld-ping { 0% { transform: scale(1); opacity: 0.7; } 100% { transform: scale(2.8); opacity: 0; } }
@keyframes ld-ring { 0% { transform: scale(1); opacity: 0.55; } 100% { transform: scale(3); opacity: 0; } }
@keyframes ld-blink { 50% { opacity: 0.25; } }
@keyframes ld-breathe { 50% { opacity: 0.7; } }
@keyframes ld-dash { to { stroke-dashoffset: -28; } }
@media (prefers-reduced-motion: reduce) {
  .ld *, .ld *::before, .ld *::after { animation: none !important; transition: none !important; }
  /* Without the scroll, the feed starts in view and simply clips at the edge. */
  .ld-ticker__track { padding-left: 0; }
}

/* Portrait / narrow windows: stack and scroll instead of crushing the TV layout. */
@media (max-aspect-ratio: 4/3) {
  .ld { font-size: 14px; overflow: auto; }
  .ld-header { flex-wrap: wrap; }
  .ld-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ld-grid { grid-template-columns: 1fr; grid-template-rows: none; grid-auto-rows: 24em; flex: none; }
  .ld-span2 { grid-column: auto; }
  .ld-detail { position: fixed; padding: 0.8em 16px 1em; }
  .ld-detail__hint { display: none; }
  .ld-drun { grid-template-columns: 1fr; }
  .ld-dcol { display: contents; }
  .ld-dpanel--chart { height: 22em; }
  .ld-hbars li { grid-template-columns: 1.6em minmax(0, 8em) minmax(0, 1fr) 5.5em; }
  .ld-hbars__share { display: none; }
}
`;
