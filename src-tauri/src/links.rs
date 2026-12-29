//! Reserve a private Drive entry before rendering. The local transaction binds
//! its real viewer URL to just one invoice. Link access follows a verified upload.
use super::*;
use crate::invoice::{field, fiscal_year, date};
use rusqlite::Connection;

fn checked_link(item: &Value, invoice: &str, id: &str) -> Result<String> {
    if !valid_id(id) || field(item,"id")!=id || item["ownedByMe"]!=true
        || item["trashed"]!=false || item["mimeType"]!="application/pdf"
        || field(&item["appProperties"],"invoiceDeskId")!=invoice
        || item["appProperties"].get("invoicerBackup").is_some() {
        return Err("Drive file does not match this invoice. Check the account and file.".into());
    }
    let link = field(item,"webViewLink");
    let url = Url::parse(link).map_err(|_| "Drive did not return a viewer link.")?;
    if url.scheme()!="https" || url.host_str()!=Some("drive.google.com") || url.port().is_some()
        || !url.username().is_empty() || url.password().is_some() || link.len()>800
        || url.path()!=format!("/file/d/{id}/view") {
        return Err("Drive returned an unexpected invoice link.".into());
    }
    Ok(link.to_owned())
}

const FIELDS: &str = "id,mimeType,webViewLink,ownedByMe,trashed,appProperties,sha256Checksum";

fn metadata(client: &Client, token: &str, id: &str) -> Result<Value> {
    if !valid_id(id) { return Err("Invalid Drive file ID.".into()); }
    json_body(google(client.get(format!("{API}/files/{id}")).bearer_auth(token)
        .query(&[("fields",FIELDS)]).send(),"Check invoice in Drive")?)
}

pub fn prepare(store: &Store, existing: Option<String>, number: &str, day: &str) -> Result<String> {
    let creds = current_credentials(store)?;
    let account = &creds.account;
    let fy = fiscal_year(date(day)?);
    if number.is_empty() || number.len()>16 ||
        !number.bytes().all(|b| b.is_ascii_alphanumeric() || b==b'/' || b==b'-') {
        return Err("Check the invoice number.".into());
    }
    let invoice = existing.clone().unwrap_or_else(||Uuid::new_v4().to_string());
    let saved = {
        let db = store.lock()?;
        if field(&store::settings(&db)?,"driveAccount")!=account.as_str() {
            return Err("Reconnect this business to Google Drive.".into());
        }
        let taken: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM invoices
            WHERE fy=?1 AND number=?2 AND id<>?3)",params![fy,number,invoice],|r| r.get(0)).map_err(store::error)?;
        if taken { return Err("This invoice number is already in use.".into()); }
        if existing.is_some() { store::invoice(&db,&invoice)?; }
        let upload: Option<(Option<String>,String,String)> = db.query_row(
            "SELECT file_id,account,status FROM uploads WHERE invoice=?1",[&invoice],
            |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(store::error)?;
        match upload {
            Some((_,a,_)) if &a!=account => return Err("Use the Google account that uploaded this invoice.".into()),
            Some((Some(id),_,status)) if status=="Uploaded" || status=="Outdated" => Some(id),
            Some(_) => return Err("Finish or retry the current Drive upload first.".into()),
            None => None
        }
    };
    let client = client()?;
    let token = access(&client,&creds)?;
    let item = if let Some(ref id) = saved {
        metadata(&client,&token,id)?
    } else {
        let folder = cloud::invoice_folder(store,&client,&token,day)?;
        let body = json!({"mimeType":"application/pdf","name":format!("Pending - {}.pdf",number.replace('/',"-")),
            "parents":[folder],"appProperties":{"invoiceDeskId":invoice}});
        json_body(google(client.post(format!("{API}/files")).bearer_auth(&token)
            .query(&[("fields",FIELDS)]).json(&body).send(),"Reserve invoice PDF")?)?
    };
    let id = saved.as_deref().unwrap_or(field(&item,"id"));
    let link = checked_link(&item,&invoice,id)?;
    let db = store.lock()?;
    // TEMP is per open connection and is excluded from backups.
    db.execute("INSERT OR REPLACE INTO temp.qr_plan(slot,invoice,is_edit,number,day,account,file_id,url)
        VALUES(1,?1,?2,?3,?4,?5,?6,?7)",params![invoice,existing.is_some(),number,day,account,id,link])
        .map_err(store::error)?;
    Ok(link)
}

// Consume the verified allocation in the same transaction as the final PDF.
pub fn claim(db: &Connection, value: &Value, edit: Option<&str>, account: &str) -> Result<Option<(String,String)>> {
    if value["includeDriveQr"]!=true { return Ok(None); }
    let (invoice,id):(String,String)=db.query_row("SELECT invoice,file_id FROM temp.qr_plan
        WHERE slot=1 AND number=?1 AND day=?2 AND account=?3 AND url=?4 AND is_edit=?5",
        params![field(value,"number"),field(value,"date"),account,field(value,"driveQrLink"),edit.is_some()],
        |r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"Prepare the Drive QR again for this invoice.")?;
    if edit.is_some_and(|i| i!=invoice.as_str()) {
        return Err("The prepared QR belongs to a different invoice.".into());
    }
    db.execute("DELETE FROM temp.qr_plan",[]).map_err(store::error)?;
    Ok(Some((invoice,id)))
}

pub fn enqueue(db: &Connection, invoice: &str, id: &str, account: &str) -> Result<()> {
    db.execute("INSERT INTO uploads(invoice,file_id,status,account)
        VALUES(?1,?2,'Queued',?3) ON CONFLICT(invoice) DO UPDATE SET
        file_id=excluded.file_id,status='Queued',message=NULL,attempts=0,next_at=0
        WHERE uploads.account=excluded.account AND uploads.file_id=excluded.file_id",
        params![invoice,id,account]).map_err(store::error).and_then(|n| if n==1 {Ok(())}
        else {Err("The upload changed. Reopen the invoice before saving.".into())})?;
    db.execute("INSERT OR REPLACE INTO qr_grants(invoice,file_id,account) VALUES(?1,?2,?3)",
        params![invoice,id,account]).map_err(store::error)?;
    Ok(())
}

fn enable_reader(client:&Client,token:&str,id:&str) -> Result<()> {
    let url=format!("{API}/files/{id}/permissions");
    let permissions=json_body(google(client.get(&url).bearer_auth(token)
        .query(&[("fields","nextPageToken,permissions(type,role,allowFileDiscovery)"),("pageSize","100")])
        .send(),"Drive permissions check")?)?;
    if permissions["nextPageToken"].is_string() {return Err("Review this file’s many permissions in Drive.".into());}
    let rows=permissions["permissions"].as_array().ok_or("Cannot verify sharing permissions.")?;
    if let Some(p)=rows.iter().find(|p|p["type"]=="anyone") {
        if p["role"]!="reader" || p["allowFileDiscovery"]==true {
            return Err("Change this file’s general access to Viewer with the link in Drive.".into());
        }
        return Ok(());
    }
    let result=json_body(google(client.post(&url).bearer_auth(token)
        .query(&[("fields","type,role,allowFileDiscovery")])
        .json(&json!({"type":"anyone","role":"reader","allowFileDiscovery":false}))
        .send(),"Allow link viewers for this PDF")?)?;
    if result["type"]!="anyone" || result["role"]!="reader" || result["allowFileDiscovery"]==true {
        return Err("Review this PDF’s link sharing in Drive.".into());
    }
    Ok(())
}

pub(super) fn upload_qr(store:&Store, client:&Client, token:&str, job:&Job, link:&str) -> Result<()> {
    let id=job.id.as_deref().ok_or("Missing Drive QR file ID.")?;
    let item=metadata(client,token,id)?;
    if checked_link(&item,&job.invoice,id)?!=link {
        return Err("The viewer link changed. Review the Drive PDF before sharing.".into());
    }
    let hash=format!("{:x}",Sha256::digest(&job.pdf));
    if field(&item,"sha256Checksum")!=hash {
        google(client.patch(format!("{UPLOAD}/{id}")).query(&[("uploadType","media")])
            .bearer_auth(token).header("Content-Type","application/pdf")
            .body(job.pdf.clone()).send(),"Upload invoice with QR")?;
    }
    let uploaded=json_body(google(client.patch(format!("{API}/files/{id}")).bearer_auth(token)
        .query(&[("fields",FIELDS)])
        .json(&json!({"name":format!("{}.pdf",job.number.replace('/',"-"))}))
        .send(),"Check final invoice PDF")?)?;
    if checked_link(&uploaded,&job.invoice,id)?!=link || field(&uploaded,"sha256Checksum")!=hash {
        return Err("Could not verify the final Drive invoice. Retry this upload.".into());
    }
    let grant:bool=store.lock()?.query_row("SELECT EXISTS(SELECT 1 FROM qr_grants
        WHERE invoice=?1 AND account=?2 AND file_id=?3)",params![job.invoice,job.account,id],|r|r.get(0))
        .map_err(store::error)?;
    if grant {
        enable_reader(client,token,id)?;
        let final_item=metadata(client,token,id)?;
        if checked_link(&final_item,&job.invoice,id)?!=link {
            return Err("Drive changed the viewer link after sharing. Check this file in Drive.".into());
        }
    }
    let mut db=store.lock()?;
    let tx=db.transaction().map_err(store::error)?;
    tx.execute("DELETE FROM qr_grants WHERE invoice=?1",[&job.invoice]).map_err(store::error)?;
    tx.execute("UPDATE uploads SET status='Uploaded',message=?2 WHERE invoice=?1",
        params![job.invoice,if grant {"PDF QR ready · Anyone with the link can view"} else {"Check link access in Drive"}])
        .map_err(store::error)?;
    tx.commit().map_err(store::error)
}

pub fn link(store:&Store, invoice:&str, public:bool)->Result<String>{
    let (id, account):(String,String)=store.lock()?.query_row(
        "SELECT file_id,account FROM uploads WHERE invoice=?1 AND status='Uploaded'",[invoice],
        |r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"This invoice has no completed Drive upload.")?;
    let creds=current_credentials(store)?;
    if creds.account!=account {return Err("Reconnect the Drive account that uploaded this invoice.".into());}
    let client=client()?;
    let token=access(&client,&creds)?;
    let item=metadata(&client,&token,&id)?;
    let link=checked_link(&item,invoice,&id)?;
    if public {
        enable_reader(&client,&token,&id)?;
        return checked_link(&metadata(&client,&token,&id)?,invoice,&id);
    }
    Ok(link)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_exact_owned_pdf_can_be_linked() {
        let link="https://drive.google.com/file/d/abc-123/view?resourcekey=0-example";
        let item=json!({"id":"abc-123","mimeType":"application/pdf","ownedByMe":true,
            "trashed":false,"webViewLink":link,"appProperties":{"invoiceDeskId":"i"}});
        assert_eq!(checked_link(&item,"i","abc-123").unwrap(),link);
        assert!(checked_link(&item,"other","abc-123").is_err());
        for (key,v) in [
            ("ownedByMe",json!(false)),("trashed",json!(true)),("mimeType",json!("application/octet-stream")),
            ("appProperties",json!({"invoicerBackup":"v1","invoiceDeskId":"i"})),
            ("webViewLink",json!("https://drive.google.com.example.com/file/d/abc-123/view")),
            ("webViewLink",json!("https://drive.google.com/file/d/wrong/view")),
            ("webViewLink",json!("http://drive.google.com/file/d/abc-123/view"))
        ] {
            let mut bad=item.clone();
            bad[key]=v;
            assert!(checked_link(&bad,"i","abc-123").is_err());
        }
    }

    #[test]
    fn reservation_is_scoped_to_one_issue_and_account() {
        let store=Store::open(std::path::Path::new(":memory:")).unwrap();
        let mut db=store.lock().unwrap();
        let seller=json!({"name":"Demo","address":"Office","gstin":"27ABCDE1234F1Z5"});
        store::set_settings(&db,&json!({"seller":seller,"irp":"notRequired","driveAccount":"owner","driveAuto":false})).unwrap();
        let link="https://drive.google.com/file/d/abc/view";
        db.execute("INSERT INTO temp.qr_plan VALUES(1,'local',0,'INV-01','2026-04-05','owner','abc',?1)",[link]).unwrap();
        let mut invoice=json!({"seller":seller,"number":"INV-01","date":"2026-04-05","regime":"split",
            "buyer":{"name":"Example","state":"Maharashtra","address":"Street","stateCode":"27"},
            "placeOfSupplyCode":"27","placeOfSupply":"Maharashtra","includeDriveQr":true,"driveQrLink":link,
            "items":[{"unitPrice":"15","description":"Goods","hsn":"1234","quantity":"1","unit":"NOS","gstRate":"18"}]});
        assert!(claim(&db,&invoice,None,"stranger").is_err());
        assert!(claim(&db,&invoice,Some("local"),"owner").is_err());
        invoice["driveQrLink"]=json!("mismatch");
        assert!(store::issue(&mut db,&invoice,b"%PDF-fail".to_vec()).is_err());
        assert!(store::invoices(&db).unwrap().is_empty());
        invoice["driveQrLink"]=json!(link);
        let id=store::issue(&mut db,&invoice,b"%PDF-example".to_vec()).unwrap();
        assert_eq!(id,"local");
        assert!(claim(&db,&invoice,None,"owner").is_err());
        assert_eq!(db.query_row("SELECT count(*) FROM qr_grants",[],|r|r.get::<_,i64>(0)).unwrap(),1);
        drop(db);
        assert!(take_job(&store,"stranger").unwrap().is_none());
        let job=take_job(&store,"owner").unwrap().unwrap();
        assert_eq!(job.id.as_deref(),Some("abc"));
        assert_eq!(job.qr_link.as_deref(),Some(link));
        let mut db=store.lock().unwrap();
        invoice["includeDriveQr"]=json!(false);
        store::revise(&mut db,&id,0,&invoice,b"%PDF-local".to_vec()).unwrap();
        assert_eq!(db.query_row("SELECT count(*) FROM qr_grants",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    }
}
