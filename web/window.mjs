export const route=`<div class="route-space" aria-hidden="true"><svg class="route" viewBox="0 0 238 150" focusable="false">
<defs><pattern id="route-dots" width="5" height="5" patternUnits="userSpaceOnUse"><circle cx="2.5" cy="2.5" r="1.15" fill="currentColor"/></pattern></defs>
<path fill="url(#route-dots)" opacity=".24" d="M-3 18 6 17 17 11 40 14 63 5 78 10 91 6 84 22 70 24 69 35 62 36 53 30 50 35 64 43 51 49 41 60 43 70 30 65 29 56 25 59 29 68 43 79 52 74 67 78 72 83 86 88 79 103 68 107 59 126 55 140 49 134 50 116 53 104 44 94 45 82 29 75 16 68 9 53 7 38-5 37Z
 M73 6 112 3 105 16 93 24 83 22Z
 M114 45 110 39 118 36 122 42 126 33 136 28 129 23 139 14 146 20 169 11 178 17 191 11 208 9 212 16 229 16 239 25 230 32 221 45 214 50 215 66 205 73 208 83 199 80 193 68 184 76 179 85 173 71 164 69 155 77 150 68 141 56 136 57 129 49 119 53 112 50Z
 M137 58 123 56 113 61 104 72 111 86 124 87 129 99 126 106 134 123 144 118 150 107 150 96 163 82 151 81 145 68Z
 M189 82 213 90 224 99 212 99 201 95Z M201 112 215 105 228 107 229 102 236 112 240 127 229 135 213 126 200 129Z"/>
<g stroke="currentColor" stroke-width="1.4" fill="none"><path d="M34 86Q82 7 159 49" stroke-dasharray="3 5" stroke-linecap="round" opacity=".85"/>
<circle cx="32" cy="90" r="5" fill="var(--surface)"/><circle cx="32" cy="90" r="8" opacity=".26"/></g>
<circle cx="32" cy="90" r="2" fill="currentColor"/>
<path transform="translate(172 55) rotate(29)" fill="currentColor" d="M-13 0l-2-5h2l4 3 6 .2-5-10h3l9 10H11q8 2 0 4H4l-9 10h-3l5-10L-9 2l-4 3h-2Z"/>
</svg></div>`;
export const windowControls=`<div class="window-controls" role="group" aria-label="Window controls">
 <button type="button" data-window="minimize" aria-label="Minimize" title="Minimize"><svg viewBox="0 0 14 14"><path d="M1.5 7.5h11"/></svg></button>
 <button type="button" data-window="maximize" aria-label="Maximize" title="Maximize"><svg viewBox="0 0 14 14">
 <rect class="maximize-shape" x="2" y="2" width="10" height="10" rx="1.25"/>
 <path class="restore-shape" d="M4 4V2.5a1 1 0 0 1 1-1h6.5a1 1 0 0 1 1 1V9a1 1 0 0 1-1 1H10M1.5 5a1 1 0 0 1 1-1H9a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H2.5a1 1 0 0 1-1-1z"/>
 </svg></button>
 <button type="button" data-window="close" aria-label="Close Invoicer In" title="Close Invoicer In"><svg viewBox="0 0 14 14"><path d="M2 2l10 10M2 12 12 2"/></svg></button>
</div>`;
window.addEventListener('scroll',()=>document.documentElement.toggleAttribute('data-scrolled',scrollY>0),{passive:true});

export function paintWindowButton(){
  const button=document.querySelector('[data-window="maximize"]');
  if(!button)return;
  button.title=document.documentElement.hasAttribute('data-maximized')?'Restore down':'Maximize';
  button.setAttribute('aria-label',button.title);
}

// Keep the system caption until the custom controls and draft-saving close handler are ready.
export async function connectTitlebar(win){
  if(!win?.setDecorations)return;
  const html=document.documentElement;
  const update=async()=>{
    const maximized=await win.isMaximized();
    html.toggleAttribute('data-maximized',maximized);
    paintWindowButton();
  };
  const fallback=async()=>{
    await win.setDecorations(true);
    html.removeAttribute('data-integrated');
  };
  try{
    await update();
    await win.onResized(()=>update().catch(()=>{}));
    document.addEventListener('click',async event=>{
      const action=event.target.closest('button[data-window]')?.dataset.window;
      if(!action)return;
      try{
        if(action==='minimize')await win.minimize();
        if(action==='maximize'){await win.toggleMaximize();await update();}
        if(action==='close')await win.close();
      }catch{await fallback();}
    });
    await win.setDecorations(false);
    html.setAttribute('data-integrated','');
  }catch{await fallback().catch(()=>{});}
}
