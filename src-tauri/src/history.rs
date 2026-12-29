//! Per-workspace history and recoverable deletes. TEMP triggers never travel
//! with a backup. Only app-owned SQL is installed on opening the database.
use crate::{invoice::{field, Result}, store::{self, error}};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

pub fn setup(db:&Connection)->Result<()> {
    db.execute_batch("
        CREATE TABLE IF NOT EXISTS activity(
          seq INTEGER PRIMARY KEY, stamp TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          kind TEXT NOT NULL, verb TEXT NOT NULL, label TEXT NOT NULL, amount INTEGER
        ) STRICT;
        CREATE TABLE IF NOT EXISTS recycle(
          seq INTEGER PRIMARY KEY REFERENCES activity(seq), object TEXT NOT NULL,
          data TEXT NOT NULL, parent TEXT, UNIQUE(object,seq)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS recycled_files(
          seq INTEGER REFERENCES recycle(seq) ON DELETE CASCADE,
          id TEXT PRIMARY KEY, name TEXT NOT NULL, data BLOB NOT NULL
        ) STRICT;
        CREATE INDEX IF NOT EXISTS recycled_by_record ON recycled_files(seq);
    ").map_err(error)?;
    for (table,kind,label,amount) in [
        ("invoices","Invoice","NEW.number","NEW.total"),
        ("payments","Receipt","(SELECT number FROM invoices WHERE id=NEW.invoice)","NEW.amount"),
        ("customers","Customer","json_extract(NEW.data,'$.name')","NULL"),
        ("services","Service","json_extract(NEW.data,'$.description')","NULL"),
        ("expenses","Expense","NEW.payee || ' · ' || NEW.category","NEW.amount"),
        ("vendors","Vendor","NEW.name","NULL")
    ] {
        for (op,action) in [("INSERT","Created"),("UPDATE","Updated")] {
            let verb=match (table,op) {
                ("invoices","INSERT")=>"'Issued'".to_owned(),
                ("vendors","UPDATE")=>"CASE WHEN json_extract(NEW.data,'$.archived') <> json_extract(OLD.data,'$.archived') THEN CASE WHEN json_extract(NEW.data,'$.archived') THEN 'Archived' ELSE 'Restored' END ELSE 'Updated' END".to_owned(),
                _=>format!("'{action}'")
            };
            db.execute_batch(&format!("CREATE TEMP TRIGGER IF NOT EXISTS track_{table}_{op}
                AFTER {op} ON main.{table} BEGIN
                  INSERT INTO activity(kind,verb,label,amount)
                    VALUES('{kind}',{verb},COALESCE({label},''),{amount});
                END;")).map_err(error)?;
        }
    }
    Ok(())
}

// Move the actual saved values, not a caller-supplied copy. The foreign keys
// delete live attachments only after we have copied them inside the transaction.
pub fn remove(db:&mut Connection,kind:&str,id:&str,invoice:&str,revision:u32)->Result<()> {
    let tx=db.transaction().map_err(error)?;
    let (table,select)=match kind {
        "Customer"=>("customers","SELECT data,json_extract(data,'$.name'),NULL,NULL FROM customers WHERE id=?1"),
        "Service"=>("services","SELECT data,json_extract(data,'$.description'),NULL,NULL FROM services WHERE id=?1"),
        "Expense"=>("expenses","SELECT json_object('id',id,'day',day,'payee',payee,'category',category,
             'paise',amount,'method',method,'reference',reference,'notes',notes,'revision',revision),
             payee || ' · ' || category,amount,(SELECT vendor FROM expense_vendors WHERE expense=e.id)
             FROM expenses e WHERE id=?1"),
        "Receipt"=>("payments","SELECT p.data,i.number,p.amount,p.invoice FROM payments p
                          JOIN invoices i ON i.id=p.invoice WHERE p.id=?1"),
        _=>return Err("This record cannot be removed.".into())
    };
    let (data,label,amount,parent):(String,String,Option<i64>,Option<String>)=
        tx.query_row(select,[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?)))
        .optional().map_err(error)?.ok_or("This record is no longer available.")?;
    if kind=="Receipt" && parent.as_deref()!=Some(invoice) {return Err("Reopen the correct invoice.".into());}
    tx.execute("INSERT INTO activity(kind,verb,label,amount) VALUES(?1,'Removed',?2,?3)",
               params![kind,label,amount]).map_err(error)?;
    let seq=tx.last_insert_rowid();
    tx.execute("INSERT INTO recycle(seq,object,data,parent) VALUES(?1,?2,?3,?4)",
               params![seq,id,data,parent]).map_err(error)?;
    if kind=="Expense" {
        tx.execute("INSERT INTO recycled_files SELECT ?1,id,name,data FROM expense_files WHERE expense=?2",
                   params![seq,id]).map_err(error)?;
        crate::expenses::delete(&tx,id,revision)?;
    } else {
        tx.execute(&format!("DELETE FROM {table} WHERE id=?1"),[id]).map_err(error)?;
    }
    tx.commit().map_err(error)
}

pub fn list(db:&Connection,bin:bool,before:Option<i64>)->Result<Vec<Value>> {
    let mut stmt=db.prepare("SELECT a.seq,a.stamp,a.verb,a.kind,a.label,a.amount,
        (SELECT count(*) FROM recycled_files f WHERE f.seq=a.seq)
        FROM activity a LEFT JOIN recycle b ON b.seq=a.seq
        WHERE (?1=0 OR b.seq IS NOT NULL) AND (?2 IS NULL OR a.seq<?2)
        ORDER BY a.seq DESC LIMIT 100").map_err(error)?;
    let rows=stmt.query_map(params![bin,before],|r|Ok(json!({
        "seq":r.get::<_,i64>(0)?, "stamp":r.get::<_,String>(1)?, "verb":r.get::<_,String>(2)?,
        "kind":r.get::<_,String>(3)?, "label":r.get::<_,String>(4)?,
        "amount":r.get::<_,Option<i64>>(5)?, "files":r.get::<_,i64>(6)?
    }))).map_err(error)?;
    rows.collect::<rusqlite::Result<_>>().map_err(error)
}

pub fn recover(db:&mut Connection,seq:i64)->Result<()> {
    let tx=db.transaction().map_err(error)?;
    let (id,kind,data,parent):(String,String,String,Option<String>)=tx.query_row(
        "SELECT b.object,a.kind,b.data,b.parent FROM recycle b JOIN activity a USING(seq) WHERE b.seq=?1",
        [seq],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(error)?
        .ok_or("Already restored or unavailable.")?;
    let raw:Value=serde_json::from_str(&data).map_err(|_|"The saved record is damaged.")?;
    if field(&raw,"id")!=id {return Err("The original ID does not match.".into());}
    match kind.as_str() {
        "Customer"|"Service"=>{
            let table=if kind=="Customer" {"customers"} else {"services"};
            let exists:bool=tx.query_row(&format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE id=?1)"),
                                  [&id],|r|r.get(0)).map_err(error)?;
            if exists {return Err("The original ID is already in use.".into());}
            if kind=="Customer" {store::save_customer(&tx,raw)?;} else {store::save_service(&tx,raw)?;}
        }
        "Expense"=>{
            let next=raw["revision"].as_u64().filter(|x|*x<u32::MAX as u64).ok_or("Invalid expense revision.")?+1;
            // Restore the original amounts and advance the revision past any stale form.
            tx.execute("INSERT INTO expenses(id,day,payee,category,amount,method,reference,notes,revision)
                 SELECT object,json_extract(data,'$.day'),json_extract(data,'$.payee'),
                 json_extract(data,'$.category'),json_extract(data,'$.paise'),json_extract(data,'$.method'),
                 json_extract(data,'$.reference'),json_extract(data,'$.notes'),?1 FROM recycle WHERE seq=?2",
                 params![next as i64,seq]).map_err(error)?;
            if let Some(vendor)=parent {
                tx.execute("INSERT INTO expense_vendors VALUES(?1,?2)",params![id,vendor]).map_err(error)?;
            }
            tx.execute("INSERT INTO expense_files(id,expense,name,data)
                        SELECT id,?1,name,data FROM recycled_files WHERE seq=?2",params![id,seq]).map_err(error)?;
            crate::books::validate_backup(&tx)?;
        }
        "Receipt"=>{
            let invoice=parent.ok_or("Missing source invoice.")?;
            let paise=raw["paise"].as_i64().filter(|v|*v>0).ok_or("Invalid receipt amount.")?;
            let day=field(&raw,"date");
            if field(&raw,"invoice")!=invoice || crate::invoice::date(day)? > chrono::Local::now().date_naive() {
                return Err("Invalid receipt details.".into());
            }
            let allowed:bool=tx.query_row(
                "SELECT total-COALESCE((SELECT SUM(amount) FROM payments WHERE invoice=?1),0)>=?2
                 FROM invoices WHERE id=?1",params![invoice,paise],|r|r.get(0)).map_err(error)?;
            if !allowed {return Err("The receipt now exceeds this invoice’s outstanding balance.".into());}
            let duplicate:bool=tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM payments WHERE invoice=?1 AND amount=?2 AND day=?3
                 AND COALESCE(json_extract(data,'$.reference'),'')=?4)",
                 params![invoice,paise,day,field(&raw,"reference")],|r|r.get(0)).map_err(error)?;
            if duplicate {return Err("A matching receipt exists. Check Payments first.".into());}
            tx.execute("INSERT INTO payments VALUES(?1,?2,?3,?4,?5)",
                       params![id,invoice,paise,day,data]).map_err(error)?;
        }
        _=>return Err("Unsupported record.".into())
    }
    tx.execute("DELETE FROM recycle WHERE seq=?1",[seq]).map_err(error)?;
    tx.execute("UPDATE activity SET verb='Restored' WHERE seq=(SELECT MAX(seq) FROM activity)",[]).map_err(error)?;
    tx.commit().map_err(error)
}

// The index returns text and receipt metadata only. Keep PDF bytes and images
// out of the global search and dashboard.
pub fn records(db:&Connection)->Result<Value>{
    let mut stmt=db.prepare("SELECT id, invoice, day, amount, json_extract(data,'$.method'),
        json_extract(data,'$.reference'),json_extract(data,'$.note') FROM payments ORDER BY day DESC").map_err(error)?;
    let rows=stmt.query_map([],|r|Ok(json!({"id":r.get::<_,String>(0)?, "invoice":r.get::<_,String>(1)?,
        "day":r.get::<_,String>(2)?, "paise":r.get::<_,i64>(3)?, "method":r.get::<_,Option<String>>(4)?,
        "reference":r.get::<_,Option<String>>(5)?, "notes":r.get::<_,Option<String>>(6)?}))).map_err(error)?;
    let receipts=rows.collect::<rusqlite::Result<Vec<_>>>().map_err(error)?;
    let mut stmt=db.prepare("SELECT id,(SELECT group_concat(json_extract(j.value,'$.description') || ' ' ||
         COALESCE(json_extract(j.value,'$.hsn'),''),' ') FROM json_each(i.data,'$.items') j),
         json_extract(i.data,'$.notes') FROM invoices i").map_err(error)?;
    let lines=stmt.query_map([],|r|Ok(json!([r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,
         r.get::<_,Option<String>>(2)?]))).map_err(error)?.collect::<rusqlite::Result<Vec<_>>>().map_err(error)?;
    Ok(json!({"receipts":receipts,"lines":lines}))
}
