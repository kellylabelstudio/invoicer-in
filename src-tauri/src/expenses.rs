//! Money already paid out by the active business. Only customer receipts
//! belong in payments, where each row settles part of a sales invoice.
use crate::invoice::{date, Result};
use crate::store::error;
use chrono::Local;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Expense {
    pub id: String,
    day: String,
    pub payee: String,
    category: String,
    paise: i64,
    method: String,
    reference: String,
    notes: String,
    revision: u32,
}

const STALE: &str = "This expense has changed or was removed. Reopen Expenses and check the record.";

pub fn valid_method(method: &str) -> bool {
    matches!(method, "Cash" | "UPI" | "Bank transfer" | "Card" | "Cheque" | "Other")
}

impl Expense {
    fn validate(&self) -> Result<()> {
        if !Uuid::parse_str(&self.id).is_ok_and(|id| id.to_string() == self.id) {
            return Err("Invalid expense ID.".into());
        }
        let day = date(&self.day).map_err(|_| "Enter a valid payment date.")?;
        if self.day.len() != 10 || day.to_string() != self.day || self.day.starts_with("0000") {
            return Err("Enter a valid payment date.".into());
        }
        if !(1..=100_000_000_000_000).contains(&self.paise) {
            return Err("Enter a positive expense amount within the supported range.".into());
        }
        if !valid_method(&self.method) {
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
        "SELECT id,day,payee,category,amount,method,reference,notes,revision
         FROM expenses ORDER BY day DESC, rowid DESC"
    ).map_err(error)?;
    let rows = stmt.query_map([], |row| Ok(Expense {
        id: row.get(0)?, day: row.get(1)?, payee: row.get(2)?, category: row.get(3)?,
        paise: row.get(4)?, method: row.get(5)?, reference: row.get(6)?,
        notes: row.get(7)?, revision: row.get(8)?,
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
    if entry.day > Local::now().date_naive().to_string() {
        return Err("Record an expense only after the payment has been made.".into());
    }
    // A form keeps one UUID across retries. A second submit cannot insert
    // another row, and editing an expense cannot recreate a removed record.
    let updated = if entry.revision == 0 {
        db.execute(
            "INSERT INTO expenses (id,day,payee,category,amount,method,reference,notes,revision)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,1) ON CONFLICT(id) DO NOTHING",
            params![entry.id, entry.day, entry.payee, entry.category, entry.paise,
                    entry.method, entry.reference, entry.notes],
        )
    } else {
        db.execute(
            "UPDATE expenses SET day=?2,payee=?3,category=?4,amount=?5,method=?6,
             reference=?7,notes=?8,revision=revision+1 WHERE id=?1 AND revision=?9",
            params![entry.id, entry.day, entry.payee, entry.category, entry.paise,
                    entry.method, entry.reference, entry.notes, entry.revision],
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
            notes: "Example trip".into(), revision: 0,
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
}
