/**
 * LinkManagement – Press Release sheets (Google Apps Script web app)
 *
 * Runs as team@rankmeup.in. For each Press Release order sent to our partner it creates a Google Sheet in
 * My Drive / LinkBrain / Press Release, shares it with the partner (can edit), and later reads the
 * published links back. LinkManagement calls it from the server (utils/prSheets.js).
 *
 * SET UP (once, signed in as team@rankmeup.in):
 *  1. script.google.com → New project → name it "LinkManagement PR sheets".
 *  2. Replace everything in Code.gs with this file. Put your own long password in SECRET below.
 *  3. Deploy → New deployment → type "Web app" → Execute as: Me → Who has access: Anyone → Deploy.
 *     Allow the permissions Google asks for (Drive + Sheets).
 *  4. Copy the Web app URL (ends in /exec). In Railway (LM backend) add:
 *       PR_SHEETS_SCRIPT_URL = that URL
 *       PR_SHEETS_SECRET     = the same password as SECRET
 *  Changing this code later: Deploy → Manage deployments → edit → Version: New version (the URL stays the same).
 */
const SECRET = 'PUT-A-LONG-RANDOM-PASSWORD-HERE';
const FOLDERS = ['LinkBrain', 'Press Release'];
const URL_HEADER = 'Published URL';

function doPost(e) {
  let b = {};
  try { b = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (err) { return out_({ ok: false, error: 'bad request' }); }
  if (!SECRET || SECRET.indexOf('PUT-A-LONG') === 0 || b.secret !== SECRET) return out_({ ok: false, error: 'wrong secret' });
  try {
    if (b.action === 'create') return out_(create_(b));
    if (b.action === 'read') return out_(read_(b));
    if (b.action === 'share_view') return out_(shareView_(b));
    if (b.action === 'ping') return out_({ ok: true, account: Session.getEffectiveUser().getEmail() });
    return out_({ ok: false, error: 'unknown action' });
  } catch (err) {
    return out_({ ok: false, error: String((err && err.message) || err) });
  }
}

function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/** My Drive / LinkBrain / Press Release (created the first time) */
function folder_() {
  let f = DriveApp.getRootFolder();
  FOLDERS.forEach(function (name) {
    const it = f.getFoldersByName(name);
    f = it.hasNext() ? it.next() : f.createFolder(name);
  });
  return f;
}

function existing_(id) {
  if (!id) return null;
  try { const f = DriveApp.getFileById(id); return f.isTrashed() ? null : f; } catch (err) { return null; }
}

function create_(b) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    let file = existing_(b.sheet_id);
    let ss;
    if (file) {
      ss = SpreadsheetApp.openById(file.getId());
    } else {
      ss = SpreadsheetApp.create(String(b.order_number || 'Press release') + ' – ' + String(b.title || '').slice(0, 80));
      file = DriveApp.getFileById(ss.getId());
      file.moveTo(folder_());
      const sh = ss.getSheets()[0];
      sh.setName('Report');
      sh.getRange('A6:C6').setValues([['#', URL_HEADER, 'Notes (optional)']]).setFontWeight('bold').setBackground('#e2e8f0');
      sh.getRange('A7:A56').setValues(Array.from({ length: 50 }, function (_, i) { return [i + 1]; })).setFontColor('#94a3b8');
      sh.setColumnWidth(1, 140); sh.setColumnWidth(2, 520); sh.setColumnWidth(3, 260);
      sh.setFrozenRows(6);
    }
    const sh = ss.getSheets()[0];
    sh.getRange('A1:B4').setValues([
      ['Press release', String(b.title || '')],
      ['Order', String(b.order_number || '')],
      ['Package', String(b.package_name || '')],
      ['Content doc', String(b.doc_url || '')]
    ]);
    sh.getRange('A1:A4').setFontWeight('bold');
    sh.getRange('B1').setFontWeight('bold').setFontSize(12);
    sh.getRange('A5').setValue('Add every published link in column B below (one per row), then click "Done" in the email.').setFontColor('#b45309');
    file.setName(String(b.order_number || 'Press release') + ' – ' + String(b.title || '').slice(0, 80));
    if (b.partner_email) file.addEditor(String(b.partner_email));
    return { ok: true, id: file.getId(), url: ss.getUrl() };
  } finally {
    lock.releaseLock();
  }
}

/** Every http(s) link below the "Published URL" header (any column), in order */
function read_(b) {
  const file = existing_(b.sheet_id);
  if (!file) return { ok: false, error: 'The sheet was not found (deleted?)' };
  const values = SpreadsheetApp.openById(file.getId()).getSheets()[0].getDataRange().getDisplayValues();
  let start = values.findIndex(function (r) { return r.some(function (c) { return String(c).trim().toLowerCase() === URL_HEADER.toLowerCase(); }); });
  start = start < 0 ? 0 : start + 1;
  const urls = [];
  for (let i = start; i < values.length; i++) {
    values[i].forEach(function (c) {
      const v = String(c).trim();
      if (/^https?:\/\/\S+$/i.test(v)) urls.push(v);
    });
  }
  return { ok: true, urls: urls, url: SpreadsheetApp.openById(file.getId()).getUrl() };
}

function shareView_(b) {
  const file = existing_(b.sheet_id);
  if (!file) return { ok: false, error: 'The sheet was not found (deleted?)' };
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return { ok: true };
}
