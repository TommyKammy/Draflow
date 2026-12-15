import { button, el } from './controls.js';

// Attach to the editor's shadow root to inherit host theme tokens and isolate form styles.
export function openDialog(editor: HTMLElement, title: string, css: string) {
  const dialog = el('dialog');
  dialog.setAttribute('aria-label', title);
  const close = button('閉じる', () => dialog.close());
  const content = el('div', 'body');
  dialog.append(el('style', '', `
    dialog {
      --surface:var(--draflow-background, Canvas); --ink:var(--draflow-text, CanvasText);
      --accent:var(--draflow-accent, light-dark(#1f6f50,#94dfbf));
      --edge:var(--draflow-border, color-mix(in srgb, var(--ink) 16%, var(--surface)));
      --subtle:color-mix(in srgb, var(--accent) 5%, var(--surface));
      --control:var(--draflow-border-strong, color-mix(in srgb, var(--ink) 30%, var(--surface)));
      --muted:var(--draflow-muted, color-mix(in srgb, var(--ink) 72%, var(--surface)));
      --error:var(--draflow-error,light-dark(#aa3027,#ffaaa1));
      width:min(930px, 94vw); max-height:91dvh; padding:0; background:var(--surface); color:var(--ink);
      font:14px/1.55 var(--draflow-font-family,system-ui,sans-serif);
      border:1px solid var(--edge); border-radius:14px; box-shadow:0 14px 70px #0003;
      overflow-wrap:anywhere; container-type:inline-size;
    }
    dialog::backdrop { background:#0f241f75 }
    dialog header { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:15px 22px;
      border-bottom:1px solid var(--edge); background:var(--surface); position:sticky; top:0; z-index:1 }
    dialog h2 { font-size:18px; margin:0 }
    dialog h4 { font-size:15px; margin:0 0 12px }
    dialog .body { padding:22px }
    dialog .primary { background:var(--accent); color:var(--draflow-on-accent, light-dark(white,#12271e)); border-color:transparent }
    dialog p { margin:6px 0; color:var(--muted) }
    dialog [role=alert] { color:var(--error) }
    dialog input:not([type=checkbox]), dialog select { width:100% }
    @container (max-width:560px) { dialog .body { padding:14px } }
    ` + css), el('header', '', el('h2', '', title), close), content);
  dialog.onclose = () => dialog.remove();
  editor.shadowRoot!.append(dialog);
  dialog.showModal();
  return { dialog, content };
}
