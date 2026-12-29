# Invoicer In

An offline-first Windows desktop invoicing app for Indian GST-registered small businesses. Built by **Kelly Label Studio**. It grew out of an invoicing workflow developed with **SSKT Logistics**. The app uses a Tauri desktop shell, a Rust core, SQLite, and an original glass interface designed for Windows.

## Windows beta
Extract the beta ZIP and run the setup executable. Open **Invoicer In** from the Windows Start menu.


- New installations start in **Light** with a teal accent. Choose the computer, sun or moon in the toolbar to follow Windows, use Light, or use Dark. Existing saved choices are respected. Dark uses neutral black surfaces, white text and a purple default accent. **Settings → Appearance** offers separate Light and Dark accent presets, color pickers, hex entry and individual resets. Colors update immediately and are remembered on this PC; app colors do not change printed invoices.
- The toolbar **Glass** switch and the visual choices in Appearance make Glass and Performance explicit. Glass adds translucent panels, visible depth and a background shaped by the active accent. On supported Windows 11 systems it also enables native Desktop Acrylic across the window; other systems retain frosted app panels. **Performance** clears the native effect and uses opaque surfaces. Reduced-motion, reduced-transparency and Windows high-contrast preferences are respected.
- Reuse saved services and their default descriptions, HSN/SAC, units, rates and prices. Adjust them per invoice.
- Set a payment due date and record received payments, including partial payments. The register shows outstanding amounts and overdue invoices. Recording payments uses transaction references and prevents overpayment or duplicate submissions.
- Create domestic GST tax invoices in INR with CGST and SGST, CGST and UTGST, or IGST. Add HSN/SAC, units, discounts, percentage cess, reverse-charge status, and place of supply. The app uses decimal arithmetic and saves the PDF and invoice data together.
- Search the customer address book, apply billing and dispatch details, or save a new customer from an invoice. Issued invoices retain a snapshot of the addresses and amounts.
- **Smart ✨ sizing** is the default for new installations. It uses the available window space and Windows DPI scaling, and adjusts when resizing or moving between monitors. The starting window fits the current monitor's work area, excluding the taskbar. The toolbar shows the current percentage and opens **Settings → Appearance**, where 100%, 90%, 80%, and 75% manual overrides and Comfortable or Compact spacing remain available. Existing manual choices are preserved. Display scaling does not change invoice paper size or PDF output.
- Switch between side-by-side live preview and a full-width form. Choose the freight layout based on the corrected SSKT invoice with Container fields, ruled address boxes, and right-aligned tax totals, or use the standard A4 template. Move and resize fields, adjust table columns and page dimensions, snap to a grid, undo changes, and save named template copies.
- Select an invoice row or pencil to edit it. Choose **Change number** in Details to correct a number, then review the old and new numbers before saving. Existing IRNs and signed QRs lock the number. Changes apply to the local register and revised PDF. Review external records and previously shared copies separately. **Save changes** retains payments, archives the previous PDF, and updates the local balance. Click the number again to export a previous PDF. Invoice edits autosave independently of a new invoice draft.
- New lines start at 18% total GST and 0% cess. Under CGST + SGST, the invoice shows 9% of each. Override the line rate for a different treatment.
- Choose **Report → Invoice summary** for a custom, inclusive date range. The report uses the active supplier logo from **Settings → Supplier profile**. All invoice statuses and customers are included, independent of the register search. The PDF includes a dated invoice register, receipt references and TDS. Select **Include details** to add customer totals, HSN/SAC, GST by invoice, line items and shipment notes. GST sums CGST, SGST, UTGST and IGST. A separate cess column appears only when the amount is non-zero. Detailed reports may contain confidential information.
- **Report → Customer statement** shows one customer's activity for both dates and every day between. Choose a business with activity during the period and select **Save PDF**. Repeat for another business. Invoices and payments are selected independently by date, so a payment on an older invoice can appear by itself. Balances apply only to invoices in the period, through the selected end date. TDS on receipts uses the date received, so it may include TDS on older invoices. Do not add the two views of TDS. It excludes drafts and internal notes. Confirm the recipient and billing identifier before sharing. Customers are grouped by GSTIN when present, then saved customer ID and name, then billing name and address for manual entries.
- Sales use the latest saved invoice versions. Paid and outstanding amounts use payments through the selected end date against those invoices. Receipts use payment dates, including payments for older invoices. These are separate views of the same activity. The report is a reconciliation aid and does not calculate tax payable or file a return.
- Export a CSV invoice register, duplicate existing invoices into drafts, and create a local workspace backup.
- Opt in to automatic Google Drive uploads of saved and newly issued PDFs. Private uploads use a persistent retry queue. Share an individual invoice when you want anyone with its link to view it.

The freight template follows the supplied SSKT layout and uses fictional data in its editor preview. Supplier names, logos, GSTINs and contacts are configured locally. In Settings, enter bank transfer details and enable the smaller bank QR on each invoice that should carry it. It encodes text for manual bank transfer. The default freight PDF has one upper-right invoice QR. To adopt the corrected preset after saving an older custom layout, load **Freight · SSKT layout** in the layout editor and select **Save layout**.

## Business profiles and invoice register

Select the profile at the bottom of the sidebar to add or switch businesses. The original workspace stays in its original database. Each additional business gets a separate database, invoice sequence, drafts, payments, supplier settings, picture and Google Drive credentials. Switching reopens the interface and keeps pending uploads for the next time that business is active. Profiles share the Windows account and app appearance preferences. They do not provide password protection.

Choose **Change picture** to set a sidebar photo. The supplier logo on PDFs is configured separately. Use **Help & about → Create backup** for each business before updating. Restore a backup only in the intended business. The profile index and Windows credentials are outside individual database backups.

The date menu starts on **All dates**. Click a summary or payment tab, search and sort columns, then export the matching CSV. Payment status opens the payment history. The page icon exports the saved PDF. Open the row menu for Duplicate, Drive link, Share or upload retries.

## Workspace tools in Beta 18

- Press **Ctrl + K** to search invoices, references, customers, vendors, services, receipts and expenses in the current profile. This search uses saved fields and attachment names. It works offline.
- The **+** beside search opens Quick actions, including Calendar, Customer outstanding, Guided tour, Activity history and Recycle bin. The bell shows due invoices and backup, upload and release alerts. Use **Customers → Outstanding** to review an open balance and its invoices. TDS stays informational.
- Drag the sidebar edge, or focus it and press the arrow keys. The panel icon collapses and expands it. Double-click the edge to reset. Narrow windows use the compact layout. **Settings → Appearance** accepts custom colours for Light and Dark. The harbour illustration crops with the window and follows your accent.
- The recycle bin keeps customers, services, expense entries with their receipt files, and receipts removed in this version. Activity starts at upgrade. Restoring a receipt rechecks the invoice balance. Archived vendors stay under Vendors. Draft discards and files individually removed from an expense are outside the bin.
- On an invoice, choose **More actions → WhatsApp**. Review the message, optionally include an existing Drive link, and select Copy or Open WhatsApp. The second option passes the draft to WhatsApp as part of a web link. Confirm the recipient and send manually. Save the PDF first if you want to attach it. The app leaves sharing permissions alone.
- **Settings → Software updates** checks published releases on demand or once per day when enabled. Download and installation are manual. Unpublished test builds are available only through the project team.

### PDF review

Choose **+ → Read a PDF** for a text PDF of up to 5 MB and 12 pages. Inspect the source and correct the fields. Choose an expense for money already paid and confirm the date, method and amount, or create a new sales invoice draft with its own number. Check items, rates, GST and totals in the editor. The importer never issues an invoice or records a customer payment. Image-only scans need manual entry.

Optional local suggestions are under **Settings → PDF assistant**. The model slot is shared on this PC. The pinned [SmolLM2 135M Instruct Q4_K_M](https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/tree/c6f2d396a5faa22c9722908d47e8da81a5d8cebc) download is verified before replacement. You can also select a trusted single-file GGUF v2/v3 instruction model up to 512 MB. Runtime compatibility and memory requirements vary. Use an updated WebView2. The assistant processes a short excerpt on request. Field extraction works without a model. Suggestions can be wrong even when the text appears in the source. Model files are separate from business backups.

### Automatic folder backups

Before upgrading, use **Settings → Local data → Create backup**. Then choose **Settings → Automatic folder backups** separately for each profile. Select a private folder outside the app data directory. Choose a folder synced by a desktop storage app for an off-PC copy without entering any API details in Invoicer In. Confirm cloud sync in that storage app. Files are unencrypted and include all business records, the recycle bin, saved PDFs and expense attachments. Keep the folder private.

The first snapshot is created at setup. While open, the app checks at startup and every 15 minutes for a daily backup or retry. It keeps 30 recent verified copies in the destination and three local recovery copies. Choose **Back up now** before closing if the day’s changes need an immediate copy. Use **Local data → Restore backup** to recover a snapshot. Re-enable automatic backups and review the folder after restoring.

## Dashboard and vendors

Choose **Dashboard** for the current month’s receipts, paid expenses and net cash flow. A customer payment counts on the day received, including payments against older invoices. Reference TDS and unpaid invoices are excluded. Net cash flow is receipts less expenses recorded in this business. It does not tell you the bank balance or taxable profit.

The charts start at six calendar months. Select 1M, 3M, 6M or 12M for the trend and monthly comparison bars. The headline figures and spending breakdown cover the selected month. Outstanding aging and top customer balances always show today's open invoices. Use Customize to show or hide panels. Select a pair of bars or use the month picker to move through time. The figures compare a completed month with the preceding full month. For a month in progress, the comparison runs through the same day of the preceding month or its last day, whichever comes first.

Choose **Vendors → Add vendor** to save a recurring payee. Only the name is required. Set an optional category and usual payment method, then choose **Record expense** to use them. Link old entries individually in **Expenses → Edit → Saved vendor**. Check the payee before saving. Vendor totals include only linked records, across all dates. Renaming or archiving a vendor preserves prior bills. Archived vendors can be restored in the Archived tab.

## Expenses

Choose **Expenses → Record expense** for money this business has already paid out. Enter the payee, amount in rupees, payment date, category and payment method. Choose a category such as Fuel or Loading & unloading, or type a new one. A bill number, UTR and trip notes are optional. Select **Save expense** or press **Ctrl+S**. No sales invoice or customer is required.

The register shows the total paid out for the matching entries. Search by payee, reference, method or notes, select a category, or set either or both dates. Both dates are inclusive. Choose **Edit** to correct an entry or **Remove** inside the form to remove a record after confirmation.

Expenses are stored separately in each business profile and included in full workspace backups. They stay out of customer statements, invoice reports, invoice balances, GST and receipt TDS. Recording or removing an expense does not move money or reverse a bank payment.

Choose **Attach files** when adding or editing an expense. Save up to five PDF, JPEG or PNG files per expense, up to 5 MB per file and 10 MB combined. Reopen **Edit** to view a photo, save a copy or remove a file. Changes take effect when you save the expense. Removing the expense removes its files. Full workspace backups, including any enabled Drive backups, contain vendor details and attachments. Keep backups private.

Choose **Report → Expense report** to select both dates and an optional category. The preview and PDF show amounts paid by category and payment method. Leave **Include details** on to add dated payments, payees, references and notes. The PDF excludes attached files. The shortcut from Expenses carries through dates and category only. The Dashboard shortcut uses the selected month through the last displayed date.

## UPI and payment records

In **Settings → UPI payments**, enter the business UPI ID and payee name from its payment app, then save. In the invoice editor, choose **Notes → Print a payment QR → UPI**. The printed QR contains a UPI payment request with the invoice amount, number and INR currency. Scan a test invoice and confirm the recipient and amount before sharing it. For an older custom Standard template, load the current Standard A4 preset in Layout editor to add its payment QR section.

Click an invoice's status in the register, confirm the receipt in your bank or UPI app and choose **Record payment**. Set **Customers → Edit → Default TDS (%)** or leave it blank. The payment form accepts ₹ or % for each receipt. Percentages use the amount received, rounded to the nearest paise. A 2% default on ₹9,800 gives ₹196. Switch to ₹ to enter an exact amount or clear the field for that payment. Existing history and customer defaults stay unchanged by overrides. The optional **TDS** field is for reference only. For a ₹10,000 invoice, recording ₹9,800 received and ₹200 TDS leaves ₹200 outstanding. An issued invoice becomes Partial when partly paid and Paid once fully received. With an outstanding balance, it becomes Overdue the day after its due date. In **Payments & TDS → Payment history**, select **Add TDS** or **Edit TDS** on the receipt, including for paid invoices. Choose ₹ or %, then **Save TDS**. Clear it to remove the reference. This leaves the receipt date, reference, amount, payment status and issued PDF intact. Before payment, **Save TDS only** remembers an amount or percentage for this invoice’s next receipt. Review the prefilled value when recording it. Pending values stay out of reports and are cleared by that receipt. To correct other receipt fields, remove the incorrect payment and record the right amount. These are local bookkeeping records. Payment confirmation comes from the business’s bank or payment provider.

## Help and backups

**Help & about** shows the version, source and release pages, backup status and **Refresh Start menu shortcut**. Refresh writes the shortcut for the current Windows account and opens its folder, where it can be pinned to Start.

**Restore backup** validates a selected workspace backup, saves a safety copy of the current database, then restores it. Pending Drive uploads are paused after restore. Reconnect the matching Drive account and retry an upload explicitly when ready.

Keyboard shortcuts include **Ctrl+N** for an invoice, **Ctrl+S** to save the active form, **Ctrl+K** for search, and **Ctrl+Enter** to review and issue. The invoice editor displays save progress and highlights incomplete fields.

## GST and e-invoicing scope

The beta focuses on regular domestic tax invoices. It checks a subset of required fields, serial number format, the chosen tax treatment and the supplied state codes. It does not determine whether a business must register for GST or e-invoicing, choose tax rates, validate GSTINs against the government registry, or file returns. Composition and exempt-supply bills of supply, export invoices, GST credit/debit notes, tax classifications, and e-way bills are outside this beta.

The ordinary QR contains a short offline invoice summary. Where IRP e-invoicing applies, obtain the IRN and signed QR from your existing Invoice Registration Portal workflow. In Settings choose **Bring IRN and signed QR from my IRP workflow**, then add both values when issuing an applicable B2B invoice. The app embeds the supplied QR and displays the IRN. It checks input format and does not verify the digital signature or register documents with an IRP. Review the IRP response against the final invoice before issue. See [CBIC Rule 46](https://taxinformation.cbic.gov.in/content-page/explore-rules/1000136/1000001) and the [GST e-invoicing mandate](https://einvoice6.gst.gov.in/content/einvoice-mandate/).

## Run from source on Windows

1. Install stable Rust, Node.js 24, Microsoft C++ Build Tools with the **Desktop development with C++** workload, and Microsoft Edge WebView2. See [Tauri’s Windows prerequisites](https://v2.tauri.app/start/prerequisites/).
2. In PowerShell, open the project folder and run the commands below.

```powershell
npm ci
npm test
npm run tauri -- dev
```

Build a Windows x64 installer with `npm run tauri -- build`. The setup executable is in `src-tauri/target/release/bundle/nsis/`. The GitHub workflow runs the JavaScript and Rust checks, then attaches the installer to the build. A version tag creates a **draft prerelease** after a successful build.

## Print a QR to open a PDF

1. Connect Google Drive. In **Invoice editor → Notes → Digital copy**, select **Print a QR to open the invoice PDF**. This is optional per invoice. Check the buyer and any bank details before confirming. Anyone with the link can read this invoice and later revisions. A new duplicate starts with this option off.
2. Select **Issue invoice** or **Save changes**. The app reserves a private file and embeds the viewer link supplied by Drive, or reuses the same file for an edit. The local database commits the PDF and upload request together. Keep the business open during upload. The app checks the file and checksum before granting link access. This never shares the business folder or backups.
3. Wait for **QR ready** in the Drive column or the row menu. Test a fictional invoice with a signed-out phone before distributing real invoices. If sharing is blocked by a Workspace policy, ask the administrator. If offline before issuing, turn off the PDF QR to continue locally. If a save is interrupted, an empty private file named Pending may remain in Drive. After a failed upload, retry from the menu. Restoring or disconnecting cancels pending permission changes. Check permissions in Drive before sharing again.
4. To revoke access, set the file’s **General access** to **Restricted** in Drive. Removing the QR alone leaves prior links intact. Confirming a new save with the QR on will allow link viewers again.

On ordinary invoices, the PDF link replaces the text summary QR. An official signed IRP code is preserved, with a separate PDF code in free space or on an additional sheet. Bank and UPI payment codes remain separate. An invoice with a signed IRP response still requires its external correction process to change it.

## Configure Google Drive

Once configured, select **Local only → Connect Google Drive** and approve access in the browser. The first successful sign-in saves just the app registration for reuse in Windows Credential Manager across profiles on that Windows account. Disconnect removes the profile token. To change registration, expand the desktop setup section while disconnected. Each business signs in separately.

For a preconfigured distribution, set INVOICER_DESKTOP_CLIENT_ID and INVOICER_DESKTOP_CLIENT_SECRET in the local build environment before building. Use only a Desktop app registration intended for public distribution. Desktop application credentials can be extracted. Never use a web client secret or commit JSON files or tokens. For a standard build, configure once per Windows account as follows.

1. In your [Google Cloud project](https://console.cloud.google.com/apis/library/drive.googleapis.com), enable the Google Drive API and configure the OAuth consent screen. If the app is in testing, add the Google account you want to use as a test user.
2. Create an [OAuth client](https://console.cloud.google.com/auth/clients) of type **Desktop app**. In Invoicer In, open **Settings → Google Drive** and choose the downloaded Desktop client JSON, or enter its client ID and secret.
3. Select **Connect Google Drive**, then grant access in the system browser. Once connected, enable **Automatic invoice uploads** and save the settings.
4. Issue a fictional test invoice, check that it reaches **Uploaded** in the register, and check the file's permissions in Drive. **Drive link** copies the existing URL. **Share** explicitly changes the selected file to anyone-with-the-link read access. Remove that permission in Drive to revoke it.

The app uses Google's `drive.file` scope, PKCE, and a loopback callback. It keeps the refresh token and desktop OAuth client details in Windows Credential Manager. The local database and backups contain invoice records and may contain Drive file IDs, so store them as business records. Google OAuth projects in external Testing mode can require periodic reconnects. See [Google's Desktop OAuth guide](https://developers.google.com/identity/protocols/oauth2/native-app).

## Backup & Sync

- Choose **Connect & upload** or turn on **Automatic invoice uploads** in Settings and save. This includes historical saved PDFs when the active business is open. The initial scan runs within 30 seconds. New uploads go under Invoicer In / business, April–March financial year and invoice month. Existing uploads stay in place. Records without saved PDFs and files already associated with another account are skipped. **Back up existing invoices** also retries failed, paused and outdated PDFs for this account.
- **Back up now** saves a separate, checksum-verified SQLite snapshot of this business. Enable **Back up this workspace daily** and save to take one per local calendar day while open, including on the next launch after a missed day. Failures retry after 15 minutes. Leave the app open and check the last successful Drive backup. No automatic deletion. Monitor available Drive storage. These files contain confidential records, without app-level encryption. Keep the folders private.
- **Backup history** lists private backups for the signed-in account and OAuth app. To recover on a new PC, use the same Desktop app registration and Google account, choose an empty destination profile and check the backup name before restoring. The app validates the download, saves a local safety copy, replaces the active business and pauses automatic uploads. Review settings before enabling them again. This is snapshot recovery, not live multi-PC editing.
- For an External OAuth project in Testing, add the exact Google sign-in address under Google Auth Platform → Audience → Test users. Testing access to Drive normally expires after seven days. For ongoing deployment, the owner can switch the project to **In production** in [Google Auth Platform → Audience](https://console.cloud.google.com/auth/audience) using **Publish app** and complete any Google requirements. This changes who can authorize the app. It does not share Drive files. Select **Reconnect** with the same Google account to obtain a new grant. The app retries uploads that failed due to expired authorization. Later revocation still requires sign-in.

## Migrate from the Python app

In **Settings → Import from Python**, select the folder containing `invoices/`, `clients/`, and, if present, `pdfs/` and `settings.json`. Import reads from the original folder, deduplicates invoice numbers by financial year, preserves existing PDFs when present, and reads the old next-number setting for the current financial year. Imported invoices appear in the register and can be duplicated into a new draft. The old settings can populate an empty supplier profile. Google credentials and Python layout settings are excluded. Reapply the logo and adjust the layout in the new editor.

## Beta verification

Use fictional records for these checks before distributing a release.

- Issue one intrastate invoice and one interstate invoice. Confirm taxes and financial-year numbering against a worked example.
- Create a customer with separate billing and dispatch details, issue a test invoice, then edit the customer. Export the old PDF and verify it still shows the original details.
- Test a small Windows screen, the Form and Preview tabs, long addresses, a multipage invoice, and dragging and resizing the template. Compare the printed result against the business's approved template.
- Import a redacted v13 folder twice. Check counts, next number, historical PDF export, and duplicate handling.
- Connect a test Drive account, disconnect the network during an upload, restart the app, and check retry, duplicate prevention, and sharing permissions.

## License

MIT for the app source. The bundled DejaVu Sans font has its own license in `web/assets/`.

The interface uses bundled Inter subsets under the SIL Open Font License, system fonts and original vector icons and CSS materials. Apple design kit templates, SF Pro, and SF Symbols are not bundled: their licenses do not grant redistribution for this Windows app. See [Apple Design Resources license](https://developer.apple.com/support/downloads/terms/apple-design-resources/Apple-Design-Resources-License-20230621-English.pdf) and [Apple font terms](https://developer.apple.com/fonts/).
