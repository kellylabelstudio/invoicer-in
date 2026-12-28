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


const SCHEMA_ERROR: &str = "The expense/vendor database has mixed, unsupported or inconsistent schemas. Keep the original database and restore a verified backup before upgrading.";

fn columns(db: &Connection, table: &str) -> Result<Vec<String>> {
    let mut stmt = db.prepare("SELECT name FROM pragma_table_info(?1) ORDER BY name").map_err(error)?;
    let rows = stmt.query_map([table], |r| r.get(0)).map_err(error)?;
    rows.collect::<rusqlite::Result<Vec<String>>>().map_err(error)
}

fn matches_columns(actual: &[String], expected: &[&str]) -> bool {
    let mut expected = expected.to_vec();
    expected.sort_unstable();
    actual.iter().map(String::as_str).eq(expected)
}

const EXPENSE_BASE: &[&str] = &["id","day","payee","category","amount","method","reference","notes","revision"];
const EXPENSE_CANON: &[&str] = &["id","day","payee","category","amount","method","reference","notes","revision","vendor_id"];
const VENDOR_LEGACY: &[&str] = &["id","name","data","revision"];
const VENDOR_BASE: &[&str] = &["id","name","contact","phone","email","notes","archived","revision"];
const VENDOR_CANON: &[&str] = &["id","name","contact","phone","email","notes","archived","revision","gstin","address","category","method"];
const RECEIPTS: &[&str] = &["id","expense_id","name","mime","sha256","bytes"];

#[derive(Clone, Copy, PartialEq, Debug)]
enum ExpenseSchema { Beta16, Legacy, Normalized, Canonical }

fn schema(db: &Connection) -> Result<ExpenseSchema> {
    let expenses = columns(db,"expenses")?;
    let vendors = columns(db,"vendors")?;
    let links = columns(db,"expense_vendors")?;
    let files = columns(db,"expense_files")?;
    let receipts = columns(db,"expense_receipts")?;
    let temp = columns(db,"vendors_migration_legacy")?;
    if !temp.is_empty() { return Err(SCHEMA_ERROR.into()); }
    if matches_columns(&expenses,EXPENSE_BASE) {
        if vendors.is_empty() && links.is_empty() && files.is_empty() && receipts.is_empty() {
            return Ok(ExpenseSchema::Beta16);
        }
        if matches_columns(&vendors,VENDOR_LEGACY) &&
           matches_columns(&links,&["expense","vendor"]) &&
           matches_columns(&files,&["id","expense","name","data"]) && receipts.is_empty() {
            return Ok(ExpenseSchema::Legacy);
        }
    }
    if matches_columns(&expenses,EXPENSE_CANON) && links.is_empty() && files.is_empty() &&
        matches_columns(&receipts,RECEIPTS) {
        if matches_columns(&vendors,VENDOR_BASE) { return Ok(ExpenseSchema::Normalized); }
        if matches_columns(&vendors,VENDOR_CANON) { return Ok(ExpenseSchema::Canonical); }
    }
    Err(SCHEMA_ERROR.into())
}

pub fn preflight_schema(db: &Connection) -> Result<()> {
    // Older workspaces and blank databases can lack the expenses table entirely.
    if columns(db,"expenses")?.is_empty() {
        for table in ["vendors","expense_vendors","expense_files","expense_receipts","vendors_migration_legacy"] {
            if !columns(db,table)?.is_empty() { return Err(SCHEMA_ERROR.into()); }
        }
        return Ok(());
    }
    schema(db).map(|_| ())
}

pub fn needs_schema_upgrade(db: &Connection) -> Result<bool> {
    preflight_schema(db)?;
    if columns(db,"expenses")?.is_empty() { return Ok(true); }
    Ok(schema(db)? != ExpenseSchema::Canonical)
}

pub fn guard_canonical_schema(db: &Connection) -> Result<()> {
    if schema(db)? != ExpenseSchema::Canonical { return Err(SCHEMA_ERROR.into()); }
    Ok(())
}

// Workspace backups are only allowed for this application's known schema.
pub fn guard_cloud_receipt_schema(db: &Connection) -> Result<()> {
    guard_canonical_schema(db)?;
    let unexpected: bool=db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type IN ('table','trigger','view')
        AND substr(name,1,7)!='sqlite_' AND (type!='table' OR name NOT IN
         ('settings','draft','customers','invoices','invoice_edit_drafts','invoice_revisions',
          'uploads','qr_grants','services','next_tds','payments','expenses','workspace_meta','vendors','expense_receipts')))",
        [],|r|r.get(0)).map_err(error)?;
    if unexpected { return Err("Unexpected workspace tables or objects. Cloud backup stopped; keep a local copy.".into()); }
    Ok(())
}

fn create_canonical(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE vendors (
             id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, contact TEXT NOT NULL,
             phone TEXT NOT NULL, email TEXT NOT NULL, notes TEXT NOT NULL,
             archived INTEGER NOT NULL CHECK(archived IN (0,1)),
             revision INTEGER NOT NULL CHECK(revision>0),
             gstin TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '',
             category TEXT NOT NULL DEFAULT '', method TEXT NOT NULL DEFAULT ''
         ) STRICT;
         ALTER TABLE expenses ADD COLUMN vendor_id TEXT REFERENCES vendors(id) ON DELETE RESTRICT;
         CREATE INDEX expenses_vendor ON expenses(vendor_id);
         CREATE TABLE expense_receipts (
             id TEXT PRIMARY KEY NOT NULL,
             expense_id TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
             name TEXT NOT NULL, mime TEXT NOT NULL, sha256 TEXT NOT NULL,
             bytes BLOB NOT NULL CHECK(length(bytes)>0 AND length(bytes)<=10485760)
         ) STRICT;
         CREATE INDEX receipt_digest ON expense_receipts(expense_id,sha256);"
    ).map_err(error)?;
    Ok(())
}

fn migrate_legacy(db: &Connection) -> Result<()> {
    // Rename legacy parent first: SQLite retargets its dependent foreign keys.
    db.execute_batch("ALTER TABLE vendors RENAME TO vendors_migration_legacy;").map_err(error)?;
    create_canonical(db)?;
    {
        let mut stmt = db.prepare("SELECT id,name,data,revision FROM vendors_migration_legacy").map_err(error)?;
        let mut rows = stmt.query([]).map_err(error)?;
        while let Some(row) = rows.next().map_err(error)? {
            let vendor: Vendor = serde_json::from_str(&row.get::<_,String>(2).map_err(error)?)
                .map_err(|_| SCHEMA_ERROR)?;
            vendor.validate()?;
            if vendor.id != row.get::<_,String>(0).map_err(error)? ||
               vendor.name != row.get::<_,String>(1).map_err(error)? ||
               vendor.revision == 0 || vendor.revision != row.get::<_,u32>(3).map_err(error)? {
                return Err(SCHEMA_ERROR.into());
            }
            db.execute(
                "INSERT INTO vendors(id,name,contact,phone,email,notes,archived,revision,gstin,address,category,method)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
                params![vendor.id,vendor.name,vendor.contact,vendor.phone,vendor.email,vendor.notes,
                        vendor.archived,vendor.revision,vendor.gstin,vendor.address,vendor.category,vendor.method]
            ).map_err(error)?;
        }
    }
    {
        let mut stmt = db.prepare("SELECT expense,vendor FROM expense_vendors").map_err(error)?;
        let links = stmt.query_map([], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).map_err(error)?;
        for row in links {
            let (expense,vendor) = row.map_err(error)?;
            if !valid_id(&expense) || !valid_id(&vendor) ||
               db.execute("UPDATE expenses SET vendor_id=?2 WHERE id=?1 AND vendor_id IS NULL AND EXISTS(SELECT 1 FROM vendors WHERE id=?2)",
                          params![expense,vendor]).map_err(error)? != 1 { return Err(SCHEMA_ERROR.into()); }
        }
    }
    {
        let malformed: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM expense_files WHERE typeof(data)!='blob' OR length(data) NOT BETWEEN 1 AND 5242880)
             OR EXISTS(SELECT 1 FROM expense_files GROUP BY expense HAVING count(*)>5 OR sum(length(data))>10485760)",
             [], |r|r.get(0)).map_err(error)?;
        if malformed { return Err(SCHEMA_ERROR.into()); }
        let mut stmt = db.prepare("SELECT id,expense,name,data FROM expense_files ORDER BY rowid").map_err(error)?;
        let mut rows = stmt.query([]).map_err(error)?;
        while let Some(row) = rows.next().map_err(error)? {
            let id: String = row.get(0).map_err(error)?;
            let expense: String = row.get(1).map_err(error)?;
            let name: String = row.get(2).map_err(error)?;
            let bytes: Vec<u8> = row.get(3).map_err(error)?;
            let mime = receipt_mime(&name,&bytes)?;
            if !valid_id(&id) || !valid_id(&expense) { return Err(SCHEMA_ERROR.into()); }
            db.execute("INSERT INTO expense_receipts(id,expense_id,name,mime,sha256,bytes)
                        VALUES(?1,?2,?3,?4,?5,?6)",
                       params![id,expense,name,mime,receipt_hash(&bytes),bytes]).map_err(error)?;
        }
    }
    db.execute_batch("DROP TABLE expense_files; DROP TABLE expense_vendors; DROP TABLE vendors_migration_legacy;")
        .map_err(error)?;
    Ok(())
}

pub fn initialize(db: &Connection) -> Result<()> {
    let tx = db.unchecked_transaction().map_err(error)?;
    let original = schema(&tx)?;
    match original {
        ExpenseSchema::Beta16 => create_canonical(&tx)?,
        ExpenseSchema::Legacy => {
            migrate_legacy(&tx)?;
            let existing: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM settings WHERE id=1)",[],|r|r.get(0)).map_err(error)?;
            if existing {
                let mut settings = crate::store::settings(&tx)?;
                if !settings.is_object() { return Err(SCHEMA_ERROR.into()); }
                settings["driveAuto"] = serde_json::json!(false);
                settings["driveDaily"] = serde_json::json!(false);
                crate::store::set_settings(&tx,&settings)?;
            }
            if !columns(&tx,"uploads")?.is_empty() {
                tx.execute("UPDATE uploads SET status='Paused',message='Beta 18 migration. Review Drive settings and retry explicitly.' WHERE status IN ('Queued','Retrying','Uploading','Failed')",[]).map_err(error)?;
            }
        },
        ExpenseSchema::Normalized => tx.execute_batch(
            "ALTER TABLE vendors ADD COLUMN gstin TEXT NOT NULL DEFAULT '';
             ALTER TABLE vendors ADD COLUMN address TEXT NOT NULL DEFAULT '';
             ALTER TABLE vendors ADD COLUMN category TEXT NOT NULL DEFAULT '';
             ALTER TABLE vendors ADD COLUMN method TEXT NOT NULL DEFAULT '';"
        ).map_err(error)?,
        ExpenseSchema::Canonical => {}
    }
    guard_canonical_schema(&tx)?;
    // Validate on changes (including imported files) before committing.
    // Already-canonical opens also reject structurally incompatible tables.
    if original != ExpenseSchema::Canonical { list(&tx)?; validate_related(&tx)?; }
    let invalid: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_foreign_key_check WHERE \"table\" IN ('expenses','expense_receipts','vendors'))",
        [], |r|r.get(0)).map_err(error)?;
    if invalid { return Err(SCHEMA_ERROR.into()); }
    tx.commit().map_err(error)
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Vendor {
    pub id: String,
    pub name: String,
    pub contact: String,
    pub phone: String,
    pub email: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub gstin: String,
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub method: String,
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
            ("GSTIN", &self.gstin, 15, false),
            ("address", &self.address, 500, false),
            ("category", &self.category, 60, false),
            ("method", &self.method, 30, false),
        ] {
            if required && text.trim().is_empty() {
                return Err(format!("Enter the vendor {label}."));
            }
            if text.chars().count() > limit || text.contains('\0') {
                return Err(format!("Check the vendor {label} and use at most {limit} characters."));
            }
        }
        if !self.gstin.is_empty() && (self.gstin.len()!=15 || !self.gstin.bytes().all(|c|c.is_ascii_alphanumeric())) {
            return Err("Enter a 15-character GSTIN or leave it blank.".into());
        }
        if !self.method.is_empty() && !matches!(self.method.as_str(), "Cash" | "UPI" | "Bank transfer" | "Card" | "Cheque" | "Other") {
            return Err("Choose a valid payment method.".into());
        }
        Ok(())
    }
}

pub fn list_vendors(db: &Connection) -> Result<Vec<Vendor>> {
    let mut stmt = db.prepare(
        "SELECT id,name,contact,phone,email,notes,archived,revision,gstin,address,category,method
         FROM vendors ORDER BY archived, name COLLATE NOCASE, id"
    ).map_err(error)?;
    let rows = stmt.query_map([], |row| Ok(Vendor {
        id: row.get(0)?, name: row.get(1)?, contact: row.get(2)?, phone: row.get(3)?,
        email: row.get(4)?, notes: row.get(5)?, archived: row.get(6)?, revision: row.get(7)?,
        gstin: row.get(8)?, address: row.get(9)?, category: row.get(10)?, method: row.get(11)?,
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
    value.gstin = value.gstin.trim().to_ascii_uppercase();
    value.address = value.address.trim().to_owned();
    value.category = value.category.trim().to_owned();
    value.method = value.method.trim().to_owned();
    value.validate()?;
    let next = value.revision.checked_add(1).ok_or(STALE_VENDOR)?;
    let updated = if value.revision == 0 {
        db.execute(
            "INSERT INTO vendors(id,name,contact,phone,email,notes,archived,revision,gstin,address,category,method)
             VALUES(?1,?2,?3,?4,?5,?6,?7,1,?8,?9,?10,?11) ON CONFLICT(id) DO NOTHING",
            params![value.id,value.name,value.contact,value.phone,value.email,value.notes,value.archived,value.gstin,value.address,value.category,value.method]
        )
    } else {
        db.execute(
            "UPDATE vendors SET name=?2,contact=?3,phone=?4,email=?5,notes=?6,archived=?7,
             gstin=?9,address=?10,category=?11,method=?12,revision=revision+1 WHERE id=?1 AND revision=?8",
            params![value.id,value.name,value.contact,value.phone,value.email,value.notes,value.archived,value.revision,value.gstin,value.address,value.category,value.method]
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
    if name.is_empty() || name.chars().count() > 180 ||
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
    guard_cloud_receipt_schema(&db)?;
    db.execute_batch("PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON;").map_err(error)?;
    db.execute("DELETE FROM expense_receipts", []).map_err(error)?;
    db.execute_batch("VACUUM;").map_err(error)?;
    let remaining: i64 = db.query_row("SELECT count(*) FROM expense_receipts",[],|r|r.get(0)).map_err(error)?;
    if remaining != 0 { return Err("Receipt exclusion failed. Cloud backup stopped.".into()); }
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
            phone: "".into(), email: "".into(), notes: "Example vendor".into(), gstin:String::new(), address:String::new(), category:String::new(), method:String::new(), archived: false, revision: 0,
        }
    }

    fn receipt_sample(path: &Path, suffix: &str) -> SelectedReceipt {
        std::fs::write(path, format!("%PDF-1.7\nTEST RECEIPT {suffix}\n%%EOF")).unwrap();
        read_selected_receipt(path).unwrap()
    }


    fn legacy_fixture(db: &Connection) -> (Expense, Vendor, String, String, Vec<u8>) {
        db.execute_batch(
            "PRAGMA foreign_keys=ON;
             CREATE TABLE expenses(id TEXT PRIMARY KEY NOT NULL,day TEXT NOT NULL,payee TEXT NOT NULL,
             category TEXT NOT NULL,amount INTEGER NOT NULL,method TEXT NOT NULL,reference TEXT NOT NULL,
             notes TEXT NOT NULL,revision INTEGER NOT NULL) STRICT;
             CREATE TABLE settings(id INTEGER PRIMARY KEY,data TEXT NOT NULL);
             CREATE TABLE vendors(id TEXT PRIMARY KEY,name TEXT NOT NULL COLLATE NOCASE UNIQUE,data TEXT NOT NULL,
             revision INTEGER NOT NULL) STRICT;
             CREATE TABLE expense_vendors(expense TEXT PRIMARY KEY REFERENCES expenses(id) ON DELETE CASCADE,
             vendor TEXT NOT NULL REFERENCES vendors(id)) STRICT;
             CREATE TABLE expense_files(id TEXT PRIMARY KEY,expense TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
             name TEXT NOT NULL,data BLOB NOT NULL) STRICT;"
        ).unwrap();
        let e=sample();
        db.execute("INSERT INTO expenses VALUES(?1,?2,?3,?4,?5,?6,?7,?8,7)",
            params![e.id,e.day,e.payee,e.category,e.paise,e.method,e.reference,e.notes]).unwrap();
        let v=Vendor { revision:9, archived:true, gstin:"27ABCDE1234F1Z5".into(), address:"Sample address".into(),
            category:"Fuel".into(), method:"UPI".into(), ..vendor_sample() };
        let mut value=serde_json::to_value(&v).unwrap();
        value.as_object_mut().unwrap().remove("notes"); // original PR1 JSON has no notes
        db.execute("INSERT INTO vendors VALUES(?1,?2,?3,?4)",params![v.id,v.name,value.to_string(),v.revision]).unwrap();
        db.execute("INSERT INTO expense_vendors VALUES(?1,?2)",params![e.id,v.id]).unwrap();
        let id=Uuid::new_v4().to_string(); let duplicate=Uuid::new_v4().to_string();
        let bytes=b"%PDF-1.7\nSYNTHETIC\n%%EOF".to_vec();
        for key in [&id,&duplicate] {
            db.execute("INSERT INTO expense_files VALUES(?1,?2,'receipt.pdf',?3)",params![key,e.id,bytes]).unwrap();
        }
        db.execute("INSERT INTO settings VALUES(1,'{\"driveDaily\":true,\"driveAuto\":true,\"seller\":{\"name\":\"Demo\"}}')",[]).unwrap();
        (e,v,id,duplicate,bytes)
    }

    #[test]
    fn migrates_pr1_expense_vendors_and_duplicate_receipts_without_data_loss() {
        let db=Connection::open_in_memory().unwrap();
        let (e,v,id,duplicate,bytes)=legacy_fixture(&db);
        preflight_schema(&db).unwrap();
        initialize(&db).unwrap();
        guard_canonical_schema(&db).unwrap();
        initialize(&db).unwrap();
        let vendor=Vendor{notes:String::new(),..v.clone()};
        assert_eq!(list_vendors(&db).unwrap(),vec![vendor]);
        let original=Expense{revision:7,vendor_id:Some(v.id),..e.clone()};
        assert_eq!(list(&db).unwrap(),vec![original]);
        assert_eq!(get_receipt(&db,&e.id,&id).unwrap().1,bytes);
        assert_eq!(get_receipt(&db,&e.id,&duplicate).unwrap().1,bytes);
        let settings=crate::store::settings(&db).unwrap();
        assert_eq!(settings["driveAuto"],false);
        assert_eq!(settings["driveDaily"],false);
        assert_eq!(settings["seller"]["name"],"Demo");
        assert!(columns(&db,"expense_files").unwrap().is_empty());
        assert!(columns(&db,"expense_vendors").unwrap().is_empty());
    }

    #[test]
    fn rejects_mixed_schema_or_bad_legacy_file_transactionally() {
        let db=Connection::open_in_memory().unwrap();
        let (_,_,id,_,_)=legacy_fixture(&db);
        db.execute_batch("CREATE TABLE expense_receipts(id TEXT PRIMARY KEY);").unwrap();
        assert!(preflight_schema(&db).is_err());
        assert!(initialize(&db).is_err());
        db.execute_batch("DROP TABLE expense_receipts;").unwrap();
        db.execute("UPDATE expense_files SET data=x'ff' WHERE id=?1",[id]).unwrap();
        assert!(initialize(&db).is_err());
        assert_eq!(schema(&db).unwrap(),ExpenseSchema::Legacy);
        assert_eq!(db.query_row("SELECT count(*) FROM expense_files",[],|r|r.get::<_,i64>(0)).unwrap(),2);
        assert_eq!(crate::store::settings(&db).unwrap()["driveAuto"],true);
    }

    #[test]
    fn upgrades_pr2_normalized_vendor_fields_and_keeps_receipts() {
        let db=Connection::open_in_memory().unwrap();
        db.execute_batch(
            "PRAGMA foreign_keys=ON;
             CREATE TABLE vendors(id TEXT PRIMARY KEY,name TEXT NOT NULL,contact TEXT NOT NULL,phone TEXT NOT NULL,
             email TEXT NOT NULL,notes TEXT NOT NULL,archived INTEGER NOT NULL,revision INTEGER NOT NULL) STRICT;
             CREATE TABLE expenses(id TEXT PRIMARY KEY,day TEXT NOT NULL,payee TEXT NOT NULL,category TEXT NOT NULL,
             amount INTEGER NOT NULL,method TEXT NOT NULL,reference TEXT NOT NULL,notes TEXT NOT NULL,revision INTEGER NOT NULL,
             vendor_id TEXT REFERENCES vendors(id)) STRICT;
             CREATE TABLE expense_receipts(id TEXT PRIMARY KEY,expense_id TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
             name TEXT NOT NULL,mime TEXT NOT NULL,sha256 TEXT NOT NULL,bytes BLOB NOT NULL, UNIQUE(expense_id,sha256)) STRICT;"
        ).unwrap();
        let v=vendor_sample(); let e=sample(); let id=Uuid::new_v4().to_string();
        db.execute("INSERT INTO vendors VALUES(?1,?2,?3,?4,?5,?6,0,3)",
            params![v.id,v.name,v.contact,v.phone,v.email,v.notes]).unwrap();
        db.execute("INSERT INTO expenses VALUES(?1,?2,?3,?4,?5,?6,?7,?8,4,?9)",
            params![e.id,e.day,e.payee,e.category,e.paise,e.method,e.reference,e.notes,v.id]).unwrap();
        let bytes=b"%PDF-1.7\nSYNTHETIC\n%%EOF".to_vec();
        db.execute("INSERT INTO expense_receipts VALUES(?1,?2,'receipt.pdf','application/pdf',?3,?4)",
            params![id,e.id,receipt_hash(&bytes),bytes]).unwrap();
        initialize(&db).unwrap();
        initialize(&db).unwrap();
        assert_eq!(list_vendors(&db).unwrap(),vec![Vendor{revision:3,..v.clone()}]);
        assert_eq!(list(&db).unwrap(),vec![Expense{revision:4,vendor_id:Some(v.id),..e.clone()}]);
        assert_eq!(get_receipt(&db,&e.id,&id).unwrap().1,bytes);
    }

    #[test]
    fn cloud_backup_refuses_mixed_or_unexpected_schema_before_touching_files() {
        let store=store::Store::open(Path::new(":memory:")).unwrap();
        let db=store.lock().unwrap();
        guard_cloud_receipt_schema(&db).unwrap();
        db.execute_batch("CREATE TABLE expense_files(id TEXT PRIMARY KEY,data BLOB);").unwrap();
        assert!(guard_cloud_receipt_schema(&db).is_err());
        db.execute_batch("DROP TABLE expense_files; CREATE TABLE unexpected_private_files(data BLOB);").unwrap();
        assert!(guard_cloud_receipt_schema(&db).is_err());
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
