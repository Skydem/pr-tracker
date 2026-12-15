export const DASHBOARD_STYLES = `
/* Hallmark · v2.0.0 · redesign: full · shape: app screen · theme: cobalt (by request) · scope: app · signature: one ruled register of open PRs, the rows waiting on you on the cobalt wash */
/* critique: exact and quiet; state is a word, an icon and the age colour, cobalt is held to the primary key, your rows, re-review and focus */
/* Hallmark · waive 24b · steps of 2px in rows, chips and dialogs · app density kept from the old board so rows stay compact */
/* Hallmark · waive 37 · Bungee and IBM Plex Mono are used only inside .hg · they load for the hurry game overlay, not the dashboard */
:root {
  color-scheme: light;
  --bg: oklch(98.6% 0.005 250); --panel: oklch(99.4% 0.003 250); --panel-2: oklch(96.2% 0.008 252); --panel-3: oklch(93% 0.011 252);
  --line: oklch(90% 0.009 252); --line-2: oklch(83% 0.012 252);
  --ink: oklch(21% 0.028 262); --ink-2: oklch(36% 0.022 260); --ink-3: oklch(46% 0.018 258); --muted: oklch(50% 0.018 258);
  --accent: oklch(52% 0.19 258); --accent-edge: oklch(39% 0.16 260); --wash: oklch(95% 0.028 256); --on-accent: oklch(98.6% 0.005 250);
  --ok: oklch(48% 0.11 165); --wait: oklch(50% 0.018 258); --rere: oklch(52% 0.19 258); --stop: oklch(52% 0.19 27);
  --ok-bg: oklch(95.5% 0.03 165); --wait-bg: oklch(95.5% 0.01 252); --rere-bg: oklch(95% 0.028 256); --stop-bg: oklch(95.5% 0.03 27); --muted-bg: oklch(96.2% 0.008 252);
  --key-face: oklch(99.4% 0.003 250); --key-edge: oklch(80% 0.016 254);
  --shadow: oklch(21% 0.028 262 / 0.18); --backdrop: oklch(15% 0.02 262 / 0.45);
  --shadow-card: 0 1px 2px oklch(21% 0.028 262 / 0.06);
  --shadow-key: 0 3px 0 0 var(--key-edge), 0 6px 8px -4px oklch(21% 0.028 262 / 0.28), inset 0 1px 0 oklch(100% 0 0 / 0.9);
  --shadow-key-accent: 0 3px 0 0 var(--accent-edge), 0 6px 8px -4px oklch(30% 0.12 260 / 0.45), inset 0 1px 0 oklch(100% 0 0 / 0.22);
  --shadow-key-press: inset 0 1px 2px oklch(21% 0.028 262 / 0.14);
  --font-display: "Familjen Grotesk", system-ui, sans-serif; --font-body: "IBM Plex Sans", system-ui, sans-serif; --font-mono: "JetBrains Mono", ui-monospace, monospace;
  --radius: 8px; --radius-control: 6px; --measure: 1240px; --gutter: 24px;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    color-scheme: dark;
    --bg: oklch(19% 0.022 262); --panel: oklch(21.5% 0.024 262); --panel-2: oklch(24.5% 0.026 262); --panel-3: oklch(28% 0.026 262);
    --line: oklch(30% 0.024 262); --line-2: oklch(37% 0.026 260);
    --ink: oklch(94% 0.010 250); --ink-2: oklch(83% 0.016 252); --ink-3: oklch(74% 0.02 256); --muted: oklch(70% 0.022 256);
    --accent: oklch(66% 0.17 258); --accent-edge: oklch(48% 0.17 260); --wash: oklch(27% 0.06 260); --on-accent: oklch(15% 0.03 262);
    --ok: oklch(76% 0.11 165); --wait: oklch(70% 0.022 256); --rere: oklch(76% 0.13 254); --stop: oklch(72% 0.15 27);
    --ok-bg: oklch(27% 0.04 165); --wait-bg: oklch(26% 0.02 256); --rere-bg: oklch(27% 0.06 260); --stop-bg: oklch(27% 0.05 27); --muted-bg: oklch(24.5% 0.026 262);
    --key-face: oklch(26.5% 0.026 262); --key-edge: oklch(14% 0.02 262);
    --shadow: oklch(0% 0 0 / 0.5); --backdrop: oklch(5% 0.01 262 / 0.6);
    --shadow-card: 0 1px 2px oklch(0% 0 0 / 0.3);
    --shadow-key: 0 3px 0 0 var(--key-edge), 0 6px 8px -4px oklch(0% 0 0 / 0.5), inset 0 1px 0 oklch(100% 0 0 / 0.06);
    --shadow-key-accent: 0 3px 0 0 var(--accent-edge), 0 6px 8px -4px oklch(0% 0 0 / 0.5), inset 0 1px 0 oklch(100% 0 0 / 0.22);
    --shadow-key-press: inset 0 1px 2px oklch(0% 0 0 / 0.4);
  }
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: oklch(19% 0.022 262); --panel: oklch(21.5% 0.024 262); --panel-2: oklch(24.5% 0.026 262); --panel-3: oklch(28% 0.026 262);
  --line: oklch(30% 0.024 262); --line-2: oklch(37% 0.026 260);
  --ink: oklch(94% 0.010 250); --ink-2: oklch(83% 0.016 252); --ink-3: oklch(74% 0.02 256); --muted: oklch(70% 0.022 256);
  --accent: oklch(66% 0.17 258); --accent-edge: oklch(48% 0.17 260); --wash: oklch(27% 0.06 260); --on-accent: oklch(15% 0.03 262);
  --ok: oklch(76% 0.11 165); --wait: oklch(70% 0.022 256); --rere: oklch(76% 0.13 254); --stop: oklch(72% 0.15 27);
  --ok-bg: oklch(27% 0.04 165); --wait-bg: oklch(26% 0.02 256); --rere-bg: oklch(27% 0.06 260); --stop-bg: oklch(27% 0.05 27); --muted-bg: oklch(24.5% 0.026 262);
  --key-face: oklch(26.5% 0.026 262); --key-edge: oklch(14% 0.02 262);
  --shadow: oklch(0% 0 0 / 0.5); --backdrop: oklch(5% 0.01 262 / 0.6);
  --shadow-card: 0 1px 2px oklch(0% 0 0 / 0.3);
  --shadow-key: 0 3px 0 0 var(--key-edge), 0 6px 8px -4px oklch(0% 0 0 / 0.5), inset 0 1px 0 oklch(100% 0 0 / 0.06);
  --shadow-key-accent: 0 3px 0 0 var(--accent-edge), 0 6px 8px -4px oklch(0% 0 0 / 0.5), inset 0 1px 0 oklch(100% 0 0 / 0.22);
  --shadow-key-press: inset 0 1px 2px oklch(0% 0 0 / 0.4);
}
* { box-sizing: border-box; }
html, body { overflow-x: clip; }
body { margin: 0; background: var(--bg); color: var(--ink); font-family: var(--font-body); font-size: 15px; line-height: 1.5; -webkit-font-smoothing: antialiased; }
a { color: inherit; text-decoration: none; }
a:hover { text-decoration: underline; text-decoration-color: var(--accent); text-underline-offset: 0.2em; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
h1, h2, h3 { margin: 0; font-family: var(--font-display); font-weight: 600; letter-spacing: -0.028em; line-height: 1.1; color: var(--ink); overflow-wrap: break-word; min-width: 0; }
h2 { font-size: 20px; }
p { margin: 0 0 10px; }
ul { margin: 0 0 10px; padding-left: 20px; }
.mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
.muted { color: var(--muted); }
.small { font-size: 13px; }
.caps { font-family: var(--font-display); font-size: 13px; font-weight: 500; color: var(--muted); }
.right { text-align: right; }

.topbar, .page-head, .toolbar, main, .foot { padding-inline: max(var(--gutter), calc((100% - var(--measure)) / 2)); }
.topbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; padding-block: 10px; background: var(--panel); border-bottom: 1px solid var(--line); }
.topbar-left { display: flex; align-items: center; gap: 32px; flex-wrap: wrap; }
.brand { display: flex; align-items: center; gap: 10px; }
.brand:hover { text-decoration: none; }
.mark { width: 3px; height: 20px; background: var(--accent); }
.wordmark { font-family: var(--font-display); font-size: 19px; font-weight: 600; letter-spacing: -0.02em; }
.topbar-right { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.tabs { display: flex; align-items: center; gap: 24px; }
.tab { padding: 8px 0; font-family: var(--font-display); font-size: 15px; font-weight: 500; color: var(--muted); }
.tab:hover { color: var(--ink); text-decoration: none; }
.tab-on { color: var(--ink); box-shadow: inset 0 -2px 0 var(--ink); }

.theme, .signin, .rr-trigger, .rr-cancel, .rr-submit, .hurry-trigger, .load-more .pick { transition: transform 90ms ease-out, box-shadow 90ms ease-out, background-color 90ms ease-out; }
.theme { display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; border-radius: var(--radius-control); border: 1px solid var(--line-2); background: var(--key-face); color: var(--ink-2); box-shadow: var(--shadow-key); cursor: pointer; }
.theme:hover, .signin:hover, .rr-trigger:hover, .rr-cancel:hover, .rr-submit:hover, .hurry-trigger:hover { transform: translateY(-1px); text-decoration: none; }
.theme:active, .signin:active, .rr-trigger:active, .rr-cancel:active, .hurry-trigger:active { transform: translateY(3px); box-shadow: var(--shadow-key-press); }
.signin { display: inline-flex; align-items: center; gap: 10px; min-height: 40px; padding: 0 16px; border-radius: var(--radius-control); border: 1px solid var(--line-2); background: var(--key-face); box-shadow: var(--shadow-key); font-family: var(--font-display); font-size: 15px; font-weight: 500; color: var(--ink); }
.whoami { display: inline-flex; align-items: center; gap: 8px; min-height: 36px; padding: 0 12px 0 4px; border-radius: var(--radius-control); border: 1px solid var(--line-2); background: var(--panel); color: var(--ink); }
a.whoami:hover { text-decoration: none; border-color: var(--ink-3); }
.signout-form { margin: 0; }
.signout { min-height: 36px; padding: 0 8px; border: 0; background: none; font-family: var(--font-body); font-size: 14px; font-weight: 500; color: var(--muted); cursor: pointer; }
.signout:hover { color: var(--ink); text-decoration: underline; text-decoration-color: var(--accent); text-underline-offset: 0.2em; }
.you-tag { padding: 1px 7px; border-radius: 4px; background: var(--wash); color: var(--accent); font-family: var(--font-display); font-size: 12px; font-weight: 500; letter-spacing: 0; vertical-align: middle; }
.notice { margin: 16px var(--gutter) 0; padding: 12px 16px; border-radius: var(--radius); border: 1px solid var(--line); background: var(--panel-2); color: var(--ink-2); font-size: 13px; }

.page-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 24px; flex-wrap: wrap; padding-top: 32px; padding-bottom: 20px; }
.page-head-text { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.page-title-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.page-title { font-size: 40px; line-height: 1.04; }
.page-sub { margin: 0; color: var(--muted); }
.counts { display: flex; gap: 32px; flex-wrap: wrap; }
.pill { display: flex; flex-direction: column-reverse; gap: 2px; font-family: var(--font-display); }
.pill-label { font-size: 13px; font-weight: 500; color: var(--muted); }
.pill-count { font-size: 32px; font-weight: 600; line-height: 1.05; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; color: var(--ink); }
.pill-stop .pill-label, .pill-stop .pill-count { color: var(--stop); }
.pill-rere .pill-label { color: var(--rere); }
.dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
.dot-stop { background: var(--stop); } .dot-rere { background: var(--rere); }
.dot-wait { background: var(--line-2); } .dot-ok { background: var(--ok); } .dot-muted { background: var(--line-2); }

.toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px 24px; flex-wrap: wrap; padding-bottom: 20px; }
.picker { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; padding: 4px; border-radius: var(--radius); background: var(--panel-3); }
.picker > .caps { padding: 0 8px; }
.pick { display: inline-flex; align-items: center; gap: 7px; min-height: 32px; padding: 0 12px 0 4px; border-radius: var(--radius-control); font-family: var(--font-display); font-size: 14px; font-weight: 500; color: var(--ink-2); }
.pick:not(:has(.avatar)) { padding-left: 12px; }
.pick:hover { text-decoration: none; color: var(--ink); background: var(--panel-2); }
.pick-on, .pick-on:hover { background: var(--key-face); color: var(--ink); box-shadow: var(--shadow-key-press), 0 0 0 1px var(--line-2); }
.pick-on .avatar-plain { background: var(--wash); color: var(--accent); border-color: transparent; }
.pick-you { color: var(--ink); }
.link-box { display: flex; align-items: center; gap: 8px; flex: 1 1 380px; max-width: 560px; flex-wrap: wrap; }
.link-input { flex: 1; min-width: 200px; height: 38px; padding: 0 10px; border-radius: var(--radius-control); border: 1px solid var(--line-2); background: var(--key-face); color: var(--ink); font-size: 13px; }
.link-input::placeholder { color: var(--muted); }
.link-box .rr-trigger { margin-top: 0; height: 38px; }
.link-result { flex-basis: 100%; color: var(--ink-2); }
.link-ok { color: var(--ok); }
.link-error { color: var(--stop); }

main { padding-top: 4px; padding-bottom: 24px; }
.split { display: grid; grid-template-columns: minmax(0, 1fr) 272px; gap: 24px; align-items: start; }
@media (max-width: 1000px) { .split { grid-template-columns: minmax(0, 1fr); } }
.main { min-width: 0; display: flex; flex-direction: column; }
.head-row, .row { display: grid; grid-template-columns: minmax(0, 1fr) 150px minmax(0, 230px) 156px; gap: 18px; }
@media (max-width: 860px) { .head-row { display: none; } .row { grid-template-columns: minmax(0, 1fr); gap: 10px; } }
.head-row { padding: 10px 16px; border: 1px solid var(--line); border-bottom-color: var(--line-2); border-radius: var(--radius) var(--radius) 0 0; background: var(--panel-2); font-family: var(--font-display); font-size: 13px; font-weight: 500; color: var(--muted); }
.rows { display: flex; flex-direction: column; border: 1px solid var(--line); border-radius: var(--radius); background: var(--panel); box-shadow: var(--shadow-card); overflow: clip; }
.head-row + .rows { border-top: 0; border-radius: 0 0 var(--radius) var(--radius); }
.rows > .empty { border: 0; border-radius: 0; }
.row { align-items: start; padding: 14px 16px; border-bottom: 1px solid var(--line); }
.row:last-child { border-bottom: 0; }
.row-yours { background: var(--wash); box-shadow: inset 3px 0 0 var(--accent); }
.row-main { min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.row-title { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.row-title > .mono { font-size: 13px; }
.title { font-family: var(--font-display); font-size: 16px; font-weight: 500; line-height: 1.3; text-wrap: pretty; }
.meta-line { display: flex; flex-wrap: wrap; gap: 4px 12px; color: var(--muted); }
.meta-line .mono { font-size: 12px; }
.meta-line a { color: var(--ink-2); }
.row-author { display: flex; align-items: center; gap: 8px; color: var(--ink-2); min-width: 0; }
.row-reviewers { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.wait-cell { display: flex; flex-direction: column; gap: 4px; align-items: flex-end; text-align: right; }
@media (max-width: 860px) { .wait-cell { align-items: flex-start; text-align: left; } }
.age { font-family: var(--font-display); font-size: 22px; font-weight: 600; letter-spacing: -0.02em; line-height: 1.15; }
.wait-note { font-size: 13px; line-height: 1.35; color: var(--ink-2); }
.age-stop { color: var(--stop); } .age-rere { color: var(--ink); } .age-wait { color: var(--ink); } .age-ok { color: var(--ok); } .age-muted { color: var(--ink-3); }

.avatar { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 4px; font-family: var(--font-mono); font-size: 10px; font-weight: 500; line-height: 1; flex-shrink: 0; }
.avatar-plain { width: 26px; height: 26px; background: var(--panel-3); border: 1px solid transparent; color: var(--ink-2); font-size: 11px; }
.avatar-ok, .avatar-wait, .avatar-rere, .avatar-stop { background: var(--panel-3); color: var(--ink); }
.avatar-stop { background: var(--stop-bg); color: var(--stop); }
.avatar-rere { background: var(--rere-bg); color: var(--rere); }
.chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 7px 2px 2px; border-radius: var(--radius-control); border: 1px solid var(--line); background: var(--panel); }
.chip-stop { border-color: color-mix(in oklch, var(--stop) 40%, var(--line)); }
.chip-rere { border-color: color-mix(in oklch, var(--rere) 40%, var(--line)); }
.chip-count { padding: 0 5px; border-radius: 4px; background: var(--panel-2); color: var(--ink-2); font-size: 10px; font-weight: 500; line-height: 16px; }
.chip-count-rere { background: var(--accent); color: var(--on-accent); }
.badge { padding: 1px 7px; border-radius: 4px; font-family: var(--font-display); font-size: 12px; font-weight: 500; border: 1px solid var(--line-2); color: var(--ink-2); background: transparent; }
.badge-wait { color: var(--ink-2); }
.badge-ok { color: var(--ok); border-color: color-mix(in oklch, var(--ok) 40%, var(--line)); }
.badge-rere { color: var(--accent); border-color: color-mix(in oklch, var(--accent) 40%, var(--line)); }
.badge-stop { color: var(--stop); border-color: color-mix(in oklch, var(--stop) 40%, var(--line)); }

.legend { display: flex; align-items: center; gap: 8px 20px; flex-wrap: wrap; padding: 12px 4px 0; }
.legend-item { display: inline-flex; align-items: center; gap: 6px; color: var(--ink-2); }

.rail { display: flex; flex-direction: column; border: 1px solid var(--line); border-radius: var(--radius); background: var(--panel); box-shadow: var(--shadow-card); overflow: clip; }
.rail-title { padding: 10px 16px; font-size: 13px; font-weight: 500; letter-spacing: 0; color: var(--muted); background: var(--panel-2); border-bottom: 1px solid var(--line-2); }
.rail-list { display: flex; flex-direction: column; }
.rail-list > .empty { margin: 12px; }
.person { display: flex; flex-direction: column; gap: 6px; padding: 12px 16px; border-bottom: 1px solid var(--line); }
.person:hover { text-decoration: none; background: var(--panel-2); }
.person:hover .person-name { text-decoration: underline; text-decoration-color: var(--accent); text-underline-offset: 0.2em; }
.person-head { display: flex; align-items: center; gap: 9px; }
.person-name { font-family: var(--font-display); font-size: 15px; font-weight: 500; }
.person-count { margin-left: auto; font-family: var(--font-display); font-size: 22px; font-weight: 600; color: var(--ink); }
.bar { display: flex; gap: 2px; height: 4px; }
.seg { border-radius: 1px; }
.seg-ok { background: var(--line-2); } .seg-wait { background: var(--ink-3); }
.seg-rere { background: var(--accent); } .seg-stop { background: var(--stop); }
.rail-note { padding: 10px 16px; font-size: 13px; color: var(--muted); }
a.rail-note:hover { color: var(--ink); }

.stack { display: flex; flex-direction: column; gap: 32px; max-width: 1240px; }
.stack > div > h2 { margin-bottom: 10px; }
.section { display: flex; flex-direction: column; gap: 12px; }
.section-head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.section-title { font-size: 24px; }
.section-count { font-family: var(--font-display); font-size: 18px; font-weight: 600; color: var(--ink-3); }
.empty { padding: 20px 16px; border-radius: var(--radius); border: 1px dashed var(--line-2); color: var(--muted); font-size: 14px; }
.activity-list { display: flex; flex-direction: column; }
.activity-list-wide { max-width: 800px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--panel); box-shadow: var(--shadow-card); overflow: clip; }
.activity-list-wide > .empty { border: 0; }
.activity-item, .activity-row { display: flex; align-items: flex-start; gap: 10px; }
.activity-item { padding: 10px 16px; border-bottom: 1px solid var(--line); }
.activity-row { padding: 12px 16px; border-bottom: 1px solid var(--line); }
.activity-row:last-child { border-bottom: 0; }
.activity-item .dot, .activity-row .dot { margin-top: 7px; }
.activity-item-body, .activity-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.activity-message { font-size: 14px; }
.load-more { padding-top: 4px; }
.load-more .pick, .stack > div > .pick { padding: 0 14px; border: 1px solid var(--line-2); background: var(--key-face); box-shadow: var(--shadow-key); }

.rr-trigger { display: inline-flex; align-items: center; justify-content: center; min-height: 32px; margin-top: 2px; padding: 0 12px; border-radius: var(--radius-control); border: 1px solid var(--line-2); background: var(--key-face); box-shadow: var(--shadow-key); font-family: var(--font-display); font-size: 13px; font-weight: 500; color: var(--ink); cursor: pointer; }
a.rr-trigger:hover { text-decoration: none; }
.rr-trigger:disabled, .rr-submit:disabled, .rr-cancel:disabled { background: var(--panel-3); color: var(--muted); box-shadow: none; transform: none; cursor: not-allowed; }
.link-box .rr-trigger, .rr-submit { border-color: var(--accent-edge); background: var(--accent); color: var(--on-accent); box-shadow: var(--shadow-key-accent); }
.link-box .rr-trigger:active, .rr-submit:active { transform: translateY(3px); box-shadow: var(--shadow-key-press); }
.rr-dialog { padding: 0; border: 1px solid var(--line); border-radius: var(--radius); background: var(--panel); color: var(--ink); box-shadow: 0 20px 50px var(--shadow); width: min(380px, calc(100% - 48px)); }
.rr-dialog::backdrop { background: var(--backdrop); }
.rr-form { display: flex; flex-direction: column; gap: 14px; padding: 20px; }
.rr-head { font-family: var(--font-display); font-size: 18px; font-weight: 600; letter-spacing: -0.02em; display: flex; align-items: baseline; gap: 8px; }
.rr-head .mono { font-size: 14px; font-weight: 400; letter-spacing: 0; }
.rr-option { display: flex; align-items: center; gap: 9px; min-height: 36px; padding: 4px; font-size: 14px; color: var(--ink-2); }
.rr-option input { width: 16px; height: 16px; accent-color: var(--accent); }
.rr-all { padding-bottom: 8px; border-bottom: 1px solid var(--line); font-weight: 500; color: var(--ink); }
.rr-list { display: flex; flex-direction: column; gap: 2px; max-height: 260px; overflow-y: auto; }
.rr-error { color: var(--stop); }
.rr-actions { display: flex; justify-content: flex-end; gap: 8px; padding-top: 4px; }
.rr-cancel { min-height: 36px; padding: 0 14px; border-radius: var(--radius-control); border: 1px solid var(--line-2); background: var(--key-face); box-shadow: var(--shadow-key); font-family: var(--font-display); font-size: 14px; font-weight: 500; color: var(--ink); cursor: pointer; }
.rr-submit { min-height: 36px; padding: 0 14px; border-radius: var(--radius-control); border: 1px solid var(--accent-edge); font-family: var(--font-display); font-size: 14px; font-weight: 500; cursor: pointer; }
.rr-dialog-wide { width: min(640px, calc(100% - 48px)); text-align: left; }
.rr-commits { max-height: 300px; gap: 0; border: 1px solid var(--line); border-radius: var(--radius-control); padding: 4px; }
.rr-commit { display: flex; align-items: flex-start; gap: 10px; padding: 7px 8px; border-radius: 4px; cursor: pointer; }
.rr-commit input { margin-top: 3px; accent-color: var(--accent); }
.rr-commit-on { background: var(--wash); }
.rr-commit-body { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; min-width: 0; }
.rr-commit-line { display: flex; gap: 8px; font-size: 13px; color: var(--ink); }
.rr-commit-summary { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rr-link-row { display: flex; gap: 8px; }
.rr-link { flex: 1; min-width: 0; padding: 7px 10px; border-radius: var(--radius-control); border: 1px solid var(--line-2); background: var(--panel-2); color: var(--ink-2); font-size: 12px; }

.foot { display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; padding-top: 16px; padding-bottom: 28px; font-size: 13px; color: var(--muted); }
.foot .mono { font-size: 12px; }
@media (prefers-reduced-motion: reduce) {
  .theme, .signin, .rr-trigger, .rr-cancel, .rr-submit, .hurry-trigger, .load-more .pick { transition: none; }
  .theme:hover, .signin:hover, .rr-trigger:hover, .rr-cancel:hover, .rr-submit:hover, .hurry-trigger:hover { transform: none; }
}
`;
