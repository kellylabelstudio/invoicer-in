//! Daily folder snapshots. A destination is chosen with a native dialog and
//! stored in the local profile index, never taken from a restored workspace.
use crate::{invoice::Result,profiles,store::{error,Store}};
use chrono::Local;
use rusqlite::{params,Connection,OpenFlags};
use serde_json::{json,Value};
use std::{fs,path::{Path,PathBuf},sync::Mutex};
use uuid::Uuid;

static BUSY:Mutex<()>=Mutex::new(());
fn io(e:std::io::Error)->String {format!("Backup folder error. {e}")}
fn index(root:&Path)->Result<Connection>{
    let db=Connection::open(root.join("profiles.sqlite")).map_err(error)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS destinations(
      profile TEXT PRIMARY KEY, directory TEXT NOT NULL, tag TEXT NOT NULL,
      success TEXT, local TEXT, failure TEXT
    );").map_err(error)?;
    Ok(db)
}

fn check(path:&Path)->Result<()> {
    let db=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(error)?;
    let health:String=db.query_row("PRAGMA quick_check",[],|r|r.get(0)).map_err(error)?;
    if health!="ok" {return Err("The backup failed its database check.".into());}
    let count:i64=db.query_row("SELECT count(*) FROM pragma_foreign_key_check",[],|r|r.get(0)).map_err(error)?;
    if count!=0 {return Err("The backup has inconsistent records.".into());}
    Ok(())
}

// Only rotate files in this private, randomly named series. Requests for manual
// backups via Help continue to create independent copies without rotation.
fn rotate(dir:&Path,tag:&str,max:usize) {
    let prefix=format!("Invoicer-{tag}-");
    let Ok(entries)=fs::read_dir(dir) else{return};
    let mut files:Vec<_>=entries.flatten().filter_map(|item|{
        let name=item.file_name().into_string().ok()?;
        let suffix=name.strip_prefix(&prefix)?.strip_suffix(".sqlite")?;
        if suffix.len()!=23||!suffix.bytes().all(|b|b.is_ascii_digit())||!item.file_type().ok()?.is_file(){
            return None;
        }
        Some(item.path())
    }).collect();
    files.sort();
    for file in files.iter().rev().skip(max) { let _=fs::remove_file(file); }
}

fn export(src:&Path,dir:&Path,local:&Path,tag:&str,idx:&Connection,id:&str)->Result<()> {
    fs::create_dir_all(local).map_err(io)?;
    let filename=format!("Invoicer-{tag}-{}.sqlite",Local::now().format("%Y%m%d%H%M%S%9f"));
    let path=local.join(&filename);
    let staging=tempfile::tempdir_in(local).map_err(io)?;
    let temp=staging.path().join("creating.sqlite");
    // Use a separate, read-only connection. Normal work can continue in WAL mode.
    let db=Connection::open_with_flags(src,OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(error)?;
    db.execute("VACUUM INTO ?1",[temp.to_string_lossy().as_ref()]).map_err(error)?;
    drop(db);
    check(&temp)?;
    fs::rename(&temp,&path).map_err(io)?;
    idx.execute("UPDATE destinations SET local=?2 WHERE profile=?1",params![id,Local::now().to_rfc3339()]).map_err(error)?;
    rotate(local,tag,3);
    if !dir.is_dir(){ return Err("The chosen folder is offline. A local recovery copy is available.".into()); }
    let mut output=tempfile::Builder::new().prefix("invoicer-").suffix(".partial").tempfile_in(dir).map_err(io)?;
    let mut file=fs::File::open(&path).map_err(io)?;
    let n=std::io::copy(&mut file,&mut output).map_err(io)?;
    output.as_file().sync_all().map_err(io)?;
    if n!=file.metadata().map_err(io)?.len(){return Err("The backup copy was incomplete.".into());}
    check(output.path())?;
    output.persist_noclobber(dir.join(filename)).map_err(|e|io(e.error))?;
    rotate(dir,tag,30);
    Ok(())
}

pub fn run(store:&Store,root:&Path,action:&str,chosen:Option<PathBuf>)->Result<Value>{
    let _guard=if action!="info" {Some(BUSY.try_lock().map_err(|_|"A folder backup is in progress.")?)}else{None};
    let (id,src,enabled)={
        let db=store.lock()?;
        let id=profiles::identifier(&db)?.to_owned();
        let path=PathBuf::from(db.path().ok_or("Missing business database.")?);
        let enabled:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM workspace_meta
                WHERE key='folderEnabled' AND value='yes')",[],|r|r.get(0)).map_err(error)?;
        (id,path,enabled)
    };
    if action=="tick"&&!enabled{return Ok(Value::Null);}
    let idx=index(root)?;
    let local=root.join("backups").join(&id).join("recovery");
    if let Some(folder)=chosen {
        if !folder.is_dir() || folder.starts_with(root){return Err("Choose a private folder outside the app data directory.".into());}
        let directory=folder.to_str().ok_or("Choose a different folder.")?;
        idx.execute("INSERT INTO destinations(profile,directory,tag) VALUES(?1,?2,?3)
           ON CONFLICT(profile) DO UPDATE SET directory=excluded.directory,
           success=NULL,failure=NULL", params![id,directory,Uuid::new_v4().simple().to_string()]).map_err(error)?;
    }
    let configured:bool=idx.query_row("SELECT EXISTS(SELECT 1 FROM destinations WHERE profile=?1)",[&id],
         |r|r.get(0)).map_err(error)?;
    if !configured {return Ok(json!({"enabled":false}));}
    let enabled=if matches!(action,"enable"|"pause") {
        let db=store.lock()?;
        if profiles::identifier(&db)?!=id {return Err("Reopen the selected business.".into());}
        if action=="enable" {
            db.execute("INSERT OR REPLACE INTO workspace_meta VALUES('folderEnabled','yes')",[]).map_err(error)?;
            true
        } else {
            db.execute("DELETE FROM workspace_meta WHERE key='folderEnabled'",[]).map_err(error)?;
            false
        }
    } else {enabled};
    let (dir,tag,last,previous):(String,String,Option<String>,Option<String>)=idx.query_row(
        "SELECT directory,tag,success,failure FROM destinations WHERE profile=?1",[&id],
        |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(error)?;
    let day=Local::now().date_naive().to_string();
    let due=enabled && (previous.is_some()||!last.as_deref().is_some_and(|d|d.starts_with(&day)));
    if action=="now" || (matches!(action,"tick"|"enable") && due) {
        match export(&src,Path::new(&dir),&local,&tag,&idx,&id) {
            Ok(())=>{idx.execute("UPDATE destinations SET success=?2,failure=NULL WHERE profile=?1",
                         params![id,Local::now().to_rfc3339()]).map_err(error)?;}
            Err(msg)=>{idx.execute("UPDATE destinations SET failure=?2 WHERE profile=?1",params![id,msg]).map_err(error)?;}
        }
    }
    idx.query_row("SELECT success,local,failure FROM destinations WHERE profile=?1",[&id],|r| Ok(json!({
        "directory":dir,"enabled":enabled,"last":r.get::<_,Option<String>>(0)?,
        "local":r.get::<_,Option<String>>(1)?,"failure":r.get::<_,Option<String>>(2)?,
        "recovery":local.to_string_lossy()
    }))).map_err(error)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn daily_copies_survive_folder_failures_and_do_not_follow_other_profiles(){
        let root=tempfile::tempdir().unwrap();
        let path=root.path();
        let store=profiles::open(path).unwrap();
        let dest=tempfile::tempdir().unwrap();
        let dir=dest.path().join("copies");
        fs::create_dir(&dir).unwrap();
        let first=run(&store,path,"enable",Some(dir.clone())).unwrap();
        assert!(first["last"].is_string(),"{first}");
        assert!(first["failure"].is_null());
        assert_eq!(run(&store,path,"tick",None).unwrap()["last"],first["last"]);
        assert_eq!(fs::read_dir(&dir).unwrap().count(),1);
        let moved=dest.path().join("moved");
        fs::rename(&dir,&moved).unwrap();
        let offline=run(&store,path,"now",None).unwrap();
        assert!(offline["failure"].is_string());
        assert!(offline["local"].is_string());
        fs::rename(&moved,&dir).unwrap();
        let retry=run(&store,path,"tick",None).unwrap();
        assert!(retry["failure"].is_null());
        assert_eq!(fs::read_dir(&dir).unwrap().count(),2);
        run(&store,path,"pause",None).unwrap();
        assert!(run(&store,path,"tick",None).unwrap().is_null());
        profiles::switch(path,&mut *store.lock().unwrap(),None,Some("Fictional".to_owned())).unwrap();
        assert!(run(&store,path,"info",None).unwrap()["directory"].is_null());
    }
    #[test]
    fn rotation_only_removes_older_files_from_this_series(){
        let dir=tempfile::tempdir().unwrap();
        for i in 0..35 {
            fs::write(dir.path().join(format!("Invoicer-test-{i:023}.sqlite")),b"demo").unwrap();
        }
        fs::write(dir.path().join("manual.sqlite"),b"keep").unwrap();
        rotate(dir.path(),"test",30);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(),31);
        assert!(dir.path().join("manual.sqlite").exists());
    }
}
