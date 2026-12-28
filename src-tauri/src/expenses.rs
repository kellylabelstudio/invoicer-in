//! Money already paid out by the active business. Only customer receipts
//! belong in payments, where each row settles part of a sales invoice.
use crate::invoice::{date, Result};
use crate::store::error;
use chrono::Local;
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use std::{fs::{self, File}, io::Read, path::Path};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Expense {
    id: String,
    day: String,
    payee: String,
    category: String,
    paise: i64,
    method: String,
    reference: String,
    notes: String,
    revision: u32,
    #[serde(default, rename = "vendorId")]
    vendor_id: Option<String>,
}

const STALE: &str = "This expense has changed or was removed. Reopen Expenses and check the record.";

impl Expense {
    fn validate(&self) -> Result<()> {
        if !Uuid::parse_str(&self.id).is_ok_and(|id| id.to_string() == self.id) {
            return Err("Invalid expense ID.".into());
        }
        if self.vendor_id.as_ref().is_some_and(|id| !valid_id(id)) {
            return Err("Choose a valid vendor.".into());
        }
        let day = date(&self.day).map_err(|_| "Enter a valid payment date.")?;
        if self.day.len() != 10 || day.to_string() != self.day || self.day.starts_with("0000") {
            return Err("Enter a valid payment date.".into());
        }
        if !(1..=100_000_000_000_000).contains(&self.paise) {
            return Err("Enter a positive expense amount within the supported range.".into());
        }
        if !matches!(self.method.as_str(), "Cash" | "UPI" | "Bank transfer" | "Card" | "Cheque" | "Other") {
            return Err("Choose how the expense was paid.".into());
        }
        for (label, text, limit, required) in [
            ("payee", &self.payee, 120, true),
            ("category", &self.category, 60, true),
            ("reference", &self.reference, 120, false),
            ("notes", &self.notes, 500, false),
        ] {
            if required && text.trim().is_empty() {
                return Err(format!("Enter the {label}."));
            }
            if text.chars().count() > limit || text.contains('\0') {
                return Err(format!("Check the {label} and use at most {limit} characters."));
            }
        }
        Ok(())
    }
}

pub fn list(db: &Connection) -> Result<Vec<Expense>> {
    let mut stmt = db.prepare(
        "SELECT id,day,payee,category,amount,method,reference,notes,revision,vendor_id
         FROM expenses ORDER BY day DESC, rowid DESC"
    ).map_err(error)?;
    let rows = stmt.query_map([], |row| Ok(Expense {
        id: row.get(0)?, day: row.get(1)?, payee: row.get(2)?, category: row.get(3)?,
        paise: row.get(4)?, method: row.get(5)?, reference: row.get(6)?,
        notes: row.get(7)?, revision: row.get(8)?, vendor_id: row.get(9)?,
    })).map_err(error)?;
    rows.map(|row| {
        let entry = row.map_err(error)?;
        entry.validate()?;
        if entry.revision == 0 {
            return Err("Invalid expense revision.".into());
        }
        Ok(entry)
    }).collect()
}

pub fn save(db: &Connection, mut entry: Expense) -> Result<Expense> {
    entry.payee = entry.payee.trim().to_owned();
    entry.category = entry.category.trim().to_owned();
    entry.reference = entry.reference.trim().to_owned();
    entry.notes = entry.notes.trim().to_owned();
    entry.validate()?;
    let next_revision = entry.revision.checked_add(1).ok_or(STALE)?;
    if let Some(id) = &entry.vendor_id {
        let active: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM vendors WHERE id=?1 AND archived=0)", [id],
            |row| row.get(0)).map_err(error)?;
        let unchanged: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM expenses WHERE id=?1 AND vendor_id=?2)",
            params![entry.id,id], |row| row.get(0)).map_err(error)?;
        if !active && !unchanged {
            return Err("Choose an active vendor or leave the vendor field empty.".into());
        }
    }
    if entry.day > Local::now().date_naive().to_string() {
        return Err("Record an expense only after the payment has been made.".into());
    }
    // A form keeps one UUID across retries. A second submit cannot insert
    // another row, and editing an expense cannot recreate a removed record.
    let updated = if entry.revision == 0 {
        db.execute(
            "INSERT INTO expenses (id,day,payee,category,amount,method,reference,notes,revision,vendor_id)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,1,?9) ON CONFLICT(id) DO NOTHING",
            params![entry.id, entry.day, entry.payee, entry.category, entry.paise,
                    entry.method, entry.reference, entry.notes, entry.vendor_id],
        )
    } else {
        db.execute(
            "UPDATE expenses SET day=?2,payee=?3,category=?4,amount=?5,method=?6,
             reference=?7,notes=?8,revision=revision+1,vendor_id=?10 WHERE id=?1 AND revision=?9",
            params![entry.id, entry.day, entry.payee, entry.category, entry.paise,
                    entry.method, entry.reference, entry.notes, entry.revision, entry.vendor_id],
        )
    }.map_err(error)?;
    if updated != 1 {
        return Err(STALE.into());
    }
    entry.revision = next_revision;
    Ok(entry)
}

pub fn delete(db: &Connection, id: &str, revision: u32) -> Result<()> {
    if db.execute("DELETE FROM expenses WHERE id=?1 AND revision=?2",
                  params![id, revision]).map_err(error)? != 1 {
        return Err(STALE.into());
    }
    Ok(())
}


fn valid_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id)
}

const MAX_RECEIPT_BYTES: usize = 10 * 1024 * 1024;
const MAX_RECEIPTS: i64 = 5;

pub fn initialize(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS vendors (
             id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, contact TEXT NOT NULL,
             phone TEXT NOT NULL, email TEXT NOT NULL, notes TEXT NOT NULL,
             archived INTEGER NOT NULL CHECK(archived IN (0,1)),
             revision INTEGER NOT NULL CHECK(revision>0)
         ) STRICT;"
    ).map_err(error)?;
    let has_vendor_id: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('expenses') WHERE name='vendor_id')",
        [], |row| row.get(0)
    ).map_err(error)?;
    if !has_vendor_id {
        db.execute_batch(
            "ALTER TABLE expenses ADD COLUMN vendor_id TEXT REFERENCES vendors(id) ON DELETE RESTRICT;"
        ).map_err(error)?;
    }
    db.execute_batch(
        "CREATE INDEX IF NOT EXISTS expenses_vendor ON expenses(vendor_id);
         CREATE TABLE IF NOT EXISTS expense_receipts (
             id TEXT PRIMARY KEY NOT NULL,
             expense_id TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
             name TEXT NOT NULL, mime TEXT NOT NULL, sha256 TEXT NOT NULL,
             bytes BLOB NOT NULL CHECK(length(bytes)>0 AND length(bytes)<=10485760),
             UNIQUE(expense_id, sha256)
         ) STRICT;"
    ).map_err(error)?;
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Vendor {
    pub id: String,
    pub name: String,
    pub contact: String,
    pub phone: String,
    pub email: String,
    pub notes: String,
    pub archived: bool,
    pub revision: u32,
}

const STALE_VENDOR: &str = "This vendor has changed. Reopen Vendors and check the record.";

impl Vendor {
    fn validate(&self) -> Result<()> {
        if !valid_id(&self.id) {
            return Err("Invalid vendor ID.".into());
        }
        for (label, text, limit, required) in [
            ("name", &self.name, 120, true),
            ("contact", &self.contact, 120, false),
            ("phone", &self.phone, 60, false),
            ("email", &self.email, 254, false),
            ("notes", &self.notes, 500, false),
        ] {
            if required && text.trim().is_empty() {
                return Err(format!("Enter the vendor {label}."));
            }
            if text.chars().count() > limit || text.contains('\0') {
                return Err(format!("Check the vendor {label} and use at most {limit} characters."));
            }
        }
        Ok(())
    }
}

pub fn list_vendors(db: &Connection) -> Result<Vec<Vendor>> {
    let mut stmt = db.prepare(
        "SELECT id,name,contact,phone,email,notes,archived,revision
         FROM vendors ORDER BY archived, name COLLATE NOCASE, id"
    ).map_err(error)?;
    let rows = stmt.query_map([], |row| Ok(Vendor {
        id: row.get(0)?, name: row.get(1)?, contact: row.get(2)?, phone: row.get(3)?,
        email: row.get(4)?, notes: row.get(5)?, archived: row.get(6)?, revision: row.get(7)?,
    })).map_err(error)?;
    rows.map(|row| {
        let vendor = row.map_err(error)?;
        vendor.validate()?;
        if vendor.revision == 0 { return Err("Invalid vendor revision.".into()); }
        Ok(vendor)
    }).collect()
}

pub fn save_vendor(db: &Connection, mut value: Vendor) -> Result<Vendor> {
    value.name = value.name.trim().to_owned();
    value.contact = value.contact.trim().to_owned();
    value.phone = value.phone.trim().to_owned();
    value.email = value.email.trim().to_owned();
    value.notes = value.notes.trim().to_owned();
    value.validate()?;
    let next = value.revision.checked_add(1).ok_or(STALE_VENDOR)?;
    let updated = if value.revision == 0 {
        db.execute(
            "INSERT INTO vendors(id,name,contact,phone,email,notes,archived,revision)
             VALUES(?1,?2,?3,?4,?5,?6,?7,1) ON CONFLICT(id) DO NOTHING",
            params![value.id,value.name,value.contact,value.phone,value.email,value.notes,value.archived]
        )
    } else {
        db.execute(
            "UPDATE vendors SET name=?2,contact=?3,phone=?4,email=?5,notes=?6,archived=?7,
             revision=revision+1 WHERE id=?1 AND revision=?8",
            params![value.id,value.name,value.contact,value.phone,value.email,value.notes,value.archived,value.revision]
        )
    }.map_err(error)?;
    if updated != 1 { return Err(STALE_VENDOR.into()); }
    value.revision = next;
    Ok(value)
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiptMeta {
    pub id: String,
    pub expense_id: String,
    pub name: String,
    pub mime: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug)]
pub struct SelectedReceipt {
    name: String,
    mime: String,
    bytes: Vec<u8>,
    sha256: String,
}

fn receipt_mime(name: &str, bytes: &[u8]) -> Result<&'static str> {
    // The native dialog supplies the selected file path. Retain only a safe
    // basename; never interpret a saved name as a path or launch it.
    if name.is_empty() || name.starts_with('.') || name.chars().count() > 180 ||
        name.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')) {
        return Err("Choose a receipt with a valid filename.".into());
    }
    if bytes.is_empty() || bytes.len() > MAX_RECEIPT_BYTES {
        return Err("Choose a receipt file of up to 10 MiB.".into());
    }
    let extension = Path::new(name).extension().and_then(|s| s.to_str())
        .unwrap_or("").to_ascii_lowercase();
    match extension.as_str() {
        "pdf" if bytes.starts_with(b"%PDF-") => Ok("application/pdf"),
        "png" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => Ok("image/png"),
        "jpg" | "jpeg" if bytes.starts_with(b"\xff\xd8\xff") => Ok("image/jpeg"),
        _ => Err("Choose a PDF, PNG or JPEG receipt whose file contents match its extension.".into()),
    }
}

fn receipt_hash(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }

pub fn read_selected_receipt(path: &Path) -> Result<SelectedReceipt> {
    let name = path.file_name().and_then(|s|s.to_str())
        .ok_or("Choose a receipt with a valid filename.")?.to_owned();
    let initial = fs::metadata(path).map_err(|_| "Could not check this receipt.")?;
    if !initial.is_file() || initial.len() == 0 || initial.len() > MAX_RECEIPT_BYTES as u64 {
        return Err("Choose a regular receipt file of up to 10 MiB.".into());
    }
    let file = File::open(path).map_err(|_| "Could not open this receipt.")?;
    let metadata = file.metadata().map_err(|_| "Could not check this receipt.")?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_RECEIPT_BYTES as u64 {
        return Err("Choose a regular receipt file of up to 10 MiB.".into());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_RECEIPT_BYTES as u64 + 1).read_to_end(&mut bytes)
        .map_err(|_| "Could not read this receipt.")?;
    let mime = receipt_mime(&name, &bytes)?.to_owned();
    let sha256 = receipt_hash(&bytes);
    Ok(SelectedReceipt {name,mime,bytes,sha256})
}

fn receipt_meta(row: &rusqlite::Row<'_>) -> rusqlite::Result<ReceiptMeta> {
    Ok(ReceiptMeta {
        id: row.get(0)?, expense_id: row.get(1)?, name: row.get(2)?,
        mime: row.get(3)?, size: row.get(4)?, sha256: row.get(5)?,
    })
}

fn require_expense(db: &Connection, expense_id: &str, revision: u32) -> Result<()> {
    let existing = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM expenses WHERE id=?1 AND revision=?2)",
        params![expense_id,revision], |row|row.get::<_,bool>(0)
    ).map_err(error)?;
    if !existing { return Err(STALE.into()); }
    Ok(())
}

pub fn list_receipts(db: &Connection, expense_id: &str) -> Result<Vec<ReceiptMeta>> {
    let mut stmt = db.prepare(
        "SELECT id,expense_id,name,mime,length(bytes),sha256 FROM expense_receipts
         WHERE expense_id=?1 ORDER BY rowid"
    ).map_err(error)?;
    let rows = stmt.query_map([expense_id], receipt_meta).map_err(error)?;
    rows.map(|row| row.map_err(error)).collect()
}

pub fn attach_receipt(db: &Connection, expense_id: &str, revision: u32,
                      selected: SelectedReceipt) -> Result<ReceiptMeta> {
    require_expense(db, expense_id, revision)?;
    let duplicate = db.query_row(
        "SELECT id,expense_id,name,mime,length(bytes),sha256 FROM expense_receipts
         WHERE expense_id=?1 AND sha256=?2",
        params![expense_id, selected.sha256], receipt_meta
    ).optional().map_err(error)?;
    if let Some(meta) = duplicate { return Ok(meta); }
    let count: i64 = db.query_row(
        "SELECT count(*) FROM expense_receipts WHERE expense_id=?1",
        [expense_id], |row| row.get(0)
    ).map_err(error)?;
    if count >= MAX_RECEIPTS { return Err("An expense can have up to five receipt files.".into()); }
    let meta = ReceiptMeta {
        id: Uuid::new_v4().to_string(), expense_id: expense_id.to_owned(), name: selected.name,
        mime: selected.mime, size: selected.bytes.len() as u64, sha256: selected.sha256,
    };
    db.execute(
        "INSERT INTO expense_receipts(id,expense_id,name,mime,sha256,bytes) VALUES(?1,?2,?3,?4,?5,?6)",
        params![meta.id,meta.expense_id,meta.name,meta.mime,meta.sha256,selected.bytes]
    ).map_err(error)?;
    Ok(meta)
}

fn validate_receipt(meta: &ReceiptMeta, bytes: &[u8]) -> Result<()> {
    if !valid_id(&meta.id) || !valid_id(&meta.expense_id) ||
       meta.mime != receipt_mime(&meta.name, bytes)? ||
       meta.size != bytes.len() as u64 || meta.sha256 != receipt_hash(bytes) {
        return Err("This saved receipt did not pass its integrity check.".into());
    }
    Ok(())
}

pub fn get_receipt(db: &Connection, expense_id: &str, id: &str) -> Result<(ReceiptMeta, Vec<u8>)> {
    let (meta, bytes): (ReceiptMeta, Vec<u8>) = db.query_row(
        "SELECT id,expense_id,name,mime,length(bytes),sha256,bytes FROM expense_receipts
         WHERE id=?1 AND expense_id=?2 AND length(bytes) BETWEEN 1 AND ?3",
        params![id,expense_id,MAX_RECEIPT_BYTES as i64],
        |row| Ok((receipt_meta(row)?,row.get(6)?))
    ).optional().map_err(error)?.ok_or("This receipt is no longer available.")?;
    validate_receipt(&meta, &bytes)?;
    Ok((meta, bytes))
}

pub fn delete_receipt(db: &Connection, expense_id: &str, id: &str, revision: u32) -> Result<()> {
    require_expense(db, expense_id, revision)?;
    if db.execute(
        "DELETE FROM expense_receipts WHERE id=?1 AND expense_id=?2", params![id,expense_id]
    ).map_err(error)? != 1 {
        return Err("This receipt is no longer available.".into());
    }
    Ok(())
}

// Restore validation checks each blob rather than trusting a claimed content type or digest.
pub fn validate_related(db: &Connection) -> Result<()> {
    list_vendors(db)?;
    let excess: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM expense_receipts GROUP BY expense_id HAVING count(*)>?1)",
        [MAX_RECEIPTS], |row|row.get(0)
    ).map_err(error)?;
    if excess { return Err("This backup contains too many receipt files for an expense.".into()); }
    let bad_size: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM expense_receipts WHERE typeof(bytes)!='blob' OR length(bytes) NOT BETWEEN 1 AND ?1)",
        [MAX_RECEIPT_BYTES as i64], |row|row.get(0)
    ).map_err(error)?;
    if bad_size { return Err("This backup contains an invalid receipt file.".into()); }
    let mut stmt = db.prepare(
        "SELECT id,expense_id,name,mime,length(bytes),sha256,bytes FROM expense_receipts"
    ).map_err(error)?;
    let mut rows = stmt.query([]).map_err(error)?;
    while let Some(row) = rows.next().map_err(error)? {
        let meta = receipt_meta(row).map_err(error)?;
        let bytes: Vec<u8> = row.get(6).map_err(error)?;
        validate_receipt(&meta, &bytes)?;
    }
    Ok(())
}

// Call only for a newly-created cloud snapshot. Never touch the live database.
// secure_delete followed by VACUUM clears attachment data from freed pages;
// the uploader hashes the finished, compacted snapshot.
pub fn exclude_receipts_from_cloud_snapshot(path: &Path) -> Result<()> {
    let db = Connection::open(path).map_err(error)?;
    db.execute_batch("PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON;").map_err(error)?;
    if db.execute("DELETE FROM expense_receipts", []).map_err(error)? > 0 {
        db.execute_batch("VACUUM;").map_err(error)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{profiles, report, store};
    use serde_json::json;
    use std::path::Path;

    fn sample() -> Expense {
        Expense {
            id: Uuid::new_v4().to_string(), day: "2025-04-02".into(),
            payee: "  Demo Transport  ".into(), category: "Freight".into(),
            paise: 125025, method: "Bank transfer".into(), reference: "TEST-1".into(),
            notes: "Example trip".into(), revision: 0, vendor_id: None,
        }
    }

    #[test]
    fn new_edit_retry_and_remove_are_independent_of_sales() {
        let book = store::Store::open(Path::new(":memory:")).unwrap();
        let mut db = book.lock().unwrap();
        let first = sample();
        let saved = save(&db, first.clone()).unwrap();
        assert!(save(&db, first).is_err());
        assert_eq!(saved.payee, "Demo Transport");
        assert_eq!(list(&db).unwrap(), vec![saved.clone()]);
        assert!(store::invoices(&db).unwrap().is_empty());
        let invoice = json!({"regime":"split","items":[{"quantity":"1","unitPrice":"100","gstRate":"18"}]});
        db.execute("INSERT INTO invoices(id,fy,number,day,total,data) VALUES('A',2025,'A','2025-04-02',11800,?1)",
                   [invoice.to_string()]).unwrap();
        db.execute("INSERT INTO payments VALUES('test','A',800,'2025-04-02','{}')", []).unwrap();
        let before = report::snapshot(&mut db,"2025-04-01","2025-04-30").unwrap();
        let edited = save(&db, Expense { paise: 12345, method: "Cash".into(), ..saved.clone() }).unwrap();
        assert!(save(&db, saved.clone()).is_err());
        assert!(delete(&db, &saved.id, saved.revision).is_err());
        assert_eq!(list(&db).unwrap(), vec![edited.clone()]);
        let bill = &store::invoices(&db).unwrap()[0];
        assert_eq!((bill.paid, bill.balance), (800, 11000));
        assert_eq!(before["receipts"].as_array().unwrap().len(), 1);
        assert!(!before.to_string().contains("Demo Transport"));
        delete(&db, &edited.id, edited.revision).unwrap();
        assert!(save(&db, edited).is_err());
        assert!(list(&db).unwrap().is_empty());
        assert_eq!(before, report::snapshot(&mut db,"2025-04-01","2025-04-30").unwrap());
    }

    #[test]
    fn rejects_invalid_or_unpaid_expenses() {
        let book = store::Store::open(Path::new(":memory:")).unwrap();
        let db = book.lock().unwrap();
        for bad in [
            Expense { day: "2025-02-29".into(), ..sample() },
            Expense { day: "9999-12-31".into(), ..sample() },
            Expense { paise: 0, ..sample() },
            Expense { paise: -500, ..sample() },
            Expense { paise: 100_000_000_000_001, ..sample() },
            Expense { method: "Pending".into(), ..sample() },
            Expense { payee: " ".into(), ..sample() },
            Expense { category: "".into(), ..sample() },
            Expense { notes: "x".repeat(501), ..sample() },
            Expense { id: "bad id".into(), ..sample() },
        ] {
            assert!(save(&db, bad).is_err());
        }
        assert!(list(&db).unwrap().is_empty());
    }

    #[test]
    fn expenses_survive_restart_and_restore_and_stay_in_the_active_profile() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let original = profiles::open(root).unwrap();
        let saved = save(&*original.lock().unwrap(), sample()).unwrap();
        drop(original);
        let reopened = profiles::open(root).unwrap();
        let mut db = reopened.lock().unwrap();
        let id = profiles::identifier(&db).unwrap().to_owned();
        assert_eq!(list(&db).unwrap(), vec![saved.clone()]);
        profiles::switch(root, &mut db, None, Some("Second".into())).unwrap();
        assert!(list(&db).unwrap().is_empty());
        profiles::switch(root, &mut db, Some(id), None).unwrap();
        let backup = root.join("backup.sqlite");
        store::backup_to(&db, &backup).unwrap();
        delete(&db, &saved.id, saved.revision).unwrap();
        store::restore_from(&mut db, &backup, &root.join("safety.sqlite")).unwrap();
        assert_eq!(list(&db).unwrap(), vec![saved]);
    }

    fn vendor_sample() -> Vendor {
        Vendor {
            id: Uuid::new_v4().to_string(), name: " Demo Vendor ".into(), contact: "Accounts".into(),
            phone: "".into(), email: "".into(), notes: "Example vendor".into(), archived: false, revision: 0,
        }
    }

    fn receipt_sample(path: &Path, suffix: &str) -> SelectedReceipt {
        std::fs::write(path, format!("%PDF-1.7\nTEST RECEIPT {suffix}\n%%EOF")).unwrap();
        read_selected_receipt(path).unwrap()
    }

    #[test]
    fn beta16_expense_migration_is_idempotent_and_keeps_earlier_records() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("beta16.sqlite");
        let original = Connection::open(&path).unwrap();
        original.execute_batch(
            "CREATE TABLE expenses (
                id TEXT PRIMARY KEY NOT NULL, day TEXT NOT NULL, payee TEXT NOT NULL,
                category TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>0),
                method TEXT NOT NULL, reference TEXT NOT NULL, notes TEXT NOT NULL,
                revision INTEGER NOT NULL CHECK(revision>0)
            ) STRICT;"
        ).unwrap();
        let expense = sample();
        original.execute(
            "INSERT INTO expenses(id,day,payee,category,amount,method,reference,notes,revision)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,1)",
            params![expense.id,expense.day,expense.payee,expense.category,expense.paise,expense.method,expense.reference,expense.notes]
        ).unwrap();
        drop(original);
        let store = store::Store::open(&path).unwrap();
        let db = store.lock().unwrap();
        initialize(&db).unwrap();
        let migrated = list(&db).unwrap();
        assert_eq!(migrated,vec![Expense {revision: 1, ..expense}]);
        assert!(list_vendors(&db).unwrap().is_empty());
        assert!(list_receipts(&db,&migrated[0].id).unwrap().is_empty());
    }

    #[test]
    fn vendor_archive_preserves_historical_payee_and_expense_amount() {
        let book = store::Store::open(Path::new(":memory:")).unwrap();
        let db = book.lock().unwrap();
        let vendor = save_vendor(&db, vendor_sample()).unwrap();
        assert_eq!(vendor.name, "Demo Vendor");
        let expense = save(&db, Expense { vendor_id: Some(vendor.id.clone()), ..sample() }).unwrap();
        let mut renamed = vendor.clone();
        renamed.name = "New Vendor Name".into();
        renamed.archived = true;
        let archived = save_vendor(&db, renamed).unwrap();
        assert!(save_vendor(&db,vendor.clone()).is_err());
        let saved_expense = &list(&db).unwrap()[0];
        assert_eq!(saved_expense.payee,"Demo Transport");
        assert_eq!(saved_expense.paise,expense.paise);
        assert_eq!(saved_expense.vendor_id, Some(archived.id.clone()));
        assert!(save(&db, Expense { vendor_id: Some(archived.id.clone()), ..sample() }).is_err());
        assert!(save(&db, Expense { notes: "Edited archived vendor expense".into(), ..expense }).is_ok());
        assert!(save(&db, Expense { vendor_id: Some(Uuid::new_v4().to_string()), ..sample() }).is_err());
    }

    #[test]
    fn receipt_validation_duplicate_limits_and_cascade() {
        let book = store::Store::open(Path::new(":memory:")).unwrap();
        let db = book.lock().unwrap();
        let expense = save(&db,sample()).unwrap();
        let other = save(&db,sample()).unwrap();
        let temp = tempfile::tempdir().unwrap();
        let receipt_path = temp.path().join("receipt.pdf");
        let first = attach_receipt(&db,&expense.id,expense.revision,receipt_sample(&receipt_path,"1")).unwrap();
        let duplicate = attach_receipt(&db,&expense.id,expense.revision,receipt_sample(&receipt_path,"1")).unwrap();
        assert_eq!(first, duplicate);
        assert!(attach_receipt(&db,&expense.id,0,receipt_sample(&receipt_path,"2")).is_err());
        for i in 2..=5 {
            attach_receipt(&db,&expense.id,expense.revision,receipt_sample(&receipt_path,&i.to_string())).unwrap();
        }
        assert!(attach_receipt(&db,&expense.id,expense.revision,receipt_sample(&receipt_path,"6")).is_err());
        assert_eq!(list_receipts(&db,&expense.id).unwrap().len(),5);
        assert!(get_receipt(&db,&other.id,&first.id).is_err());
        let (meta,bytes) = get_receipt(&db,&expense.id,&first.id).unwrap();
        assert_eq!(meta.sha256, receipt_hash(&bytes));
        assert!(delete_receipt(&db,&other.id,&first.id,other.revision).is_err());
        assert!(delete_receipt(&db,&expense.id,&first.id,0).is_err());
        delete_receipt(&db,&expense.id,&first.id,expense.revision).unwrap();
        assert_eq!(list_receipts(&db,&expense.id).unwrap().len(),4);
        std::fs::write(&receipt_path,b"not a PDF").unwrap();
        assert!(read_selected_receipt(&receipt_path).is_err());
        std::fs::write(&receipt_path,vec![0u8;MAX_RECEIPT_BYTES+1]).unwrap();
        assert!(read_selected_receipt(&receipt_path).is_err());
        delete(&db,&expense.id,expense.revision).unwrap();
        assert!(list_receipts(&db,&expense.id).unwrap().is_empty());
    }

    #[test]
    fn local_restore_preserves_receipts_cloud_copy_excludes_them_and_freed_pages() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let book = profiles::open(root).unwrap();
        let mut db = book.lock().unwrap();
        let profile = profiles::identifier(&db).unwrap().to_owned();
        let vendor = save_vendor(&db,vendor_sample()).unwrap();
        let expense = save(&db,Expense { vendor_id: Some(vendor.id.clone()), ..sample() }).unwrap();
        let unique_marker = "PRIVATE_TEST_RECEIPT_CONTENT_12345";
        let receipt_path = root.join("receipt.pdf");
        let meta = attach_receipt(&db,&expense.id,expense.revision,receipt_sample(&receipt_path,unique_marker)).unwrap();
        let local_backup = root.join("private-local.sqlite");
        store::backup_to(&db,&local_backup).unwrap();
        profiles::switch(root,&mut db,None,Some("Second".into())).unwrap();
        assert!(list_vendors(&db).unwrap().is_empty());
        assert!(get_receipt(&db,&expense.id,&meta.id).is_err());
        profiles::switch(root,&mut db,Some(profile),None).unwrap();
        let cloud_copy = root.join("cloud-copy.sqlite");
        db.execute("VACUUM INTO ?1", [cloud_copy.to_string_lossy().as_ref()]).unwrap();
        exclude_receipts_from_cloud_snapshot(&cloud_copy).unwrap();
        let cloud = Connection::open(&cloud_copy).unwrap();
        assert!(list_receipts(&cloud,&expense.id).unwrap().is_empty());
        assert_eq!(list_vendors(&cloud).unwrap(),vec![vendor.clone()]);
        assert_eq!(list(&cloud).unwrap(),vec![expense.clone()]);
        drop(cloud);
        assert!(!std::fs::read(&cloud_copy).unwrap().windows(unique_marker.len())
            .any(|part|part==unique_marker.as_bytes()));
        assert_eq!(get_receipt(&db,&expense.id,&meta.id).unwrap().0,meta);
        delete(&db,&expense.id,expense.revision).unwrap();
        store::restore_from(&mut db,&local_backup,&root.join("safety.sqlite")).unwrap();
        assert_eq!(list_vendors(&db).unwrap(),vec![vendor]);
        assert_eq!(get_receipt(&db,&expense.id,&meta.id).unwrap().0,meta);
        db.execute("UPDATE expense_receipts SET sha256='wrong' WHERE id=?1",[&meta.id]).unwrap();
        assert!(validate_related(&db).is_err());
    }
}
