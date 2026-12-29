import {escapeHtml as e} from './document.mjs';

export function validateFiles(files) {
  const mb=1024*1024;
  if(files.length>5 || files.some(f=>f.size>5*mb) ||
     files.reduce((n,f)=>n+f.size,0)>10*mb)
    throw Error('Attach up to 5 files, 5 MB each and 10 MB in total per expense.');
  if(files.some(f=>!f.size || !/\.(png|pdf|jpe?g)$/i.test(f.name)))
    throw Error('Choose a non-empty PDF, JPEG or PNG file.');
}

// Keep additions and removals local until the expense itself is saved.
export function bindReceipts(form,row,{invoke,state,asBase64,errorBox}) {
  const input=form.querySelector('input[type=file]');
  const list=form.querySelector('#bill-list');
  const status=form.querySelector('.bills [role=status]');
  const original=row?.attachments??[];
  let files=[...original];
  const removed=()=>original.filter(f=>!files.includes(f));
  function paint() {
    status.textContent=removed().length?'Files will be removed on save. Cancel to undo.':'';
    list.innerHTML=files.map((f,i)=>`<div class="bill" data-file="${i}">
      <span>${e(f.name)} <small>${Math.ceil(f.size/1024)} KB${!f.id?' · New':''}</small></span>
      <div class="actions">
        ${f.id&&!/\.pdf$/i.test(f.name)?'<button type="button" data-file-action="preview">View</button>':''}
        ${f.id?'<button type="button" data-file-action="copy">Save copy</button>':''}
        <button type="button" data-file-action="remove" aria-label="Remove ${e(f.name)}">Remove</button>
      </div></div>`).join('');
  }
  const error=err=>{
    errorBox.textContent=err.message??String(err);
    errorBox.scrollIntoView({block:'nearest'});
  };
  form.querySelector('#choose-files').onclick=()=>input.click();
  input.onchange=()=>{
    errorBox.textContent='';
    try{
      const chosen=files.concat([...input.files]);
      validateFiles(chosen);
      files=chosen;
      paint();
    }catch(err){error(err);}
    input.value='';
  };
  list.onclick=async event=>{
    const button=event.target.closest('button');
    if(!button||state.locked)return;
    const line=button.closest('.bill'),index=Number(line.dataset.file);
    const file=files[index];
    errorBox.textContent='';
    if(button.dataset.fileAction==='remove'){
      files.splice(index,1);paint();return;
    }
    const image=line.querySelector('img');
    const args={expense:row.id,id:file.id};
    state.locked=form.inert=true;
    try{
      if(button.dataset.fileAction==='copy'){
        if(await invoke('export_expense_file',args))status.textContent='Copy saved.';
      }else if(image){
        image.remove();button.textContent='View';
      }else{
        const photo=new Image();
        photo.alt=file.name;
        photo.src=await invoke('expense_photo',args);
        await photo.decode();
        line.append(photo);
        button.textContent='Hide';
        photo.scrollIntoView({block:'nearest'});
      }
    }catch(err){error(err);}
    finally{state.locked=form.inert=false;}
  };
  paint();
  return async()=>{
    const add=[];
    for(const f of files.filter(f=>!f.id)){
      add.push({name:f.name,data:asBase64(new Uint8Array(await f.arrayBuffer()))});
    }
    return {add,remove:removed().map(f=>f.id)};
  };
}
