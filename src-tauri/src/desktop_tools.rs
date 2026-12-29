use crate::invoice::Result;
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{fs::{self,File},io::{Read,Write,Seek,SeekFrom},path::Path,sync::Mutex,time::Duration};
use semver::Version;
use tauri::{AppHandle,Manager};
use tauri_plugin_dialog::DialogExt;

const RELEASES:&str="https://api.github.com/repos/kellylabelstudio/invoicer-in/releases?per_page=50";
const STARTER:&str="https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/resolve/c6f2d396a5faa22c9722908d47e8da81a5d8cebc/SmolLM2-135M-Instruct-Q4_K_M.gguf";
const EXPECTED:&str="2e8040ceae7815abe0dcb3540b9995eaa1fa0d2ca9e797d0a635ae4433c68c2d";
const LIMIT:u64=512*1024*1024;
static WRITING:Mutex<()>=Mutex::new(());

fn latest(current:&Version,rows:&[Value])->Option<Version> {
    rows.iter().filter(|r|r["draft"]==false && r["published_at"].is_string()
        && (!current.pre.is_empty()||r["prerelease"]==false))
        .filter_map(|r|Version::parse(r["tag_name"].as_str()?.trim_start_matches('v')).ok())
        .filter(|v|v>current && (!current.pre.is_empty()||v.pre.is_empty())).max()
}

#[tauri::command]
pub async fn check_updates(app:AppHandle)->Result<Value>{
    let version=app.package_info().version.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let fail="Could not check published versions. Try again later.";
        let rows=reqwest::blocking::Client::builder().timeout(Duration::from_secs(12))
            .user_agent("Invoicer-In-Update-Check").build().map_err(|_|fail)?
            .get(RELEASES).send().and_then(|r|r.error_for_status()).map_err(|_|fail)?
            .json::<Vec<Value>>().map_err(|_|fail)?;
        // Never run or follow URLs supplied by a release description.
        Ok(json!({"latest":latest(&version,&rows).map(|v|v.to_string())}))
    }).await.map_err(|e|e.to_string())?
}

#[tauri::command]
pub fn whatsapp_draft(message:String,phone:String)->Result<()> {
    if message.trim().is_empty() || message.len()>1500 ||
       (!phone.is_empty()&&(!(8..=15).contains(&phone.len())||!phone.bytes().all(|v|v.is_ascii_digit()))) {
        return Err("Use an international number or leave it blank. Keep the draft under 1,500 bytes.".into());
    }
    let dest=reqwest::Url::parse_with_params(&format!("https://wa.me/{phone}"),&[("text",message.as_str())])
        .map_err(|_|"Could not prepare WhatsApp.")?;
    open::that(dest.as_str()).map_err(|_|"Open WhatsApp and paste the message instead.".to_owned())
}

fn install(mut source:impl Read,path:&Path,pinned:bool)->Result<u64>{
    let mut temp=tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing model folder.")?)
        .map_err(|e|e.to_string())?;
    let mut hash=Sha256::new();
    let mut buffer=vec![0;64*1024];
    let mut size=0;
    let mut header=[0u8;8];
    source.read_exact(&mut header).map_err(|_|"Cannot read the GGUF header.")?;
    if &header[..4]!=b"GGUF"||!matches!(header[4..],[2|3,0,0,0]) {
        return Err("Choose a single GGUF v2 or v3 instruction model.".into());
    }
    let mut source=header.as_slice().chain(source);
    loop {
        let n=source.read(&mut buffer).map_err(|_|"Model transfer interrupted.")?;
        if n==0 {break;}
        size+=n as u64;
        if size>LIMIT{return Err("Choose a GGUF up to 512 MB.".into());}
        hash.update(&buffer[..n]);
        temp.write_all(&buffer[..n]).map_err(|e|e.to_string())?;
    }
    if pinned && format!("{:x}",hash.finalize())!=EXPECTED {return Err("Model verification failed. Your previous model is unchanged.".into());}
    if size<1024 {return Err("Incomplete GGUF file.".into());}
    temp.as_file().sync_all().map_err(|e|e.to_string())?;
    temp.persist(path).map_err(|e|e.to_string())?;
    Ok(size)
}

#[tauri::command]
pub async fn local_model(app:AppHandle,action:String)->Result<Value>{
    let path=app.path().app_local_data_dir().map_err(|e|e.to_string())?.join("assistant.gguf");
    tauri::async_runtime::spawn_blocking(move || {
        let _guard=WRITING.try_lock().map_err(|_|"Wait for the current model operation.")?;
        match action.as_str() {
            "info"=> Ok(json!({"size":fs::metadata(path).map(|v|v.len()).unwrap_or(0)})),
            "remove"=>{
                if path.exists(){fs::remove_file(path).map_err(|e|e.to_string())?;}
                Ok(json!({"size":0}))
            }
            "starter"=>{
                let res=reqwest::blocking::Client::builder().https_only(true).timeout(Duration::from_secs(2400))
                    .build().map_err(|e|e.to_string())?.get(STARTER).send()
                    .and_then(|r|r.error_for_status()).map_err(|_|"Could not download from Hugging Face. Try again or choose a local file.")?;
                let size=install(res,&path,true)?;
                Ok(json!({"size":size,"name":"SmolLM2 135M Instruct · Q4_K_M"}))
            }
            "choose"=>{
                let Some(selected)=app.dialog().file().add_filter("GGUF model",&["gguf"]).blocking_pick_file()
                    else{return Ok(Value::Null);};
                let selected=selected.into_path().map_err(|e|e.to_string())?;
                if !selected.is_file() || !selected.extension().and_then(|v|v.to_str()).is_some_and(|s|s.eq_ignore_ascii_case("gguf")){
                    return Err("Choose a local GGUF file.".into());
                }
                let source=File::open(&selected).map_err(|e|e.to_string())?;
                let size=install(source,&path,false)?;
                Ok(json!({"size":size,"name":selected.file_name().unwrap_or_default().to_string_lossy()}))
            }
            _=>Err("Unknown model action.".into())
        }
    }).await.map_err(|e|e.to_string())?
}

// Only the app's selected file may cross this IPC boundary. Avoid a very large
// JSON string or a full second copy in the Windows process.
#[tauri::command]
pub async fn model_block(app:AppHandle,offset:u64)->Result<tauri::ipc::Response>{
    let path=app.path().app_local_data_dir().map_err(|e|e.to_string())?.join("assistant.gguf");
    tauri::async_runtime::spawn_blocking(move || {
        let mut f=File::open(path).map_err(|_|"Choose a model in Settings.")?;
        let len=f.metadata().map_err(|e|e.to_string())?.len();
        if offset>=len || len>LIMIT {return Err("Invalid model block.".into());}
        f.seek(SeekFrom::Start(offset)).map_err(|e|e.to_string())?;
        let mut bytes=vec![0;(len-offset).min(2*1024*1024) as usize];
        f.read_exact(&mut bytes).map_err(|e|e.to_string())?;
        Ok(tauri::ipc::Response::new(bytes))
    }).await.map_err(|e|e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_published_newer_versions_in_the_right_channel_are_shown(){
        let r=json!([
          {"tag_name":"v0.1.0-beta.20","draft":false,"published_at":"today","prerelease":true},
          {"tag_name":"v9.0.1","draft":true,"published_at":"today","prerelease":false},
          {"tag_name":"v0.1.0-beta.9","draft":false,"published_at":"today","prerelease":true}
        ]);
        assert_eq!(latest(&Version::parse("0.1.0-beta.18").unwrap(),r.as_array().unwrap()).unwrap().to_string(),"0.1.0-beta.20");
        assert!(latest(&Version::parse("0.0.1").unwrap(),r.as_array().unwrap()).is_none());
    }
    #[test]
    fn malformed_and_unverified_models_do_not_replace_the_working_copy(){
        let dir=tempfile::tempdir().unwrap();
        let path=dir.path().join("test.gguf");
        let mut valid=b"GGUF\x03\0\0\0".to_vec();
        valid.resize(1500,0);
        install(&valid[..],&path,false).unwrap();
        assert!(install(&valid[..],&path,true).is_err());
        assert!(install(&b"nothing!"[..],&path,false).is_err());
        assert_eq!(fs::read(path).unwrap(),valid);
    }
}
