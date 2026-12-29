// One non-interactive layer, rendered once and shared by both colour schemes.
const containers = [1,3,3,3,2,3,3,2,2,1].map((levels,index)=>
  Array.from({length:levels},(_,n)=>`<rect x="${142+index*10.7}" y="${118-5.3*(n+1)}" width="10.2" height="4.8" fill="var(--cargo-${(index*3+Math.floor(index/3)+n)%5})"/>`).join('')).join('');
const glints=Array.from({length:102},(_,i)=>{
  const h=(i*19.1)%35;
  const x=191+Math.sin(64*i)*(16+h*1.4)+Math.sin(17*i)*10;
  return `<path d="M${x.toFixed(1)} ${(137+h).toFixed(1)}h${2+i%13}" opacity="${(.16+.1*(i%4)).toFixed(2)}"/>`;
}).join('');
const lit=Array.from({length:42},(_,i)=>`<circle cx="${(i*79)%336}" cy="${(i*i*27+9)%73}" r="${i%3===0?.9:.55}" opacity=".${3+i%7}"/>`).join('');
const crane=`<path d="M0 117 5 85h4l7 32H12L5 91h4l-6 26M5 85 7 66l3 19Z" fill="currentColor"/>
<path d="M-27 85H21v2H-27Z M13 83h8v7h-8Z M-13 88h3v2h-3Z" fill="currentColor"/>
<path d="M-27 85 7 66 21 86M-12 85 7 66M-11 89v13m-2 0h5m-4 6h24" fill="none" stroke="currentColor" stroke-width=".85"/>`;
export const harbour=`<svg class="vista" viewBox="0 0 346 174" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
<defs>
 <linearGradient id="sky" x2="0%" y2="100%"><stop stop-color="var(--sky)"/><stop offset=".64" stop-color="var(--mist)"/><stop offset="1" stop-color="var(--sunset)"/></linearGradient>
 <radialGradient id="glow"><stop stop-color="var(--sunset)"/><stop offset=".35" stop-color="var(--sunset)" stop-opacity=".64"/><stop offset="1" stop-color="var(--sunset)" stop-opacity="0"/></radialGradient>
 <linearGradient id="ocean" x2="0%" y2="100%"><stop stop-color="var(--mist)"/><stop offset=".38" stop-color="var(--water)"/><stop offset="1" stop-color="var(--sea)"/></linearGradient>
 <linearGradient id="beam" x2="100%" y2="0%"><stop stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff" stop-opacity=".8"/></linearGradient>
</defs>
<path fill="url(#sky)" d="M0 0h346v174H0z"/>
<ellipse fill="url(#glow)" cx="209" cy="85" rx="132" ry="100"/>
<g fill="#fff" class="stars">${lit}</g>
<circle fill="var(--sun)" cx="196" cy="74" r="26"/>
<g fill="var(--sun)">
 <path opacity=".26" d="M95 75q6-2 13-2 5-3 7-2 9-6 15-1 3-3 10 2 10-1 30 3zm125-8q12-3 17-3 6-6 12-4 11-10 23-1 7-1 10 3 17 0 27 5z"/>
 <path opacity=".47" d="M138 66q35-4 42 0zm-8 13q25-2 80 0zm68-7q12-3 53 0zm72-36q53-3 71 0zM66 59q27-4 45 0z"/>
</g>
<g class="flight">
<path d="M25 64 156 21 159 23 25 65Z" fill="url(#beam)"/>
<g transform="translate(158 22) rotate(-18) scale(.84)" fill="var(--sun)"><path d="M0-1.6 9-1l-8-9h3.5l13 9.2H26q4 .2 5 2c-1 1-2.8 1.4-5 1.4H16L3.5 12H0l8.7-9.4-10-1.3-4-6.2h2.5Z"/></g>
</g>
<path fill="var(--ridge)" opacity=".47" d="M0 75 19 71 44 81 72 70 83 74 93 73 111 79 119 79 144 88 151 89 164 86 185 93 195 92 223 83 239 83 251 77 255 78 286 63 307 71 318 64 338 57 346 59V148H0Z"/>
<path fill="var(--water)" opacity=".65" d="M0 75 12 80 28 79 69 91 91 86 104 90 115 87 144 98 158 99 181 103 208 97 220 98 240 93 259 94 286 84 303 86 330 75 346 76V140H0Z"/>
<path fill="var(--ridge)" opacity=".84" d="M0 78 22 88l25 2 37 16 20 2 21 5 34 4 30 5 51-15 26-5 21-7 9 2 35-11 15 3v49H0Z"/>
<g fill="var(--sea)" opacity=".85">
 <path d="M217 118h20v-6h5v-1h6v4h16v-7h9v4h7v-1h15v4h15v-7h7v-6h9v9h8v-2h12v22H207Z"/>
 <g style="color:var(--sea)" transform="translate(279 16) scale(.88)">${crane}</g>
 <g style="color:var(--sea)" transform="translate(319 -35) scale(1.31)">${crane}</g>
</g>
<path d="M0 121H346V174H0Z" fill="url(#ocean)"/>
<path d="M0 125h86m167-1h91m-19 8h-52m-169-3H4m84 8H32m169 1h93m-287 4h39m265-5h30m-297 6h79m145 5h48m-294 6h73m-66 9h94m154-1h38m-166-8h-39" stroke="var(--mist)" stroke-width=".75" opacity=".53"/>
<g stroke="var(--sun)" stroke-width="1" stroke-linecap="round">${glints}</g>
<path d="M89 134h76l-15 10-40-3zm83 0h102l-22 9-56-2zm40 8h47l-11 2h-35zm-111 4h63l-6 1h-48z" fill="var(--sea)" opacity=".65"/>
<g fill="var(--hull)">
 <path d="M91 118h162l19-4h12l-12 13-9 6H99l-5-5z"/>
 <path d="M102 116h155v4H102zM111 100h19v19h-19zM106 98h28v4h-28zm7-4h14v4h-14zm-13 12h6v12h-6z"/>
 <path d="M98 119v-11m-3 3h7m18-13V83m1 5h6m-10 3h7m141 25v-13m-1 6-4 6m5-6 6 6" stroke="var(--hull)" stroke-width="1.2"/>
</g>
<path d="M95 128h176l-8 5H99Z" fill="var(--stripe)"/>
<path d="M99 133h164l-3 2H102Z" fill="var(--hull)"/>
<path d="M106 100h25m-19 5h16m-16 4h16m-16 4h16m-27-6h4m148 13h10" stroke="var(--lights)" stroke-dasharray="2.3 1.5" stroke-width="1.2"/>
<path d="M117 84h6l-3 4Z" fill="var(--lights)"/>
<g transform="translate(-10 0)">${containers}</g>
<path d="M23 135h88m153-2 8-3 1 2 2-3 2 3 11 1h-10l-6 2h-11zM63 139h40m-15-2h27m-8 5h25" stroke="var(--sun)" fill="var(--sun)" opacity=".84"/>
<path d="M0 155q30-3 66 7l23 5 29 7H0zm233 19 39-10 15-4 15-1 23-8 21-2v25z" fill="var(--sea)" opacity=".83"/>
<path d="M0 151q55 1 79 20l4 3H0zm265 23 25-9 32-6 13-6 11 1v20z" fill="var(--hull)"/>
</svg>`;
