/**
 * The designer's styles. Hosts theme it with the same public `--draflow-*` properties as
 * `<draflow-editor>` (docs/embedding.md) and style its parts with `::part()`
 * (docs/rule-designer.md); everything below reads the private tokens set on `.designer`.
 */
export const styles = `
  :host { display:block; container-type:inline-size }
  :host([hidden]) { display:none }
  .designer { --surface:var(--draflow-background, Canvas); --text:var(--draflow-text, CanvasText);
    --accent:var(--draflow-accent, #1f6f50); --on-accent:var(--draflow-on-accent, #fff);
    --ok:var(--draflow-success, #1f7a4d); --error:var(--draflow-error, #c0392b); --warning:var(--draflow-warning, #b25e09);
    --line:var(--draflow-border, color-mix(in srgb, var(--text) 13%, var(--surface)));
    --line-strong:var(--draflow-border-strong, color-mix(in srgb, var(--text) 24%, var(--surface)));
    --muted:var(--draflow-muted, color-mix(in srgb, var(--text) 64%, var(--surface)));
    --font:var(--draflow-font-family, "Inter", system-ui, sans-serif);
    --mono:var(--draflow-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
    --radius:var(--draflow-radius, 12px);
    color-scheme:light dark; box-sizing:border-box; background:var(--surface); color:var(--text);
    border:1px solid var(--line); border-radius:var(--radius); padding:16px; font:14px/1.5 var(--font) }
  [data-theme=light] { color-scheme:light }
  [data-theme=dark] { color-scheme:dark }
  .designer *, .designer *::before, .designer *::after { box-sizing:border-box }
  .designer [hidden] { display:none !important }
  h2, h3, p { margin:0 }
  header { display:flex; flex-wrap:wrap; align-items:baseline; justify-content:space-between; gap:4px 12px;
    padding-bottom:12px; border-bottom:1px solid var(--line) }
  h2 { font-size:15px; font-weight:600; overflow-wrap:anywhere }
  h3 { font-size:13px; font-weight:600; margin:16px 0 8px; color:var(--muted); text-transform:uppercase; letter-spacing:.04em }
  [part~=status] { font-size:12px; color:var(--muted) }
  [part~=status][data-status=invalid] { color:var(--error) }
  [part~=status][data-status=readOnly] { color:var(--warning) }
  .notice { margin-top:12px; padding:8px 12px; border-inline-start:3px solid var(--warning);
    background:color-mix(in srgb, var(--warning) 8%, var(--surface)) }
  .details { display:grid; gap:8px; margin-top:12px }
  label { display:grid; gap:2px; font-size:12px; color:var(--muted) }
  label > :is(input, select, textarea) { color:var(--text) }
  :is(input, select, textarea) { font:inherit; font-size:14px; min-height:32px; padding:4px 8px; color:var(--text);
    background:var(--surface); border:1px solid var(--line-strong); border-radius:6px; min-width:0 }
  textarea { resize:vertical; min-height:56px }
  textarea.value { min-height:32px; resize:none; overflow-wrap:anywhere }
  :is(input, select, textarea):disabled { opacity:.75 }
  :is(input, select, textarea)[aria-invalid=true] { border-color:var(--error) }
  :where(button, select, input, textarea):focus-visible { outline:2px solid Highlight; outline-offset:2px }
  button { font:inherit; font-size:13px; min-height:32px; padding:4px 10px; cursor:pointer; color:var(--text);
    background:transparent; border:1px solid var(--line-strong); border-radius:6px }
  button:disabled { opacity:.5; cursor:default }
  [part~=add-button] { color:var(--accent); border-color:color-mix(in srgb, var(--accent) 45%, var(--surface)) }
  ol { list-style:none; margin:0; padding:0; display:grid; gap:8px }
  [part~=group] { margin:0; padding:8px 12px 12px; border:1px solid var(--line); border-radius:8px;
    background:color-mix(in srgb, var(--text) 2%, var(--surface)) }
  [part~=group] > legend { padding:0 4px }
  [part~=group] > legend label { display:flex; align-items:center; gap:6px }
  [part~=condition] { display:flex; flex-wrap:wrap; align-items:flex-end; gap:8px; padding:8px;
    border:1px solid var(--line); border-radius:8px; background:var(--surface) }
  [part~=condition] > label { flex:1 1 9rem }
  .actions { display:flex; flex-wrap:wrap; gap:4px; margin-top:8px }
  [part~=condition] > .actions { margin-top:0; flex:none }
  [part~=values] { flex:1 1 100%; margin:0; padding:4px 8px 8px; border:1px solid var(--line); border-radius:6px }
  [part~=values] > legend { font-size:12px; color:var(--muted); padding:0 4px }
  [part~=values] li { display:flex; align-items:flex-end; gap:6px }
  [part~=values] li > label { flex:1 }
  [part~=values] > button { margin-top:6px }
  .member { display:grid; gap:4px }
  .member > .actions { justify-content:flex-end; margin-top:0 }
  [part~=issues] { margin:8px 0 0; padding:0; list-style:none; display:grid; gap:2px }
  [part~=issue] { color:var(--error); font-size:12px }
  [part~=issue]::before { content:"• " }
  .local-error { flex-basis:100%; color:var(--error); font-size:12px }
  .local-error:empty { display:none }
  [part~=source] { margin:0; padding:12px; overflow:auto; max-height:24rem; font:12px/1.5 var(--mono); white-space:pre-wrap;
    overflow-wrap:anywhere; background:color-mix(in srgb, var(--text) 5%, var(--surface)); border-radius:6px }
  .empty { color:var(--muted); font-size:13px }
  .rows { gap:12px }
  /* Keep native focus and find-in-page for every row; defer layout of offscreen controls. */
  .rows > li { content-visibility:auto; contain-intrinsic-block-size:auto 24rem }
  [part~=row] { padding:12px; border:1px solid var(--line); border-radius:8px }
  [part~=row] h4 { margin:0; font-size:14px; font-weight:600 }
  [part~=row] h5 { margin:12px 0 6px; font-size:12px; font-weight:600; color:var(--muted) }
  .row-header { display:flex; flex-wrap:wrap; align-items:center; gap:4px 12px }
  .row-header > .actions { margin:0 0 0 auto }
  .row-id { font:12px/1.5 var(--mono); color:var(--muted); overflow-wrap:anywhere }
  [part~=output-object], [part~=output-list] { margin:0; padding:6px 10px 10px; border:1px solid var(--line); border-radius:8px }
  :is([part~=output-object], [part~=output-list]) > legend { display:flex; align-items:center; gap:8px; font-size:12px; color:var(--muted); padding:0 4px }
  [part~=output-value] { display:flex; flex-wrap:wrap; align-items:flex-end; gap:8px }
  [part~=output-value] > label { flex:1 1 12rem }
  [part~=output-value] > .actions { margin-top:0 }
  .output-label { font-size:12px; color:var(--muted); flex-basis:100% }
  label.null { display:flex; flex-direction:row; align-items:center; gap:4px; min-height:32px }
  label.null > input { min-height:auto }
  [part~=row][data-hit] { border-color:var(--accent); box-shadow:inset 3px 0 0 var(--accent) }
  .hit-badge { font-size:12px; color:var(--accent) }
  [part~=simulator] { margin-top:16px; padding-top:4px; border-top:1px solid var(--line) }
  [part~=simulator] h4 { margin:12px 0 6px; font-size:13px; font-weight:600 }
  [part~=sample] { margin:8px 0 0; padding:6px 10px 10px; border:1px solid var(--line); border-radius:8px }
  [part~=sample] > legend { font-size:12px; color:var(--muted); padding:0 4px }
  .sample-fields { display:grid; gap:8px }
  .sample-field { display:flex; flex-wrap:wrap; align-items:flex-end; gap:8px }
  .sample-field > label { flex:1 1 12rem }
  [part~=result] { margin-top:12px; padding:10px 12px; border-radius:8px; background:color-mix(in srgb, var(--text) 3%, var(--surface)) }
  .result-status { font-weight:600 }
  .result-status[data-status=matched] { color:var(--ok) }
  .result-status[data-status=invalid] { color:var(--error) }
  .result-output { display:grid; gap:2px; margin-top:6px }
  .trace, .trace ol { list-style:none; margin:0; padding:0; display:grid; gap:2px; font-size:13px }
  .trace ol { margin-top:2px }
  .trace li[style] { padding-inline-start:calc(var(--depth) * 16px) }
  .outcome { display:inline-block; min-width:6.5em; font-size:12px; color:var(--muted) }
  [data-outcome=true] > .outcome { color:var(--ok) }
  [data-outcome=invalid] > .outcome { color:var(--error) }
  .cases { gap:6px }
  .cases > li { display:flex; flex-wrap:wrap; align-items:center; gap:4px 12px }
  .case-title { font-weight:500 }
  .case-expect, .case-outcome { font-size:12px; color:var(--muted) }
  [data-passed=false] > .case-outcome, .tests-summary[data-passed=false] { color:var(--error) }
  [data-passed=true] > .case-outcome, .tests-summary[data-passed=true] { color:var(--ok) }
  .case-title-field { flex:1 1 12rem }
  [part~=manage] { margin-top:16px; padding-top:4px; border-top:1px solid var(--line) }
  [part~=manage] h4 { margin:12px 0 6px; font-size:13px; font-weight:600 }
  [part~=revisions] { border-collapse:collapse; font-size:13px; width:100% }
  [part~=revisions] th, [part~=revisions] td { text-align:start; padding:4px 8px; border-bottom:1px solid var(--line); font-weight:normal }
  [part~=revisions] thead th { font-size:12px; color:var(--muted) }
  [part~=revisions] tbody th { font-weight:600 }
  .badge { margin-inline-start:6px; font-size:11px; color:var(--accent) }
  .compare { display:flex; flex-wrap:wrap; gap:8px }
  .compare > label { flex:0 1 12rem }
  .changes { display:grid; gap:8px; margin:8px 0 0; padding-inline-start:20px; font-size:13px }
  .change-title code { font-size:12px; color:var(--muted) }
  .change-move { display:block; font-size:12px; color:var(--muted) }
  .change-value { display:grid; gap:2px; margin-top:4px }
  .publication-status { font-weight:600 }
  .publication-status[data-publishable=true] { color:var(--ok) }
  .publication-status[data-publishable=false], .reasons { color:var(--error) }
  .reasons { margin:4px 0; padding-inline-start:20px; font-size:13px }
  .facts { display:grid; grid-template-columns:max-content 1fr; gap:2px 12px; margin:8px 0; font-size:13px }
  .facts dt { color:var(--muted) }
  .facts dd { margin:0; overflow-wrap:anywhere }
  .rule-workspace { display:grid; grid-template-columns:minmax(0, 3fr) minmax(0, 2fr); gap:20px; align-items:start }
  .rule-workspace > [part~=simulator] { margin-top:12px; border:1px solid var(--line); border-radius:8px; padding:12px }
  .rule-workspace > [part~=simulator] > h3 { margin-top:0 }
  .view-switch { display:none }
  .designer :is(fieldset, label, li) { min-inline-size:0 }
  [part~=manage] { overflow-x:auto }
  @container (max-width: 700px) {
    .rule-workspace { display:block }
    .view-switch { display:flex; gap:6px; margin-top:12px }
    .view-switch [aria-pressed=true] { background:var(--accent); color:var(--on-accent) }
    [data-view=edit] > [part~=simulator], [data-view=test] > .definition-pane { display:none }
    [part~=condition] > .actions { flex:1 1 100% }
    .designer select { max-inline-size:100% }
  }
`;
