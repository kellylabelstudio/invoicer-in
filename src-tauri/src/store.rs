use crate::drive::links;
use crate::invoice::{date, field, fiscal_year, quote, validate, Result};
use chrono::Local;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use uuid::Uuid;

pub struct Store(pub Mutex<Connection>);

pub fn error(e: rusqlite::Error) -> String {
    format!("Local database error: {e}")
}

fn decode(raw: String) -> Result<Value> {
    serde_json::from_str(&raw).map_err(|_| "The stored record is invalid.".into())
}

impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        // Existing known workspaces must have a verified local rollback copy
        // before any schema changes. Unknown/mixed databases are never opened
        // by an automatic migration or by the Drive worker.
        let existing = path.is_file() && fs::metadata(path).map_err(|e| e.to_string())?.len() > 0;
        let db = Connection::open(path).map_err(error)?;
        if crate::expenses::needs_schema_upgrade(&db)? && existing {
            preupgrade_copy(&db,path)?;
        }
        initialize(&db)?;
        Ok(Self(Mutex::new(db)))
    }

    pub fn lock(&self) -> Result<MutexGuard<'_, Connection>> {
        self.0
            .lock()
            .map_err(|_| "Restart the application to reopen its local data.".into())
    }
}

fn initialize(db: &Connection) -> Result<()> {
    crate::expenses::preflight_schema(db)?;
    db.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA foreign_keys=ON;
             CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY, data TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS draft (id INTEGER PRIMARY KEY, data TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS customers (id TEXT PRIMARY KEY, data TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS invoices (
                 id TEXT PRIMARY KEY, fy INTEGER NOT NULL, number TEXT NOT NULL COLLATE NOCASE,
                 day TEXT NOT NULL, data TEXT NOT NULL, pdf BLOB, total INTEGER NOT NULL,
                 legacy INTEGER NOT NULL DEFAULT 0, UNIQUE (fy, number)
             );
             CREATE TABLE IF NOT EXISTS invoice_edit_drafts (
                 invoice TEXT PRIMARY KEY REFERENCES invoices(id), data TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS invoice_revisions (
                 invoice TEXT NOT NULL REFERENCES invoices(id), revision INTEGER NOT NULL,
                 data TEXT NOT NULL, pdf BLOB, PRIMARY KEY(invoice, revision)
             );
             CREATE TABLE IF NOT EXISTS uploads (
                 invoice TEXT PRIMARY KEY REFERENCES invoices(id), file_id TEXT,
                 status TEXT NOT NULL, message TEXT, attempts INTEGER NOT NULL DEFAULT 0,
                 next_at INTEGER NOT NULL DEFAULT 0, account TEXT
             );
             CREATE TEMP TABLE IF NOT EXISTS qr_plan (slot INTEGER PRIMARY KEY, invoice TEXT NOT NULL,
                 is_edit INTEGER NOT NULL, number TEXT NOT NULL, day TEXT NOT NULL,
                 account TEXT NOT NULL, file_id TEXT NOT NULL, url TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS qr_grants (invoice TEXT PRIMARY KEY REFERENCES invoices(id),
                 file_id TEXT NOT NULL, account TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS services (id TEXT PRIMARY KEY, data TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS next_tds (invoice TEXT PRIMARY KEY REFERENCES invoices(id),
                 rate TEXT, paise INTEGER, CHECK ((rate IS NULL) != (paise IS NULL)));
             CREATE TABLE IF NOT EXISTS payments (
                 id TEXT PRIMARY KEY, invoice TEXT NOT NULL REFERENCES invoices(id),
                 amount INTEGER NOT NULL CHECK(amount>0), day TEXT NOT NULL, data TEXT NOT NULL
             );
             CREATE INDEX IF NOT EXISTS payments_invoice ON payments(invoice);
             CREATE TABLE IF NOT EXISTS expenses (
                 id TEXT PRIMARY KEY NOT NULL, day TEXT NOT NULL, payee TEXT NOT NULL,
                 category TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>0),
                 method TEXT NOT NULL, reference TEXT NOT NULL, notes TEXT NOT NULL,
                 revision INTEGER NOT NULL CHECK(revision>0)
             ) STRICT;
             CREATE INDEX IF NOT EXISTS expenses_day ON expenses(day);
             CREATE TABLE IF NOT EXISTS workspace_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
        )
        .map_err(error)?;
    crate::expenses::initialize(db)?;
    Ok(())
}

pub fn settings(db: &Connection) -> Result<Value> {
    let raw: Option<String> = db
        .query_row("SELECT data FROM settings WHERE id=1", [], |r| r.get(0))
        .optional()
        .map_err(error)?;
    match raw {
        Some(value) => decode(value),
        None => Ok(json!({"seller":{}, "template":null, "irp":"review", "driveAuto":false})),
    }
}

pub fn set_settings(db: &Connection, value: &Value) -> Result<()> {
    db.execute(
        "INSERT INTO settings VALUES (1, ?1) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
        [value.to_string()],
    )
    .map_err(error)?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: String,
    pub number: String,
    pub day: String,
    pub buyer: String,
    pub total: i64,
    pub legacy: bool,
    pub has_pdf: bool,
    pub revision: i64,
    pub drive_id: Option<String>,
    pub drive_status: Option<String>,
    pub drive_message: Option<String>,
    pub paid: i64,
    pub balance: i64,
    pub due_date: String,
    pub payment_status: String,
    pub next_tds_rate: Option<String>,
    pub next_tds_paise: Option<i64>,
}

pub fn invoices(db: &Connection) -> Result<Vec<Summary>> {
    let mut stmt = db
        .prepare(
            "SELECT i.id, i.number, i.day, COALESCE(json_extract(i.data, '$.buyer.name'), ''),
         i.total, i.legacy, i.pdf IS NOT NULL, u.file_id, u.status, u.message,
         COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice=i.id),0),
         COALESCE(json_extract(i.data,'$.dueDate'),''),
         (SELECT COUNT(*) FROM invoice_revisions r WHERE r.invoice=i.id), t.rate,t.paise
         FROM invoices i LEFT JOIN uploads u ON u.invoice=i.id
         LEFT JOIN next_tds t ON t.invoice=i.id ORDER BY i.day DESC, i.rowid DESC",
        )
        .map_err(error)?;
    let rows = stmt
        .query_map([], |r| {
            let total: i64 = r.get(4)?;
            let paid: i64 = r.get(10)?;
            let due_date: String = r.get(11)?;
            let balance = (total - paid).max(0);
            let payment_status = if balance == 0 {
                "Paid"
            } else if date(&due_date).is_ok_and(|d| d < Local::now().date_naive()) {
                "Overdue"
            } else if paid > 0 {
                "Partially paid"
            } else {
                "Issued"
            };
            Ok(Summary {
                id: r.get(0)?,
                number: r.get(1)?,
                day: r.get(2)?,
                buyer: r.get(3)?,
                total: r.get(4)?,
                legacy: r.get(5)?,
                has_pdf: r.get(6)?,
                revision: r.get(12)?,
                drive_id: r.get(7)?,
                drive_status: r.get(8)?,
                drive_message: r.get(9)?,
                paid,
                balance,
                due_date,
                payment_status: payment_status.into(),
                next_tds_rate:r.get(13)?, next_tds_paise:r.get(14)?,
            })
        })
        .map_err(error)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(error)
}

pub fn customers(db: &Connection) -> Result<Vec<Value>> {
    let mut stmt = db
        .prepare("SELECT data FROM customers ORDER BY json_extract(data, '$.name') COLLATE NOCASE")
        .map_err(error)?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(error)?;
    rows.map(|raw| decode(raw.map_err(error)?)).collect()
}

fn tds_points(value: &Value) -> Result<Option<i64>> {
    if value.get("tdsRate").is_none() { return Ok(None); }
    let invalid = "Enter a TDS percentage from 0 to 100 with up to two decimal places.";
    let raw = value["tdsRate"].as_str().ok_or(invalid)?.trim();
    if raw.is_empty() { return Ok(None); }
    let (whole, fraction) = raw.split_once('.').unwrap_or((raw, ""));
    if (whole.is_empty() && fraction.is_empty()) || fraction.len() > 2
        || !whole.bytes().chain(fraction.bytes()).all(|c| c.is_ascii_digit()) {
        return Err(invalid.into());
    }
    let units = if whole.is_empty() { 0 } else { whole.parse::<i64>().map_err(|_| invalid)? };
    let decimals = format!("{fraction:0<2}").parse::<i64>().map_err(|_| invalid)?;
    if units > 100 || (units == 100 && decimals > 0) { return Err(invalid.into()); }
    Ok(Some(units * 100 + decimals))
}

pub fn save_customer(db: &Connection, mut customer: Value) -> Result<Value> {
    tds_points(&customer)?;
    if field(&customer, "name").is_empty()
        || field(&customer, "name").len() > 250
        || customer.to_string().len() > 50_000
    {
        return Err("Enter a customer name and keep the contact under 50 KB.".into());
    }
    let id = field(&customer, "id");
    let id = if id.is_empty() {
        Uuid::new_v4().to_string()
    } else {
        Uuid::parse_str(id)
            .map_err(|_| "Invalid customer ID.")?
            .to_string()
    };
    customer["id"] = json!(id);
    db.execute(
        "INSERT INTO customers VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
        params![id, customer.to_string()],
    )
    .map_err(error)?;
    Ok(customer)
}

pub fn next_number(db: &Connection, day: &str) -> Result<String> {
    let fy = fiscal_year(date(day)?);
    let largest: i64 = db
        .query_row(
            "SELECT COALESCE(MAX(CAST(substr(number,5) AS INTEGER)),0) FROM invoices
         WHERE fy=?1 AND upper(number) GLOB 'INV-[0-9]*' AND substr(number,5) NOT GLOB '*[^0-9]*'",
            [fy],
            |r| r.get(0),
        )
        .map_err(error)?;
    let s = settings(db)?;
    let floor = if s["legacyCounterYear"].as_i64() == Some(i64::from(fy)) {
        s["legacyCounter"].as_i64().unwrap_or(1)
    } else {
        1
    };
    let next = largest
        .checked_add(1)
        .ok_or("No invoice numbers remain in this series.")?
        .max(floor);
    Ok(format!("INV-{next:04}"))
}

fn validate_document_size(invoice: &Value, pdf: &[u8]) -> Result<()> {
    if !pdf.starts_with(b"%PDF-") || pdf.len() > 32 * 1024 * 1024 {
        return Err("The invoice PDF is invalid or exceeds 32 MB.".into());
    }
    if invoice.to_string().len() > 5_000_000 {
        return Err("The invoice and its embedded assets exceed the supported size.".into());
    }
    Ok(())
}

pub fn issue(db: &mut Connection, invoice: &Value, pdf: Vec<u8>) -> Result<String> {
    validate_document_size(invoice, &pdf)?;
    let tx = db.transaction().map_err(error)?;
    let preferences = settings(&tx)?;
    if preferences["seller"] != invoice["seller"] {
        return Err("The supplier settings changed. Reopen the draft before issuing.".into());
    }
    let amounts = validate(invoice, field(&preferences, "irp"))?;
    let fy = fiscal_year(date(field(invoice, "date"))?);
    let number = field(invoice, "number");
    let account = field(&preferences, "driveAccount");
    let reservation = links::claim(&tx,invoice,None,account)?;
    let id = reservation.as_ref().map(|(id,_)|id.clone()).unwrap_or_else(||Uuid::new_v4().to_string());
    let inserted = tx
        .execute(
            "INSERT INTO invoices(id,fy,number,day,data,pdf,total) VALUES(?1,?2,?3,?4,?5,?6,?7)
         ON CONFLICT(fy, number) DO NOTHING",
            params![
                id,
                fy,
                number,
                field(invoice, "date"),
                invoice.to_string(),
                pdf,
                amounts.totals.total
            ],
        )
        .map_err(error)?;
    if inserted == 0 {
        return Err("That invoice number already exists in this financial year.".into());
    }
    if let Some((_,file)) = reservation {
        links::enqueue(&tx,&id,&file,account)?;
    } else if preferences["driveAuto"].as_bool() == Some(true) {
        tx.execute(
            "INSERT INTO uploads(invoice,status,account) VALUES(?1,'Queued',?2)",
            params![id, field(&preferences, "driveAccount")],
        )
        .map_err(error)?;
    }
    // Commit the invoice and retire its matching draft together, even if the app closes immediately.
    tx.execute(
        "DELETE FROM draft WHERE id=1 AND json_extract(data,'$.number')=?1
         AND json_extract(data,'$.date')=?2",
        params![number, field(invoice, "date")],
    )
    .map_err(error)?;
    tx.commit().map_err(error)?;
    Ok(id)
}

pub fn revise(
    db: &mut Connection,
    id: &str,
    revision: i64,
    updated: &Value,
    pdf: Vec<u8>,
) -> Result<()> {
    validate_document_size(updated, &pdf)?;
    let tx = db.transaction().map_err(error)?;
    let original = invoice(&tx, id)?;
    let settings = settings(&tx)?;
    let supplier = original.get("seller").unwrap_or(&settings["seller"]);
    if &updated["seller"] != supplier {
        return Err("The saved supplier details changed. Reopen the invoice.".into());
    }
    let number = field(updated, "number");
    if field(&original, "number") != number {
        if !field(&original, "irn").is_empty() || !field(&original, "signedQr").is_empty() {
            return Err("Invoices with an IRN or signed QR cannot be renumbered here.".into());
        }
        let taken: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM invoices WHERE fy=?1 AND number=?2 AND id<>?3)",
            params![fiscal_year(date(field(&original,"date"))?), number, id],
            |r| r.get(0),
        ).map_err(error)?;
        if taken {
            return Err("That invoice number already exists in this financial year.".into());
        }
    }
    let day = field(updated, "date");
    if fiscal_year(date(day)?) != fiscal_year(date(field(&original, "date"))?) {
        return Err("The invoice date must stay in its original financial year.".into());
    }
    // A registered IRP payload describes the invoice as originally submitted.
    if !field(&original, "signedQr").is_empty() && (field(updated, "signedQr").is_empty() || field(updated, "signedQr") == field(&original, "signedQr")) {
        return Err("Review the correction in your IRP workflow and supply its updated signed QR before saving.".into());
    }
    let irp = if !field(&original, "irn").is_empty() { "external" } else { field(&settings, "irp") };
    let total = validate(updated, irp)?.totals.total;
    let paid: i64 = tx.query_row("SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice=?1",
        [id], |r| r.get(0)).map_err(error)?;
    if total < paid {
        return Err("The revised total is below the payments already recorded.".into());
    }
    let current: i64 = tx.query_row("SELECT COUNT(*) FROM invoice_revisions WHERE invoice=?1",
        [id], |r| r.get(0)).map_err(error)?;
    if revision != current {
        return Err("A newer revision exists. Discard this edit and reopen the invoice.".into());
    }
    tx.execute("INSERT INTO invoice_revisions(invoice,revision,data,pdf)
                SELECT id,?2,data,pdf FROM invoices WHERE id=?1", params![id,current]).map_err(error)?;
    tx.execute("UPDATE invoices SET day=?2,data=?3,pdf=?4,total=?5,number=?6 WHERE id=?1",
               params![id,day,updated.to_string(),pdf,total,number]).map_err(error)?;
    let auto = settings["driveAuto"].as_bool() == Some(true);
    let account = field(&settings, "driveAccount");
    tx.execute("DELETE FROM qr_grants WHERE invoice=?1",[id]).map_err(error)?;
    if let Some((_,file)) = links::claim(&tx,updated,Some(id),account)? {
        links::enqueue(&tx,id,&file,account)?;
    } else {
        let changed = tx.execute("UPDATE uploads SET status=CASE WHEN ?2 AND account=?3 THEN 'Queued' ELSE 'Outdated' END,
                    attempts=0,next_at=0,message='The local invoice was revised.' WHERE invoice=?1",params![id,auto,account]).map_err(error)?;
        if changed == 0 && auto {
            tx.execute("INSERT INTO uploads(invoice,status,account) VALUES (?1,'Queued',?2)",params![id,account]).map_err(error)?;
        }
    }
    tx.execute("DELETE FROM invoice_edit_drafts WHERE invoice=?1", [id]).map_err(error)?;
    tx.commit().map_err(error)
}

pub fn invoice(db: &Connection, id: &str) -> Result<Value> {
    let raw = db
        .query_row("SELECT data FROM invoices WHERE id=?1", [id], |r| r.get(0))
        .map_err(error)?;
    decode(raw)
}

fn legacy_files(root: &Path, folder: &str) -> Result<Vec<std::path::PathBuf>> {
    let path = root.join(folder);
    if !path.is_dir() {
        return Ok(Vec::new());
    }
    let mut files = Vec::new();
    for item in fs::read_dir(path).map_err(|e| e.to_string())? {
        let item = item.map_err(|e| e.to_string())?;
        if item.file_type().map_err(|e| e.to_string())?.is_file()
            && item.path().extension().and_then(|x| x.to_str()) == Some("json")
        {
            files.push(item.path());
        }
    }
    files.sort();
    Ok(files)
}

fn read_json(path: &Path) -> Result<Value> {
    if fs::metadata(path).map_err(|e| e.to_string())?.len() > 5_000_000 {
        return Err("JSON file exceeds 5 MB.".into());
    }
    serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
        .map_err(|_| "Invalid JSON.".into())
}

fn legacy_party(old: &Value, prefix: &str) -> Value {
    let get = |key: &str| field(old, &format!("{prefix}_{key}"));
    let address = [get("addr1"), get("addr2")].join("\n");
    json!({
        "name":get("name"), "address":address.trim(),
        "gstin":get("gstin"), "pan":get("pan"), "state":get("state_name"), "stateCode":get("state_code")
    })
}

fn normalized_date(value: &str) -> Result<String> {
    date(value)
        .or_else(|_| {
            chrono::NaiveDate::parse_from_str(value, "%d/%m/%Y")
                .map_err(|_| "Unrecognized date.".into())
        })
        .map(|d| d.to_string())
}

fn legacy_invoice(old: &Value) -> Result<Value> {
    let items = old["items"].as_array().ok_or("Missing items.")?;
    let lines: Vec<Value> = items.iter().map(|row| {
        let rate = ["cgst", "sgst"].iter().filter_map(|key| field(row,key).parse::<rust_decimal::Decimal>().ok())
            .sum::<rust_decimal::Decimal>().normalize().to_string();
        json!({"description":field(row,"desc"),"hsn":field(row,"sac"),"quantity":field(row,"qty"),
               "unit":field(row,"unit"),"unitPrice":field(row,"unit_price"),"gstRate":rate,"cessRate":field(row,"cess")})
    }).collect();
    let pos = field(old, "place_of_supply");
    let (code, label) = pos.split_once(['-', ' ']).unwrap_or(("", pos));
    let mut invoice = json!({
        "number":field(old,"invoice_no"),"date":normalized_date(field(old,"invoice_date"))?,
        "buyer":legacy_party(old,"buyer"),"ship":legacy_party(old,"shipper"),"items":lines,
        "regime":"split","placeOfSupply":label.trim(),"placeOfSupplyCode":code.trim(),
        "reverseCharge":field(old,"reverse_charge").eq_ignore_ascii_case("yes"),
        "notes":field(old,"note"),"paymentTerms":field(old,"payment_term"),
        "order":field(old,"order_no"),"orderDate":normalized_date(field(old,"order_date")).unwrap_or_default(),"journey":field(old,"journey_no"),
        "origin":field(old,"from_place"),"destination":field(old,"to_place"),
        "container":field(old,"container_no"),"containerSize":field(old,"container_size_ft"),
        "containerType":field(old,"container_type"),"containerStatus":field(old,"container_status_le"),
        "insurance":field(old,"insurance_by"),"transactionType":field(old,"transaction_type")
    });
    invoice["legacySource"] = json!("SSKT Python v13");
    Ok(invoice)
}

#[derive(Default, Serialize)]
pub struct ImportReport {
    pub invoices: usize,
    pub customers: usize,
    pub skipped: usize,
    pub warnings: Vec<String>,
}

pub fn import(db: &mut Connection, root: &Path) -> Result<ImportReport> {
    let docs = legacy_files(root, "invoices")?;
    let contacts = legacy_files(root, "clients")?;
    if docs.is_empty() && contacts.is_empty() {
        return Err("Choose the folder containing the old invoices or clients directories.".into());
    }
    let mut report = ImportReport::default();
    let tx = db.transaction().map_err(error)?;
    for path in docs {
        let entry = (|| -> Result<_> {
            let old = read_json(&path)?;
            let data = legacy_invoice(&old)?;
            let number = field(&data, "number");
            if number.is_empty() {
                return Err("Missing invoice number.".into());
            }
            let day = field(&data, "date");
            let fy = fiscal_year(date(day)?);
            let total = old["total_invoice"]
                .as_f64()
                .filter(|v| v.is_finite())
                .map(|v| (v * 100.0).round() as i64)
                .or_else(|| quote(&data).ok().map(|q| q.totals.total))
                .unwrap_or(0);
            let pdf_file = root
                .join("pdfs")
                .join(path.file_stem().ok_or("Missing filename.")?)
                .with_extension("pdf");
            let pdf = fs::metadata(&pdf_file)
                .ok()
                .filter(|m| m.len() <= 32 * 1024 * 1024)
                .and_then(|_| fs::read(pdf_file).ok())
                .filter(|p| p.starts_with(b"%PDF-"));
            Ok((data, fy, total, pdf))
        })();
        match entry {
            Ok((data, fy, total, pdf)) => {
                let count = tx.execute(
                    "INSERT INTO invoices(id,fy,number,day,data,pdf,total,legacy) VALUES(?1,?2,?3,?4,?5,?6,?7,1)
                     ON CONFLICT(fy, number) DO NOTHING",
                    params![Uuid::new_v4().to_string(), fy, field(&data,"number"), field(&data,"date"), data.to_string(), pdf, total],
                ).map_err(error)?;
                report.invoices += count;
                report.skipped += 1 - count;
            }
            Err(message) => {
                report.skipped += 1;
                report.warnings.push(format!(
                    "{} — {message}",
                    path.file_name().unwrap_or_default().to_string_lossy()
                ));
            }
        }
    }
    for path in contacts {
        match read_json(&path) {
            Ok(old) => {
                let buyer = legacy_party(&old, "buyer");
                let name = field(&buyer, "name");
                let label = if name.is_empty() {
                    path.file_stem()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned()
                } else {
                    name.to_string()
                };
                let existing: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM customers WHERE json_extract(data,'$.name')=?1 COLLATE NOCASE
                     AND COALESCE(json_extract(data,'$.billing.address'),'')=?2
                     AND COALESCE(json_extract(data,'$.billing.gstin'),'')=?3
                     AND COALESCE(json_extract(data,'$.shipping.address'),'')=?4)",
                    params![label, field(&buyer,"address"), field(&buyer,"gstin"), field(&legacy_party(&old,"shipper"),"address")],
                    |r| r.get(0)).map_err(error)?;
                if existing {
                    report.skipped += 1;
                } else {
                    save_customer(
                        &tx,
                        json!({"name":label,"billing":buyer,"shipping":legacy_party(&old,"shipper")}),
                    )?;
                    report.customers += 1;
                }
            }
            Err(message) => {
                report.skipped += 1;
                report.warnings.push(format!(
                    "{} — {message}",
                    path.file_name().unwrap_or_default().to_string_lossy()
                ));
            }
        }
    }
    if let Ok(old) = read_json(&root.join("settings.json")) {
        let mut s = settings(&tx)?;
        if let Some(n) = old["next_counter"]
            .as_i64()
            .filter(|n| *n > 0 && *n <= 999_999_999_999)
        {
            let year = i64::from(fiscal_year(Local::now().date_naive()));
            let current = if s["legacyCounterYear"].as_i64() == Some(year) {
                s["legacyCounter"].as_i64().unwrap_or(1)
            } else {
                1
            };
            s["legacyCounter"] = json!(current.max(n));
            s["legacyCounterYear"] = json!(year);
        }
        if field(&s["seller"], "name").is_empty() {
            s["seller"] = json!({"name":field(&old,"company_name"),"address":field(&old,"registered_office"),
                                 "gstin":field(&old,"gstin"),"pan":field(&old,"pan"),"website":field(&old,"website"),"tagline":field(&old,"tagline"),
                                 "state":field(&old,"state"),"stateCode":field(&old,"state_code")});
        }
        set_settings(&tx, &s)?;
    }
    tx.commit().map_err(error)?;
    Ok(report)
}

pub fn services(db: &Connection) -> Result<Vec<Value>> {
    let mut stmt = db
        .prepare(
            "SELECT data FROM services ORDER BY json_extract(data,'$.description') COLLATE NOCASE",
        )
        .map_err(error)?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(error)?;
    rows.map(|r| decode(r.map_err(error)?)).collect()
}

pub fn save_service(db: &Connection, mut service: Value) -> Result<Value> {
    if field(&service, "description").is_empty() || service.to_string().len() > 10_000 {
        return Err("Add a service description and keep the entry under 10 KB.".into());
    }
    service["quantity"] = json!("1");
    quote(&json!({"regime":"igst","items":[service.clone()]}))?;
    let id = if field(&service, "id").is_empty() {
        Uuid::new_v4()
    } else {
        Uuid::parse_str(field(&service, "id")).map_err(|_| "Invalid service ID.")?
    };
    service["id"] = json!(id.to_string());
    db.execute(
        "INSERT INTO services VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
        params![id.to_string(), service.to_string()],
    )
    .map_err(error)?;
    Ok(service)
}

pub fn payments(db: &Connection, invoice: &str) -> Result<Vec<Value>> {
    let mut stmt = db
        .prepare("SELECT data FROM payments WHERE invoice=?1 ORDER BY day DESC,rowid DESC")
        .map_err(error)?;
    let rows = stmt
        .query_map([invoice], |r| r.get::<_, String>(0))
        .map_err(error)?;
    rows.map(|r| decode(r.map_err(error)?)).collect()
}

// Never accept computed amounts from the webview. TDS is reference metadata only.
fn normalize_tds(value: &mut Value, paise: i64) -> Result<()> {
    use rust_decimal::{prelude::ToPrimitive, Decimal};
    if value.get("tds").is_some_and(|v| !v.is_string()) {
        return Err("Enter TDS as a rupee amount or percentage.".into());
    }
    let tds = field(value, "tds").trim().to_owned();
    let fields = value.as_object_mut().ok_or("Invalid payment.")?;
    fields.remove("tdsPaise");
    fields.remove("tds");
    if let Some(points) = tds_points(value)? {
        let reference = (i128::from(paise) * i128::from(points) + 5000) / 10000;
        value["tdsPaise"] = json!(reference as i64);
    } else if !tds.is_empty() {
        let invalid = "Enter a non-negative TDS amount with up to two decimal places.";
        if !tds.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
            return Err(invalid.into());
        }
        let withholding = Decimal::from_str_exact(&tds).map_err(|_| invalid)?;
        if withholding.scale() > 2 || withholding > Decimal::from(1_000_000_000_000_i64) {
            return Err(invalid.into());
        }
        let reference = (withholding * Decimal::from(100)).to_i64().ok_or(invalid)?;
        value["tdsPaise"] = json!(reference);
    }
    Ok(())
}

// A pending instruction has no receipt date or tax effect. A percentage
// is only converted to money when a real receipt is recorded.
pub fn set_next_tds(db: &Connection, invoice: &str, mut entry: Value) -> Result<()> {
    if entry.to_string().len()>150 { return Err("Check the TDS entry.".into()); }
    let open:bool = db.query_row("SELECT total > COALESCE((SELECT SUM(amount) FROM payments WHERE invoice=?1),0)
        FROM invoices WHERE id=?1",[invoice],|r|r.get(0)).map_err(error)?;
    if !open {return Err("Edit TDS in Payment history for a paid invoice.".into());}
    normalize_tds(&mut entry,0)?;
    let rate=field(&entry,"tdsRate");
    let amount=entry["tdsPaise"].as_i64();
    if rate.is_empty() && amount.is_none() {
        db.execute("DELETE FROM next_tds WHERE invoice=?1",[invoice]).map_err(error)?;
    } else {
        let (rate,paise)=if rate.is_empty(){(None,amount)}else{(Some(rate),None)};
        db.execute("INSERT OR REPLACE INTO next_tds(invoice,rate,paise) VALUES(?1,?2,?3)",
            params![invoice,rate,paise]).map_err(error)?;
    }
    Ok(())
}

pub fn update_tds(db: &mut Connection, invoice: &str, id: &str, mut input: Value) -> Result<()> {
    let tx = db.transaction().map_err(error)?;
    let (paise,raw): (i64,String) = tx.query_row(
        "SELECT amount,data FROM payments WHERE id=?1 AND invoice=?2",
        params![id,invoice], |r| Ok((r.get(0)?, r.get(1)?))
    ).map_err(|_| "This payment is unavailable. Reopen the invoice.")?;
    if input.to_string().len() > 150 { return Err("Check the TDS entry.".into()); }
    normalize_tds(&mut input, paise)?;
    let mut row = decode(raw)?;
    let fields = row.as_object_mut().ok_or("Invalid saved payment.")?;
    fields.remove("tds");
    for key in ["tdsRate", "tdsPaise"] {
        fields.remove(key);
        if let Some(v) = input.get(key).filter(|v| v.as_str() != Some("")) {
            fields.insert(key.to_string(), v.clone());
        }
    }
    tx.execute("UPDATE payments SET data=?3 WHERE id=?1 AND invoice=?2",
        params![id, invoice, row.to_string()]).map_err(error)?;
    tx.commit().map_err(error)
}

pub fn save_payment(db: &mut Connection, invoice: &str, mut value: Value) -> Result<()> {
    use rust_decimal::{prelude::ToPrimitive, Decimal};
    use std::str::FromStr;
    let id = Uuid::parse_str(field(&value, "id"))
        .map_err(|_| "A payment needs a valid reference ID.")?;
    let input = field(&value, "amount");
    if input.is_empty() || !input.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        return Err("Enter the payment amount in rupees.".into());
    }
    let amount = Decimal::from_str(input).map_err(|_| "Enter a valid payment amount.")?;
    if amount <= Decimal::ZERO
        || amount.scale() > 2
        || amount > Decimal::from(1_000_000_000_000_i64)
    {
        return Err("Use a positive payment amount with up to two decimal places.".into());
    }
    let paise = (amount * Decimal::from(100))
        .to_i64()
        .ok_or("Payment amount is too large.")?;
    let day = date(field(&value, "date"))?;
    if day > Local::now().date_naive() {
        return Err("Record a payment after it has been received.".into());
    }
    if !matches!(
        field(&value, "method"),
        "UPI" | "Bank transfer" | "Cash" | "Other"
    ) || value.to_string().len() > 2_000
    {
        return Err("Choose a payment method and keep the note under 2 KB.".into());
    }
    value["id"] = json!(id.to_string());
    value["invoice"] = json!(invoice);
    value["amount"] = json!(amount.normalize().to_string());
    value["paise"] = json!(paise);
    normalize_tds(&mut value, paise)?;
    let tx = db.transaction().map_err(error)?;
    let existing: Option<String> = tx
        .query_row(
            "SELECT data FROM payments WHERE id=?1",
            [id.to_string()],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    if let Some(existing) = existing {
        if decode(existing)? == value {
            return Ok(());
        }
        return Err(
            "That payment reference has already been used. Reopen the payment form.".into(),
        );
    }
    let total: i64 = tx
        .query_row("SELECT total FROM invoices WHERE id=?1", [invoice], |r| {
            r.get(0)
        })
        .map_err(error)?;
    let paid: i64 = tx
        .query_row(
            "SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice=?1",
            [invoice],
            |r| r.get(0),
        )
        .map_err(error)?;
    if paise > total - paid {
        return Err("The payment exceeds the outstanding invoice amount.".into());
    }
    tx.execute(
        "INSERT INTO payments(id,invoice,amount,day,data) VALUES(?1,?2,?3,?4,?5)",
        params![
            id.to_string(),
            invoice,
            paise,
            day.to_string(),
            value.to_string()
        ],
    )
    .map_err(error)?;
    tx.execute("DELETE FROM next_tds WHERE invoice=?1",[invoice]).map_err(error)?;
    tx.commit().map_err(error)?;
    Ok(())
}

pub fn last_backup(db: &Connection) -> Result<Option<String>> {
    db.query_row(
        "SELECT value FROM workspace_meta WHERE key='lastBackup'",
        [],
        |r| r.get(0),
    )
    .optional()
    .map_err(error)
}

pub fn backup_to(db: &Connection, path: &Path) -> Result<()> {
    if path.exists() {
        return Err("Choose a new filename for this backup.".into());
    }
    db.execute("VACUUM INTO ?1", [path.to_string_lossy().as_ref()])
        .map_err(error)?;
    db.execute("INSERT INTO workspace_meta VALUES('lastBackup',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [Local::now().to_rfc3339()]).map_err(error)?;
    Ok(())
}

fn copy_database(source: &Connection, destination: &mut Connection) -> Result<()> {
    use rusqlite::backup::{Backup, StepResult};
    let backup = Backup::new(source, destination).map_err(error)?;
    match backup.step(-1).map_err(error)? {
        StepResult::Done => Ok(()),
        _ => Err("The backup is busy. Close the other program using it and try again.".into()),
    }
}

fn preupgrade_copy(source: &Connection, path: &Path) -> Result<()> {
    let folder=path.parent().filter(|p|!p.as_os_str().is_empty()).unwrap_or_else(||Path::new("."));
    let stem=path.file_stem().and_then(|n|n.to_str()).ok_or("Could not identify the workspace for a local rollback backup.")?;
    let name=format!("{stem}-before-beta18-{}.sqlite",Uuid::new_v4());
    let temp=tempfile::NamedTempFile::new_in(folder)
        .map_err(|_| "Could not create a local pre-upgrade backup. No data was migrated.")?;
    {
        let mut destination=Connection::open(temp.path()).map_err(error)?;
        copy_database(source,&mut destination)?;
        destination.execute_batch("PRAGMA journal_mode=DELETE;").map_err(error)?;
        let health:String=destination.query_row("PRAGMA integrity_check",[],|r|r.get(0)).map_err(error)?;
        if health!="ok" { return Err("The pre-upgrade backup could not be verified. No data was migrated.".into()); }
    }
    temp.as_file().sync_all().map_err(|_|"Could not flush the pre-upgrade backup. No data was migrated.")?;
    temp.persist_noclobber(folder.join(name))
        .map_err(|_|"Could not preserve the pre-upgrade backup. No data was migrated.")?;
    Ok(())
}

pub fn restore_from(db: &mut Connection, path: &Path, safety: &Path) -> Result<()> {
    use rusqlite::OpenFlags;
    let source =
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(error)?;
    let health: String = source
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .map_err(error)?;
    if health != "ok" {
        return Err("This backup did not pass its integrity check.".into());
    }
    for table in ["settings", "draft", "customers", "invoices", "uploads"] {
        let exists: bool = source
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
                [table],
                |r| r.get(0),
            )
            .map_err(error)?;
        if !exists {
            return Err("Select a workspace backup created by Invoicer In.".into());
        }
    }
    let extras: i64 = source
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type IN ('trigger','view')",
            [],
            |r| r.get(0),
        )
        .map_err(error)?;
    if extras != 0 {
        return Err("This database contains unsupported custom schema objects.".into());
    }
    let staging = tempfile::tempdir().map_err(|e| e.to_string())?;
    let mut candidate = Connection::open(staging.path().join("workspace.sqlite")).map_err(error)?;
    copy_database(&source, &mut candidate)?;
    initialize(&candidate)?;
    // Exercise the schema and JSON before creating a safety copy or changing live data.
    let mut preferences = settings(&candidate)?;
    customers(&candidate)?;
    services(&candidate)?;
    invoices(&candidate)?;
    crate::expenses::list(&candidate)?;
    crate::expenses::validate_related(&candidate)?;
    let foreign_errors: i64 = candidate
        .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
            r.get(0)
        })
        .map_err(error)?;
    if foreign_errors != 0 {
        return Err("The backup contains inconsistent invoice records.".into());
    }
    preferences["driveAuto"] = json!(false);
    preferences["driveDaily"] = json!(false);
    preferences["driveAccount"] = settings(db)?["driveAccount"].clone();
    candidate.execute("DELETE FROM qr_grants",[]).map_err(error)?;
    db.execute("DELETE FROM temp.qr_plan",[]).map_err(error)?;
    candidate.execute("DELETE FROM workspace_meta WHERE key IN ('driveLast','driveError','driveRetry')",[]).map_err(error)?;
    set_settings(&candidate, &preferences)?;
    candidate.execute("UPDATE uploads SET status='Paused',message='Restored backup. Reconnect Drive before uploading.' WHERE status IN ('Queued','Retrying','Uploading','Failed')",[]).map_err(error)?;
    backup_to(db, safety)?;
    copy_database(&candidate, db)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn issued_invoice_is_unique_by_financial_year_and_keeps_contact_snapshot() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut db = store.lock().unwrap();
        let supplier =
            json!({"name":"Example Supplier","address":"Sample Road","gstin":"27ABCDE1234F1Z5"});
        set_settings(
            &db,
            &json!({"seller":supplier,"irp":"notRequired","driveAuto":false}),
        )
        .unwrap();
        let buyer = json!({"name":"Example Buyer","address":"Original billing address","state":"Maharashtra","stateCode":"27"});
        let mut saved =
            save_customer(&db, json!({"name":"Example Buyer","billing":buyer})).unwrap();
        let mut record = json!({
            "seller":supplier,"buyer":buyer,"number":"INV-0001","date":"2026-11-04","placeOfSupply":"Maharashtra",
            "placeOfSupplyCode":"27","regime":"split","items":[{"description":"Freight","hsn":"996511","unit":"NOS",
            "quantity":"1","unitPrice":"100","gstRate":"18"}]
        });
        db.execute("INSERT INTO draft VALUES(1,?1)", [record.to_string()])
            .unwrap();
        let id = issue(&mut db, &record, b"%PDF-test".to_vec()).unwrap();
        let count_drafts = |db: &Connection| {
            db.query_row("SELECT COUNT(*) FROM draft", [], |r| r.get::<_, i64>(0))
                .unwrap()
        };
        assert_eq!(count_drafts(&db), 0);
        db.execute("INSERT INTO draft VALUES(1,?1)", [record.to_string()])
            .unwrap();
        assert_eq!(next_number(&db, "2026-11-04").unwrap(), "INV-0002");
        assert!(issue(&mut db, &record, b"%PDF-test".to_vec()).is_err());
        let retained: String = db.query_row("SELECT data FROM draft", [], |r| r.get(0)).unwrap();
        assert_eq!(retained, record.to_string());
        saved["billing"]["address"] = json!("Updated address");
        save_customer(&db, saved).unwrap();
        assert_eq!(
            invoice(&db, &id).unwrap()["buyer"]["address"],
            "Original billing address"
        );
        record["date"] = json!("2027-04-01");
        assert!(issue(&mut db, &record, b"%PDF-test".to_vec()).is_ok());
        assert_eq!(count_drafts(&db), 1);
    }

    #[test]
    fn imports_legacy_invoice_pdf_and_contact_once() {
        let root = std::env::temp_dir().join(format!("invoice-import-{}", Uuid::new_v4()));
        for folder in ["invoices", "clients", "pdfs"] {
            fs::create_dir_all(root.join(folder)).unwrap();
        }
        let record = json!({
            "invoice_no":"INV-0012","invoice_date":"04/11/2026","buyer_name":"Example Buyer","buyer_addr1":"Sample street",
            "shipper_name":"Warehouse","shipper_addr1":"Dispatch street","total_invoice":118.0,
            "items":[{"desc":"Freight","sac":"996511","qty":"1","unit":"NOS","unit_price":"100","cgst":"9","sgst":"9"}]
        });
        fs::write(root.join("invoices/INV-0012.json"), record.to_string()).unwrap();
        fs::write(root.join("clients/Buyer.json"), record.to_string()).unwrap();
        fs::write(root.join("pdfs/INV-0012.pdf"), b"%PDF-test").unwrap();
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut db = store.lock().unwrap();
        let first = import(&mut db, &root).unwrap();
        let second = import(&mut db, &root).unwrap();
        assert_eq!((first.invoices, first.customers, first.skipped), (1, 1, 0));
        assert_eq!(
            (second.invoices, second.customers, second.skipped),
            (0, 0, 2)
        );
        let records = invoices(&db).unwrap();
        assert_eq!(
            (records[0].total, records[0].has_pdf, records[0].legacy),
            (11_800, true, true)
        );
        assert_eq!(next_number(&db, "2026-11-04").unwrap(), "INV-0013");
        assert_eq!(
            customers(&db).unwrap()[0]["shipping"]["address"],
            "Dispatch street"
        );
        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod workflow_tests {
    use super::*;
    #[test]
    fn percent_uses_received_money_only() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut db = store.lock().unwrap();
        let id = sample_invoice(&mut db);
        for rate in ["-1","1.001","100.01","a",".."] {
            assert!(save_customer(&db, json!({"name":"Demo","tdsRate":rate})).is_err());
        }
        let customer = save_customer(&db, json!({"name":"Demo","tdsRate":"2.5"})).unwrap();
        assert_eq!(customer["tdsRate"], "2.5");
        let payment = json!({"id":Uuid::new_v4().to_string(),"amount":"10.20",
            "date":"2020-01-01","method":"UPI","tdsRate":"2.5","tds":"88"});
        save_payment(&mut db, &id, payment.clone()).unwrap();
        save_payment(&mut db, &id, payment).unwrap();
        assert_eq!(payments(&db, &id).unwrap()[0]["tdsPaise"], 26);
        assert_eq!(invoices(&db).unwrap()[0].balance, 10780);
    }

    #[test]
    fn pending_tds_is_not_a_payment_and_is_consumed_exactly_once() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut db = store.lock().unwrap();
        let i = sample_invoice(&mut db);
        set_next_tds(&db,&i,json!({"tds":"5.15"})).unwrap();
        assert_eq!(invoices(&db).unwrap()[0].next_tds_paise,Some(515));
        set_next_tds(&db,&i,json!({"tdsRate":"2"})).unwrap();
        let row=invoices(&db).unwrap().remove(0);
        assert_eq!(row.next_tds_rate.as_deref(),Some("2"));
        assert_eq!((row.next_tds_paise,row.balance),(None,11800));
        let report=crate::report::snapshot(&mut db,"2020-01-01","2020-01-03").unwrap();
        assert_eq!(report["invoices"][0]["tdsPaise"],0);
        assert_eq!(report["receipts"].as_array().unwrap().len(),0);
        save_payment(&mut db,&i,json!({"id":Uuid::new_v4().to_string(),"date":"2020-01-03",
            "method":"UPI","amount":"50","tdsRate":"2"})).unwrap();
        assert_eq!(invoices(&db).unwrap()[0].next_tds_rate,None);
        assert_eq!(payments(&db,&i).unwrap()[0]["tdsPaise"],100);
    }

    #[test]
    fn edit_receipt_tds_preserves_paid_invoice_and_other_fields() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut db = store.lock().unwrap();
        let invoice = sample_invoice(&mut db);
        let id = Uuid::new_v4().to_string();
        save_payment(&mut db,&invoice,json!({"id":id,"date":"2020-01-02","method":"Cash",
            "reference":"cash slip","amount":"118","note":"memo"})).unwrap();
        for wrong in [json!({"tds":"-2"}), json!({"tdsRate":"101"}),json!({"tds":"1.011"})] {
            assert!(update_tds(&mut db,&invoice,&id,wrong).is_err());
        }
        assert!(update_tds(&mut db,"other",&id,json!({"tds":"5"})).is_err());
        update_tds(&mut db,&invoice,&id,json!({"tdsRate":"2.5","amount":"1","tdsPaise":13})).unwrap();
        let report = crate::report::snapshot(&mut db,"2020-01-02","2020-01-02").unwrap();
        assert_eq!(report["receipts"][0]["tdsPaise"],295);
        assert_eq!(report["receipts"][0]["tdsRate"],"2.5");
        assert_eq!(report["receipts"][0]["paise"],11800);
        update_tds(&mut db,&invoice,&id,json!({"tds":"201.25"})).unwrap();
        let r = payments(&db,&invoice).unwrap();
        assert_eq!(r[0]["tdsPaise"],20125);
        assert!(r[0].get("tdsRate").is_none());
        assert_eq!(r[0]["note"],"memo");
        assert_eq!(r[0]["reference"],"cash slip");
        update_tds(&mut db,&invoice,&id,json!({"tds":""})).unwrap();
        assert!(payments(&db,&invoice).unwrap()[0].get("tdsPaise").is_none());
        assert_eq!(invoices(&db).unwrap()[0].payment_status,"Paid");
    }

    #[test]
    fn tds_is_optional_reference_only() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut db = store.lock().unwrap();
        let id = sample_invoice(&mut db);
        let mut payment = json!({"id":Uuid::new_v4().to_string(),"method":"UPI",
            "amount":"116","date":"2020-01-01","tdsPaise":999});
        for bad in ["-1", "0.009", "bad", "1e5"] {
            payment["tds"] = json!(bad);
            assert!(save_payment(&mut db, &id, payment.clone()).is_err());
        }
        payment["tds"] = json!("2.00");
        save_payment(&mut db, &id, payment).unwrap();
        let row = &invoices(&db).unwrap()[0];
        assert_eq!((row.paid, row.balance), (11600, 200));
        assert_ne!(row.payment_status, "Paid");
        assert_eq!(payments(&db, &id).unwrap()[0]["tdsPaise"], 200);
    }

    fn sample_invoice(db: &mut Connection) -> String {
        let seller = json!({"name":"Demo","address":"Demo road","gstin":"27ABCDE1234F1Z5"});
        set_settings(
            db,
            &json!({"seller":seller,"irp":"notRequired","driveAuto":false}),
        )
        .unwrap();
        issue(db,&json!({"seller":seller,"buyer":{"name":"Buyer","address":"Demo","state":"Maharashtra","stateCode":"27"},
          "date":"2020-01-01","dueDate":"2020-02-01","number":"INV-0001","placeOfSupply":"Maharashtra","placeOfSupplyCode":"27","regime":"split",
          "items":[{"description":"Service","hsn":"996511","unit":"NOS","quantity":"1","unitPrice":"100","gstRate":"18"}]}),b"%PDF-demo".to_vec()).unwrap()
    }
    #[test]
    fn editing_preserves_invoice_identity_original_pdf_payments_and_other_draft() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut db = store.lock().unwrap();
        let id=sample_invoice(&mut db);
        let original=invoice(&db,&id).unwrap();
        db.execute("INSERT INTO draft VALUES(1,'{}')",[]).unwrap();
        db.execute("INSERT INTO invoice_edit_drafts VALUES(?1,'{}')",[&id]).unwrap();
        save_payment(&mut db,&id,json!({"id":Uuid::new_v4().to_string(),"amount":"40","date":"2020-01-01","method":"Cash"})).unwrap();
        let mut updated=original.clone();
        updated["items"][0]["unitPrice"]=json!("200");
        updated["items"][0]["cessRate"]=json!("0");
        revise(&mut db,&id,0,&updated,b"%PDF-revised".to_vec()).unwrap();
        let rows=invoices(&db).unwrap();
        assert_eq!(rows.len(),1);
        assert_eq!((rows[0].total,rows[0].balance,rows[0].revision),(23600,19600,1));
        assert_eq!(rows[0].id,id);
        let (archive,pdf):(String,Vec<u8>)=db.query_row("SELECT data,pdf FROM invoice_revisions WHERE invoice=?1 AND revision=0",[&id],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
        assert_eq!(decode(archive).unwrap(),original);
        assert_eq!(pdf,b"%PDF-demo");
        assert_eq!(db.query_row("SELECT COUNT(*) FROM draft",[],|r|r.get::<_,i64>(0)).unwrap(),1);
        assert_eq!(db.query_row("SELECT COUNT(*) FROM invoice_edit_drafts",[],|r|r.get::<_,i64>(0)).unwrap(),0);
        assert!(revise(&mut db,&id,0,&updated,b"%PDF-stale".to_vec()).is_err());
        updated["items"][0]["unitPrice"]=json!("0");
        assert!(revise(&mut db,&id,1,&updated,b"%PDF-too-low".to_vec()).is_err());
        assert_eq!(invoices(&db).unwrap()[0].revision,1);
    }

    #[test]
    fn correcting_an_invoice_number_preserves_history_and_rejects_conflicts() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut db = store.lock().unwrap();
        let id = sample_invoice(&mut db);
        let original = invoice(&db, &id).unwrap();
        let mut second = original.clone();
        second["number"] = json!("INV-0002");
        issue(&mut db, &second, b"%PDF-two".to_vec()).unwrap();
        save_payment(&mut db, &id, json!({"id":Uuid::new_v4().to_string(),
            "amount":"40","date":"2020-01-01","method":"Cash"})).unwrap();
        second["number"] = json!("inv-0002");
        assert!(revise(&mut db, &id, 0, &second, b"%PDF-wrong".to_vec()).is_err());
        assert_eq!(invoice(&db, &id).unwrap(), original);
        second["number"] = json!("INV-0011");
        revise(&mut db, &id, 0, &second, b"%PDF-new".to_vec()).unwrap();
        let registered = invoices(&db).unwrap().into_iter().find(|r| r.id == id).unwrap();
        assert_eq!(registered.number, "INV-0011");
        assert_eq!(registered.paid, 4000);
        assert_eq!(registered.revision, 1);
        assert_eq!(next_number(&db, "2020-01-02").unwrap(), "INV-0012");
        let old: String = db.query_row("SELECT data FROM invoice_revisions WHERE invoice=?1",
            [&id], |r| r.get(0)).unwrap();
        assert_eq!(decode(old).unwrap(), original);
        db.execute("UPDATE invoices SET data=json_set(data,'$.irn','protected') WHERE id=?1", [&id]).unwrap();
        assert!(revise(&mut db, &id, 1, &original, b"%PDF-rejected".to_vec()).is_err());
    }

    #[test]
    fn payments_are_idempotent_exact_and_cannot_overpay() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut db = store.lock().unwrap();
        let invoice = sample_invoice(&mut db);
        let mut payment = json!({"id":Uuid::new_v4().to_string(),"amount":"50.25","date":"2020-01-01","method":"UPI","reference":"demo"});
        save_payment(&mut db, &invoice, payment.clone()).unwrap();
        save_payment(&mut db, &invoice, payment.clone()).unwrap();
        let row = &invoices(&db).unwrap()[0];
        assert_eq!(
            (row.paid, row.balance, row.payment_status.as_str()),
            (5025, 6775, "Overdue")
        );
        payment["amount"] = json!("60");
        assert!(save_payment(&mut db, &invoice, payment.clone()).is_err());
        payment["id"] = json!(Uuid::new_v4().to_string());
        payment["amount"] = json!("67.76");
        assert!(save_payment(&mut db, &invoice, payment.clone()).is_err());
        payment["amount"] = json!("67.75");
        save_payment(&mut db, &invoice, payment).unwrap();
        assert_eq!(invoices(&db).unwrap()[0].payment_status, "Paid");
        assert_eq!(payments(&db, &invoice).unwrap().len(), 2);
    }
    #[test]
    fn backup_restore_keeps_records_and_saves_the_replaced_workspace() {
        let root = std::env::temp_dir().join(format!("invoicer-restore-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut db = store.lock().unwrap();
        let invoice = sample_invoice(&mut db);
        save_service(
            &db,
            json!({"description":"Saved service","unitPrice":"12.50","gstRate":"18"}),
        )
        .unwrap();
        let payment = json!({"id":Uuid::new_v4().to_string(),"amount":"10","date":"2020-01-01","method":"Cash"});
        save_payment(&mut db, &invoice, payment).unwrap();
        db.execute(
            "INSERT INTO uploads(invoice,status,account) VALUES(?1,'Queued','demo')",
            [&invoice],
        )
        .unwrap();
        backup_to(&db, &root.join("backup.sqlite")).unwrap();
        let mut changed = settings(&db).unwrap();
        changed["seller"]["name"] = json!("Changed supplier");
        set_settings(&db, &changed).unwrap();
        restore_from(
            &mut db,
            &root.join("backup.sqlite"),
            &root.join("safety.sqlite"),
        )
        .unwrap();
        assert_eq!(settings(&db).unwrap()["seller"]["name"], "Demo");
        assert_eq!(services(&db).unwrap().len(), 1);
        assert_eq!(payments(&db, &invoice).unwrap().len(), 1);
        let status: String = db
            .query_row("SELECT status FROM uploads", [], |r| r.get(0))
            .unwrap();
        assert_eq!(status, "Paused");
        assert_eq!(
            settings(&Connection::open(root.join("safety.sqlite")).unwrap()).unwrap()["seller"]
                ["name"],
            "Changed supplier"
        );
        let invalid = Connection::open(root.join("unrelated.sqlite")).unwrap();
        invalid.execute_batch("CREATE TABLE unrelated(a);").unwrap();
        drop(invalid);
        assert!(restore_from(
            &mut db,
            &root.join("unrelated.sqlite"),
            &root.join("unused.sqlite")
        )
        .is_err());
        assert!(!root.join("unused.sqlite").exists());
        assert_eq!(invoices(&db).unwrap().len(), 1);
        drop(db);
        drop(store);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn reconciles_all_three_original_schemas_with_rollback_copy_and_financial_totals() {
        use sha2::{Digest,Sha256};
        for version in [16,171,172] {
            let root=tempfile::tempdir().unwrap();
            let path=root.path().join("workspace.sqlite");
            let seed=Store::open(Path::new(":memory:")).unwrap();
            let mut seeded=seed.lock().unwrap();
            let inv=sample_invoice(&mut seeded);
            save_payment(&mut seeded,&inv,json!({"id":Uuid::new_v4().to_string(),
                "date":"2020-01-03","method":"Cash","amount":"50","tdsRate":"2"})).unwrap();
            let expense=Uuid::new_v4().to_string();
            let vendor=Uuid::new_v4().to_string();
            let receipt=Uuid::new_v4().to_string();
            let marker=b"%PDF-1.7\nSYNTHETIC_BETA18_ROLLBACK_CHECK\n%%EOF".to_vec();
            let digest=format!("{:x}",Sha256::digest(&marker));
            {
                let mut fixture=Connection::open(&path).unwrap();
                copy_database(&seeded,&mut fixture).unwrap();
                fixture.execute_batch(
                    "PRAGMA foreign_keys=OFF; DROP TABLE expense_receipts; DROP TABLE expenses; DROP TABLE vendors;
                     CREATE TABLE expenses(id TEXT PRIMARY KEY NOT NULL,day TEXT NOT NULL,payee TEXT NOT NULL,
                     category TEXT NOT NULL,amount INTEGER NOT NULL CHECK(amount>0),method TEXT NOT NULL,
                     reference TEXT NOT NULL,notes TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0)) STRICT;
                     CREATE INDEX expenses_day ON expenses(day);").unwrap();
                if version==171 {
                    fixture.execute_batch(
                        "CREATE TABLE vendors(id TEXT PRIMARY KEY,name TEXT NOT NULL COLLATE NOCASE UNIQUE,data TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0)) STRICT;
                         CREATE TABLE expense_vendors(expense TEXT PRIMARY KEY REFERENCES expenses(id) ON DELETE CASCADE,vendor TEXT NOT NULL REFERENCES vendors(id)) STRICT;
                         CREATE TABLE expense_files(id TEXT PRIMARY KEY,expense TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,name TEXT NOT NULL,data BLOB NOT NULL CHECK(length(data) BETWEEN 1 AND 5242880)) STRICT;").unwrap();
                } else if version==172 {
                    fixture.execute_batch(
                        "CREATE TABLE vendors(id TEXT PRIMARY KEY NOT NULL,name TEXT NOT NULL,contact TEXT NOT NULL,phone TEXT NOT NULL,
                         email TEXT NOT NULL,notes TEXT NOT NULL,archived INTEGER NOT NULL CHECK(archived IN (0,1)),revision INTEGER NOT NULL CHECK(revision>0)) STRICT;
                         ALTER TABLE expenses ADD COLUMN vendor_id TEXT REFERENCES vendors(id) ON DELETE RESTRICT;
                         CREATE TABLE expense_receipts(id TEXT PRIMARY KEY NOT NULL,expense_id TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
                         name TEXT NOT NULL,mime TEXT NOT NULL,sha256 TEXT NOT NULL,bytes BLOB NOT NULL CHECK(length(bytes)>0 AND length(bytes)<=10485760),UNIQUE(expense_id,sha256)) STRICT;").unwrap();
                }
                fixture.execute("INSERT INTO expenses(id,day,payee,category,amount,method,reference,notes,revision)
                    VALUES(?1,'2020-01-03','Original payee','Fuel',2000,'Cash','TEST','Historical expense',3)",[&expense]).unwrap();
                if version==171 {
                    let v=json!({"id":vendor,"name":"Example Vendor","contact":"Demo","phone":"","email":"",
                        "gstin":"27ABCDE1234F1Z5","address":"Sample road","category":"Fuel","method":"Cash",
                        "archived":false,"revision":4});
                    fixture.execute("INSERT INTO vendors VALUES(?1,'Example Vendor',?2,4)",params![vendor,v.to_string()]).unwrap();
                    fixture.execute("INSERT INTO expense_vendors VALUES(?1,?2)",params![expense,vendor]).unwrap();
                    fixture.execute("INSERT INTO expense_files VALUES(?1,?2,'old.pdf',?3)",params![receipt,expense,marker]).unwrap();
                } else if version==172 {
                    fixture.execute("INSERT INTO vendors VALUES(?1,'Example Vendor','Demo','','','Existing note',0,4)",[&vendor]).unwrap();
                    fixture.execute("UPDATE expenses SET vendor_id=?1 WHERE id=?2",params![vendor,expense]).unwrap();
                    fixture.execute("INSERT INTO expense_receipts VALUES(?1,?2,'old.pdf','application/pdf',?3,?4)",params![receipt,expense,digest,marker]).unwrap();
                }
            }
            let upgraded=Store::open(&path).unwrap();
            let mut db=upgraded.lock().unwrap();
            crate::expenses::guard_canonical_schema(&db).unwrap();
            let snap=crate::report::financial_snapshot(&mut db,"2020-01-01","2020-01-31").unwrap();
            assert_eq!(snap["invoices"][0]["total"],11800);
            assert_eq!(snap["receipts"][0]["paise"],5000);
            assert_eq!(snap["receipts"][0]["tdsPaise"],100);
            assert_eq!(snap["expenses"][0]["paise"],2000);
            assert_eq!(invoices(&db).unwrap()[0].balance,6800);
            let before:Vec<_>=fs::read_dir(root.path()).unwrap().flatten().map(|e|e.path())
                .filter(|p|p.file_name().unwrap().to_string_lossy().contains("before-beta18")).collect();
            assert_eq!(before.len(),1);
            let original=Connection::open_with_flags(&before[0],rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
            assert!(crate::expenses::needs_schema_upgrade(&original).unwrap());
            drop(original);
            if version!=16 {
                let v=crate::expenses::list_vendors(&db).unwrap().remove(0);
                assert_eq!(v.id,vendor);
                assert_eq!(v.revision,4);
                assert_eq!(v.category,if version==171{"Fuel"}else{""});
                assert_eq!(v.notes,if version==172{"Existing note"}else{""});
                assert_eq!(crate::expenses::get_receipt(&db,&expense,&receipt).unwrap().1,marker);
            }
            let cloud=root.path().join("cloud.sqlite");
            db.execute("VACUUM INTO ?1",[cloud.to_string_lossy().as_ref()]).unwrap();
            crate::expenses::exclude_receipts_from_cloud_snapshot(&cloud).unwrap();
            assert!(!fs::read(&cloud).unwrap().windows(marker.len()).any(|bytes|bytes==marker.as_slice()));
            // Also exercise the original-schema safety copy as a restore source.
            let target=Store::open(Path::new(":memory:")).unwrap();
            let mut restored=target.lock().unwrap();
            restore_from(&mut restored,&before[0],&root.path().join("replace-safety.sqlite")).unwrap();
            assert_eq!(crate::report::financial_snapshot(&mut restored,"2020-01-01","2020-01-31").unwrap(),snap);
            if version!=16 { assert_eq!(crate::expenses::get_receipt(&restored,&expense,&receipt).unwrap().1,marker); }
            drop(db);drop(upgraded);
            let reopened=Store::open(&path).unwrap();
            assert_eq!(fs::read_dir(root.path()).unwrap().flatten().filter(|e|e.file_name().to_string_lossy().contains("before-beta18")).count(),1);
            drop(reopened);
        }
    }

    #[test]
    fn restores_a_backup_from_before_services_and_payments_existed() {
        let root = std::env::temp_dir().join(format!("invoicer-old-backup-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut db = store.lock().unwrap();
        sample_invoice(&mut db);
        backup_to(&db, &root.join("old.sqlite")).unwrap();
        let old = Connection::open(root.join("old.sqlite")).unwrap();
        old.execute_batch("DROP TABLE expense_receipts; DROP TABLE expenses; DROP TABLE vendors; DROP TABLE payments; DROP TABLE services; DROP TABLE workspace_meta;")
            .unwrap();
        drop(old);
        restore_from(
            &mut db,
            &root.join("old.sqlite"),
            &root.join("safety.sqlite"),
        )
        .unwrap();
        assert_eq!(invoices(&db).unwrap().len(), 1);
        assert!(services(&db).unwrap().is_empty());
        assert!(crate::expenses::list(&db).unwrap().is_empty());
        assert!(last_backup(&db).unwrap().is_none());
        drop(db);
        drop(store);
        fs::remove_dir_all(root).unwrap();
    }
}
