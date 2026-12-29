// Keep the original workspace in place. Only the local index knows which
// database is active. It is never included in an individual business backup.
use crate::invoice::{field, Result};
use crate::store::{self, error, Store};
use rusqlite::{params, Connection, OpenFlags};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use uuid::Uuid;

const ORIGINAL: &str = "invoice-desk";

fn path(root: &Path, id: &str) -> Result<PathBuf> {
    if id != ORIGINAL && !Uuid::parse_str(id).is_ok_and(|u| u.to_string() == id) {
        return Err("Invalid business profile.".into());
    }
    Ok(root.join(format!("{id}.sqlite")))
}

pub fn identifier(db: &Connection) -> Result<&str> {
    db.path()
        .and_then(|p| Path::new(p).file_stem())
        .and_then(|s| s.to_str())
        .ok_or_else(|| "Could not identify the active profile.".to_string())
}

pub fn credential_name(db: &Connection) -> Result<String> {
    let id = identifier(db)?;
    Ok(if id == ORIGINAL {
        "Google Drive".to_string()
    } else {
        format!("Google Drive / {id}")
    })
}

fn index(root: &Path) -> Result<Connection> {
    let conn = Connection::open(root.join("profiles.sqlite")).map_err(error)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS business(id TEXT PRIMARY KEY, active INTEGER NOT NULL);
         INSERT OR IGNORE INTO business VALUES('invoice-desk',1);"
    ).map_err(error)?;
    Ok(conn)
}

pub fn open(root: &Path) -> Result<Store> {
    let conn = index(root)?;
    let id: String = conn.query_row("SELECT id FROM business WHERE active=1", [], |r| r.get(0))
        .map_err(error)?;
    let target = path(root, &id)?;
    if !target.is_file() && id != ORIGINAL {
        // Keep the missing profile in the list so it can be recovered.
        conn.execute("UPDATE business SET active=(id=?1)", [ORIGINAL]).map_err(error)?;
        return Store::open(&path(root, ORIGINAL)?);
    }
    Store::open(&target)
}

pub fn list(root: &Path, db: &Connection) -> Result<Value> {
    let conn = index(root)?;
    let mut stmt = conn.prepare("SELECT id FROM business ORDER BY rowid").map_err(error)?;
    let mut items = Vec::new();
    let active = identifier(db)?;
    for row in stmt.query_map([], |r| r.get::<_, String>(0)).map_err(error)? {
        let id = row.map_err(error)?;
        let settings = if active == id {
            store::settings(db)?
        } else {
            Connection::open_with_flags(path(root, &id)?, OpenFlags::SQLITE_OPEN_READ_ONLY)
                .map_err(error)
                .and_then(|other| store::settings(&other))
                .unwrap_or_else(|_| json!({"seller":{"name":"Unavailable profile"}}))
        };
        let name = field(&settings["seller"], "name");
        items.push(json!({"id":id, "name":if name.is_empty() {"Your business"} else {name}}));
    }
    Ok(json!({"active":active,"items":items}))
}

// Caller holds both the Drive gate and the active connection lock. Do not
// replace the connection until the new one and the index are both ready.
pub fn switch(root: &Path, db: &mut Connection, id: Option<String>, name: Option<String>) -> Result<()> {
    let mut conn = index(root)?;
    let creating = id.is_none();
    let id = id.unwrap_or_else(|| Uuid::new_v4().to_string());
    let filename = path(root, &id)?;
    let name = name.as_deref().unwrap_or("").trim();
    if creating {
        if name.is_empty() || name.chars().count() > 100 || filename.exists() {
            return Err("Enter a business name up to 100 characters.".into());
        }
        if list(root, db)?["items"].as_array().is_some_and(|rows|
            rows.iter().any(|item| field(item, "name").eq_ignore_ascii_case(name))) {
            return Err("That business name already exists. Choose its profile instead.".into());
        }
    } else {
        let known: bool = conn.query_row("SELECT EXISTS(SELECT 1 FROM business WHERE id=?1)",
            [&id], |r| r.get(0)).map_err(error)?;
        if !known || !filename.is_file() {
            return Err("This business database is unavailable. Your current profile is unchanged.".into());
        }
    }
    let tx = conn.transaction().map_err(error)?;
    let next = Store::open(&filename)?.0.into_inner().map_err(|_| "Could not open the business profile.")?;
    let mut prefs = store::settings(&next)?;
    if creating {
        prefs["seller"]["name"] = json!(name);
        store::set_settings(&next, &prefs)?;
        tx.execute("INSERT INTO business VALUES(?1,0)", params![id]).map_err(error)?;
    }
    tx.execute("UPDATE business SET active=(id=?1)", [id]).map_err(error)?;
    tx.commit().map_err(error)?;
    *db = next;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn switching_preserves_the_original_and_isolates_business_data() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let store = open(root).unwrap();
        let mut db = store.lock().unwrap();
        assert_eq!(credential_name(&db).unwrap(), "Google Drive");
        db.execute("INSERT INTO draft VALUES(1,'{}')", []).unwrap();
        db.execute("INSERT INTO customers VALUES('primary','{}')", []).unwrap();
        switch(root, &mut db, None, Some("Second".to_string())).unwrap();
        let id = identifier(&db).unwrap().to_string();
        assert_ne!(credential_name(&db).unwrap(), "Google Drive");
        assert_eq!(store::settings(&db).unwrap()["seller"]["name"], "Second");
        assert!(store::customers(&db).unwrap().is_empty());
        assert_eq!(db.query_row("SELECT count(*) FROM draft", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        assert_eq!(list(root,&db).unwrap()["items"].as_array().unwrap().len(), 2);
        assert!(switch(root,&mut db,None,Some(" second ".into())).is_err());
        assert!(switch(root,&mut db,Some("../escape".into()),None).is_err());
        let restarted = open(root).unwrap();
        assert_eq!(identifier(&restarted.lock().unwrap()).unwrap(), id);
        switch(root, &mut db, Some(ORIGINAL.into()), None).unwrap();
        assert_eq!(store::customers(&db).unwrap().len(), 1);
        assert_eq!(db.query_row("SELECT count(*) FROM draft", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
    }
}
