//! Operations run under DriveGate. Never hold the SQLite lock across network requests.
use super::*;
use crate::invoice::{date, field, fiscal_year};
use chrono::Local;
use rusqlite::Connection;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

fn meta(db: &Connection, key: &str) -> Result<String> {
    db.query_row("SELECT value FROM workspace_meta WHERE key=?1", [key], |r| r.get(0))
        .optional().map_err(store::error).map(Option::unwrap_or_default)
}

fn set(db: &Connection, key: &str, value: &str) -> Result<()> {
    db.execute("INSERT OR REPLACE INTO workspace_meta(key,value) VALUES(?1,?2)",
        params![key,value]).map_err(store::error)?;
    Ok(())
}

fn workspace(db: &Connection) -> Result<(String,String)> {
    let mut key = meta(db,"cloudId")?;
    if Uuid::parse_str(&key).is_err() {
        key = Uuid::new_v4().to_string();
        set(db,"cloudId",&key)?;
    }
    let settings = store::settings(db)?;
    let name = field(&settings["seller"],"name").replace(['/', '\\'], "-");
    Ok((key, if name.is_empty() { "Your business".into() } else { name.chars().take(70).collect() }))
}

pub fn info(db: &Connection) -> Result<Value> {
    let prefs = store::settings(db)?;
    let account = field(&prefs,"driveAccount");
    let mut info = db.query_row(
        "SELECT count(*) FILTER(WHERE u.status='Uploaded' AND u.account=?1),
         count(*) FILTER(WHERE u.status IN ('Queued','Retrying','Uploading') AND u.account=?1),
         count(*) FILTER(WHERE u.status IN ('Failed','Paused','Outdated') OR (u.invoice IS NOT NULL AND u.account IS NOT ?1)),
         count(*) FILTER(WHERE u.invoice IS NULL AND length(i.pdf)>0),
         count(*) FILTER(WHERE coalesce(length(i.pdf),0)=0),
         max(CASE WHEN u.status IN ('Failed','Retrying') AND u.account=?1 THEN u.message END)
         FROM invoices i LEFT JOIN uploads u ON u.invoice=i.id", [account], |r| Ok(json!({
            "uploaded":r.get::<_,i64>(0)?, "pending":r.get::<_,i64>(1)?,
            "failed":r.get::<_,i64>(2)?, "local":r.get::<_,i64>(3)?,
            "missing":r.get::<_,i64>(4)?, "issue":r.get::<_,Option<String>>(5)?
         }))).map_err(store::error)?;
    info["last"] = json!(meta(db,"driveLast")?);
    info["error"] = json!(meta(db,"driveError")?);
    Ok(info)
}

fn enqueue_missing(db: &Connection, account: &str) -> Result<usize> {
    db.execute("INSERT OR IGNORE INTO uploads(invoice,status,account)
        SELECT id,'Queued',?1 FROM invoices i WHERE length(pdf)>0
        AND NOT EXISTS (SELECT 1 FROM uploads u WHERE u.invoice=i.id)",[account]).map_err(store::error)
}

fn queue(db: &mut Connection, account: &str) -> Result<Value> {
    let tx = db.transaction().map_err(store::error)?;
    let missing: i64 = tx.query_row(
        "SELECT count(*) FROM invoices WHERE coalesce(length(pdf),0)=0",[],|r|r.get(0)).map_err(store::error)?;
    let added = enqueue_missing(&tx, account)?;
    let retried = tx.execute("UPDATE uploads SET status='Queued',attempts=0,next_at=0,message=NULL
        WHERE account=?1 AND status IN ('Outdated','Failed','Paused')
        AND invoice IN (SELECT id FROM invoices WHERE length(pdf)>0)",[account]).map_err(store::error)?;
    let other: i64 = tx.query_row("SELECT count(*) FROM uploads WHERE account IS NOT ?1",
        [account],|r|r.get(0)).map_err(store::error)?;
    tx.commit().map_err(store::error)?;
    Ok(json!({"queued":added+retried,"missing":missing,"other":other}))
}

fn files(client: &Client, token: &str, query: &str) -> Result<Vec<Value>> {
    let mut rows = Vec::new();
    let mut page = String::new();
    loop {
        let mut req = client.get(format!("{API}/files")).bearer_auth(token)
            .query(&[("q",query),("spaces","drive"),("pageSize","100"),
                ("fields","nextPageToken,files(id,name,createdTime,size,appProperties,shared,ownedByMe)")]);
        if !page.is_empty() { req = req.query(&[("pageToken",&page)]); }
        let data = json_body(google(req.send(),"Drive file list")?)?;
        rows.extend(data["files"].as_array().ok_or("Incomplete Drive file list.")?.iter().cloned());
        page = field(&data,"nextPageToken").into();
        if page.is_empty() { return Ok(rows); }
    }
}

// Only use app-created private folders. Never upload into a shared namesake.
fn folder(client: &Client, token: &str, parent: &str, key: &str, name: &str) -> Result<String> {
    if !valid_id(parent) || !valid_id(key) { return Err("Invalid Drive folder.".into()); }
    let query = format!("trashed=false and mimeType='application/vnd.google-apps.folder' and '{parent}' in parents and appProperties has {{ key='invoicerFolder' and value='{key}' }}");
    let list = files(client,token,&query)?;
    let data = if let Some(item) = list.first() {
        item.clone()
    } else {
        let body = json!({"name":name,"mimeType":"application/vnd.google-apps.folder",
            "parents":[parent],"appProperties":{"invoicerFolder":key}});
        json_body(google(client.post(format!("{API}/files")).bearer_auth(token)
            .query(&[("fields","id,shared,ownedByMe")]).json(&body).send(),"Create Drive folder")?)?
    };
    if data["shared"] != false || data["ownedByMe"] != true {
        return Err("Drive folder is shared or not yours. Make it private before uploading.".into());
    }
    let id = field(&data,"id");
    if !valid_id(id) { return Err("Missing Drive folder ID.".into()); }
    Ok(id.into())
}

fn period(day: &str) -> Result<(String,String)> {
    let issued = date(day)?;
    let year = fiscal_year(issued);
    Ok((format!("FY {year}-{}",year+1), issued.format("%m %B %Y").to_string()))
}

pub(super) fn invoice_folder(store: &Store, client: &Client, token: &str, day: &str) -> Result<String> {
    let (id,name) = workspace(&*store.lock()?)?;
    let (fy,month) = period(day)?;
    let root = folder(client,token,"root",&id,&format!("Invoicer In - {name}"))?;
    let year = folder(client,token,&root,&fy.replace(' ',"-"),&fy)?;
    folder(client,token,&year,&month.replace(' ',"-"),&month)
}

fn digest(path: &Path) -> Result<String> {
    let mut file = File::open(path).map_err(|e|e.to_string())?;
    let mut hash = Sha256::new();
    let mut part = [0u8;65536];
    loop {
        let n = file.read(&mut part).map_err(|e|e.to_string())?;
        if n == 0 { break; }
        hash.update(&part[..n]);
    }
    Ok(format!("{:x}",hash.finalize()))
}

fn snapshot(store: &Store, creds: &Credentials) -> Result<String> {
    let temp = tempfile::tempdir().map_err(|e|e.to_string())?;
    let path = temp.path().join("snapshot.sqlite");
    let (key,name) = {
        let db = store.lock()?;
        crate::expenses::guard_cloud_receipt_schema(&db)?;
        let business = workspace(&db)?;
        db.execute("VACUUM INTO ?1",[path.to_string_lossy().as_ref()]).map_err(store::error)?;
        business
    };
    // Back up invoice and workspace records, but never automatically upload receipt files.
    crate::expenses::exclude_receipts_from_cloud_snapshot(&path)?;
    let checksum = digest(&path)?;
    // Do not acquire cloud credentials or send anything until the copy is
    // verified as canonical and its receipt attachments have been removed.
    let client = client()?;
    let token = access(&client,creds)?;
    let root = folder(&client,&token,"root",&key,&format!("Invoicer In - {name}"))?;
    let parent = folder(&client,&token,&root,"backups","Workspace backups")?;
    let filename = format!("{} - {} - {}.sqlite",name,Local::now().format("%Y-%m-%d %H%M%S"),&key[..8]);
    let body = json!({"name":filename,"parents":[parent],"mimeType":"application/octet-stream",
        "appProperties":{"invoicerBackup":"v1","workspace":key,"checksum":checksum}});
    let file = File::open(&path).map_err(|e|e.to_string())?;
    let size = file.metadata().map_err(|e|e.to_string())?.len();
    let session = google(client.post(UPLOAD).bearer_auth(&token)
        .query(&[("uploadType","resumable"),("fields","id,sha256Checksum")])
        .header("X-Upload-Content-Type","application/octet-stream")
        .header("X-Upload-Content-Length",size).json(&body).send(),"Start Drive backup")?;
    let url = session.headers().get("Location").and_then(|h|h.to_str().ok())
        .and_then(|s|Url::parse(s).ok()).filter(|u|u.scheme()=="https" && u.host_str()==Some("www.googleapis.com")
            && u.path().starts_with("/upload/drive/") && u.port().is_none())
        .ok_or("Unexpected Google upload address.")?;
    let remote = json_body(google(client.put(url).bearer_auth(&token).timeout(Duration::from_secs(900))
        .header("Content-Type","application/octet-stream").header("Content-Length",size)
        .body(file).send(),"Upload workspace")?)?;
    if field(&remote,"sha256Checksum") != checksum {
        return Err("Drive did not confirm the backup checksum. Check backup history.".into());
    }
    let now = Local::now().to_rfc3339();
    let db = store.lock()?;
    set(&db,"driveLast",&now)?;
    set(&db,"driveError","")?;
    Ok(now)
}

fn backup(store: &Store, creds: &Credentials) -> Result<Value> {
    match snapshot(store,creds) {
        Ok(now)=>Ok(json!({"last":now})),
        Err(err)=>{
            let db = store.lock()?;
            set(&db,"driveError",&err)?;
            set(&db,"driveRetry",&(Utc::now().timestamp()+900).to_string())?;
            Err(err)
        }
    }
}

pub(super) fn daily(store: &Store, creds: &Credentials) -> Result<()> {
    {
        let db = store.lock()?;
        let settings = store::settings(&db)?;
        if field(&settings,"driveAccount") != creds.account { return Ok(()); }
        if settings["driveAuto"] == true { enqueue_missing(&db,&creds.account)?; }
        if settings["driveDaily"] != true
            || meta(&db,"driveLast")?.starts_with(&Local::now().date_naive().to_string())
            || meta(&db,"driveRetry")?.parse::<i64>().unwrap_or(0)>Utc::now().timestamp() {
            return Ok(());
        }
    }
    backup(store,creds)?;
    Ok(())
}

fn restore(store: &Store, client: &Client, token: &str, id: &str, safety: &Path) -> Result<Value> {
    if !valid_id(id) { return Err("Invalid backup ID.".into()); }
    let url = format!("{API}/files/{id}");
    let item = json_body(google(client.get(&url).bearer_auth(token)
        .query(&[("fields","appProperties,trashed,ownedByMe,shared,sha256Checksum")]).send(),"Verify backup")?)?;
    let props = &item["appProperties"];
    let expected = field(props,"checksum");
    if props["invoicerBackup"]!="v1" || expected.len()!=64 || field(&item,"sha256Checksum")!=expected
        || item["trashed"]!=false || item["ownedByMe"]!=true || item["shared"]!=false {
        return Err("Choose a private, intact Invoicer In backup in your own Drive.".into());
    }
    let temp = tempfile::tempdir().map_err(|e|e.to_string())?;
    let path = temp.path().join("recovery.sqlite");
    let mut response = google(client.get(url).bearer_auth(token).query(&[("alt","media")])
        .timeout(Duration::from_secs(900)).send(),"Download backup")?;
    let mut file = File::create(&path).map_err(|e|e.to_string())?;
    response.copy_to(&mut file).map_err(|_|"Incomplete backup download.")?;
    drop(file);
    if digest(&path)? != expected { return Err("Backup checksum failed. No changes made.".into()); }
    fs::create_dir_all(safety.parent().ok_or("Missing backup directory.")?).map_err(|e|e.to_string())?;
    store::restore_from(&mut *store.lock()?,&path,safety)?;
    Ok(json!({"safety":safety.to_string_lossy()}))
}

pub fn run(store: &Store, action: &str, id: &str, safety: &Path) -> Result<Value> {
    let creds = current_credentials(store)?;
    match action {
        "queue" => queue(&mut *store.lock()?,&creds.account),
        "backup" => backup(store,&creds),
        "history" => {
            let client = client()?;
            let token = access(&client,&creds)?;
            let mut items = files(&client,&token,
                "trashed=false and appProperties has { key='invoicerBackup' and value='v1' }")?;
            items.retain(|x|x["ownedByMe"]==true && x["shared"]==false && valid_id(field(x,"id")));
            items.sort_by(|a,b|field(b,"createdTime").cmp(field(a,"createdTime")));
            Ok(json!(items))
        },
        "restore" => {
            let client = client()?;
            restore(store,&client,&access(&client,&creds)?,id,safety)
        },
        _ => Err("Unknown backup action.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fiscal_folders() {
        assert_eq!(period("2026-03-31").unwrap(),("FY 2025-2026".into(),"03 March 2026".into()));
        assert_eq!(period("2026-04-01").unwrap(),("FY 2026-2027".into(),"04 April 2026".into()));
    }
    #[test]
    fn queue_is_repeatable_and_respects_accounts() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut db = store.lock().unwrap();
        db.execute_batch("INSERT INTO invoices(id,fy,number,day,data,total,pdf)
            VALUES ('a',2026,'a','2026-04-01','{}',1,x'11'),('b',2026,'b','2026-04-01','{}',1,NULL),
            ('c',2026,'c','2026-04-01','{}',1,x'11'),('d',2026,'d','2026-04-01','{}',1,x'11');
            INSERT INTO uploads(invoice,account,status) VALUES('c','other','Failed'),('d','mine','Uploaded');").unwrap();
        assert_eq!(enqueue_missing(&db,"mine").unwrap(),1);
        assert_eq!(enqueue_missing(&db,"mine").unwrap(),0);
        db.execute("UPDATE uploads SET status='Failed' WHERE invoice='a'",[]).unwrap();
        let r = queue(&mut db,"mine").unwrap();
        assert_eq!(r,json!({"queued":1,"missing":1,"other":1}));
        assert_eq!(queue(&mut db,"mine").unwrap()["queued"],0);
        store::set_settings(&db,&json!({"driveAccount":"mine"})).unwrap();
        let summary = info(&db).unwrap();
        assert_eq!(summary["uploaded"],1);
        assert_eq!(summary["failed"],1);
        assert_eq!(summary["pending"],1);
        assert_eq!(db.query_row("SELECT count(*) FROM uploads WHERE status='Queued'",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    }
}
