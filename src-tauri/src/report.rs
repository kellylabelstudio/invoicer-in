// One consistent snapshot from the active business. The report never needs the
// original PDFs, QR payloads, bank details or per-invoice copies of the logo.
use crate::invoice::{date, quote, Result};
use crate::store::error;
use rusqlite::{params, Connection};
use serde_json::{json, Value};

pub fn check_range(from: &str, to: &str) -> Result<()> {
    let a = date(from)?;
    let b = date(to)?;
    if a > b || from.len() != 10 || to.len() != 10 || a.to_string() != from || b.to_string() != to {
        return Err("Choose a valid start and end date in order.".into());
    }
    Ok(())
}

pub fn snapshot(db: &mut Connection, from: &str, to: &str) -> Result<Value> {
    check_range(from, to)?;
    let tx = db.transaction().map_err(error)?;
    let mut invoices = Vec::new();
    let mut receipts = Vec::new();
    {
        let mut stmt = tx.prepare(
            "SELECT i.id, i.number, i.day, i.total,
                    json_remove(i.data, '$.seller', '$.payment', '$.signedQr', '$.template', '$.driveQrLink'),
                    COALESCE((SELECT SUM(p.amount) FROM payments p
                              WHERE p.invoice=i.id AND p.day<=?2),0),
                    (SELECT COUNT(*) FROM invoice_revisions r WHERE r.invoice=i.id),
                    i.legacy, json_extract(i.data,'$.seller.gstin'),
                    COALESCE((SELECT SUM(json_extract(p.data,'$.tdsPaise')) FROM payments p
                              WHERE p.invoice=i.id AND p.day<=?2),0)
             FROM invoices i WHERE i.day BETWEEN ?1 AND ?2 ORDER BY i.day, i.number"
        ).map_err(error)?;
        let mut rows = stmt.query(params![from,to]).map_err(error)?;
        while let Some(row) = rows.next().map_err(error)? {
            let number: String = row.get(1).map_err(error)?;
            let total: i64 = row.get(3).map_err(error)?;
            let raw: String = row.get(4).map_err(error)?;
            let data: Value = serde_json::from_str(&raw).map_err(|_| format!("Cannot read {number}."))?;
            let amounts = quote(&data).map_err(|msg| format!("{number} — {msg}"))?;
            if amounts.totals.total != total || amounts.lines.is_empty() {
                return Err(format!("Review {number}. Its line totals do not match the register."));
            }
            invoices.push(json!({
                "id":row.get::<_,String>(0).map_err(error)?, "number":number,
                "date":row.get::<_,String>(2).map_err(error)?, "total":total,
                "data":data, "quote":amounts, "paid":row.get::<_,i64>(5).map_err(error)?,
                "revision":row.get::<_,i64>(6).map_err(error)?,
                "legacy":row.get::<_,bool>(7).map_err(error)?,
                "tdsPaise":row.get::<_,i64>(9).map_err(error)?,
                "supplierGstin":row.get::<_,Option<String>>(8).map_err(error)?
            }));
        }
    }
    // The payment date is independent of the invoice date. For example,
    // November freight paid for in December belongs in December receipts.
    {
        let mut stmt = tx.prepare(
            "SELECT p.day, p.amount, i.number, i.day,
                    COALESCE(json_extract(i.data,'$.buyer.name'),''),
                    COALESCE(json_extract(p.data,'$.method'),''),
                    COALESCE(json_extract(p.data,'$.reference'),''),
                    json_extract(i.data,'$.buyer.gstin'), json_extract(i.data,'$.customerId'),
                    json_extract(i.data,'$.buyer.address'), json_extract(i.data,'$.buyer.address2'), i.id,
                    json_extract(p.data,'$.tdsPaise'), json_extract(p.data,'$.tdsRate')
             FROM payments p JOIN invoices i ON i.id=p.invoice
             WHERE p.day BETWEEN ?1 AND ?2 ORDER BY p.day,i.number,p.rowid"
        ).map_err(error)?;
        let mut rows = stmt.query(params![from,to]).map_err(error)?;
        while let Some(row) = rows.next().map_err(error)? {
            receipts.push(json!({
                "date":row.get::<_,String>(0).map_err(error)?,
                "paise":row.get::<_,i64>(1).map_err(error)?,
                "number":row.get::<_,String>(2).map_err(error)?,
                "invoiceDate":row.get::<_,String>(3).map_err(error)?,
                "buyer":row.get::<_,String>(4).map_err(error)?,
                "method":row.get::<_,String>(5).map_err(error)?,
                "reference":row.get::<_,String>(6).map_err(error)?,
                "gstin":row.get::<_,Option<String>>(7).map_err(error)?,
                "customerId":row.get::<_,Option<String>>(8).map_err(error)?,
                "address":row.get::<_,Option<String>>(9).map_err(error)?,
                "address2":row.get::<_,Option<String>>(10).map_err(error)?,
                "tdsPaise":row.get::<_,Option<i64>>(12).map_err(error)?,
                "tdsRate":row.get::<_,Option<String>>(13).map_err(error)?,
                "invoiceId":row.get::<_,String>(11).map_err(error)?
            }));
        }
    }
    tx.commit().map_err(error)?;
    Ok(json!({"invoices":invoices,"receipts":receipts}))
}

// Financial and receipt registers read the recorded amounts directly. Unlike
// invoice/GST reports, the cash view does not recompute historical invoice lines.
// One transaction prevents mixing receipt/expense snapshots across profiles.
pub fn financial_snapshot(db: &mut Connection, from: &str, to: &str) -> Result<Value> {
    check_range(from,to)?;
    let tx=db.transaction().map_err(error)?;
    let mut invoices=Vec::new();
    let mut receipts=Vec::new();
    let mut expenses=Vec::new();
    {
        let mut stmt=tx.prepare("SELECT id,number,day,total FROM invoices WHERE day BETWEEN ?1 AND ?2 ORDER BY day,number").map_err(error)?;
        let mut rows=stmt.query(params![from,to]).map_err(error)?;
        while let Some(r)=rows.next().map_err(error)? {
            invoices.push(json!({"id":r.get::<_,String>(0).map_err(error)?, "number":r.get::<_,String>(1).map_err(error)?,
                "date":r.get::<_,String>(2).map_err(error)?, "total":r.get::<_,i64>(3).map_err(error)?}));
        }
    }
    {
        let mut stmt=tx.prepare(
            "SELECT p.day,p.amount,i.id,i.number,i.day,
             COALESCE(json_extract(i.data,'$.buyer.name'),''),
             COALESCE(json_extract(p.data,'$.method'),''),
             COALESCE(json_extract(p.data,'$.reference'),''),
             json_extract(i.data,'$.buyer.gstin'),json_extract(i.data,'$.buyer.address'),
             json_extract(i.data,'$.buyer.address2'),json_extract(p.data,'$.tdsPaise')
             FROM payments p JOIN invoices i ON i.id=p.invoice
             WHERE p.day BETWEEN ?1 AND ?2 ORDER BY p.day,i.number,p.rowid").map_err(error)?;
        let mut rows=stmt.query(params![from,to]).map_err(error)?;
        while let Some(r)=rows.next().map_err(error)? {
            receipts.push(json!({"date":r.get::<_,String>(0).map_err(error)?, "paise":r.get::<_,i64>(1).map_err(error)?,
                "invoiceId":r.get::<_,String>(2).map_err(error)?, "number":r.get::<_,String>(3).map_err(error)?,
                "invoiceDate":r.get::<_,String>(4).map_err(error)?, "buyer":r.get::<_,String>(5).map_err(error)?,
                "method":r.get::<_,String>(6).map_err(error)?, "reference":r.get::<_,String>(7).map_err(error)?,
                "gstin":r.get::<_,Option<String>>(8).map_err(error)?, "address":r.get::<_,Option<String>>(9).map_err(error)?,
                "address2":r.get::<_,Option<String>>(10).map_err(error)?, "tdsPaise":r.get::<_,Option<i64>>(11).map_err(error)?}));
        }
    }
    {
        let mut stmt=tx.prepare("SELECT day,amount,category FROM expenses WHERE day BETWEEN ?1 AND ?2 ORDER BY day").map_err(error)?;
        let mut rows=stmt.query(params![from,to]).map_err(error)?;
        while let Some(r)=rows.next().map_err(error)? {
            expenses.push(json!({"day":r.get::<_,String>(0).map_err(error)?,"paise":r.get::<_,i64>(1).map_err(error)?,"category":r.get::<_,String>(2).map_err(error)?}));
        }
    }
    tx.commit().map_err(error)?;
    Ok(json!({"invoices":invoices,"receipts":receipts,"expenses":expenses}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;
    use std::path::Path;
    #[test]
    fn cash_snapshot_counts_actual_receipts_and_expenses_independently() {
        let store=Store::open(Path::new(":memory:")).unwrap();
        let mut db=store.lock().unwrap();
        // Historical lines may not match a legacy import; the cash ledger
        // must still report the amounts actually recorded as received.
        db.execute_batch("INSERT INTO invoices(id,fy,number,day,total,data) VALUES
            ('old',2025,'Old','2025-03-31',99999,'{}'),
            ('new',2025,'New','2025-04-01',50000,'{}');
            INSERT INTO payments(id,invoice,amount,day,data) VALUES
            ('receipt','old',12000,'2025-04-03','{\"tdsPaise\":500}'),
            ('late','new',3000,'2025-05-01','{}');
            INSERT INTO expenses(id,day,payee,category,amount,method,reference,notes,revision)
            VALUES('sample','2025-04-03','Example','Fuel',4500,'Cash','','',1);").unwrap();
        let snap=financial_snapshot(&mut db,"2025-04-01","2025-04-30").unwrap();
        assert_eq!(snap["invoices"].as_array().unwrap().len(),1);
        assert_eq!(snap["invoices"][0]["total"],50000);
        assert_eq!(snap["receipts"].as_array().unwrap().len(),1);
        assert_eq!(snap["receipts"][0]["paise"],12000);
        assert_eq!(snap["receipts"][0]["tdsPaise"],500);
        assert_eq!(snap["receipts"][0]["invoiceId"],"old");
        assert_eq!(snap["expenses"][0]["paise"],4500);
        assert!(financial_snapshot(&mut db,"2025-04-30","2025-04-01").is_err());
    }

    #[test]
    fn report_separates_dates_and_excludes_late_payments_and_drafts() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut db = store.lock().unwrap();
        let invoice = json!({"regime":"split","items":[{"quantity":"1","unitPrice":"100","gstRate":"18"}],
            "buyer":{"name":"A Co","gstin":"GST","address":"Port"},"customerId":"customer-a",
            "payment":{"account":"secret"},"signedQr":"private","seller":{"logo":"large","gstin":"supplier"}});
        for (id, day) in [("A","2025-03-31"),("B","2025-04-01"),("C","2025-04-30"),("D","2025-05-01")] {
            db.execute("INSERT INTO invoices(id,fy,number,day,total,data) VALUES(?1,2025,?1,?2,11800,?3)",
                params![id,day,invoice.to_string()]).unwrap();
        }
        db.execute_batch("INSERT INTO draft VALUES(1,'{}');
            INSERT INTO payments VALUES('1','A',800,'2025-04-01','{}');
            INSERT INTO payments VALUES('2','B',900,'2025-04-30','{}');
            INSERT INTO payments VALUES('3','B',500,'2025-05-01','{}');").unwrap();
        let report = snapshot(&mut db, "2025-04-01", "2025-04-30").unwrap();
        let bills = report["invoices"].as_array().unwrap();
        assert_eq!(bills.len(),2);
        assert_eq!(bills[0]["paid"],900);
        assert_eq!(bills[0]["quote"]["totals"]["cgst"],900);
        assert_eq!(bills[0]["supplierGstin"],"supplier");
        assert!(bills[0]["data"].get("payment").is_none());
        assert!(bills[0]["data"].get("seller").is_none());
        assert!(bills[0]["data"].get("signedQr").is_none());
        assert_eq!(report["receipts"].as_array().unwrap().len(),2);
        assert_eq!(report["receipts"][0]["number"],"A");
        assert_eq!(report["receipts"][0]["customerId"],"customer-a");
        assert_eq!(report["receipts"][0]["gstin"],"GST");
        assert_eq!(report["receipts"][0]["address"],"Port");
        assert_eq!(report["receipts"][0]["invoiceId"],"A");
        let day = snapshot(&mut db, "2025-04-30", "2025-04-30").unwrap();
        assert_eq!(day["invoices"][0]["number"],"C");
        assert_eq!(day["receipts"][0]["number"],"B");
        assert!(snapshot(&mut db,"2025-02-29","2025-04-01").is_err());
        assert!(snapshot(&mut db,"2025-04-02","2025-04-01").is_err());
        db.execute("UPDATE invoices SET total=12000 WHERE id='C'",[]).unwrap();
        assert!(snapshot(&mut db,"2025-04-30","2025-04-30").is_err());
    }
}
