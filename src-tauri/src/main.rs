#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod desktop;
mod display;
mod drive;
mod expenses;
mod invoice;
mod store;
mod profiles;
mod report;

use base64::{engine::general_purpose::STANDARD, Engine};
use chrono::Local;
use drive::DriveGate;
use invoice::{field, Result};
use rusqlite::{params, OptionalExtension};
use serde_json::Value;
use std::fs;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

type Data<'a> = State<'a, Arc<store::Store>>;

#[tauri::command]
fn list_profiles(app: AppHandle, data: Data<'_>) -> Result<Value> {
    let root = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    profiles::list(&root, &*data.lock()?)
}

#[tauri::command]
fn switch_profile(app: AppHandle, data: Data<'_>, gate: State<'_, DriveGate>,
                  id: Option<String>, name: Option<String>) -> Result<()> {
    let _guard = gate.0.try_lock()
        .map_err(|_| "Wait for the current Drive operation to finish, then switch profiles.")?;
    let root = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    profiles::switch(&root, &mut *data.lock()?, id, name)
}

#[tauri::command]
fn save_picture(data: Data<'_>, picture: Option<String>) -> Result<()> {
    if let Some(p) = &picture {
        if p.len() > 200_000 || !p.starts_with("data:image/jpeg;base64,") {
            return Err("Choose a smaller profile image.".into());
        }
    }
    let db = data.lock()?;
    let mut s = store::settings(&db)?;
    s["profilePicture"] = serde_json::json!(picture);
    store::set_settings(&db, &s)
}

#[tauri::command]
fn set_window_glass(window: tauri::WebviewWindow, enabled: bool) -> Result<bool> {
    desktop::set_window_glass(&window, enabled)
}

#[tauri::command]
fn get_settings(data: Data<'_>) -> Result<Value> {
    let db = data.lock()?;
    store::settings(&db)
}

#[tauri::command]
fn save_settings(data: Data<'_>, value: Value) -> Result<Value> {
    if !value.is_object() || !value["seller"].is_object() || value.to_string().len() > 3_000_000 {
        return Err("Settings are invalid or exceed the supported size.".into());
    }
    let db = data.lock()?;
    let current = store::settings(&db)?;
    let auto = value["driveAuto"].as_bool().unwrap_or(false);
    if (auto || value["driveDaily"].as_bool().unwrap_or(false))
        && (current["driveAccount"].is_null()
            || drive::status(&db)?["account"] != current["driveAccount"])
    {
        return Err("Connect the Google Drive account before enabling automatic uploads.".into());
    }
    let mut updated = current;
    for key in [
        "seller",
        "irp",
        "template",
        "driveAuto",
        "driveDaily",
        "payment",
        "savedTemplates",
    ] {
        updated[key] = value[key].clone();
    }
    store::set_settings(&db, &updated)?;
    Ok(updated)
}

#[tauri::command]
fn get_draft(data: Data<'_>, invoice_id: Option<String>) -> Result<Option<Value>> {
    let db=data.lock()?;
    let raw: Option<String> = match invoice_id {
        Some(id) => db.query_row("SELECT data FROM invoice_edit_drafts WHERE invoice=?1", [id], |row| row.get(0)),
        None => db.query_row("SELECT data FROM draft WHERE id=1", [], |row| row.get(0)),
    }.optional().map_err(store::error)?;
    raw.map(|text| serde_json::from_str(&text).map_err(|_| "The stored draft is invalid.".into()))
        .transpose()
}

#[tauri::command]
fn save_draft(data: Data<'_>, value: Option<Value>, invoice_id: Option<String>) -> Result<()> {
    let db = data.lock()?;
    if let Some(id)=invoice_id {
        match value {
            Some(draft) if draft["editRecord"]["id"].as_str()==Some(id.as_str()) && draft.to_string().len()<=5_100_000 => {
                db.execute("INSERT INTO invoice_edit_drafts(invoice,data) VALUES (?1,?2)
                    ON CONFLICT(invoice) DO UPDATE SET data=excluded.data",params![id,draft.to_string()]).map_err(store::error)?;
            }
            None => {db.execute("DELETE FROM invoice_edit_drafts WHERE invoice=?1",[id]).map_err(store::error)?;}
            _ => return Err("Invalid invoice edit draft.".into()),
        }
        return Ok(());
    }
    match value {
        Some(draft) if draft.to_string().len() <= 5_100_000 => {
            db.execute(
                "INSERT INTO draft VALUES (1,?1) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
                [draft.to_string()],
            )
            .map_err(store::error)?;
        }
        None => {
            db.execute("DELETE FROM draft WHERE id=1", [])
                .map_err(store::error)?;
        }
        _ => return Err("Draft is too large to save.".into()),
    }
    Ok(())
}

#[tauri::command]
fn new_number(data: Data<'_>, date: String) -> Result<String> {
    let db = data.lock()?;
    let date = if date.is_empty() {
        Local::now().date_naive().to_string()
    } else {
        date
    };
    store::next_number(&db, &date)
}

#[tauri::command]
fn quote_invoice(value: Value) -> Result<invoice::Quote> {
    invoice::quote(&value)
}

#[tauri::command]
fn validate_invoice(data: Data<'_>, value: Value) -> Result<invoice::Quote> {
    let db = data.lock()?;
    let settings = store::settings(&db)?;
    invoice::validate(&value, field(&settings, "irp"))
}

#[tauri::command]
fn encode_qr(payload: String) -> Result<Vec<Vec<bool>>> {
    invoice::qr_matrix(&payload)
}

#[tauri::command]
fn list_invoices(data: Data<'_>) -> Result<Vec<store::Summary>> {
    let db = data.lock()?;
    store::invoices(&db)
}

#[tauri::command]
fn get_invoice(data: Data<'_>, id: String) -> Result<Value> {
    let db = data.lock()?;
    store::invoice(&db, &id)
}

#[tauri::command]
fn issue_invoice(data: Data<'_>, value: Value, pdf: String) -> Result<String> {
    if pdf.len() > 45_000_000 {
        return Err("The encoded PDF exceeds the supported size.".into());
    }
    let pdf = STANDARD.decode(pdf).map_err(|_| "Invalid encoded PDF.")?;
    let mut db = data.lock()?;
    store::issue(&mut db, &value, pdf)
}

#[tauri::command]
fn revise_invoice(data: Data<'_>, gate: State<'_, DriveGate>, id: String, revision: i64, value: Value, pdf: String) -> Result<()> {
    if pdf.len() > 45_000_000 {
        return Err("The encoded PDF exceeds the supported size.".into());
    }
    let pdf = STANDARD.decode(pdf).map_err(|_| "Invalid encoded PDF.")?;
    let _guard = gate.0.try_lock().map_err(|_| "Drive is busy. Save your changes again in a moment.")?;
    store::revise(&mut *data.lock()?, &id, revision, &value, pdf)
}

#[tauri::command]
fn list_customers(data: Data<'_>) -> Result<Vec<Value>> {
    let db = data.lock()?;
    store::customers(&db)
}

#[tauri::command]
fn save_customer(data: Data<'_>, value: Value) -> Result<Value> {
    let db = data.lock()?;
    store::save_customer(&db, value)
}

#[tauri::command]
fn delete_customer(data: Data<'_>, id: String) -> Result<()> {
    data.lock()?
        .execute("DELETE FROM customers WHERE id=?1", [id])
        .map_err(store::error)?;
    Ok(())
}

#[tauri::command]
async fn export_invoice(app: AppHandle, data: Data<'_>, id: String, revision: Option<i64>) -> Result<bool> {
    let data = Arc::clone(data.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let (number, pdf): (String, Option<Vec<u8>>) = {
            let db = data.lock()?;
            if let Some(version) = revision {
                db.query_row("SELECT COALESCE(json_extract(r.data,'$.number'),i.number),r.pdf FROM invoice_revisions r JOIN invoices i ON i.id=r.invoice
                    WHERE i.id=?1 AND r.revision=?2", params![id,version], |row| Ok((row.get(0)?,row.get(1)?)))
            } else {
                db.query_row("SELECT number,pdf FROM invoices WHERE id=?1", [&id], |row| Ok((row.get(0)?,row.get(1)?)))
            }.map_err(store::error)?
        };
        let pdf = pdf.ok_or("This imported invoice did not include a PDF.")?;
        let name = number
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' {
                    c
                } else {
                    '_'
                }
            })
            .collect::<String>();
        let name = revision.map_or_else(|| name.clone(), |r| format!("{name}-v{}",r+1));
        let Some(path) = app
            .dialog()
            .file()
            .add_filter("PDF", &["pdf"])
            .set_file_name(format!("{name}.pdf"))
            .blocking_save_file()
        else {
            return Ok(false);
        };
        fs::write(path.into_path().map_err(|e| e.to_string())?, pdf).map_err(|e| e.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn report_data(data: Data<'_>, from: String, to: String) -> Result<Value> {
    let data = Arc::clone(data.inner());
    tauri::async_runtime::spawn_blocking(move || {
        report::snapshot(&mut *data.lock()?, &from, &to)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn finance_data(data: Data<'_>, from: String, to: String) -> Result<Value> {
    let data=Arc::clone(data.inner());
    tauri::async_runtime::spawn_blocking(move || {
        report::financial_snapshot(&mut *data.lock()?, &from, &to)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn export_report(app: AppHandle, from: String, to: String, customer: Option<String>, pdf: String, kind: Option<String>) -> Result<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        report::check_range(&from, &to)?;
        if pdf.len() > 45_000_000 {
            return Err("The report is too large. Choose a shorter date range.".into());
        }
        let bytes = STANDARD.decode(pdf).map_err(|_| "Invalid report PDF.")?;
        if !bytes.starts_with(b"%PDF-") {
            return Err("The report PDF could not be created.".into());
        }
        let prefix = if kind.as_deref() == Some("expenses") {
            "expense-report".to_string()
        } else { match customer {
            Some(name) => {
                let safe = name.split(|c: char| !c.is_alphanumeric())
                    .filter(|s| !s.is_empty()).collect::<Vec<_>>().join("-");
                format!("statement-{}", safe.chars().take(64).collect::<String>())
            }
            None => "invoice-summary".to_owned(),
        } };
        let Some(path) = app.dialog().file().add_filter("PDF", &["pdf"])
            .set_file_name(format!("{prefix}-{from}-to-{to}.pdf"))
            .blocking_save_file() else { return Ok(false); };
        let path = path.into_path().map_err(|e| e.to_string())?;
        if !path.extension().and_then(|e| e.to_str()).is_some_and(|s| s.eq_ignore_ascii_case("pdf")) {
            return Err("Choose a file name ending in .pdf.".into());
        }
        fs::write(path, bytes).map_err(|e| e.to_string())?;
        Ok(true)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn export_register(app: AppHandle, csv: String) -> Result<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        if csv.len() > 10_000_000 {
            return Err("The register exceeds the supported export size.".into());
        }
        let Some(path) = app
            .dialog()
            .file()
            .add_filter("CSV", &["csv"])
            .set_file_name("invoice-register.csv")
            .blocking_save_file()
        else {
            return Ok(false);
        };
        fs::write(path.into_path().map_err(|e| e.to_string())?, csv).map_err(|e| e.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn export_sales_register(app: AppHandle, csv: String) -> Result<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        if csv.len() > 10_000_000 {
            return Err("The register exceeds the supported export size.".into());
        }
        let Some(path) = app
            .dialog()
            .file()
            .add_filter("CSV", &["csv"])
            .set_file_name("sales-receipt-register.csv")
            .blocking_save_file()
        else {
            return Ok(false);
        };
        fs::write(path.into_path().map_err(|e| e.to_string())?, csv).map_err(|e| e.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn import_legacy(app: AppHandle, data: Data<'_>) -> Result<Option<store::ImportReport>> {
    let data = Arc::clone(data.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = app
            .dialog()
            .file()
            .set_title("Select your old Python invoice app folder")
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let mut db = data.lock()?;
        store::import(&mut db, &path.into_path().map_err(|e| e.to_string())?).map(Some)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn backup(app: AppHandle, data: Data<'_>) -> Result<bool> {
    let data = Arc::clone(data.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let profile = profiles::identifier(&*data.lock()?)?.to_owned();
        let filename = format!(
            "invoicer-in-backup-{}-{}.sqlite",
            &profile[..8],
            Local::now().format("%Y%m%d-%H%M%S")
        );
        let Some(path) = app
            .dialog()
            .file()
            .add_filter("SQLite database", &["sqlite"])
            .set_file_name(filename)
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = path.into_path().map_err(|e| e.to_string())?;
        if path.exists() {
            return Err("Choose a new filename for this backup.".into());
        }
        store::backup_to(&*data.lock()?, &path)?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn cloud_info(data: Data<'_>) -> Result<Value> {
    drive::cloud::info(&*data.lock()?)
}

#[tauri::command]
async fn cloud_action(app: AppHandle, data: Data<'_>, gate: State<'_, DriveGate>,
    action: String, id: String) -> Result<Value> {
    let data = Arc::clone(data.inner());
    let gate = Arc::clone(&gate.0);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = gate.try_lock().map_err(|_| "Drive is busy. Retry when the current transfer finishes.")?;
        let profile = profiles::identifier(&*data.lock()?)?.to_owned();
        let safety = app.path().app_local_data_dir().map_err(|e|e.to_string())?
            .join("backups").join(profile).join(format!("before-restore-{}.sqlite",uuid::Uuid::new_v4()));
        drive::cloud::run(&data,&action,&id,&safety)
    }).await.map_err(|e|e.to_string())?
}

#[tauri::command]
fn drive_status(data: Data<'_>) -> Result<Value> {
    drive::status(&*data.lock()?)
}

#[tauri::command]
async fn drive_connect(
    data: Data<'_>,
    gate: State<'_, DriveGate>,
    client_id: String,
    client_secret: String,
) -> Result<Value> {
    let data = Arc::clone(data.inner());
    let gate = Arc::clone(&gate.0);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = gate
            .try_lock()
            .map_err(|_| "Drive is busy. Try again in a moment.")?;
        drive::connect(&data, client_id, client_secret)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn drive_disconnect(data: Data<'_>, gate: State<'_, DriveGate>) -> Result<()> {
    let _guard = gate
        .0
        .try_lock()
        .map_err(|_| "Drive is busy. Try again in a moment.")?;
    drive::disconnect(&data)
}

#[tauri::command]
fn drive_retry(data: Data<'_>, id: String) -> Result<()> {
    drive::retry(&data, &id)
}

#[tauri::command]
async fn prepare_drive_qr(data: Data<'_>, gate: State<'_, DriveGate>, id: Option<String>,
                          number: String, day: String) -> Result<String> {
    let data = Arc::clone(data.inner());
    let gate = Arc::clone(&gate.0);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = gate.try_lock().map_err(|_| "Drive is busy. Try again when the upload finishes.")?;
        drive::links::prepare(&data,id,&number,&day)
    }).await.map_err(|e|e.to_string())?
}

#[tauri::command]
async fn drive_link(
    data: Data<'_>,
    gate: State<'_, DriveGate>,
    id: String,
    public: bool,
) -> Result<String> {
    let data = Arc::clone(data.inner());
    let gate = Arc::clone(&gate.0);
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = gate
            .try_lock()
            .map_err(|_| "Drive is busy. Try again in a moment.")?;
        drive::links::link(&data, &id, public)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn list_services(data: Data<'_>) -> Result<Vec<Value>> {
    store::services(&*data.lock()?)
}

#[tauri::command]
fn save_service(data: Data<'_>, value: Value) -> Result<Value> {
    store::save_service(&*data.lock()?, value)
}

#[tauri::command]
fn delete_service(data: Data<'_>, id: String) -> Result<()> {
    data.lock()?
        .execute("DELETE FROM services WHERE id=?1", [id])
        .map_err(store::error)?;
    Ok(())
}

#[tauri::command]
fn list_expenses(data: Data<'_>) -> Result<Vec<expenses::Expense>> {
    expenses::list(&*data.lock()?)
}

#[tauri::command]
fn save_expense(data: Data<'_>, value: expenses::Expense) -> Result<expenses::Expense> {
    expenses::save(&*data.lock()?, value)
}

#[tauri::command]
fn delete_expense(data: Data<'_>, id: String, revision: u32) -> Result<()> {
    expenses::delete(&*data.lock()?, &id, revision)
}

#[tauri::command]
fn list_vendors(data: Data<'_>) -> Result<Vec<expenses::Vendor>> {
    expenses::list_vendors(&*data.lock()?)
}

#[tauri::command]
fn save_vendor(data: Data<'_>, value: expenses::Vendor) -> Result<expenses::Vendor> {
    expenses::save_vendor(&*data.lock()?, value)
}

#[tauri::command]
fn list_expense_receipts(data: Data<'_>, expense_id: String) -> Result<Vec<expenses::ReceiptMeta>> {
    expenses::list_receipts(&*data.lock()?, &expense_id)
}

#[tauri::command]
async fn attach_expense_receipt(app: AppHandle, data: Data<'_>, expense_id: String, revision: u32) -> Result<Option<expenses::ReceiptMeta>> {
    let data = Arc::clone(data.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let profile = profiles::identifier(&*data.lock()?)?.to_owned();
        let Some(path) = app.dialog().file().add_filter("Receipt (PDF or images)", &["pdf","jpg","jpeg","png"]).blocking_pick_file() else { return Ok(None); };
        let selected = expenses::read_selected_receipt(&path.into_path().map_err(|e| e.to_string())?)?;
        let db = data.lock()?;
        if profiles::identifier(&db)? != profile { return Err("The active profile changed. Reopen the expense.".into()); }
        expenses::attach_receipt(&db, &expense_id, revision, selected).map(Some)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn export_expense_receipt(app: AppHandle, data: Data<'_>, expense_id: String, id: String) -> Result<bool> {
    let data = Arc::clone(data.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let (meta, bytes) = expenses::get_receipt(&*data.lock()?, &expense_id, &id)?;
        let ext = match meta.mime.as_str() {
            "application/pdf" => "pdf",
            "image/png" => "png",
            "image/jpeg" => "jpg",
            _ => return Err("Unsupported receipt format.".into()),
        };
        let Some(path) = app.dialog().file().add_filter("Receipt", &[ext]).set_file_name(meta.name).blocking_save_file() else { return Ok(false); };
        let path = path.into_path().map_err(|e| e.to_string())?;
        let actual = path.extension().and_then(|e| e.to_str()).unwrap_or_default();
        if !actual.eq_ignore_ascii_case(ext) && !(ext == "jpg" && actual.eq_ignore_ascii_case("jpeg")) {
            return Err(format!("Choose a file name ending in .{ext}."));
        }
        fs::write(path, bytes).map_err(|e| e.to_string())?;
        Ok(true)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn preview_expense_receipt(data: Data<'_>, expense_id: String, id: String) -> Result<String> {
    let (meta, bytes) = expenses::get_receipt(&*data.lock()?, &expense_id, &id)?;
    if !matches!(meta.mime.as_str(), "image/png" | "image/jpeg") {
        return Err("Only PNG and JPEG receipts can be previewed. Save a copy of a PDF to view it.".into());
    }
    // Verified local bytes only; no URL fetching, execution, or file upload.
    Ok(format!("data:{};base64,{}", meta.mime, STANDARD.encode(bytes)))
}

#[tauri::command]
fn delete_expense_receipt(data: Data<'_>, expense_id: String, id: String, revision: u32) -> Result<()> {
    expenses::delete_receipt(&*data.lock()?, &expense_id, &id, revision)
}

#[tauri::command]
fn list_payments(data: Data<'_>, invoice: String) -> Result<Vec<Value>> {
    store::payments(&*data.lock()?, &invoice)
}

#[tauri::command]
fn save_payment(data: Data<'_>, invoice: String, value: Value) -> Result<()> {
    store::save_payment(&mut *data.lock()?, &invoice, value)
}

#[tauri::command]
fn set_next_tds(data: Data<'_>, invoice: String, value: Value) -> Result<()> {
    store::set_next_tds(&*data.lock()?, &invoice, value)
}

#[tauri::command]
fn update_tds(data: Data<'_>, invoice: String, id: String, value: Value) -> Result<()> {
    store::update_tds(&mut *data.lock()?, &invoice, &id, value)
}

#[tauri::command]
fn delete_payment(data: Data<'_>, invoice: String, id: String) -> Result<()> {
    data.lock()?
        .execute(
            "DELETE FROM payments WHERE invoice=?1 AND id=?2",
            params![invoice, id],
        )
        .map_err(store::error)?;
    Ok(())
}

#[tauri::command]
fn app_info(app: AppHandle, data: Data<'_>) -> Result<Value> {
    Ok(
        serde_json::json!({"version":app.package_info().version.to_string(),"lastBackup":store::last_backup(&*data.lock()?)?}),
    )
}

#[tauri::command]
async fn open_project_page(page: String) -> Result<()> {
    let url = match page.as_str() {
        "source" => "https://github.com/kellylabelstudio/invoicer-in",
        "updates" => "https://github.com/kellylabelstudio/invoicer-in/releases",
        _ => return Err("Unknown project page.".into()),
    };
    open::that(url).map_err(|e| e.to_string())
}

#[tauri::command]
async fn repair_start_menu() -> Result<()> {
    tauri::async_runtime::spawn_blocking(desktop::repair_shortcut)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn restore_backup(
    app: AppHandle,
    data: Data<'_>,
    gate: State<'_, DriveGate>,
) -> Result<Option<String>> {
    let data = Arc::clone(data.inner());
    let gate = Arc::clone(&gate.0);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = app
            .dialog()
            .file()
            .set_title("Choose an Invoicer In workspace backup")
            .add_filter("Workspace backup", &["sqlite"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let _guard = gate
            .try_lock()
            .map_err(|_| "Google Drive is busy. Try again after its current upload finishes.")?;
        let profile = profiles::identifier(&*data.lock()?)?.to_owned();
        let folder = app
            .path()
            .app_local_data_dir()
            .map_err(|e| e.to_string())?
            .join("backups").join(profile);
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let safety = folder.join(format!("before-restore-{}.sqlite", uuid::Uuid::new_v4()));
        store::restore_from(
            &mut *data.lock()?,
            &path.into_path().map_err(|e| e.to_string())?,
            &safety,
        )?;
        Ok(Some(safety.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn style_title_bar(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
    };

    let Ok(hwnd) = window.hwnd() else { return };
    let attributes = [(DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND as u32)];
    for (attribute, value) in attributes {
        // Older Windows versions ignore unsupported DWM attributes.
        unsafe {
            DwmSetWindowAttribute(
                hwnd.0,
                attribute as u32,
                std::ptr::from_ref(&value).cast(),
                std::mem::size_of_val(&value) as u32,
            );
        }
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(|window, event| {
            if matches!(
                event,
                tauri::WindowEvent::Focused(true) | tauri::WindowEvent::Resized(_)
            ) {
                desktop::refresh_glass_frame(window);
            }
        })
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                if let Err(error) = desktop::fit_initial_window(&window) {
                    eprintln!("Could not fit the initial window to the display: {error}");
                }
            }
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                style_title_bar(&window);
            }
            let dir = app.path().app_local_data_dir()?;
            fs::create_dir_all(&dir)?;
            let store = match profiles::open(&dir) {
                Ok(value) => Arc::new(value),
                Err(error) => {
                    // A deliberately blocked/mixed migration must not start
                    // any worker or make the normal workspace interactive.
                    if let Some(window)=app.get_webview_window("main") { let _=window.hide(); }
                    let handle=app.handle().clone();
                    app.dialog().message(format!("Invoicer In could not safely open this workspace. Keep your existing database and backups. Do not switch to an older Beta 17 build.\n\n{error}"))
                        .title("Workspace upgrade stopped")
                        .kind(tauri_plugin_dialog::MessageDialogKind::Error)
                        .show(move |_|handle.exit(1));
                    return Ok(());
                }
            };
            let gate = Arc::new(Mutex::new(()));
            drive::worker(Arc::clone(&store), Arc::clone(&gate));
            app.manage(store);
            app.manage(DriveGate(gate));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_profiles,
            switch_profile,
            save_picture,
            set_window_glass,
            list_services,
            save_service,
            delete_service,
            list_expenses,
            save_expense,
            delete_expense,
            list_vendors,
            save_vendor,
            list_expense_receipts,
            attach_expense_receipt,
            export_expense_receipt,
            preview_expense_receipt,
            delete_expense_receipt,
            export_sales_register,
            list_payments,
            save_payment,
            delete_payment,
            update_tds,
            set_next_tds,
            app_info,
            open_project_page,
            repair_start_menu,
            restore_backup,
            get_settings,
            save_settings,
            get_draft,
            save_draft,
            new_number,
            quote_invoice,
            validate_invoice,
            encode_qr,
            list_invoices,
            get_invoice,
            issue_invoice,
            revise_invoice,
            list_customers,
            save_customer,
            delete_customer,
            export_invoice,
            export_register,
            report_data,
            finance_data,
            export_report,
            import_legacy,
            backup,
            drive_status,
            cloud_action,
            cloud_info,
            drive_connect,
            drive_disconnect,
            drive_retry,
            prepare_drive_qr,
            drive_link
        ])
        .run(tauri::generate_context!())
        .expect("Invoicer In could not start.");
}
