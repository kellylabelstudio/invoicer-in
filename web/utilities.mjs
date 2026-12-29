import {escapeHtml as e} from './document.mjs';

const date=iso=>iso?new Date(iso).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'}):'No copy yet';
const action=(kind,id,title)=>`<button type="button" data-${kind}="${id}">${title}</button>`;
const automatic=()=>localStorage.getItem('auto-check')==='yes';
export const useModel=()=>localStorage.getItem('pdf-assist')==='yes';

export function utilitySettings(section) {
  return section('Automatic folder backups',`<p class="muted">Choose a private folder for this business. Keep 30 recent copies there and three recovery copies on this PC. Each copy includes invoices, contacts, expenses and attached receipts. Copies are unencrypted.</p>
    <p class="muted">Runs once a day while the app is open. For off-PC storage, choose a folder synced by OneDrive or another desktop app. Check upload status in that app.</p>
    <div id="folder-card" class="utility-card"></div>`,'','folder-settings')+
    section('PDF assistant',`<p class="muted">Quick actions → Read a PDF works locally on text PDFs without AI. Optionally install one trusted instruction model on this PC. It runs only when you request suggestions and is unloaded afterwards.</p>
    <p class="muted">SmolLM2 135M Instruct · Q4_K_M · 105 MB from Hugging Face. On a 4 GB PC, try this small model or use text extraction alone. Custom single-file GGUFs up to 512 MB depend on architecture and available memory. Always check suggested values.</p>
    <div id="model-card" class="utility-card"></div>`,'','assistant-settings')+
    section('Software updates',`<p class="muted">Check GitHub for newer published releases while the app is open. You choose when to download and install. No business records are sent.</p>
    <div id="update-card" class="utility-card"></div>`,'','update-settings')+
    section('Workspace tools',`<div class="actions">${action('tool','tour','Guided tour')}${action('tool','history','Activity history')}${action('tool','bin','Recycle bin')}</div>`);
}

export function utilities({invoke,today,state}) {
  let folder={},model={},checking=false,working='',installing='',updateError='';
  const failures={};
  const latest=()=>localStorage.getItem('release-for-'+state.info.version);
  const error=kind=>failures[kind]?`<p role="alert">${e(failures[kind])}</p>`:'';
  function show() {
    const f=document.querySelector('#folder-card');
    const u=document.querySelector('#update-card');
    const m=document.querySelector('#model-card');
    if(f)f.innerHTML=`<strong>${folder.enabled?'Daily backups on':folder.directory?'Paused':'No folder selected'}</strong>
      ${folder.directory?`<p>${e(folder.directory)}</p><small>Last verified folder copy · ${date(folder.last)}</small>
      <details><summary>Local recovery</summary><p>${e(folder.recovery)} · ${date(folder.local)}</p></details>`:''}
      ${error('folder')}${folder.failure?`<p role="alert">${e(folder.failure)}</p>`:''}
      <div class="actions">${working?'Checking backup…':action('folder','choose',folder.directory?'Change folder':'Choose folder & back up')+
        (folder.directory?action('folder',folder.enabled?'pause':'enable',folder.enabled?'Pause':'Resume')+action('folder','now','Back up now'):'')}</div>`;
    if(m)m.innerHTML=`<strong>${model.size?e(localStorage.getItem('model-name')||'Local GGUF')+' · '+Math.round(model.size/1000000)+' MB':'Text extraction only'}</strong>
      ${model.size?`<label class="check-label"><input type="checkbox" data-assist-toggle ${useModel()?'checked':''}> Offer AI suggestions during PDF review</label>`:''}
      ${error('model')}<div class="actions">${installing?(installing==='starter'?'Downloading and verifying…':'Opening model…'):
        action('model','starter','Download SmolLM2')+action('model','choose','Choose GGUF')+
        (model.size?action('model','remove','Remove app copy'):'')}</div>`;
    if(u)u.innerHTML=`<label class="check-label"><input type="checkbox" data-update-toggle ${automatic()?'checked':''}> Check daily</label>
      <p>${checking?'Checking published releases…':e(updateError||(latest()?'Version '+latest()+' is available.':
        localStorage.getItem('checked-'+state.info.version)?'No newer release found · '+localStorage.getItem('checked-'+state.info.version):'Current version · '+state.info.version))}</p>
      <div class="actions">${checking?'':action('updates','check','Check now')}<button type="button" data-action="project-page" data-id="updates">View releases</button></div>`;
    const alert=folder.failure||failures.folder||latest()||state.invoices.some(r=>
      (r.balance>0&&r.dueDate&&r.dueDate<=today())||['Failed','Paused','Outdated'].includes(r.driveStatus));
    document.querySelector('[data-tool=alerts]')?.classList.toggle('has-alert',Boolean(alert));
  }
  async function run(kind,action) {
    if(kind==='folder'&&working||kind==='model'&&installing)return;
    if(kind==='model')installing=action;else working=action;
    if(!['tick','info'].includes(action))show();
    try {
      const value=await invoke(kind==='folder'?'folder_backup':'local_model',{action});
      if(value&&kind==='folder')folder=value;
      if(value&&kind==='model'){
        model=value;
        if(action!=='info'){
          localStorage.setItem('pdf-assist',model.size?'yes':'no');
          localStorage.setItem('model-name',model.name||'');
        }
      }
      failures[kind]='';
    } catch(err){failures[kind]=err.message??String(err);}
    finally {if(kind==='model')installing='';else working='';show();}
  }
  async function check() {
    if(checking)return;
    checking=true;show();
    try{
      const {latest:version}=await invoke('check_updates');
      localStorage.setItem('release-for-'+state.info.version,version||'');
      localStorage.setItem('checked-'+state.info.version,today());
      updateError='';
    }catch(err){updateError=err.message??String(err);}
    finally{checking=false;show();}
  }
  function tick(){
    run('folder','tick');
    if(automatic()&&localStorage.getItem('checked-'+state.info.version)!==today())check();
  }
  return {
    start(){
      document.addEventListener('click',ev=>{
        const b=ev.target.closest('button')?.dataset;
        if(b?.folder)run('folder',b.folder);
        if(b?.model)run('model',b.model);
        if(b?.updates)check();
      });
      document.addEventListener('change',ev=>{
        const t=ev.target;
        if(t.matches('[data-assist-toggle]'))localStorage.setItem('pdf-assist',t.checked?'yes':'no');
        if(t.matches('[data-update-toggle]')){
          localStorage.setItem('auto-check',t.checked?'yes':'no');
          if(t.checked)check();
        }
      });
      setTimeout(tick,1200);
      setInterval(tick,900000);
    },
    render(){
      show();
      if(state.view==='settings'){run('folder','info');run('model','info');}
    },
    alerts(){return {folder:failures.folder||folder.failure,latest:latest()};},
    refresh:()=>run('folder','info')
  };
}
