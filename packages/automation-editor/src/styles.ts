// The public theme tokens match the Rule Designer and Workflow Editor.
export const styles = `
:host { display:block; container-type:inline-size }
:host([hidden]), [hidden] { display:none !important }
* { box-sizing:border-box; min-width:0 }
fieldset {
  --surface:var(--draflow-background, Canvas); --ink:var(--draflow-text, CanvasText);
  --accent:var(--draflow-accent, light-dark(#1f6f50,#94dfbf));
  --muted:var(--draflow-muted,color-mix(in srgb, var(--ink) 68%, var(--surface)));
  --edge:var(--draflow-border,color-mix(in srgb, var(--ink) 15%, var(--surface)));
  --control:var(--draflow-border-strong,color-mix(in srgb, var(--ink) 29%, var(--surface)));
  --error:var(--draflow-error,light-dark(#aa3027,#ffaaa1));
  font:14px/1.5 var(--draflow-font-family, system-ui, sans-serif);
  background:var(--surface); color:var(--ink); border:1px solid var(--edge);
  border-radius:var(--draflow-radius,12px); margin:0; padding:0; overflow-wrap:anywhere;
}
section { display:grid; grid-template-columns: 24% 1fr; gap:14px 20px; padding:24px 28px }
section + section, footer { border-top:1px solid var(--edge) }
section > :not(h3) { grid-column:2 }
h3 { display:flex; gap:10px; align-items:center; align-self:start; font-size:16px; margin:0 }
h3::before {
  content:""; width:30px; height:30px; flex:none; border-radius:8px;
  background:color-mix(in srgb, var(--accent) 10%, var(--surface)); color:var(--accent);
  display:grid; place-items:center; font:600 19px system-ui;
}
[data-icon=trigger]::before {content:"⚑"}
[data-icon=time]::before {content:"◷"}
[data-icon=action]::before {content:"↗"}
.fields, .binding, .duration { display:grid; gap:14px 18px; grid-template-columns:repeat(2,minmax(0,1fr)) }
.duration { grid-template-columns:1fr 1.2fr; gap:8px }
.field { display:flex; flex-direction:column; gap:5px; font-weight:550; font-size:13px }
input, select, button, textarea {
  min-height:38px; background:var(--surface); color:var(--ink);
  border:1px solid var(--control); border-radius:6px; line-height:1.5;
  font-family:inherit; font-weight:400; font-size:14px; padding:7px 10px;
}
textarea { resize:vertical; line-height:1.5 }
select, button { cursor:pointer }
button { font-weight:600; padding-inline:16px }
:where(input,select,button,textarea):enabled:hover { border-color:var(--accent) }
:where(input,select,button,textarea):focus-visible { outline:2px solid var(--accent); outline-offset:2px }
[aria-invalid=true] { border-color:var(--error) }
.reason, .invalid { color:var(--error); font-size:13px; font-weight:500 }
footer { display:flex; align-items:center; justify-content:flex-end; gap:10px;
  padding:16px 28px; background:color-mix(in srgb, var(--accent) 4%, var(--surface));
  border-radius:0 0 var(--draflow-radius,12px) var(--draflow-radius,12px) }
.status { margin-inline-end:auto; font-size:13px }
.status:not(.invalid) { color:var(--accent) }
.publish { background:var(--accent); color:var(--draflow-on-accent,light-dark(white,#12271e)); border-color:transparent }
button:enabled:hover { filter:brightness(.94) }
button:enabled:active { filter:brightness(.87) }
:disabled:not(fieldset) { opacity:.62; cursor:default }
@container (max-width:790px) {
  section { grid-template-columns:1fr; padding:18px }
  section > :not(h3) { grid-column:auto }
  footer { padding:14px 18px; flex-wrap:wrap }
}
@container (max-width:520px) {
  .fields,.binding { grid-template-columns:1fr; gap:10px }
  .binding { border-top:1px solid var(--edge); padding-top:12px }
  .status { width:100% }
  footer button { flex:1; padding-inline:7px }
}
`;
