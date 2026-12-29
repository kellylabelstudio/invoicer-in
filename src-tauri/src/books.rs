//! Per-business cash movements, vendor directory and private expense files.
use crate::{expenses, invoice::Result, report, store::error};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use uuid::Uuid;

// The register groups receipts by invoice date. Cash flow must instead include
// payments on earlier invoices and must never count TDS as money received.
pub fn cash_flow(db: &Connection, from: &str, to: &str) -> Result<Vec<Value>> {
    report::check_range(from, to)?;
    let mut query = db.prepare(
        "SELECT day,amount,1 AS incoming,'' AS category FROM payments WHERE day BETWEEN ?1 AND ?2
         UNION ALL
         SELECT day,amount,0,category FROM expenses WHERE day BETWEEN ?1 AND ?2
         ORDER BY day"
    ).map_err(error)?;
    let rows = query.query_map(params![from, to], |row| Ok(json!({
        "day":row.get::<_,String>(0)?, "paise":row.get::<_,i64>(1)?,
        "incoming":row.get::<_,bool>(2)?, "category":row.get::<_,String>(3)?
    }))).map_err(error)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(error)
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
pub struct Vendor {
    id: String,
    revision: u32,
    name: String,
    contact: String,
    phone: String,
    email: String,
    gstin: String,
    address: String,
    category: String,
    method: String,
    archived: bool,
}

fn valid_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|key| key.to_string() == id)
}

impl Vendor {
    fn validate(&self) -> Result<()> {
        if !valid_id(&self.id) || self.name.trim().is_empty() {
            return Err("Enter a vendor name.".into());
        }
        for (value, limit) in [
            (&self.name,120), (&self.contact,100), (&self.phone,40), (&self.email,150),
            (&self.gstin,15), (&self.address,500), (&self.category,60),
        ] {
            if value.chars().count() > limit || value.contains('\0') {
                return Err("Check the length of the vendor details.".into());
            }
        }
        if !self.gstin.is_empty() && (self.gstin.len()!=15 ||
            !self.gstin.bytes().all(|c| c.is_ascii_alphanumeric())) {
            return Err("Enter a 15-character GSTIN or leave it blank.".into());
        }
        if !self.method.is_empty() && !expenses::valid_method(&self.method) {
            return Err("Choose a valid payment method.".into());
        }
        Ok(())
    }
}

pub fn vendors(db: &Connection) -> Result<Vec<Vendor>> {
    let mut stmt = db.prepare("SELECT id,name,data,revision FROM vendors ORDER BY name").map_err(error)?;
    let mut rows = stmt.query([]).map_err(error)?;
    let mut entries = Vec::new();
    while let Some(row) = rows.next().map_err(error)? {
        let v: Vendor = serde_json::from_str(&row.get::<_,String>(2).map_err(error)?)
            .map_err(|_|"Cannot read the vendor record.")?;
        v.validate()?;
        if v.id != row.get::<_,String>(0).map_err(error)? ||
           v.name != row.get::<_,String>(1).map_err(error)? ||
           v.revision == 0 || v.revision != row.get::<_,u32>(3).map_err(error)? {
            return Err("Inconsistent vendor record.".into());
        }
        entries.push(v);
    }
    Ok(entries)
}

pub fn save_vendor(db: &Connection, mut vendor: Vendor) -> Result<Vendor> {
    for field in [&mut vendor.name, &mut vendor.contact, &mut vendor.email, &mut vendor.phone,
                  &mut vendor.address, &mut vendor.category, &mut vendor.gstin] {
        *field = field.trim().to_owned();
    }
    vendor.gstin.make_ascii_uppercase();
    vendor.validate()?;
    let old = vendor.revision;
    vendor.revision = old.checked_add(1).ok_or("Reopen the vendor record.")?;
    let data = serde_json::to_string(&vendor).map_err(|e| e.to_string())?;
    let changed = if old == 0 {
        db.execute("INSERT INTO vendors(id,name,data,revision) VALUES(?1,?2,?3,1)",
                   params![vendor.id, vendor.name, data])
    } else {
        db.execute("UPDATE vendors SET name=?2,data=?3,revision=revision+1 WHERE id=?1 AND revision=?4",
                   params![vendor.id, vendor.name, data, old])
    }.map_err(|e| {
        if e.sqlite_error_code() == Some(rusqlite::ErrorCode::ConstraintViolation) {
            "This vendor already exists. Check both active and archived vendors.".to_owned()
        } else { error(e) }
    })?;
    if changed != 1 { return Err("The vendor has changed. Reopen Vendors and try again.".into()); }
    Ok(vendor)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Upload {
    name: String,
    data: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
pub struct Related {
    vendor_id: Option<String>,
    add: Vec<Upload>,
    remove: Vec<String>,
}

const FILE_MAX: usize = 5 * 1024 * 1024;
const LIMIT: &str = "Attach up to 5 files, 5 MB each and 10 MB in total per expense.";

fn format_of(name: &str, data: &[u8]) -> Result<&'static str> {
    if data.len() > FILE_MAX { return Err(LIMIT.into()); }
    if name.chars().count() > 180 || name.chars().any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c)) {
        return Err("Choose a shorter, valid receipt file name.".into());
    }
    match name.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "pdf" if data.starts_with(b"%PDF-") => Ok("pdf"),
        "png" if data.starts_with(b"\x89PNG\r\n\x1a\n") => Ok("png"),
        "jpg" | "jpeg" if data.starts_with(b"\xff\xd8\xff") => Ok("jpg"),
        _ => Err("Choose a PDF, PNG or JPEG receipt with the matching extension.".into()),
    }
}

pub fn file(db: &Connection, expense: &str, id: &str) -> Result<(&'static str, Vec<u8>)> {
    let (name, data): (String, Vec<u8>) = db.query_row(
        "SELECT name,data FROM expense_files WHERE expense=?1 AND id=?2 AND length(data)<=5242880",
        params![expense,id], |row| Ok((row.get(0)?, row.get(1)?))
    ).optional().map_err(error)?.ok_or("Receipt unavailable. Reopen the expense.")?;
    Ok((format_of(&name, &data)?, data))
}

// Never load the binary attachments just to display a register or export a report.
fn enrich(db: &Connection, entries: Vec<expenses::Expense>, only: Option<&str>) -> Result<Vec<Value>> {
    let mut index = HashMap::new();
    let mut results = Vec::new();
    for entry in entries {
        index.insert(entry.id.clone(), results.len());
        let mut value = json!(entry);
        value["attachments"] = json!([]);
        value["vendorId"] = Value::Null;
        results.push(value);
    }
    let filter = if only.is_some() { " WHERE expense=?1" } else { "" };
    let args = rusqlite::params_from_iter(only);
    let mut links = db.prepare(&format!("SELECT expense,vendor FROM expense_vendors{filter}")).map_err(error)?;
    let mut rows = links.query(args).map_err(error)?;
    while let Some(row) = rows.next().map_err(error)? {
        let key: String = row.get(0).map_err(error)?;
        let i = *index.get(&key).ok_or("Unknown expense in vendor history.")?;
        results[i]["vendorId"] = json!(row.get::<_,String>(1).map_err(error)?);
    }
    let mut files = db.prepare(&format!(
        "SELECT expense,id,name,length(data) FROM expense_files{filter} ORDER BY rowid"
    )).map_err(error)?;
    let mut rows = files.query(rusqlite::params_from_iter(only)).map_err(error)?;
    while let Some(row) = rows.next().map_err(error)? {
        let key: String = row.get(0).map_err(error)?;
        let i = *index.get(&key).ok_or("Unknown expense for receipt.")?;
        results[i]["attachments"].as_array_mut().ok_or("Invalid receipts.")?.push(json!({
            "id": row.get::<_,String>(1).map_err(error)?, "name": row.get::<_,String>(2).map_err(error)?,
            "size": row.get::<_,i64>(3).map_err(error)?
        }));
    }
    Ok(results)
}

pub fn register(db: &Connection) -> Result<Vec<Value>> {
    enrich(db, expenses::list(db)?, None)
}

fn check_limits(db: &Connection, id: &str) -> Result<()> {
    let (count,size): (i64,i64) = db.query_row(
        "SELECT COUNT(*),COALESCE(SUM(length(data)),0) FROM expense_files WHERE expense=?1",
        [id], |row| Ok((row.get(0)?,row.get(1)?))
    ).map_err(error)?;
    if count>5 || size>10*1024*1024 { return Err(LIMIT.into()); }
    Ok(())
}

pub fn validate_backup(db: &Connection) -> Result<()> {
    vendors(db)?;
    let entries = register(db)?;
    let mut stmt = db.prepare("SELECT id,name,substr(data,1,8),length(data) FROM expense_files").map_err(error)?;
    let mut rows = stmt.query([]).map_err(error)?;
    while let Some(row) = rows.next().map_err(error)? {
        if !valid_id(&row.get::<_,String>(0).map_err(error)?) { return Err("Invalid receipt ID.".into()); }
        if row.get::<_,i64>(3).map_err(error)? > FILE_MAX as i64 { return Err(LIMIT.into()); }
        format_of(&row.get::<_,String>(1).map_err(error)?, &row.get::<_,Vec<u8>>(2).map_err(error)?)?;
    }
    for entry in entries {
        if entry["attachments"][0].is_object() {
            check_limits(db, entry["id"].as_str().ok_or("Invalid expense ID.")?)?;
        }
    }
    Ok(())
}

// A failed file or vendor change rolls back the expense and its revision too.
pub fn save(db: &mut Connection, mut entry: expenses::Expense, related: Related) -> Result<Value> {
    if related.add.len()>5 || related.remove.len()>5 { return Err(LIMIT.into()); }
    let tx = db.transaction().map_err(error)?;
    let id = entry.id.clone();
    let existing: Option<String> = tx.query_row(
        "SELECT vendor FROM expense_vendors WHERE expense=?1", [&id], |r| r.get(0)
    ).optional().map_err(error)?;
    if let Some(vendor) = &related.vendor_id {
        if existing.as_ref() != Some(vendor) {
            entry.payee = tx.query_row(
                "SELECT name FROM vendors WHERE id=?1 AND json_extract(data,'$.archived')=0",
                [vendor], |row| row.get(0)
            ).optional().map_err(error)?.ok_or("Choose an active vendor.")?;
        } else {
            // Keep the original name on old bills after the directory is edited.
            entry.payee = tx.query_row("SELECT payee FROM expenses WHERE id=?1", [&id],
                                       |row| row.get(0)).map_err(error)?;
        }
    }
    let saved = expenses::save(&tx, entry)?;
    if existing != related.vendor_id {
        tx.execute("DELETE FROM expense_vendors WHERE expense=?1", [&id]).map_err(error)?;
        if let Some(vendor) = &related.vendor_id {
            tx.execute("INSERT INTO expense_vendors(expense,vendor) VALUES(?1,?2)", params![id,vendor]).map_err(error)?;
        }
    }
    for key in related.remove {
        if tx.execute("DELETE FROM expense_files WHERE expense=?1 AND id=?2", params![id,key]).map_err(error)? != 1 {
            return Err("Receipt no longer available. Reopen the expense.".into());
        }
    }
    for upload in related.add {
        if upload.data.len()>7_000_000 { return Err(LIMIT.into()); }
        let bytes=STANDARD.decode(upload.data).map_err(|_| "Cannot read the receipt.")?;
        format_of(&upload.name, &bytes)?;
        tx.execute("INSERT INTO expense_files(id,expense,name,data) VALUES(?1,?2,?3,?4)",
                   params![Uuid::new_v4().to_string(),id,upload.name,bytes]).map_err(error)?;
    }
    check_limits(&tx, &id)?;
    let result = enrich(&tx, vec![saved], Some(&id))?.pop().ok_or("Missing expense.")?;
    tx.commit().map_err(error)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{self,Store};
    use std::path::Path;

    fn book() -> Store {
        Store::open(Path::new(":memory:")).unwrap()
    }

    fn vendor() -> Vendor {
        serde_json::from_value(json!({
            "id":Uuid::new_v4().to_string(), "revision":0, "name":"  Demo Fuel  ",
            "contact":"Demo", "address":"", "phone":"", "email":"", "gstin":"",
            "archived":false, "category":"Fuel", "method":"Card"
        })).unwrap()
    }

    fn entry() -> expenses::Expense {
        serde_json::from_value(json!({
            "id":Uuid::new_v4().to_string(), "revision":0, "day":"2025-02-01",
            "payee":"One-off", "category":"Fuel", "paise":12345, "method":"Cash",
            "notes":"Example trip", "reference":"Demo only"
        })).unwrap()
    }

    fn with_vendor(id: &str) -> Related {
        Related { vendor_id:Some(id.into()), ..Default::default() }
    }

    fn upload(name: &str, bytes: &[u8]) -> Upload {
        Upload { name:name.into(), data:STANDARD.encode(bytes) }
    }

    #[test]
    fn cash_uses_actual_dates_including_earlier_invoices_and_excludes_tds() {
        let workspace=book();
        let mut db=workspace.lock().unwrap();
        db.execute("INSERT INTO invoices(id,fy,number,day,total,data) VALUES('A',2024,'A','2025-01-02',11000,'{}')",[]).unwrap();
        for (id,day) in [("a","2025-01-31"),("b","2025-02-28"),("c","2025-03-01")] {
            db.execute("INSERT INTO payments VALUES(?1,'A',1003,?2,?3)",
                       params![id,day,json!({"tdsPaise":20}).to_string()]).unwrap();
        }
        save(&mut db,entry(),Related::default()).unwrap();
        let rows=cash_flow(&db,"2025-02-01","2025-02-28").unwrap();
        assert_eq!(rows, vec![
            json!({"day":"2025-02-01","incoming":false,"paise":12345,"category":"Fuel"}),
            json!({"day":"2025-02-28","incoming":true,"paise":1003,"category":""})
        ]);
        assert!(cash_flow(&db,"2025-02-29","2025-03-01").is_err());
        assert!(cash_flow(&db,"2025-03-01","2025-02-01").is_err());
    }

    #[test]
    fn vendors_preserve_prior_payees_and_block_stale_or_archived_selections() {
        let workspace=book();
        let mut db=workspace.lock().unwrap();
        let v=save_vendor(&db,vendor()).unwrap();
        assert_eq!(v.name,"Demo Fuel");
        assert!(save_vendor(&db,Vendor{name:"demo fuel".into(),..vendor()}).is_err());
        assert!(save_vendor(&db,Vendor{gstin:"invalid".into(),..vendor()}).is_err());
        let initial=save(&mut db,entry(),Related::default()).unwrap();
        assert!(initial["vendorId"].is_null());
        let old=expenses::list(&db).unwrap().remove(0);
        let changed=save(&mut db,old.clone(),with_vendor(&v.id)).unwrap();
        assert_eq!(changed["payee"],"Demo Fuel");
        assert!(save(&mut db,old,Related::default()).is_err());
        let archived=save_vendor(&db,Vendor{archived:true,name:"Renamed".into(),..v.clone()}).unwrap();
        assert!(save_vendor(&db,v.clone()).is_err());
        assert!(save(&mut db,entry(),with_vendor(&v.id)).is_err());
        let edited=expenses::list(&db).unwrap().remove(0);
        assert_eq!(save(&mut db,edited,with_vendor(&v.id)).unwrap()["payee"],"Demo Fuel");
        save_vendor(&db,Vendor{archived:false,..archived}).unwrap();
        assert_eq!(save(&mut db,entry(),with_vendor(&v.id)).unwrap()["payee"],"Renamed");
        assert_eq!(register(&db).unwrap().len(),2);
    }

    #[test]
    fn recycle_preserves_files_vendor_and_revision_and_rejects_stale_deletes() {
        use crate::history;
        let workspace=book();
        let mut db=workspace.lock().unwrap();
        let v=save_vendor(&db,vendor()).unwrap();
        let payment=entry();
        let data=b"%PDF-1.7 example";
        let saved=save(&mut db,payment.clone(),Related{
            add:vec![upload("original.pdf",data)],..with_vendor(&v.id)
        }).unwrap();
        let key=saved["attachments"][0]["id"].as_str().unwrap();
        assert!(history::remove(&mut db,"Expense",&payment.id,"",5).is_err());
        assert!(history::list(&db,true,None).unwrap().is_empty());
        history::remove(&mut db,"Expense",&payment.id,"",1).unwrap();
        assert!(register(&db).unwrap().is_empty());
        let bin=history::list(&db,true,None).unwrap();
        assert_eq!(bin[0]["files"],1);
        let seq=bin[0]["seq"].as_i64().unwrap();
        history::recover(&mut db,seq).unwrap();
        assert!(history::recover(&mut db,seq).is_err());
        assert_eq!(register(&db).unwrap()[0]["vendorId"],v.id);
        assert_eq!(register(&db).unwrap()[0]["revision"],2);
        assert_eq!(file(&db,&payment.id,key).unwrap().1,data.to_vec());
        assert!(history::list(&db,true,None).unwrap().is_empty());
        assert_eq!(history::list(&db,false,None).unwrap()[0]["verb"],"Restored");
    }

    #[test]
    fn file_changes_are_atomic_scoped_and_removed_with_expense() {
        let workspace=book();
        let mut db=workspace.lock().unwrap();
        let payment=entry();
        let first=save(&mut db,payment.clone(),Related{
            add:vec![upload("a.PDF",b"%PDF-1.7 example")],..Default::default()
        }).unwrap();
        let key=first["attachments"][0]["id"].as_str().unwrap();
        assert!(first["attachments"][0].get("data").is_none());
        assert!(file(&db,"another",key).is_err());
        let current=expenses::list(&db).unwrap().remove(0);
        assert!(save(&mut db,current.clone(),Related{
            add:vec![upload("wrong.jpg",b"%PDF-test")], remove:vec![key.into()],..Default::default()
        }).is_err());
        assert_eq!(register(&db).unwrap(),vec![first.clone()]);
        assert!(save(&mut db,entry(),Related{remove:vec![key.into()],..Default::default()}).is_err());
        assert!(save(&mut db,current.clone(),Related{
            add:(0..5).map(|_|upload("a.jpg",b"\xff\xd8\xff")).collect(),..Default::default()
        }).is_err());
        assert!(format_of("bad.pdf.exe",b"%PDF-").is_err());
        assert!(format_of("../bad.pdf",b"%PDF-").is_err());
        assert!(format_of("bad.pdf",&vec![0;FILE_MAX+1]).is_err());
        assert_eq!(file(&db,&payment.id,key).unwrap().1,b"%PDF-1.7 example".to_vec());
        let next=save(&mut db,current,Related{
            add:vec![upload("photo.jpeg",b"\xff\xd8\xff")], remove:vec![key.into()],..Default::default()
        }).unwrap();
        assert!(file(&db,&payment.id,key).is_err());
        let second=next["attachments"][0]["id"].as_str().unwrap();
        assert_eq!(file(&db,&payment.id,second).unwrap().0,"jpg");
        expenses::delete(&db,&payment.id,2).unwrap();
        assert!(file(&db,&payment.id,second).is_err());
        assert!(register(&db).unwrap().is_empty());
    }

    #[test]
    fn full_backup_includes_receipts_and_vendor_links_and_invalid_restore_is_safe() {
        let dir=tempfile::tempdir().unwrap();
        let backup=dir.path().join("sample.sqlite");
        let safety=dir.path().join("safety.sqlite");
        let source=book();
        let target=book();
        let mut a=source.lock().unwrap();
        let mut b=target.lock().unwrap();
        let v=save_vendor(&a,vendor()).unwrap();
        let payment=entry();
        let data=b"\x89PNG\r\n\x1a\nExample";
        let saved=save(&mut a,payment.clone(),Related{
            add:vec![upload("test.png",data)],..with_vendor(&v.id)
        }).unwrap();
        let key=saved["attachments"][0]["id"].as_str().unwrap();
        store::backup_to(&a,&backup).unwrap();
        assert!(register(&b).unwrap().is_empty());
        assert!(vendors(&b).unwrap().is_empty());
        assert!(file(&b,&payment.id,key).is_err());
        store::restore_from(&mut b,&backup,&safety).unwrap();
        assert_eq!(register(&b).unwrap(),vec![saved.clone()]);
        assert_eq!(vendors(&b).unwrap()[0].name,v.name);
        assert_eq!(file(&b,&payment.id,key).unwrap().1,data.to_vec());
        let broken=Connection::open(&backup).unwrap();
        broken.execute("UPDATE expense_files SET data=x'ff'",[]).unwrap();
        drop(broken);
        let second=dir.path().join("second.sqlite");
        assert!(store::restore_from(&mut b,&backup,&second).is_err());
        assert!(!second.exists());
        assert_eq!(file(&b,&payment.id,key).unwrap().1,data.to_vec());
    }
}
