export const styles = `
  :host { display:block }
  :host([hidden]) { display:none }
  .editor {
    color-scheme: light dark;
    box-sizing:border-box; background:var(--surface); color:var(--text);
    max-width:100%; border:1px solid color-mix(in srgb, var(--text) 20%, var(--surface));
    border-radius:var(--radius); padding:clamp(16px,4vw,32px);
    font:16px/1.5 var(--font);
  }
  [data-theme=light] { color-scheme:light }
  [data-theme=dark] { color-scheme:dark }
  header { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px }
  h2,h3,p { margin:0 }
  h2 { font-size:1.4rem; overflow-wrap:anywhere }
  h3 { margin-top:2rem; font-size:1rem }
  p { margin:.5rem 0; font-size:.9rem }
  button { font:inherit; padding:.45rem 1rem; background:var(--accent); color:var(--on-accent); border:0; border-radius:6px; cursor:pointer }
  button:disabled { opacity:.6; cursor:default }
  pre { overflow:auto; padding:1rem; margin:0; background:color-mix(in srgb, var(--text) 6%, var(--surface)); border-radius:6px }
  .execution-log summary { cursor:pointer; overflow-wrap:anywhere }
  .execution-log code { display:block; white-space:pre-wrap; overflow-wrap:anywhere; max-height:18rem; overflow:auto }
  pre:empty { display:none }
  .canvas-panel { margin-top:1.25rem; position:relative; border:1px solid color-mix(in srgb, var(--text) 16%, var(--surface)); border-radius:8px; overflow:clip }
  .canvas { height:clamp(260px,38vh,460px); position:relative; overflow:clip; isolation:isolate;
    background-color:color-mix(in srgb, var(--text) 2%, var(--surface));
    background-image:radial-gradient(color-mix(in srgb, var(--text) 16%, var(--surface)) 1px,transparent 1px);
    background-size:16px 16px; touch-action:none; user-select:none }
  .canvas:focus-visible { outline:2px solid Highlight; outline-offset:-2px }
  .canvas.panning, .canvas.panning * { cursor:grabbing }
  .world { position:absolute; top:0; left:0; transform-origin:0 0; will-change:transform }
  .group-frame {position:absolute;box-sizing:border-box;pointer-events:none;border:2px solid var(--group);border-radius:8px;background:color-mix(in srgb,var(--group) 9%,transparent)}
  .group-frame>div {display:flex;align-items:center;gap:4px;width:fit-content;max-width:100%;height:40px;padding:0 4px;pointer-events:auto}
  .group-frame button {max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:var(--surface);color:var(--text);padding:.2rem .45rem}
  .group-frame button+button {cursor:grab;touch-action:none}
  .world .node-card[hidden] {display:none}
  .world > svg.edges { position:absolute; top:0; left:0; overflow:visible; pointer-events:none }
  .world > svg.edges path { fill:none; stroke:var(--edge); stroke-width:2 }
  .sticky-card { position:absolute; display:flex; flex-direction:column; box-sizing:border-box; overflow:hidden;
    color:#27231a; background:#f9e8a4; border:1px solid #70664b; border-radius:5px }
  .sticky-card[data-color=blue] {background:#c6dff1}
  .sticky-card[data-color=green] {background:#cce4c4}
  .sticky-card[data-color=pink] {background:#f4cdd7}
  .sticky-grip {height:20px;flex:none;cursor:move;background:#0001;touch-action:none}
  .sticky-grip::after {content:"";display:block;width:2rem;margin:8px auto;border-top:3px double currentColor;opacity:.55}
  .editor:has(.edit-tools[hidden]) .sticky-grip {cursor:default}
  .editor:has(.edit-tools[hidden]) .sticky-grip::after {display:none}
  .sticky-card button {min-height:0;flex:1;padding:.4rem .6rem;border:0;border-radius:0;background:transparent;
    color:inherit;white-space:pre-wrap;overflow:hidden;overflow-wrap:anywhere;text-align:start;align-content:start}
  .sticky-card button:focus-visible {outline-offset:-3px}
  .sticky-dialog {box-sizing:border-box;width:min(24rem,94vw);max-height:90dvh;overflow:auto;background:var(--surface);color:var(--text);border:1px solid var(--muted);border-radius:8px}
  .sticky-dialog form {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.6rem}
  .sticky-dialog label {display:grid}
  .sticky-dialog :is(input,textarea,select) {box-sizing:border-box;width:100%;font:inherit}
  .sticky-dialog textarea {min-height:6rem}
  .sticky-dialog label:nth-child(-n+2),.sticky-dialog form>div {grid-column:1/-1}
  .sticky-dialog form>div {display:flex;flex-wrap:wrap;gap:.5rem}
  .node-card { position:absolute; box-sizing:border-box; width:180px; height:72px; display:grid;
    grid-template-columns:32px minmax(0,1fr); column-gap:10px; row-gap:1px; align-content:center; align-items:center;
    padding:0 12px; text-align:start; border:1px solid var(--line-strong); border-radius:12px; background:var(--surface);
    color:var(--text); box-shadow:0 1px 2px #1018280f; font:inherit; font-size:13px }
  /* Category colours shared by cards, the details dialog and the node creator. */
  [data-category] { --tint:var(--draflow-category-core, #5b6670) }
  [data-category=trigger] { --tint:var(--draflow-category-trigger, #c25a0a) } [data-category=flow] { --tint:var(--draflow-category-flow, #2a63c4) } [data-category=transform] { --tint:var(--draflow-category-transform, #7444c2) }
  [data-category=network] { --tint:var(--draflow-category-network, #0f7c80) } [data-category=human] { --tint:var(--draflow-category-human, #b03a74) }
  .node-icon { grid-row:1 / span 3; width:32px; height:32px; border-radius:8px; display:flex; align-items:center; justify-content:center;
    color:var(--tint); background:color-mix(in srgb, var(--tint) 14%, var(--surface)) }
  .node-icon .icon { width:17px; height:17px }
  .node-card strong,.node-card small,.node-state { grid-column:2 }
  .node-card strong,.node-card small,.node-state { display:block; max-width:100%; overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
  .node-card small,.node-state { font-size:11px; line-height:1.35 }
  .node-card small { color:var(--muted) }
  .node-state { color:color-mix(in srgb, var(--text) 80%, var(--surface)) }
  .node-state:empty { display:none }
  .node-card[data-state] .node-state::before { content:""; display:inline-block; width:7px; height:7px; margin-right:5px;
    border-radius:50%; vertical-align:1px; background:var(--accent) }
  .node-card[data-state=success] { border-color:color-mix(in srgb, var(--ok) 55%, var(--surface)) }
  .node-card[data-state=success] .node-state::before { background:var(--ok) }
  .node-card[data-state=error] { border-color:var(--error) }
  .node-card[data-state=error] .node-state::before { background:var(--error) }
  .node-card[data-state=canceled] .node-state::before { background:var(--muted) }
  .node-card[data-state=""] .node-state::before { display:none }
  .node-card[aria-pressed=true] { border-color:var(--accent); box-shadow:0 0 0 2px var(--accent), 0 0 0 6px color-mix(in srgb, var(--accent) 18%, transparent) }
  .node-card:focus-visible { box-shadow:inset 0 0 0 2px Highlight }
  .port { position:absolute; box-sizing:border-box; width:11px; height:11px; transform:translate(-50%,-50%);
    border:2px solid color-mix(in srgb, var(--text) 45%, var(--surface)); background:var(--surface); border-radius:50% }
  .port:hover { border-color:var(--accent) }
  .port.input { left:0 } .port.output { left:100% }
  .port-count { position:absolute; left:calc(100% + 9px); transform:translateY(-50%); padding:0 6px; border-radius:9px;
    font-size:11px; font-weight:600; line-height:16px; white-space:nowrap; pointer-events:none; background:var(--surface);
    color:var(--ok); border:1px solid var(--ok) }
  .edge-count { position:absolute; transform:translate(-50%,-50%); padding:0 6px; border-radius:9px; font-size:11px; line-height:16px;
    white-space:nowrap; pointer-events:none; background:var(--surface); color:color-mix(in srgb, var(--text) 78%, var(--surface)); border:1px solid var(--line-strong) }
  .port-count[data-count="0"] { border-color:color-mix(in srgb, var(--text) 25%, var(--surface)); color:color-mix(in srgb, var(--text) 60%, var(--surface)) }
  .port-count.compact { line-height:12px; padding:0 4px; border-radius:4px }
  .marquee { position:absolute; box-sizing:border-box; border:1px solid var(--selection); background:color-mix(in srgb, var(--selection) 15%, transparent); pointer-events:none }
  .view-controls { position:absolute; left:12px; bottom:12px; z-index:2; display:flex; align-items:center; gap:2px; padding:4px;
    background:var(--surface); border:1px solid var(--line); border-radius:12px; box-shadow:0 2px 6px #1018280f }
  .view-controls button { background:transparent; color:var(--text); font-size:13px; padding:0 9px; min-width:34px; height:34px; border-radius:8px }
  .view-controls button:hover { background:color-mix(in srgb, var(--text) 8%, var(--surface)) }
  .view-controls span { font:12px/1.5 var(--mono); min-width:4ch; text-align:center }
  .expression-suggestions {max-height:10rem;overflow:auto;background:var(--surface);color:var(--text);border:1px solid var(--muted)}
  .expression-suggestions [role=option] {padding:.35rem .6rem;cursor:pointer;overflow-wrap:anywhere}
  .expression-suggestions [aria-selected=true] {background:Highlight;color:HighlightText}
  header+p:empty {display:none}
  .command-palette {box-sizing:border-box;width:min(26rem,94vw);max-height:90dvh;overflow:auto;background:var(--surface);color:var(--text);border:1px solid var(--muted);border-radius:8px}
  .command-palette input {box-sizing:border-box;width:100%;font:inherit;padding:.45rem}
  .command-palette [role=listbox] {margin:.5rem 0;max-height:50dvh;overflow:auto}
  .command-palette [role=option] {padding:.45rem .65rem;cursor:pointer;border-radius:4px}
  .command-palette [aria-selected=true] {background:Highlight;color:HighlightText}
  .command-palette [aria-disabled=true] {color:var(--muted);cursor:default}
  .command-palette p:empty {display:none}
  dialog { color-scheme:inherit }
  :where(button,select,input,textarea,summary):focus-visible { outline:2px solid Highlight; outline-offset:2px }
  /* Node details and execution history: near-full-screen dialogs. Node details shows input, parameters and output side by side. */
  /* Node details: a near-full-screen dialog with input, parameters and output side by side. */
  :is(.node-details, .execution-history) { box-sizing:border-box; width:min(96rem,calc(100vw - 40px)); height:calc(100dvh - 40px); max-width:none; max-height:none;
    padding:0; overflow:hidden; color:var(--text); background:var(--surface); border:0; border-radius:calc(var(--radius) + 2px); font-size:13px; line-height:1.45;
    box-shadow:0 24px 48px #1018283d; overscroll-behavior:contain; --pane:color-mix(in srgb, var(--text) 2.5%, var(--surface)) }
  :is(.node-details, .execution-history)[open] { display:flex; flex-direction:column }
  :is(.node-details, .execution-history)::backdrop { background:#1b212766 }
  /* Dialog controls; the replay canvas keeps its own node card and port styles. */
  :is(.node-details, .execution-history) button:where(:not(.replay-graph *)) { display:inline-flex; align-items:center; justify-content:center; gap:6px; height:32px; padding:0 12px;
    border:1px solid var(--line-strong); border-radius:8px; background:var(--surface); color:var(--text); font:inherit; font-size:12.5px;
    font-weight:500; white-space:nowrap }
  :is(.node-details, .execution-history) button:where(:not(.replay-graph *)):not(:disabled):hover { background:color-mix(in srgb, var(--text) 6%, var(--surface)) }
  :is(.node-details, .execution-history) button:where(:not(.replay-graph *)):disabled { color:var(--muted); cursor:default }
  :is(.node-details, .execution-history) button:where(:not(.replay-graph *)).primary { background:var(--accent); border-color:var(--accent); color:var(--on-accent) }
  :is(.node-details, .execution-history) button:where(:not(.replay-graph *)).primary:not(:disabled):hover { background:color-mix(in srgb, var(--accent) 86%, #000) }
  :is(.node-details, .execution-history) button:where(:not(.replay-graph *)).primary:disabled { opacity:.55; color:var(--on-accent) }
  :is(.node-details, .execution-history) button:where(:not(.replay-graph *)).icon-button { width:34px; padding:0; border-color:transparent; background:transparent }
  :is(.node-details, .execution-history) > header { flex:none; display:flex; flex-wrap:wrap; align-items:center; gap:8px; min-height:56px; padding:8px 12px 8px 16px;
    border-bottom:1px solid var(--line) }
  :is(.node-details, .execution-history) > header .spacer { flex:1 }
  .details-identity { display:flex; align-items:center; gap:10px; min-width:0 }
  .details-identity > div { display:flex; flex-direction:column; min-width:0 }
  .details-identity h2 { margin:0; font-size:15px; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
  .details-identity small { font:11px var(--mono); color:var(--muted) }
  .node-details .node-icon { width:32px; height:32px; flex:none; display:flex; align-items:center; justify-content:center; border-radius:8px;
    color:var(--tint); background:color-mix(in srgb, var(--tint) 14%, var(--surface)) }
  .node-details .node-icon .icon { width:17px; height:17px }
  .details-mode { display:flex; gap:20px; margin-left:12px; align-self:stretch }
  .details-mode button { height:auto; min-height:40px; padding:0 2px; border:0; border-bottom:2px solid transparent; border-radius:0;
    background:transparent; color:var(--muted); font-size:13px }
  .details-mode button:not(:disabled):hover { background:transparent; color:var(--text) }
  .details-mode button[aria-pressed=true] { color:var(--text); border-bottom-color:var(--accent) }
  .node-details > header select { height:32px }
  .node-details :is(input,select,textarea) { box-sizing:border-box; max-width:100%; min-height:34px; padding:0 10px; font:inherit;
    color:var(--text); background:var(--surface); border:1px solid var(--line-strong); border-radius:8px }
  .node-details textarea { padding:8px 10px; min-height:5rem; resize:vertical }
  .node-details select[multiple] { padding:4px }
  .node-details input[type=checkbox] { min-height:0; width:16px; height:16px; padding:0; accent-color:var(--accent) }
  .node-details :is(input,select,textarea):focus-visible { outline:2px solid color-mix(in srgb, var(--accent) 45%, var(--surface)); outline-offset:0;
    border-color:var(--accent) }
  .node-details [aria-invalid=true] { border-color:var(--error) }
  .details-panes { flex:1; min-height:0; display:grid; grid-template-columns:minmax(0,1fr) minmax(22rem,1.1fr) minmax(0,1fr) }
  .details-panes > section { min-width:0; min-height:0; display:flex; flex-direction:column; overflow:auto }
  .details-panes > .details-input { background:var(--pane); border-right:1px solid var(--line) }
  .details-panes > .details-output { background:var(--pane); border-left:1px solid var(--line) }
  .data-panel { display:flex; flex-direction:column; flex:none }
  .pane-head { display:flex; flex-wrap:wrap; align-items:center; gap:8px; min-height:48px; padding:8px 16px; border-bottom:1px solid var(--line) }
  .pane-head h3 { margin:0; font-size:13px; font-weight:600 }
  .pane-head small { font-size:12px; color:var(--muted) }
  .pane-head-tools { margin-left:auto }
  .pane-tools { display:flex; flex-wrap:wrap; align-items:center; gap:8px; padding:10px 16px 0 }
  .pane-tools:empty { display:none }
  .pane-tools label { display:inline-flex; align-items:center; gap:6px; color:var(--muted); font-size:12px }
  .pane-tools :is(input,select) { min-height:30px; font-size:12px }
  .pane-tools input[type=number] { width:4.5rem }
  .pane-tools input[type=search] { flex:1 1 6rem; min-width:6rem; width:auto }
  .pane-body { padding:10px 16px }
  .pane-body:empty { display:none }
  .pane-body pre, .pane-body dl, .data-scroll { margin:0; padding:10px 12px; border:1px solid var(--line); border-radius:10px; background:var(--surface);
    font:12px/1.55 var(--mono); overflow:auto }
  .pane-body pre { max-height:none; white-space:pre }
  .pane-body mark { background:color-mix(in srgb, var(--accent) 14%, var(--surface)); color:var(--text) }
  .pane-body > button { height:28px; margin-top:8px }
  .segmented { display:inline-flex; gap:2px; padding:2px; border-radius:8px; background:color-mix(in srgb, var(--text) 7%, var(--surface)) }
  .segmented button { height:26px; padding:0 10px; border:0; border-radius:6px; background:transparent; font-size:12px;
    color:color-mix(in srgb, var(--text) 75%, var(--surface)) }
  .segmented button[aria-pressed=true] { background:var(--surface); color:var(--text); font-weight:600; box-shadow:0 1px 2px #10182814 }
  .data-scroll { padding:0; max-height:none }
  .replay-data .pane-body > :is(pre,dl,.data-scroll) { max-height:18rem }
  .data-scroll table { border-collapse:separate; border-spacing:0; width:100%; font:12px var(--mono) }
  .data-scroll th, .data-scroll td { padding:6px 10px; text-align:start; border-bottom:1px solid var(--line); white-space:nowrap }
  .data-scroll thead th { position:sticky; top:0; background:var(--surface); font:500 11.5px var(--font); color:var(--muted) }
  .data-scroll tbody th button { height:22px; min-width:28px; padding:0 6px; border-color:transparent; background:transparent;
    color:var(--muted); font-size:11.5px }
  .data-scroll tbody th button[aria-pressed=true] { background:color-mix(in srgb, var(--accent) 14%, var(--surface)); color:var(--accent) }
  .node-details dl { display:grid; grid-template-columns:auto 1fr; gap:4px 12px }
  .node-details dd { margin:0; color:var(--muted) }
  .mapping-controls { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-top:auto; padding:12px 16px; border-top:1px solid var(--line) }
  .mapping-controls:empty { display:none }
  .mapping-controls select { min-height:30px; font-size:12px }
  .node-details .mapping-fields { display:flex; flex-wrap:wrap; gap:4px; flex-basis:100%; max-height:10rem; overflow:auto }
  .node-details .mapping-fields button { height:24px; padding:0 8px; border-radius:6px; font:11.5px var(--mono);
    cursor:grab }
  .node-details .mapping-fields button[aria-pressed=true] { background:color-mix(in srgb, var(--accent) 14%, var(--surface)); border-color:var(--accent);
    color:var(--accent) }
  .details-node > form { padding:20px }
  .details-node fieldset { min-width:0; margin:0; padding:0; border:0; display:flex; flex-direction:column; gap:16px }
  .details-node fieldset fieldset { padding:14px; border:1px solid var(--line); border-radius:12px; background:var(--pane); gap:14px }
  .details-node fieldset fieldset fieldset { background:var(--surface) }
  .details-node legend { float:left; width:100%; margin:0 0 2px; padding:0; font-size:12px; font-weight:600;
    color:color-mix(in srgb, var(--text) 80%, var(--surface)) }
  .details-node legend + * { clear:both }
  .details-node fieldset > button { align-self:flex-start }
  .details-node .field { position:relative; display:flex; flex-direction:column; gap:6px }
  .details-node .field > label { display:flex; flex-direction:column; gap:6px; font-size:12px; font-weight:500;
    color:color-mix(in srgb, var(--text) 80%, var(--surface)) }
  .details-node .field > label > :is(input,select,textarea) { width:100%; font-size:13px; font-weight:400 }
  .details-node .field[data-type=boolean]:not(.expression) > label { flex-direction:row-reverse; justify-content:flex-end; align-items:center; gap:10px }
  .details-node .field[data-type=boolean]:not(.expression) > label > input { width:16px }
  .details-node .field-tools { position:absolute; top:-3px; right:0; display:flex; gap:4px }
  .details-node .field-tools:empty { display:none }
  .details-node .field-tools button { height:22px; padding:0 8px; border-radius:6px; font-size:11.5px; border-color:transparent;
    background:color-mix(in srgb, var(--text) 7%, var(--surface)) }
  .details-node .field.expression > label > :is(input,textarea) { font-family:var(--mono); font-size:12.5px;
    border-color:color-mix(in srgb, var(--accent) 45%, var(--surface)); background:color-mix(in srgb, var(--accent) 6%, var(--surface)) }
  .details-node .field > small:empty { display:none }
  .parameter-set-slot { display:contents }
  .details-node .field > small { align-self:flex-start; max-width:100%; padding:1px 6px; border-radius:4px; overflow-wrap:anywhere;
    font:12px var(--mono); background:color-mix(in srgb, var(--text) 6%, var(--surface)) }
  .node-details small[data-type]::after { content:" · " attr(data-type); color:var(--muted); font-family:var(--font) }
  .node-details small[data-hint] { color:#9a5b00; background:color-mix(in srgb, #f0a020 14%, var(--surface)); font-family:var(--font) }
  .node-details:not([data-mapping]) .insert-mapping { display:none }
  .node-details .insert-mapping { align-self:flex-start; height:26px; font-size:12px }
  .details-feedback { margin:0 20px 20px; color:var(--error) }
  .details-feedback:empty { display:none }
  .data-panel > .task-hints { margin:10px 16px 0; padding:10px 12px; border:1px solid var(--line); border-radius:10px; background:var(--surface) }
  .task-hints h3 { margin:0 0 6px; font-size:12.5px; font-weight:600 }
  .task-hints ol { margin:0; padding:0; list-style:none; display:flex; flex-direction:column; gap:6px; font-size:12px }
  .task-hints li[data-branch] > strong { font-weight:600 }
  .task-hints li[data-branch=True] > strong { color:var(--ok) }
  .task-hints ul { margin:2px 0 0; padding-left:1rem; font-family:var(--mono) }
  .task-hints li[data-passed=false] { color:var(--muted) }
  .task-hints small { color:var(--muted) }
  .pin-controls { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-top:auto; padding:12px 16px; border-top:1px solid var(--line) }
  .pin-controls small { font-size:12px; color:var(--muted) }
  .node-details .details-tabs { display:none }
  .node-details > dialog { padding:1rem; border:1px solid var(--line-strong); border-radius:10px; background:var(--surface); color:var(--text) }
  .node-details > dialog form { display:flex; flex-wrap:wrap; align-items:flex-end; gap:8px }
  .node-details > dialog label { display:flex; flex-direction:column; gap:4px; font-size:12px }
  @media(max-width:760px) {
    .node-details { width:100vw; height:100dvh; border-radius:0 }
    .node-details > header { gap:6px }
    .details-mode { order:5; flex-basis:100%; margin:0 }
    .node-details button,.node-creator .creator-categories button {min-height:40px}
    .details-node .field-tools { top:-8px }
    .node-details :is(.field-tools, .segmented, .mapping-fields, .data-scroll) button { min-height:30px }
    .details-panes { display:block; overflow:auto }
    .details-panes>section:not(.current) { display:none }
    .details-panes>section { border:0 }
    .node-details .details-tabs { display:flex; gap:4px; padding:6px 12px; border-bottom:1px solid var(--line) }
    .node-details .details-tabs button[aria-pressed=true] { border-color:var(--accent); color:var(--accent) }
  }
  /* Execution history: the runs on the left, the selected run's replay on the right. */
  .history-identity { display:flex; align-items:baseline; flex-wrap:wrap; gap:4px 12px; min-width:0 }
  .history-identity h2 { margin:0; font-size:15px; font-weight:600 }
  .history-identity small { font-size:12px; color:var(--muted) }
  .history-body { flex:1; min-height:0; display:grid; grid-template-columns:minmax(18rem,24rem) minmax(0,1fr) }
  .history-runs { min-height:0; display:flex; flex-direction:column; border-right:1px solid var(--line); background:var(--pane) }
  .history-tools { display:flex; align-items:center; gap:8px; padding:12px 16px; border-bottom:1px solid var(--line) }
  .history-tools label { display:flex; align-items:center; gap:6px; font-size:12px; color:var(--muted) }
  .execution-history select { height:32px; padding:0 8px; border:1px solid var(--line-strong); border-radius:8px; background:var(--surface); color:var(--text); font:inherit; font-size:12px }
  .history-message { margin:0; padding:12px 16px 0; font-size:12px; color:var(--muted) }
  .history-message:empty { display:none }
  .history-runs ul { flex:1; min-height:0; overflow:auto; margin:0; padding:8px; list-style:none; display:flex; flex-direction:column; gap:4px }
  .history-runs li { position:relative }
  .execution-history .run-card { width:100%; height:auto; display:flex; flex-direction:column; align-items:stretch; gap:4px; padding:10px 44px 10px 12px;
    border:1px solid transparent; border-radius:10px; background:transparent; text-align:start; font-weight:400; font-size:12px; color:var(--muted);
    white-space:normal; overflow-wrap:anywhere }
  .execution-history button.run-card:not(:disabled):hover { background:var(--surface); border-color:var(--line) }
  .execution-history .run-card[aria-current=true] { background:var(--surface); border-color:var(--accent) }
  .run-top { display:flex; align-items:center; gap:8px; color:var(--text) }
  .run-top time, .run-duration, .run-id { font-family:var(--mono); font-size:12px }
  .run-duration { margin-left:auto; color:var(--muted) }
  .run-id { font-size:11px; opacity:.85 }
  .run-status { display:inline-flex; align-items:center; height:20px; padding:0 7px; border-radius:10px; font-size:11.5px; font-weight:600;
    --tone:#5b6670; color:var(--tone); background:color-mix(in srgb, var(--tone) 13%, var(--surface)) }
  .run-status[data-status=success] { --tone:var(--ok) } .run-status[data-status=error] { --tone:var(--error) }
  .run-status[data-status=waiting] { --tone:var(--warning) } .run-status[data-status=running] { --tone:#2a63c4 }
  .history-runs li > .icon-button { position:absolute; top:6px; right:6px; color:var(--muted) }
  .history-replay { min-width:0; min-height:0; overflow:auto }
  .replay-empty { margin:0; padding:48px 24px; text-align:center; color:var(--muted) }
  .replay { display:flex; flex-direction:column; min-height:100% }
  .replay-head { display:flex; flex-wrap:wrap; align-items:center; gap:8px 12px; padding:12px 16px; border-bottom:1px solid var(--line) }
  .replay-identity { flex:1; display:flex; flex-direction:column; min-width:0 }
  .replay-identity h3 { margin:0; font-size:14px; font-weight:600 }
  .replay-identity small { font-size:12px; color:var(--muted); overflow-wrap:anywhere }
  .replay-recorded { display:flex; flex-direction:column; gap:8px; padding:12px 16px; border-bottom:1px solid var(--line); background:var(--pane); font-size:12px }
  .replay-recorded > strong { font-size:12px; color:var(--muted) }
  .replay-recorded p { margin:0 }
  .replay-recorded ul { margin:4px 0; padding-left:1.2rem }
  .replay-recorded pre { max-height:16rem; overflow:auto; margin:4px 0 0; padding:10px 12px; border:1px solid var(--line); border-radius:10px; background:var(--surface); font-size:12px }
  .execution-history .replay-graph { height:12rem; border:1px solid var(--line); border-radius:10px }
  .replay-stepper { display:flex; flex-wrap:wrap; align-items:center; gap:8px; padding:10px 16px; border-bottom:1px solid var(--line) }
  .replay-stepper p { margin:0 0 0 4px; font-size:12px }
  .replay-data { flex:1; display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr)) }
  .replay-data > .data-panel { min-width:0; padding-bottom:12px }
  .replay-data > .data-panel + .data-panel { border-left:1px solid var(--line) }
  .replay-data input,.replay-data select { max-width:100%; box-sizing:border-box }
  .replay > details { padding:10px 16px; border-top:1px solid var(--line); font-size:12px }
  .replay > details pre { max-height:18rem; overflow:auto; font-size:12px }
  @media(max-width:760px) {
    .execution-history { width:100vw; height:100dvh; border-radius:0 }
    .history-body { display:block; overflow:auto }
    .history-runs { border-right:0; border-bottom:1px solid var(--line) }
    .history-runs ul { max-height:16rem }
    .history-replay { overflow:visible }
    .replay-data > .data-panel + .data-panel { border-left:0; border-top:1px solid var(--line) }
  }
  /* Connect nodes: a small centred form. */
  .connect-dialog { box-sizing:border-box; width:min(26rem,94vw); padding:1.25rem; background:var(--surface); color:var(--text);
    border:1px solid var(--line-strong); border-radius:var(--radius) }
  .connect-dialog h2 { margin:0 0 .5rem; font-size:1.1rem }
  .connect-dialog label { display:flex; flex-direction:column; gap:4px; margin-block:.65rem; font-size:.9rem }
  .connect-dialog select { box-sizing:border-box; width:100%; padding:.45rem; font:inherit }
  .connect-dialog button + button { margin-inline-start:.5rem }
  /* Node creator: a panel docked to the right edge, over a lightly dimmed canvas. */
  .node-creator { box-sizing:border-box; width:min(28rem,100vw); max-width:none; height:100dvh; max-height:none; margin:0 0 0 auto; padding:0;
    border:0; border-left:1px solid var(--line); border-radius:0; background:var(--surface); color:var(--text); font-size:13px;
    box-shadow:-8px 0 24px #1018281a; overflow:hidden; overscroll-behavior:contain }
  .node-creator[open] { display:flex; flex-direction:column }
  .node-creator::backdrop { background:color-mix(in srgb, var(--text) 12%, transparent) }
  .node-creator button { min-height:0; padding:0; border:0; background:transparent; color:inherit; font:inherit; cursor:pointer }
  .node-creator > header { flex:none; display:flex; flex-direction:column; flex-wrap:nowrap; align-items:stretch; justify-content:flex-start; gap:12px; padding:16px 16px 12px; border-bottom:1px solid var(--line) }
  .creator-title { display:flex; align-items:center; gap:8px }
  .creator-title h2 { flex:1; margin:0; font-size:15px; font-weight:600 }
  .node-creator .icon-button { width:36px; height:36px; display:inline-flex; align-items:center; justify-content:center; border-radius:8px; color:var(--muted) }
  .node-creator .icon-button:hover { background:color-mix(in srgb, var(--text) 7%, var(--surface)); color:var(--text) }
  .creator-source { display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin:0; font-size:12px; color:var(--muted) }
  .source-chip { display:inline-flex; align-items:center; gap:4px; min-height:24px; padding:0 8px; border-radius:6px; font-weight:500;
    color:var(--accent); background:color-mix(in srgb, var(--accent) 9%, var(--surface)) }
  .source-chip .icon { width:12px; height:12px }
  .creator-search { position:relative; display:flex; align-items:center }
  .creator-search .icon { position:absolute; left:11px; width:16px; height:16px; color:var(--muted); pointer-events:none }
  .creator-search input { box-sizing:border-box; width:100%; height:40px; padding:0 12px 0 36px; border:1px solid var(--line-strong);
    border-radius:10px; background:var(--surface); color:var(--text); font:inherit }
  .creator-search input:focus-visible { outline:none; border-color:var(--accent); box-shadow:0 0 0 3px color-mix(in srgb, var(--accent) 16%, transparent) }
  .creator-categories { display:flex; flex-wrap:wrap; gap:6px }
  .node-creator .creator-categories button { height:28px; padding:0 10px; border:1px solid var(--line-strong); border-radius:14px; font-size:12px; color:var(--muted) }
  .node-creator .creator-categories button:hover { color:var(--text); border-color:var(--muted) }
  .node-creator .creator-categories button[aria-pressed=true] { border-color:var(--accent); background:var(--accent); color:var(--on-accent); font-weight:500 }
  .creator-results { flex:1; min-height:0; overflow:auto; overscroll-behavior:contain; padding-bottom:12px }
  .creator-results h3 { margin:0; padding:14px 16px 4px; font-size:11.5px; font-weight:600; letter-spacing:.04em; color:var(--muted) }
  .node-creator .creator-item { width:100%; min-height:52px; display:flex; align-items:center; gap:12px; padding:6px 16px; text-align:start }
  .node-creator .creator-item:is(:hover, :focus-visible, .suggested) { background:color-mix(in srgb, var(--text) 5%, var(--surface)) }
  .node-creator .creator-item.suggested { background:color-mix(in srgb, var(--accent) 8%, var(--surface)) }
  .node-creator .creator-item:focus-visible { outline:2px solid var(--accent); outline-offset:-2px }
  .creator-item .node-icon { width:34px; height:34px; flex:none; display:flex; align-items:center; justify-content:center; border-radius:9px;
    color:var(--tint); background:color-mix(in srgb, var(--tint) 14%, var(--surface)) }
  .creator-item .node-icon .icon { width:17px; height:17px }
  .creator-item strong { display:block; font-weight:600 }
  .creator-item small { display:block; font-size:12px; color:var(--muted) }
  .creator-empty { margin:0; padding:24px 16px; color:var(--muted); text-align:center }
  .node-card {cursor:grab; -webkit-user-select:none}
  .port {cursor:crosshair}
  .world > svg.edges path[data-edge-id] {pointer-events:stroke;cursor:pointer;stroke-width:3}
  .world > svg.edges path.selected-edge,.world > svg.edges path.wire-preview {stroke:var(--selection);stroke-width:4}
  .world > svg.edges path.wire-preview {pointer-events:none;stroke-dasharray:6 3}

  /* Editor layout: header, a canvas that fills the remaining height with floating tools, and results below. */
  /* Theme tokens. Hosts set the public --draflow-* properties on the element; everything below reads these. */
  .editor { --surface:var(--draflow-background, Canvas); --text:var(--draflow-text, CanvasText);
    --accent:var(--draflow-accent, #1f6f50); --on-accent:var(--draflow-on-accent, #fff);
    --ok:var(--draflow-success, #1f7a4d); --error:var(--draflow-error, #c0392b); --warning:var(--draflow-warning, #b25e09);
    --selection:var(--draflow-selection, #518fe4); --group:var(--draflow-group, #708da5);
    --line:var(--draflow-border, color-mix(in srgb, var(--text) 13%, var(--surface)));
    --line-strong:var(--draflow-border-strong, color-mix(in srgb, var(--text) 24%, var(--surface)));
    --muted:var(--draflow-muted, color-mix(in srgb, var(--text) 64%, var(--surface)));
    --edge:var(--draflow-edge, color-mix(in srgb, var(--text) 42%, var(--surface)));
    --font:var(--draflow-font-family, "Inter", system-ui, sans-serif);
    --mono:var(--draflow-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
    --radius:var(--draflow-radius, 12px);
    display:flex; flex-direction:column; height:100%; padding:0; overflow:auto }
  .editor [hidden] { display:none !important }
  .editor > header, .canvas-stage, .results { font-size:14px }
  .editor > header { flex:none; justify-content:flex-start; gap:8px; padding:10px 16px; border-bottom:1px solid var(--line) }
  .editor-title { display:flex; flex-wrap:wrap; align-items:center; gap:4px 10px; min-width:0 }
  .editor-title h2 { font-size:15px; font-weight:600 }
  .save-state { font-size:12px; color:var(--muted) }
  .save-state[data-state=error] { color:var(--error) }
  .editor > header .spacer { flex:1 }
  .icon { width:16px; height:16px; flex:none; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round }
  .icon.filled { fill:currentColor; stroke:none }
  .visually-hidden { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap }
  :is(.editor > header, .edit-tools, .node-actions, .results) button, .canvas-stage > .add-node { position:relative; display:inline-flex; align-items:center; justify-content:center;
    gap:6px; height:36px; padding:0 12px; border:1px solid var(--line-strong); border-radius:8px; background:var(--surface); color:var(--text);
    font-size:13px; font-weight:500; white-space:nowrap }
  :is(.editor > header, .edit-tools, .node-actions, .results) button:not(:disabled):hover, .canvas-stage > .add-node:not(:disabled):hover { background:color-mix(in srgb, var(--text) 6%, var(--surface)) }
  .editor > header button.primary { background:var(--accent); border-color:var(--accent); color:var(--on-accent) }
  .editor > header button.primary:not(:disabled):hover { background:color-mix(in srgb, var(--accent) 86%, #000) }
  :is(.editor > header, .edit-tools, .node-actions) button.icon-button { width:36px; padding:0; border-color:transparent; background:transparent }
  .editor > header button.quiet { height:28px; padding:0 8px; font-size:12px }
  /* The basis sizes the canvas in an auto-height host; in a sized host it grows or shrinks to the remaining height. */
  .canvas-stage { position:relative; flex:1 1 clamp(320px,55vh,640px); min-height:200px; display:flex }
  .canvas-stage .canvas-panel { flex:1; display:flex; flex-direction:column; margin:0; border:0; border-radius:0; min-height:0 }
  .canvas-stage .canvas { flex:1; height:auto; min-height:0 }
  .edit-tools { position:absolute; left:12px; top:12px; z-index:2; display:flex; flex-direction:column; gap:2px; padding:4px;
    background:var(--surface); border:1px solid var(--line); border-radius:12px; box-shadow:0 2px 6px #1018280f }
  .canvas-stage > .add-node { position:absolute; right:12px; top:12px; z-index:2; box-shadow:0 2px 6px #1018280f }
  .node-actions { position:absolute; z-index:3; display:flex; gap:2px; padding:3px; white-space:nowrap; background:var(--surface);
    border:1px solid var(--line); border-radius:10px; box-shadow:0 4px 12px #1018281a }
  .canvas-stage .node-actions button { height:32px; padding:0 9px; font-size:12px; border-color:transparent; background:transparent }
  .canvas-stage .node-actions button.icon-button { width:32px; padding:0 }
  .results { flex:0 1 auto; min-height:min(8rem,100%); display:flex; flex-wrap:wrap; max-height:min(45vh,26rem); overflow:auto; border-top:1px solid var(--line) }
  .canvas-stage > .empty-start { position:absolute; top:50%; left:50%; transform:translate(-50%,-50%); white-space:nowrap }
  .results > .execution-log { flex:1 1 100%; min-width:0; display:flex; flex-direction:column; gap:6px; padding:12px 16px;
    border-top:1px solid var(--line) }
  .results-output { flex:1 1 22rem; min-width:0; display:flex; flex-direction:column; gap:6px; padding:12px 16px }
  .result-heading { display:flex; align-items:center; gap:8px }
  .result-badge { padding:2px 8px; border-radius:5px; background:color-mix(in srgb, var(--ok) 12%, var(--surface)); color:var(--text); font-size:12px }
  .results-output > button { align-self:flex-start }
  .results h3 { margin:0; font-size:13px; font-weight:600 }
  .results p { margin:0; font-size:12.5px; color:color-mix(in srgb, var(--text) 82%, var(--surface)) }
  .results pre { padding:10px 12px; font:12px/1.55 var(--mono); max-height:16rem;
    border:1px solid var(--line); background:color-mix(in srgb, var(--text) 3%, var(--surface)); border-radius:8px }
  .execution-log h3 button { border:0; padding:0 4px; background:transparent; color:var(--text); font-weight:600 }
  .execution-log h3 button::before { content:"▸"; margin-inline-end:6px }
  .execution-log h3 button[aria-expanded=true]::before { content:"▾" }
  .results .execution-log details { border-top:1px solid var(--line); padding:6px 0; font-size:12.5px }
  .results .execution-log > button { align-self:flex-start; height:30px; font-size:12px }
`;
