/**
 * Cars by Youni — sheet script for the car-scout bot.
 * Paste into the YOUNI_CARS_DMS sheet: Extensions → Apps Script. Setup steps are in sheet/README.md.
 *
 * Does four jobs:
 *  1. Stamps DATE SOLD when you set STATUS to Sold (clears it if you change it back).
 *  2. Every night, moves cars sold 45+ days ago to the Archive tab and tells the bot to delete their photos.
 *  3. Keeps the bot's Inbox tab (forwarded posts waiting for the daily pick).
 *  4. Adds approved cars to the inventory tab when the bot asks, plus their cost and profit to the private Costs tab.
 *     Set the script property PHOTOS = drive to also copy the polished photos into Google Drive.
 *  5. Keeps the sales agents' private tabs (Agents, Leads, Commissions, Activity) for the /agent page.
 */

var INVENTORY = 'Sheet1';   // the tab the website reads (published CSV, gid=0)
var INBOX = 'Inbox';
var COSTS = 'Costs';         // private: never publish this tab
var ARCHIVE = 'Archive';
var SOLD_DAYS = 45;
var JOIN_SECONDS = 90;      // a message joins the previous post if it arrives within this window
var DRIVE_FOLDER = 'Cars by Youni photos';
var INBOX_HEAD = ['ID', 'GROUP', 'CREATED', 'UPDATED', 'TEXT', 'PHOTOS', 'STATUS', 'DATA'];
// Sales agents (the /agent page). Private tabs: never publish them. Created on first use.
var AGENT_TABS = {
  Agents: ['CODE', 'NAME', 'PHONE', 'AREA', 'ABOUT', 'STATUS', 'PIN', 'PIN VERSION', 'FAILS', 'LOCKED UNTIL', 'APPLIED', 'APPROVED'],
  Leads: ['ID', 'AGENT', 'BUYER', 'PHONE', 'CAR', 'NOTE', 'STATUS', 'CONSENT', 'CREATED', 'UPDATED'],
  Commissions: ['ID', 'DATE', 'CAR', 'AGENT', 'ROLE', 'NET MARGIN', 'RATE', 'AMOUNT', 'STATUS', 'PAID ON'],
  Activity: ['WHEN', 'AGENT', 'ACTION', 'DETAIL'],
  Staff: ['ID', 'NAME', 'USERNAME', 'STATUS', 'ADDED']
};

function props_() { return PropertiesService.getScriptProperties(); }
function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }

// ---------- one-time setup (run once from the editor) ----------
function setup() {
  if (!props_().getProperty('SECRET') || !props_().getProperty('CLEANUP_URL')) throw new Error('Add the SECRET and CLEANUP_URL script properties first (see README).');
  var inv = ss_().getSheetByName(INVENTORY);
  var head = inv.getRange(1, 1, 1, inv.getLastColumn()).getValues()[0].map(norm_);
  if (head.indexOf('DATE SOLD') < 0) inv.getRange(1, head.length + 1).setValue('DATE SOLD');
  head = inv.getRange(1, 1, 1, inv.getLastColumn()).getValues()[0].map(norm_);
  if (head.indexOf('BODY TYPE') < 0) inv.getRange(1, head.length + 1).setValue('BODY TYPE'); // the site reads it from column L
  if (!ss_().getSheetByName(INBOX)) ss_().insertSheet(INBOX).appendRow(INBOX_HEAD);
  if (!ss_().getSheetByName(COSTS)) ss_().insertSheet(COSTS).appendRow(['ID', 'NAME', 'COST PRICE', 'SELLING PRICE', 'PROFIT', 'PROFIT (NAIRA)']);
  if (!ss_().getSheetByName(ARCHIVE)) {
    var full = inv.getRange(1, 1, 1, inv.getLastColumn()).getValues()[0];
    ss_().insertSheet(ARCHIVE).appendRow(full.concat(['ARCHIVED ON']));
  }
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('dailyCleanup').timeBased().everyDays(1).atHour(3).create();
  ScriptApp.newTrigger('stampSold').forSpreadsheet(ss_()).onEdit().create();
  return 'Setup done';
}

// ---------- 1. DATE SOLD stamp ----------
function stampSold(e) {
  if (!e || !e.range || e.range.getSheet().getName() !== INVENTORY) return;
  var sh = e.range.getSheet(), col = cols_(sh);
  if (e.range.getColumn() !== col['STATUS'] + 1 || e.range.getRow() < 2) return;
  for (var r = e.range.getRow(); r <= e.range.getLastRow(); r++) {
    var status = String(sh.getRange(r, col['STATUS'] + 1).getValue()).trim().toLowerCase();
    var cell = sh.getRange(r, col['DATE SOLD'] + 1);
    if (status === 'sold' && !cell.getValue()) cell.setValue(new Date());
    if (status !== 'sold' && cell.getValue()) cell.clearContent();
  }
}

// ---------- 2. nightly 45-day archive ----------
function dailyCleanup() {
  purgeInbox_();
  forget_('');
  var sh = ss_().getSheetByName(INVENTORY), col = cols_(sh);
  var data = sh.getDataRange().getValues();
  var cutoff = Date.now() - SOLD_DAYS * 864e5, due = [];
  for (var r = 1; r < data.length; r++) {
    var sold = data[r][col['DATE SOLD']];
    if (String(data[r][col['STATUS']]).trim().toLowerCase() === 'sold' && sold instanceof Date && sold.getTime() <= cutoff) due.push(r);
  }
  if (!due.length) return;
  var images = [], names = [];
  due.forEach(function (r) {
    names.push(data[r][col['NAME']]);
    String(data[r][col['IMAGE']] || '').split(',').forEach(function (u) { if (u.trim()) images.push(u.trim()); });
  });
  // Photos first: if the bot can't delete them, keep the rows and try again tomorrow.
  var driveIds = images.map(driveId_).filter(String);
  var res = UrlFetchApp.fetch(props_().getProperty('CLEANUP_URL'), {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify({ secret: props_().getProperty('SECRET'), images: images, names: names, driveFiles: driveIds.length }),
  });
  if (res.getResponseCode() !== 200) throw new Error('cleanup failed: ' + res.getContentText().slice(0, 200));
  driveIds.forEach(function (id) {
    try {
      var f = DriveApp.getFileById(id), parents = f.getParents();
      f.setTrashed(true);
      while (parents.hasNext()) { var p = parents.next(); if (!p.getFiles().hasNext() && p.getName() !== DRIVE_FOLDER) p.setTrashed(true); }
    } catch (err) { /* already gone */ }
  });
  var arch = ss_().getSheetByName(ARCHIVE);
  due.forEach(function (r) { arch.appendRow(data[r].concat([new Date()])); });
  due.reverse().forEach(function (r) { sh.deleteRow(r + 1); });
}

// Forwarded posts hold sellers' names and numbers: drop handled ones after 30 days (keep only what you need).
function purgeInbox_() {
  var sh = ss_().getSheetByName(INBOX), rows = sh.getDataRange().getValues(), cutoff = Date.now() - 30 * 864e5;
  for (var i = rows.length - 1; i > 0; i--) {
    if (rows[i][6] !== 'collecting' && rows[i][6] !== 'sent' && new Date(rows[i][3]).getTime() < cutoff) sh.deleteRow(i + 1);
  }
}

// ---------- 3 & 4. web endpoint for the bot ----------
function doPost(e) {
  try {
    var b = JSON.parse(e.postData.contents);
    if (!b.secret || b.secret !== props_().getProperty('SECRET')) return out_({ error: 'forbidden' });
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      switch (b.action) {
        case 'collect': return out_(collect_(b));
        case 'pending': return out_(pending_());
        case 'set': return out_(set_(b.items || []));
        case 'get': return out_({ item: get_(b.id) });
        case 'list': return out_(list_(b.id, b.row, b.cost));
        case 'snapshot': return out_(snapshot_());
        case 'rows': return out_(rows_(b.tab));
        case 'append': return out_(append_(b.tab, b.row || {}));
        case 'update': return out_(update_(b.tab, b.key, b.id, b.set || {}));
        case 'agentcars': return out_(agentCars_(b.code));
        case 'forget': return out_(forget_(b.phone));
        default: return out_({ error: 'unknown action' });
      }
    } finally { lock.releaseLock(); }
  } catch (err) { return out_({ error: String(err && err.message || err) }); }
}

function collect_(b) {
  var sh = ss_().getSheetByName(INBOX), rows = sh.getDataRange().getValues(), now = new Date();
  var target = -1;
  if (b.group) {
    for (var i = rows.length - 1; i > 0; i--) if (rows[i][1] === String(b.group)) { target = i; break; }
  }
  if (target < 0 && rows.length > 1) {
    // A separate text or photo message joins the last post only if it fills what that post is missing.
    var last = rows.length - 1, L = rows[last];
    var fresh = L[6] === 'collecting' && (now - new Date(L[3])) / 1000 < JOIN_SECONDS;
    if (fresh && ((b.text && !L[4]) || (b.file_id && !L[5]))) target = last;
  }
  if (target < 0) {
    var id = rows.length > 1 ? Number(rows[rows.length - 1][0]) + 1 : 1;
    sh.appendRow([id, b.group ? String(b.group) : '', now, now, b.text || '', b.file_id || '', 'collecting', '']);
    return { id: id, created: true };
  }
  var row = rows[target];
  if (b.text) row[4] = row[4] ? row[4] + '\n' + b.text : b.text;
  if (b.file_id) row[5] = row[5] ? row[5] + ',' + b.file_id : b.file_id;
  row[3] = now;
  sh.getRange(target + 1, 1, 1, INBOX_HEAD.length).setValues([row]);
  return { id: row[0], created: false };
}

function pending_() {
  var rows = ss_().getSheetByName(INBOX).getDataRange().getValues(), now = new Date(), items = [];
  for (var i = 1; i < rows.length; i++) {
    if (rows[i][6] === 'collecting' && (now - new Date(rows[i][3])) / 1000 > 120) items.push(item_(rows[i]));
  }
  return { items: items, rate: rate_() };
}

function set_(items) {
  var sh = ss_().getSheetByName(INBOX), rows = sh.getDataRange().getValues();
  items.forEach(function (it) {
    for (var i = 1; i < rows.length; i++) if (String(rows[i][0]) === String(it.id)) {
      if (it.status) sh.getRange(i + 1, 7).setValue(it.status);
      if (it.data) sh.getRange(i + 1, 8).setValue(JSON.stringify(it.data));
    }
  });
  return { ok: true };
}

function get_(id) {
  var rows = ss_().getSheetByName(INBOX).getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) if (String(rows[i][0]) === String(id)) {
    var it = item_(rows[i]); it.rate = rate_(); return it;
  }
  return null;
}

// ---------- sales agents ----------
function agentTab_(name) {
  if (!AGENT_TABS[name]) throw new Error('tab not allowed: ' + name);
  var sh = ss_().getSheetByName(name);
  if (!sh) { sh = ss_().insertSheet(name); sh.appendRow(AGENT_TABS[name]); sh.setFrozenRows(1); }
  return sh;
}
function rows_(tab) { return { rows: agentTab_(tab).getDataRange().getValues() }; }
function append_(tab, row) {
  var sh = agentTab_(tab), col = cols_(sh), line = [], data = sh.getDataRange().getValues();
  if (row.ID === 'auto') { // next number in the ID column
    var max = 0;
    for (var i = 1; i < data.length; i++) max = Math.max(max, Number(data[i][col['ID']]) || 0);
    row.ID = max + 1;
  }
  for (var k = 0; k < sh.getLastColumn(); k++) line.push('');
  Object.keys(row).forEach(function (key) { var c = col[norm_(key)]; if (c !== undefined) line[c] = row[key]; });
  sh.appendRow(line);
  return { ok: true, id: row.ID };
}
// Change cells in the row whose <key> column equals id. On the website tab only STATUS and DATE SOLD can change.
function update_(tab, key, id, set) {
  var sh = tab === INVENTORY ? ss_().getSheetByName(INVENTORY) : agentTab_(tab);
  if (tab === INVENTORY && Object.keys(set).some(function (k) { return ['STATUS', 'DATE SOLD'].indexOf(norm_(k)) < 0; })) throw new Error('only STATUS and DATE SOLD can change on ' + INVENTORY);
  var col = cols_(sh), data = sh.getDataRange().getValues(), kc = col[norm_(key)];
  if (kc === undefined) throw new Error('no column ' + key);
  for (var i = 1; i < data.length; i++) if (String(data[i][kc]) === String(id)) {
    Object.keys(set).forEach(function (k) { var c = col[norm_(k)]; if (c !== undefined) sh.getRange(i + 1, c + 1).setValue(set[k]); });
    return { ok: true };
  }
  return { error: 'not found: ' + id };
}

// Cars an agent submitted from the /agent page (Inbox GROUP = agent:<CODE>:<time>).
function agentCars_(code) {
  var rows = ss_().getSheetByName(INBOX).getDataRange().getValues(), cars = [], tag = 'agent:' + code + ':';
  for (var i = 1; i < rows.length; i++) if (String(rows[i][1]).indexOf(tag) === 0)
    cars.push({ id: rows[i][0], day: Utilities.formatDate(new Date(rows[i][2]), 'Africa/Lagos', 'yyyy-MM-dd'), status: rows[i][6] });
  return { cars: cars };
}

// Read-only copy of the tabs, so the bot can answer your questions (owner chat only).
// Privacy: delete a buyer's leads by phone (/forget in the bot), or with no phone, closed leads
// (Lost / Sold) untouched for 12 months. Agents' own records stay for payouts.
function forget_(phone) {
  var digits = String(phone || '').replace(/\D/g, ''), sh = agentTab_('Leads'), col = cols_(sh), rows = sh.getDataRange().getValues();
  var cutoff = Date.now() - 365 * 864e5, n = 0;
  for (var i = rows.length - 1; i > 0; i--) {
    var p = String(rows[i][col['PHONE']]).replace(/\D/g, ''), st = String(rows[i][col['STATUS']]).toLowerCase();
    var hit = digits ? digits.length >= 7 && p.slice(-10) === digits.slice(-10)
                     : (st === 'lost' || st === 'sold') && new Date(rows[i][col['UPDATED']]).getTime() < cutoff;
    if (hit) { sh.deleteRow(i + 1); n++; }
  }
  return { ok: true, removed: n };
}

function snapshot_() {
  function tab(name, last) {
    var sh = ss_().getSheetByName(name);
    if (!sh) return [];
    var v = sh.getDataRange().getDisplayValues();
    return last && v.length > last + 1 ? [v[0]].concat(v.slice(-last)) : v;
  }
  var inbox = tab(INBOX, 80).map(function (r, i) {
    if (!i) return ['ID', 'RECEIVED', 'TEXT', 'STATUS', 'NAME', 'ASKING', 'SCORE'];
    var d = {}; try { d = r[7] ? JSON.parse(r[7]) : {}; } catch (e) {}
    return [r[0], r[2], String(r[4]).slice(0, 300), r[6], d.name || '', d.price || '', d.score || ''];
  });
  return { listings: tab(INVENTORY), costs: tab(COSTS), archive: tab(ARCHIVE, 60), inbox: inbox, today: new Date().toISOString().slice(0, 10) };
}

function list_(id, row, cost) {
  var inbox = ss_().getSheetByName(INBOX), rows = inbox.getDataRange().getValues(), at = -1;
  for (var i = 1; i < rows.length; i++) if (String(rows[i][0]) === String(id)) at = i;
  if (at < 0) return { error: 'no such car' };
  if (rows[at][6] === 'listed') return { error: 'already listed' };
  if (row.IMAGE && props_().getProperty('PHOTOS') === 'drive') row.IMAGE = toDrive_(String(row.IMAGE).split(','), row.NAME + ' #' + id).join(',');
  var sh = ss_().getSheetByName(INVENTORY), col = cols_(sh), line = [];
  for (var k = 0; k < sh.getLastColumn(); k++) line.push('');
  Object.keys(row).forEach(function (key) { var c = col[norm_(key)]; if (c !== undefined) line[c] = row[key]; });
  sh.appendRow(line);
  if (cost) addCost_(row.ID, row.NAME, cost, row.PRICE);
  inbox.getRange(at + 1, 7).setValue('listed');
  return { ok: true, images: row.IMAGE };
}

// Saves each polished photo into its own car folder on Drive, viewable by anyone with the link.
function toDrive_(urls, carName) {
  var root = DriveApp.getFoldersByName(DRIVE_FOLDER);
  root = root.hasNext() ? root.next() : DriveApp.createFolder(DRIVE_FOLDER);
  var folder = root.createFolder(carName);
  return urls.map(function (u, i) {
    var blob = UrlFetchApp.fetch(u.trim().replace('/f_auto/', '/f_jpg/')).getBlob().setName(carName + ' ' + (i + 1) + '.jpg');
    var f = folder.createFile(blob);
    f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    return 'https://drive.google.com/uc?id=' + f.getId();
  });
}
// Selling price follows the inventory tab while the car is listed, and keeps its last value after it is archived.
function addCost_(id, name, cost, sell) {
  var c = ss_().getSheetByName(COSTS), r = c.getLastRow() + 1;
  c.getRange(r, 1, 1, 6).setValues([[id, name, cost,
    '=IFERROR(INDEX(' + INVENTORY + '!C:C,MATCH(A' + r + ',' + INVENTORY + '!A:A,0)),' + sell + ')',
    '=D' + r + '-C' + r,
    '=E' + r + '*IFERROR(INDEX(' + INVENTORY + '!C:C,MATCH("RATE",' + INVENTORY + '!A:A,0)),1550)']]);
}
function driveId_(u) { var m = String(u).indexOf('drive.google.com') >= 0 && String(u).match(/[-\w]{25,}/); return m ? m[0] : ''; }

// ---------- helpers ----------
function item_(r) {
  return { id: r[0], group: String(r[1] || ''), text: r[4], photos: String(r[5] || '').split(',').filter(String), status: r[6], data: r[7] ? JSON.parse(r[7]) : null };
}
function norm_(h) { return String(h).trim().toUpperCase(); }
function cols_(sh) {
  var head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0], m = {};
  head.forEach(function (h, i) { m[norm_(h)] = i; });
  return m;
}
function rate_() {
  var sh = ss_().getSheetByName(INVENTORY), col = cols_(sh), data = sh.getDataRange().getValues();
  for (var r = 1; r < data.length; r++) if (String(data[r][0]).toUpperCase() === 'RATE') {
    var v = parseFloat(String(data[r][col['PRICE']]).replace(/[^0-9.]/g, ''));
    if (v > 0) return v;
  }
  return 1550; // same fallback as the website
}
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
