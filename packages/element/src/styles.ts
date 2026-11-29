export const styles = `
  :host { display:block }
  :host([hidden]) { display:none }
  .editor {
    color-scheme: light dark;
    box-sizing:border-box; background:Canvas; color:CanvasText;
    max-width:100%; border:1px solid color-mix(in srgb, CanvasText 20%, Canvas);
    border-radius:12px; padding:clamp(16px,4vw,32px);
    font:16px/1.5 "Inter", system-ui, sans-serif;
  }
  [data-theme=light] { color-scheme:light }
  [data-theme=dark] { color-scheme:dark }
  header { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px }
  h2,h3,p { margin:0 }
  h2 { font-size:1.4rem; overflow-wrap:anywhere }
  h3 { margin-top:2rem; font-size:1rem }
  p { margin:.5rem 0; font-size:.9rem }
  button { font:inherit; padding:.45rem 1rem; background:#24563f; color:white; border:0; border-radius:6px; cursor:pointer }
  button:disabled { opacity:.6; cursor:default }
  pre { overflow:auto; padding:1rem; margin:0; background:color-mix(in srgb, CanvasText 6%, Canvas); border-radius:6px }
  .execution-log summary { cursor:pointer; overflow-wrap:anywhere }
  .execution-log code { display:block; white-space:pre-wrap; overflow-wrap:anywhere; max-height:18rem; overflow:auto }
  pre:empty { display:none }
  .canvas-panel { margin-top:1.25rem; position:relative; border:1px solid color-mix(in srgb, CanvasText 16%, Canvas); border-radius:8px; overflow:clip }
  .canvas { height:clamp(260px,38vh,460px); position:relative; overflow:clip; isolation:isolate;
    background-color:color-mix(in srgb, CanvasText 2%, Canvas);
    background-image:radial-gradient(color-mix(in srgb, CanvasText 16%, Canvas) 1px,transparent 1px);
    background-size:16px 16px; touch-action:none; user-select:none }
  .canvas:focus-visible { outline:2px solid Highlight; outline-offset:-2px }
  .canvas.panning, .canvas.panning * { cursor:grabbing }
  .world { position:absolute; top:0; left:0; transform-origin:0 0; will-change:transform }
  .group-frame {position:absolute;box-sizing:border-box;pointer-events:none;border:2px solid #708da5;border-radius:8px;background:color-mix(in srgb,#708da5 9%,transparent)}
  .group-frame>div {display:flex;align-items:center;gap:4px;width:fit-content;max-width:100%;height:40px;padding:0 4px;pointer-events:auto}
  .group-frame button {max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:Canvas;color:CanvasText;padding:.2rem .45rem}
  .group-frame button+button {cursor:grab;touch-action:none}
  .world .node-card[hidden] {display:none}
  .world > svg.edges { position:absolute; top:0; left:0; overflow:visible; pointer-events:none }
  .world > svg.edges path { fill:none; stroke:color-mix(in srgb, CanvasText 42%, Canvas); stroke-width:2 }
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
  .sticky-dialog {box-sizing:border-box;width:min(24rem,94vw);max-height:90dvh;overflow:auto;background:Canvas;color:CanvasText;border:1px solid GrayText;border-radius:8px}
  .sticky-dialog form {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.6rem}
  .sticky-dialog label {display:grid}
  .sticky-dialog :is(input,textarea,select) {box-sizing:border-box;width:100%;font:inherit}
  .sticky-dialog textarea {min-height:6rem}
  .sticky-dialog label:nth-child(-n+2),.sticky-dialog form>div {grid-column:1/-1}
  .sticky-dialog form>div {display:flex;flex-wrap:wrap;gap:.5rem}
  .node-card { position:absolute; box-sizing:border-box; width:180px; height:72px; display:grid;
    grid-template-columns:32px minmax(0,1fr); column-gap:10px; row-gap:1px; align-content:center; align-items:center;
    padding:0 12px; text-align:start; border:1px solid var(--line-strong); border-radius:12px; background:Canvas;
    color:CanvasText; box-shadow:0 1px 2px #1018280f; font:inherit; font-size:13px; --tint:#5b6670 }
  .node-card[data-category=trigger] { --tint:#c25a0a } .node-card[data-category=flow] { --tint:#2a63c4 }
  .node-card[data-category=transform] { --tint:#7444c2 } .node-card[data-category=network] { --tint:#0f7c80 }
  .node-card[data-category=human] { --tint:#b03a74 }
  .node-icon { grid-row:1 / span 3; width:32px; height:32px; border-radius:8px; display:flex; align-items:center; justify-content:center;
    color:var(--tint); background:color-mix(in srgb, var(--tint) 14%, Canvas) }
  .node-icon .icon { width:17px; height:17px }
  .node-card strong,.node-card small,.node-state { grid-column:2 }
  .node-card strong,.node-card small,.node-state { display:block; max-width:100%; overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
  .node-card small,.node-state { font-size:11px; line-height:1.35 }
  .node-card small { color:var(--muted) }
  .node-state { color:color-mix(in srgb, CanvasText 80%, Canvas) }
  .node-state:empty { display:none }
  .node-card[data-state] .node-state::before { content:""; display:inline-block; width:7px; height:7px; margin-right:5px;
    border-radius:50%; vertical-align:1px; background:var(--accent) }
  .node-card[data-state=success] { border-color:color-mix(in srgb, var(--ok) 55%, Canvas) }
  .node-card[data-state=success] .node-state::before { background:var(--ok) }
  .node-card[data-state=error] { border-color:var(--error) }
  .node-card[data-state=error] .node-state::before { background:var(--error) }
  .node-card[data-state=canceled] .node-state::before { background:var(--muted) }
  .node-card[data-state=""] .node-state::before { display:none }
  .node-card[aria-pressed=true] { border-color:var(--accent); box-shadow:0 0 0 2px var(--accent), 0 0 0 6px color-mix(in srgb, var(--accent) 18%, transparent) }
  .node-card:focus-visible { box-shadow:inset 0 0 0 2px Highlight }
  .port { position:absolute; box-sizing:border-box; width:11px; height:11px; transform:translate(-50%,-50%);
    border:2px solid color-mix(in srgb, CanvasText 45%, Canvas); background:Canvas; border-radius:50% }
  .port:hover { border-color:var(--accent) }
  .port.input { left:0 } .port.output { left:100% }
  .port-count { position:absolute; left:calc(100% + 9px); transform:translateY(-50%); padding:0 6px; border-radius:9px;
    font-size:11px; font-weight:600; line-height:16px; white-space:nowrap; pointer-events:none; background:Canvas;
    color:var(--ok); border:1px solid var(--ok) }
  .edge-count { position:absolute; transform:translate(-50%,-50%); padding:0 6px; border-radius:9px; font-size:11px; line-height:16px;
    white-space:nowrap; pointer-events:none; background:Canvas; color:color-mix(in srgb, CanvasText 78%, Canvas); border:1px solid var(--line-strong) }
  .port-count[data-count="0"] { border-color:color-mix(in srgb, CanvasText 25%, Canvas); color:color-mix(in srgb, CanvasText 60%, Canvas) }
  .marquee { position:absolute; box-sizing:border-box; border:1px solid #518fe4; background:#518fe425; pointer-events:none }
  .view-controls { position:absolute; left:12px; bottom:12px; z-index:2; display:flex; align-items:center; gap:2px; padding:4px;
    background:Canvas; border:1px solid var(--line); border-radius:12px; box-shadow:0 2px 6px #1018280f }
  .view-controls button { background:transparent; color:CanvasText; font-size:13px; padding:0 9px; min-width:34px; height:34px; border-radius:8px }
  .view-controls button:hover { background:color-mix(in srgb, CanvasText 8%, Canvas) }
  .view-controls span { font:12px/1.5 ui-monospace,monospace; min-width:4ch; text-align:center }
  .expression-suggestions {max-height:10rem;overflow:auto;background:Canvas;color:CanvasText;border:1px solid GrayText}
  .expression-suggestions [role=option] {padding:.35rem .6rem;cursor:pointer;overflow-wrap:anywhere}
  .expression-suggestions [aria-selected=true] {background:Highlight;color:HighlightText}
  .execution-history {box-sizing:border-box;width:min(42rem,94vw);max-height:90dvh;overflow:auto;background:Canvas;color:CanvasText;border:1px solid GrayText;border-radius:8px}
  .execution-history .replay-graph {height:12rem}
  .replay-data {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr));gap:.75rem}
  .replay-data>div {min-width:0}
  .replay-data input,.replay-data select {max-width:100%;box-sizing:border-box}
  .execution-history li {margin-block:.5rem;overflow-wrap:anywhere}
  header+p:empty {display:none}
  .command-palette {box-sizing:border-box;width:min(26rem,94vw);max-height:90dvh;overflow:auto;background:Canvas;color:CanvasText;border:1px solid GrayText;border-radius:8px}
  .command-palette input {box-sizing:border-box;width:100%;font:inherit;padding:.45rem}
  .command-palette [role=listbox] {margin:.5rem 0;max-height:50dvh;overflow:auto}
  .command-palette [role=option] {padding:.45rem .65rem;cursor:pointer;border-radius:4px}
  .command-palette [aria-selected=true] {background:Highlight;color:HighlightText}
  .command-palette [aria-disabled=true] {color:GrayText;cursor:default}
  .command-palette p:empty {display:none}
  dialog { color-scheme:inherit }
  :where(button,select,input,textarea,summary):focus-visible { outline:2px solid Highlight; outline-offset:2px }
  .node-details { box-sizing:border-box; width:min(74rem,96vw); max-height:90vh; overflow:auto; color:CanvasText; background:Canvas;
    border:1px solid GrayText; border-radius:10px; padding:1rem; overscroll-behavior:contain }
  .node-details::backdrop { background:#0006 }
  .details-panes { display:grid; grid-template-columns:minmax(0,1fr) minmax(16rem,1.4fr) minmax(0,1fr); gap:1rem; margin-top:1rem }
  .details-panes>section {min-width:0}
  .data-scroll,.mapping-fields {overflow:auto;max-height:18rem;max-width:100%}
  .data-scroll table {border-collapse:separate;border-spacing:0;font-size:.85rem}
  .data-scroll th,.data-scroll td {padding:.25rem .5rem;text-align:start;border-bottom:1px solid GrayText;white-space:nowrap}
  .data-scroll thead {position:sticky;top:0;background:Canvas}
  .node-details dl {display:grid;grid-template-columns:auto 1fr;gap:.25rem;overflow:auto}
  .node-details dd {margin:0}
  .details-panes>section mark {background:color-mix(in srgb,Highlight 15%,Canvas);color:CanvasText}
  .details-panes>section>div>div>label {display:inline-flex;align-items:center;gap:.3rem}
  .details-panes input[type=number] {width:6rem}
  .node-details .mapping-fields {display:flex;flex-wrap:wrap;gap:.25rem;margin:.4rem 0}
  .mapping-fields button:not([aria-pressed=true]) {color:CanvasText;background:Canvas;border:1px solid GrayText}
  .node-details:not([data-mapping]) .insert-mapping {display:none}
  .node-details small[data-type]::after {content:" · " attr(data-type);opacity:.7}
  .node-details small[data-hint] { color:#9a5b00 }
  .task-hints ol { margin:.25rem 0 .5rem; padding-left:1.25rem } .task-hints ul { margin:.15rem 0; padding-left:1rem }
  .task-hints li[data-passed=false] { color:color-mix(in srgb, CanvasText 70%, Canvas) }
  .node-details nav { display:flex; gap:.35rem }
  .node-details nav button:not([aria-pressed=true]) { color:CanvasText; background:Canvas; border:1px solid GrayText }
  .node-details h3,.node-details h4 { margin:.5rem 0 }
  .node-details fieldset { min-width:0; margin:.5rem 0; border:1px solid color-mix(in srgb,CanvasText 20%,Canvas); border-radius:5px }
  .node-details form>fieldset { padding:0; border:0 }
  .node-details label { display:grid; margin:.55rem 0; gap:.2rem; font-size:.9rem }
  .node-details :is(input,select,textarea) { box-sizing:border-box; font:inherit; max-width:100%; padding:.3rem }
  .node-details input[type=checkbox] { justify-self:start }
  .node-details .details-tabs { display:none }
  @media(max-width:760px) {
    .node-details { max-height:92dvh; padding:.75rem }
    .node-details header {justify-content:flex-start; gap:.4rem}
    .node-details button,.node-creator button {min-height:40px}
    .details-panes { display:block }
    .details-panes>section:not(.current) { display:none }
    .node-details .details-tabs { display:flex; margin-top:.5rem }
  }
  .node-creator { box-sizing:border-box; width:min(26rem,92vw); max-height:80vh; overflow:auto; overscroll-behavior:contain;
    padding:1.25rem; background:Canvas; color:CanvasText; border:1px solid GrayText; border-radius:10px }
  .node-creator::backdrop { background:#0006 }
  .node-creator input,.node-creator select { display:block; box-sizing:border-box; width:100%; padding:.45rem; margin:.65rem 0; font:inherit }
  .node-creator h3 { margin:1rem 0 .25rem; font-size:.85rem }
  .node-creator div button { display:block; text-align:start; width:100%; color:CanvasText; background:Canvas }
  .node-creator div button:hover,.node-creator div button:focus-visible { background:color-mix(in srgb,CanvasText 10%,Canvas) }
  .node-card {cursor:grab; -webkit-user-select:none}
  .port {cursor:crosshair}
  .world > svg.edges path[data-edge-id] {pointer-events:stroke;cursor:pointer;stroke-width:3}
  .world > svg.edges path.selected-edge,.world > svg.edges path.wire-preview {stroke:#518fe4;stroke-width:4}
  .world > svg.edges path.wire-preview {pointer-events:none;stroke-dasharray:6 3}

  /* Editor layout: header, a canvas that fills the remaining height with floating tools, and results below. */
  .editor { --accent:#1f6f50; --ok:#1f7a4d; --error:#c0392b; --line:color-mix(in srgb, CanvasText 13%, Canvas);
    --line-strong:color-mix(in srgb, CanvasText 24%, Canvas); --muted:color-mix(in srgb, CanvasText 64%, Canvas);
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
    gap:6px; height:36px; padding:0 12px; border:1px solid var(--line-strong); border-radius:8px; background:Canvas; color:CanvasText;
    font-size:13px; font-weight:500; white-space:nowrap }
  :is(.editor > header, .edit-tools, .node-actions, .results) button:not(:disabled):hover, .canvas-stage > .add-node:not(:disabled):hover { background:color-mix(in srgb, CanvasText 6%, Canvas) }
  .editor > header button.primary { background:var(--accent); border-color:var(--accent); color:#fff }
  .editor > header button.primary:not(:disabled):hover { background:color-mix(in srgb, var(--accent) 86%, #000) }
  :is(.editor > header, .edit-tools, .node-actions) button.icon-button { width:36px; padding:0; border-color:transparent; background:transparent }
  .editor > header button.quiet { height:28px; padding:0 8px; font-size:12px }
  /* The basis sizes the canvas in an auto-height host; in a sized host it grows or shrinks to the remaining height. */
  .canvas-stage { position:relative; flex:1 1 clamp(320px,55vh,640px); min-height:200px; display:flex }
  .canvas-stage .canvas-panel { flex:1; display:flex; flex-direction:column; margin:0; border:0; border-radius:0; min-height:0 }
  .canvas-stage .canvas { flex:1; height:auto; min-height:0 }
  .edit-tools { position:absolute; left:12px; top:12px; z-index:2; display:flex; flex-direction:column; gap:2px; padding:4px;
    background:Canvas; border:1px solid var(--line); border-radius:12px; box-shadow:0 2px 6px #1018280f }
  .canvas-stage > .add-node { position:absolute; right:12px; top:12px; z-index:2; box-shadow:0 2px 6px #1018280f }
  .node-actions { position:absolute; z-index:3; display:flex; gap:2px; padding:3px; white-space:nowrap; background:Canvas;
    border:1px solid var(--line); border-radius:10px; box-shadow:0 4px 12px #1018281a }
  .canvas-stage .node-actions button { height:32px; padding:0 9px; font-size:12px; border-color:transparent; background:transparent }
  .canvas-stage .node-actions button.icon-button { width:32px; padding:0 }
  .results { flex:0 1 auto; min-height:min(8rem,100%); display:flex; flex-wrap:wrap; max-height:min(45vh,26rem); overflow:auto; border-top:1px solid var(--line) }
  .results > .execution-log { flex:999 1 30rem; min-width:0; display:flex; flex-direction:column; gap:6px; padding:12px 16px;
    border-right:1px solid var(--line) }
  .results-output { flex:1 1 22rem; min-width:0; display:flex; flex-direction:column; gap:6px; padding:12px 16px }
  .results h3 { margin:0; font-size:13px; font-weight:600 }
  .results p { margin:0; font-size:12.5px; color:color-mix(in srgb, CanvasText 82%, Canvas) }
  .results pre { padding:10px 12px; font:12px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace; max-height:16rem;
    border:1px solid var(--line); background:color-mix(in srgb, CanvasText 3%, Canvas); border-radius:8px }
  .results .execution-log details { border-top:1px solid var(--line); padding:6px 0; font-size:12.5px }
  .results .execution-log > button { align-self:flex-start; height:30px; font-size:12px }
`;
