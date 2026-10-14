// ==================== CONFIGURATION ====================
// Secrets are NOT stored in code. Set them once in
//   Apps Script → Project Settings → Script Properties
// with the keys TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID,
// or fill in setupSecrets() below, run it once, then blank the values again.

// Days before expiration to trigger a notification
const NOTIFICATION_THRESHOLDS = [60, 30, 18, 14, 7, 3, 1, 0];

// ---- Renewal detection ----
// Re-check domains that expire within this many days
const RENEWAL_CHECK_WINDOW_DAYS = 90;
// ...and domains that expired up to this many days ago (grace / redemption period)
const RENEWAL_CHECK_EXPIRED_DAYS = 60;
// The registry date must be at least this many days later than the sheet date to count as a renewal
const RENEWAL_MIN_EXTENSION_DAYS = 7;
// Stop re-checking after this long so the daily alerts still get a chance to run
const RENEWAL_MAX_RUNTIME_MS = 4 * 60 * 1000;
// Backfill stops after this long; run it again to continue where it left off
const BACKFILL_MAX_RUNTIME_MS = 5 * 60 * 1000;
// Pause between RDAP requests to avoid registry rate limits
const RDAP_DELAY_MS = 300;

// Domains whose expiry is entered by hand (RDAP can't look them up). Never auto-updated.
// Format: "domain": "YYYY-MM-DD"
const MANUAL_EXPIRY_DOMAINS = {
  "uu7.it.com": "2027-06-17"
};

// ---- Sheet layout (every tab) ----
// Row 1 = headers. Expiry column is found by header ("expiration"/"expiry"/"expire"),
// falling back to column C.
const DOMAIN_COL = 1;   // A
const TAG_COL = 2;      // B
const REMARKS_COL = 4;  // D
const DEFAULT_EXPIRY_COL = 3; // C

// Telegram caps messages at 4096 characters; stay safely under it
const TELEGRAM_MAX_LEN = 4000;
// =======================================================

const DAY_MS = 1000 * 60 * 60 * 24;
const ALERT_SEPARATOR = "\n\n-------------------\n\n";

// ---------- One-time setup ----------

// Fill in, run once, then clear the values so the token isn't left in the code.
function setupSecrets() {
  const token = "";   // e.g. "123456:ABC..."
  const chatId = "";  // e.g. "-100123..."
  if (!token || !chatId) throw new Error("Fill in token and chatId first.");
  PropertiesService.getScriptProperties().setProperties({
    TELEGRAM_BOT_TOKEN: token,
    TELEGRAM_CHAT_ID: chatId
  });
  Logger.log("Secrets saved to Script Properties. Now clear them from setupSecrets().");
}

// Creates the daily check and the on-edit lookup, skipping any that already exist.
function setupTriggers() {
  const book = getBook();
  const existing = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });
  const created = [];
  if (existing.indexOf("checkDomainExpirations") === -1) {
    ScriptApp.newTrigger("checkDomainExpirations").timeBased().everyDays(1).atHour(9).create();
    created.push("daily 9am check");
  }
  if (existing.indexOf("handleEdit") === -1) {
    ScriptApp.newTrigger("handleEdit").forSpreadsheet(book).onEdit().create();
    created.push("lookup when column A is edited");
  }
  const msg = created.length ? "Created: " + created.join(", ") + "." : "Both triggers were already set up.";
  Logger.log(msg);
  return msg;
}

// The spreadsheet this script belongs to. Works from the Sheet, from triggers,
// and from the web-app version of the panel (which has no "active" spreadsheet).
function getBook() {
  const props = PropertiesService.getScriptProperties();
  let book = null;
  try { book = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) { book = null; }
  if (book) {
    if (props.getProperty("SPREADSHEET_ID") !== book.getId()) props.setProperty("SPREADSHEET_ID", book.getId());
    return book;
  }
  const id = props.getProperty("SPREADSHEET_ID");
  if (!id) throw new Error("Open the control panel from the Sheet once (Domain Notifier menu) so the web app knows which spreadsheet to use.");
  return SpreadsheetApp.openById(id);
}

// ---------- Daily job ----------

function checkDomainExpirations() {
  // Pick up renewals first so a freshly renewed domain doesn't trigger a stale expiry alert
  let renewed = 0;
  try {
    renewed = syncRenewals();
  } catch (e) {
    Logger.log("Renewal sync error: " + e.toString());
  }

  const today = startOfToday();
  const tz = Session.getScriptTimeZone();
  const alerts = [];

  getBook().getSheets().forEach(function (sheet) {
    const sheetName = sheet.getName();
    readDomainRows(sheet).rows.forEach(function (r) {
      if (!r.domain || r.expiry === "" || r.expiry === null) return;

      const expirationDate = toDate(r.expiry);
      if (!expirationDate) {
        Logger.log("Sheet '" + sheetName + "' - Skipping Row " + r.rowNumber + ': "' + r.expiry + '" is not a valid date.');
        return;
      }

      const daysRemaining = daysUntil(expirationDate, today);
      if (NOTIFICATION_THRESHOLDS.indexOf(daysRemaining) === -1) return;

      const alertStatus = daysRemaining === 0
        ? "🚨 *EXPIRES TODAY* 🚨"
        : "⚠️ Expires in *" + daysRemaining + "* days";

      alerts.push(
        "🌐 *Domain:* " + esc(r.domain) + "\n" +
        "📄 *Tab Name:* " + esc(sheetName) + "\n" +
        "📢 *Status:* " + alertStatus + "\n" +
        "📅 *Expiration:* " + Utilities.formatDate(expirationDate, tz, "MMM dd, yyyy") + "\n" +
        "🏷️ *Tag:* " + esc(r.tag || "None") + "\n" +
        "📝 *Remarks:* " + esc(r.remarks || "None")
      );
    });
  });

  let sent = true;
  if (alerts.length > 0) {
    sent = sendTelegramAlerts("🔔 *Domain Expiration Alert!*", alerts);
  } else {
    Logger.log("No domains matching the notification thresholds today across any tabs.");
  }
  return { alerts: alerts.length, renewed: renewed, sent: sent };
}

// Re-checks domains close to expiry and updates the sheet when the registry shows a later date (i.e. renewed).
// Returns how many renewals were found.
function syncRenewals() {
  const startTime = Date.now();
  const today = startOfToday();
  const tz = Session.getScriptTimeZone();
  const renewals = [];
  const sheets = getBook().getSheets();

  sheetLoop:
  for (let s = 0; s < sheets.length; s++) {
    const sheet = sheets[s];
    const sheetName = sheet.getName();
    const data = readDomainRows(sheet);

    for (let i = 0; i < data.rows.length; i++) {
      const r = data.rows[i];
      const oldExpiry = r.expiry;

      // Only rows that already hold a real date. Never touch blanks or "Error: ..." cells.
      if (!r.domain || !(oldExpiry instanceof Date) || isNaN(oldExpiry.getTime())) continue;
      if (getManualExpiry(r.domain)) continue;

      const daysRemaining = daysUntil(oldExpiry, today);
      if (daysRemaining > RENEWAL_CHECK_WINDOW_DAYS || daysRemaining < -RENEWAL_CHECK_EXPIRED_DAYS) continue;

      if (Date.now() - startTime > RENEWAL_MAX_RUNTIME_MS) {
        Logger.log("Renewal sync stopped early: time budget used up.");
        break sheetLoop;
      }

      const result = lookupRdapExpiry(r.domain);
      Utilities.sleep(RDAP_DELAY_MS);

      if (result.error) {
        Logger.log("Renewal check skipped for " + r.domain + " (Sheet: " + sheetName + "): " + result.error);
        continue;
      }

      const extensionDays = (result.date.getTime() - oldExpiry.getTime()) / DAY_MS;
      if (extensionDays < RENEWAL_MIN_EXTENSION_DAYS) continue;

      sheet.getRange(r.rowNumber, data.expiryCol).setValue(result.date);

      let entry =
        "🌐 *Domain:* " + esc(r.domain) + "\n" +
        "📄 *Tab Name:* " + esc(sheetName) + "\n" +
        "📅 *Old Expiration:* " + Utilities.formatDate(oldExpiry, tz, "MMM dd, yyyy") + "\n" +
        "📅 *New Expiration:* " + Utilities.formatDate(result.date, tz, "MMM dd, yyyy");
      if (result.statuses.indexOf("auto renew period") !== -1) {
        entry += "\n⚠️ Registry shows *auto renew period* - confirm the renewal was actually paid";
      }
      renewals.push(entry);
      Logger.log("Renewed: " + r.domain + " (Sheet: " + sheetName + ", Row: " + r.rowNumber + ")");
    }
  }

  SpreadsheetApp.flush();

  if (renewals.length > 0) {
    sendTelegramAlerts("✅ *Domain Renewal Detected!*", renewals);
  }
  return renewals.length;
}

// ---------- Filling in expiry dates ----------

// Backfill expiration dates for all domains with missing dates.
// Stops after BACKFILL_MAX_RUNTIME_MS; run again to continue.
function backfillAllExpirationDates() {
  const startTime = Date.now();
  let filled = 0;
  let failed = 0;
  let paused = false;
  const sheets = getBook().getSheets();

  sheetLoop:
  for (let s = 0; s < sheets.length; s++) {
    const sheet = sheets[s];
    const data = readDomainRows(sheet);

    for (let i = 0; i < data.rows.length; i++) {
      const r = data.rows[i];
      if (!r.domain || (r.expiry !== "" && r.expiry !== null)) continue;

      if (Date.now() - startTime > BACKFILL_MAX_RUNTIME_MS) {
        Logger.log("Backfill paused: time budget used up. Run it again to continue.");
        paused = true;
        break sheetLoop;
      }

      Logger.log("Backfilling: " + r.domain + " (Sheet: " + sheet.getName() + ", Row: " + r.rowNumber + ")");
      if (fetchExpiryForDomain(sheet, r.rowNumber, r.domain, data.expiryCol)) {
        filled++;
      } else {
        failed++;
      }
      Utilities.sleep(RDAP_DELAY_MS);
    }
  }

  Logger.log("Backfill complete! Filled: " + filled + ", Failed: " + failed);
  return { filled: filled, failed: failed, paused: paused };
}

// Looks up one domain and writes its expiry (or an "Error: ..." note) into the sheet.
function fetchExpiryForDomain(sheet, row, domain, expiryColIndex) {
  if (!domain || domain.toString().indexOf(".") === -1) return false;

  const targetCell = sheet.getRange(row, expiryColIndex);

  const manual = getManualExpiry(domain);
  if (manual) {
    targetCell.setValue(manual);
    return true;
  }

  targetCell.setValue("Fetching...");
  SpreadsheetApp.flush();

  const result = lookupRdapExpiry(domain);
  if (result.error) {
    targetCell.setValue("Error: " + result.error);
    return false;
  }
  targetCell.setValue(result.date);
  return true;
}

// Installable onEdit trigger (see setupTriggers). Handles typing one domain
// or pasting a block of domains into column A.
function handleEdit(e) {
  const range = e.range;
  if (range.getColumn() !== DOMAIN_COL) return;

  const sheet = range.getSheet();
  const expiryCol = getExpiryColIndex(sheet);
  const values = range.getValues();
  const firstRow = range.getRow();

  for (let i = 0; i < values.length; i++) {
    const row = firstRow + i;
    if (row < 2) continue;
    const domain = values[i][0].toString().trim();
    if (!domain) continue;
    fetchExpiryForDomain(sheet, row, domain, expiryCol);
    if (values.length > 1) Utilities.sleep(RDAP_DELAY_MS);
  }
}

// ---------- RDAP ----------

// Looks up a domain's registry expiry via RDAP. Returns {date, statuses} or {error}. Never writes to the sheet.
function lookupRdapExpiry(domain) {
  const url = getRdapUrl(getBaseDomain(normalizeDomain(domain)));
  const options = {
    method: "get",
    headers: { Accept: "application/rdap+json" },
    muteHttpExceptions: true
  };

  try {
    const response = UrlFetchApp.fetch(url, options);
    const responseCode = response.getResponseCode();
    if (responseCode !== 200) return { error: "HTTP " + responseCode };

    const data = JSON.parse(response.getContentText());
    const events = data.events || [];
    for (let i = 0; i < events.length; i++) {
      if (events[i].eventAction === "expiration") {
        const date = new Date(events[i].eventDate);
        if (isNaN(date.getTime())) return { error: "Bad expiry date from registry" };
        return { date: date, statuses: data.status || [] };
      }
    }
    return { error: "No expiry found" };
  } catch (err) {
    return { error: err.toString() };
  }
}

function getRdapUrl(domain) {
  const parts = domain.split(".");
  const tld = parts[parts.length - 1].toLowerCase();

  const cache = CacheService.getScriptCache();
  let bootstrapDataStr = cache.get("iana_rdap_bootstrap");

  if (!bootstrapDataStr) {
    try {
      const response = UrlFetchApp.fetch("https://data.iana.org/rdap/dns.json", { muteHttpExceptions: true });
      if (response.getResponseCode() === 200) {
        bootstrapDataStr = response.getContentText();
        try {
          cache.put("iana_rdap_bootstrap", bootstrapDataStr, 21600);
        } catch (e) {
          Logger.log("Could not cache IANA bootstrap (too large?): " + e.toString());
        }
      }
    } catch (e) {
      Logger.log("Failed to fetch IANA bootstrap: " + e.toString());
    }
  }

  let endpoint = null;
  if (bootstrapDataStr) {
    try {
      const services = JSON.parse(bootstrapDataStr).services || [];
      for (let i = 0; i < services.length; i++) {
        if (services[i][0].indexOf(tld) !== -1) {
          endpoint = services[i][1][0];
          break;
        }
      }
    } catch (e) {
      Logger.log("Failed to parse IANA bootstrap JSON: " + e.toString());
    }
  }

  if (!endpoint) {
    if (tld === "com" || tld === "net") {
      endpoint = "https://rdap.verisign.com/" + tld + "/v1/";
    } else if (tld === "org") {
      endpoint = "https://rdap.publicinterestregistry.net/rdap/v1/";
    } else {
      endpoint = "https://rdap.org/";
    }
  }

  if (!endpoint.endsWith("/")) endpoint += "/";
  return endpoint + "domain/" + domain;
}

// ---------- Telegram ----------

// Sends alerts under a header, splitting into several messages if needed (Telegram's 4096-char cap).
function sendTelegramAlerts(header, entries) {
  let current = header;
  let count = 0;
  const messages = [];

  entries.forEach(function (entry) {
    const addition = (count === 0 ? "\n\n" : ALERT_SEPARATOR) + entry;
    if (count > 0 && current.length + addition.length > TELEGRAM_MAX_LEN) {
      messages.push(current);
      current = header + " (cont.)\n\n" + entry;
      count = 1;
    } else {
      current += addition;
      count++;
    }
  });
  messages.push(current);

  let allSent = true;
  messages.forEach(function (m) { if (!sendTelegramMessage(m)) allSent = false; });
  return allSent;
}

// Why the most recent send failed, so the control panel can show it.
let lastTelegramError = "";

function sendTelegramMessage(text) {
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty("TELEGRAM_BOT_TOKEN");
  const chatId = props.getProperty("TELEGRAM_CHAT_ID");
  lastTelegramError = "";
  if (!token || !chatId) {
    lastTelegramError = "Telegram isn't set up yet. Add the bot token and chat ID in Settings.";
    Logger.log(lastTelegramError);
    return false;
  }

  const url = "https://api.telegram.org/bot" + token + "/sendMessage";
  const send = function (body, markdown) {
    const payload = { chat_id: chatId, text: body };
    if (markdown) payload.parse_mode = "Markdown";
    const response = UrlFetchApp.fetch(url, {
      method: "post",
      contentType: "application/json",
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
    return JSON.parse(response.getContentText());
  };

  try {
    let result = send(text, true);
    if (!result.ok && /parse entities/i.test(result.description || "")) {
      // Formatting broke on some odd character: send as plain text rather than lose the alert
      Logger.log("Markdown rejected, resending as plain text: " + result.description);
      result = send(text.replace(/\\([_*`\[])/g, "$1").replace(/\*/g, ""), false);
    }
    if (!result.ok) {
      lastTelegramError = "Telegram said: " + result.description;
      Logger.log("Telegram Error: " + result.description);
      return false;
    }
    Logger.log("Telegram notification sent successfully!");
    return true;
  } catch (e) {
    lastTelegramError = "Couldn't reach Telegram: " + e.toString();
    Logger.log("Fetch Error: " + e.toString());
    return false;
  }
}

// Escapes Telegram legacy-Markdown characters in sheet-supplied text (e.g. "my_domain.com")
function esc(value) {
  return String(value).replace(/([_*`\[])/g, "\\$1");
}

// ---------- Sheet helpers ----------

// Reads every data row of a tab once. Returns {expiryCol, rows:[{rowNumber, domain, tag, expiry, remarks}]}
function readDomainRows(sheet) {
  const lastRow = sheet.getLastRow();
  const expiryCol = getExpiryColIndex(sheet);
  if (lastRow < 2) return { expiryCol: expiryCol, rows: [] };

  const width = Math.max(sheet.getLastColumn(), expiryCol, REMARKS_COL, TAG_COL);
  const values = sheet.getRange(2, 1, lastRow - 1, width).getValues();

  return {
    expiryCol: expiryCol,
    rows: values.map(function (row, i) {
      return {
        rowNumber: i + 2,
        domain: String(row[DOMAIN_COL - 1]).trim(),
        tag: row[TAG_COL - 1],
        expiry: row[expiryCol - 1],
        remarks: row[REMARKS_COL - 1]
      };
    })
  };
}

function getExpiryColIndex(sheet) {
  const lastCol = sheet.getLastColumn();
  if (lastCol < 1) return DEFAULT_EXPIRY_COL;
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i].toString().toLowerCase();
    if (h.indexOf("expiration") !== -1 || h.indexOf("expiry") !== -1 || h.indexOf("expire") !== -1) {
      return i + 1;
    }
  }
  return DEFAULT_EXPIRY_COL;
}

// ---------- Domain / date helpers ----------

function normalizeDomain(domain) {
  return domain.toString().trim().toLowerCase()
    .replace(/^(https?:\/\/)?(www\.)?/, "")
    .split("/")[0]
    .split(":")[0];
}

function getManualExpiry(domain) {
  const value = MANUAL_EXPIRY_DOMAINS[normalizeDomain(domain)];
  return value ? new Date(value + "T00:00:00") : null;
}

function getBaseDomain(domain) {
  const parts = domain.split(".");
  if (parts.length <= 2) return domain;

  const doubleTlds = ["co.uk", "me.uk", "org.uk", "net.uk", "com.co", "net.co", "org.co", "com.mx", "org.mx", "com.br", "org.br", "com.cn", "net.cn", "org.cn", "com.tw", "org.tw", "com.hk", "com.sg", "com.my", "com.au", "net.au", "org.au", "co.za", "co.in", "net.in", "org.in", "co.jp", "or.jp", "ne.jp", "ac.nz", "co.nz", "net.nz", "org.nz", "co.id", "web.id", "my.id", "biz.id", "or.id", "ac.id", "com.ph", "com.vn", "co.th", "com.pk", "com.ng", "co.ke"];

  const lastTwo = parts.slice(-2).join(".");
  if (doubleTlds.indexOf(lastTwo) !== -1) return parts.slice(-3).join(".");
  return lastTwo;
}

function startOfToday() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

// Accepts a Date cell or a date-like string. Returns a Date or null.
function toDate(value) {
  const d = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return isNaN(d.getTime()) ? null : d;
}

// Whole calendar days from today to the given date. Math.round (not ceil) so a
// daylight-saving shift of ±1 hour can't turn 7 days into 8 and skip an alert.
function daysUntil(date, today) {
  const d = new Date(date.getTime());
  d.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - today.getTime()) / DAY_MS);
}

// =======================================================
// ==================== CONTROL PANEL ====================
// Opens from the "Domain Notifier" menu in the Sheet, or as a web app (Deploy → New deployment →
// Web app, Execute as: Me, Who has access: Only myself). Everything the panel does goes
// through the functions below. Note: google.script.run can't pass Date objects, so dates
// travel as "YYYY-MM-DD" strings.

const NEW_TAB_HEADERS = ["Domain", "Status", "Expiration", "Remarks"];

function onOpen() {
  SpreadsheetApp.getUi().createMenu("Domain Notifier")
    .addItem("Open control panel", "showPanel")
    .addSeparator()
    .addItem("Send today's alerts now", "checkDomainExpirations")
    .addItem("Fill in missing expiry dates", "backfillAllExpirationDates")
    .addItem("Set up daily triggers", "setupTriggers")
    .addToUi();
}

function showPanel() {
  getBook(); // remembers this spreadsheet for the web-app version
  const html = HtmlService.createHtmlOutputFromFile("Panel").setTitle("Domain Notifier");
  SpreadsheetApp.getUi().showSidebar(html);
}

function doGet() {
  return HtmlService.createHtmlOutputFromFile("Panel")
    .setTitle("Domain Notifier")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

// Everything the panel shows: tabs, every domain with days left, and setup status.
function getPanelData() {
  const book = getBook();
  const today = startOfToday();
  const tz = Session.getScriptTimeZone();
  const tabs = [];
  const domains = [];

  book.getSheets().forEach(function (sheet) {
    const tab = sheet.getName();
    tabs.push(tab);
    readDomainRows(sheet).rows.forEach(function (r) {
      if (!r.domain) return;
      const hasValue = r.expiry !== "" && r.expiry !== null;
      const date = hasValue ? toDate(r.expiry) : null;
      domains.push({
        tab: tab,
        row: r.rowNumber,
        domain: r.domain,
        tag: cellText(r.tag, tz),
        remarks: cellText(r.remarks, tz),
        expiry: date ? Utilities.formatDate(date, tz, "yyyy-MM-dd") : "",
        expiryLabel: date ? Utilities.formatDate(date, tz, "MMM dd, yyyy") : "",
        days: date ? daysUntil(date, today) : null,
        note: date ? "" : (hasValue ? String(r.expiry) : "No expiry date yet"),
        manual: !!getManualExpiry(r.domain)
      });
    });
  });

  const props = PropertiesService.getScriptProperties();
  const chatId = props.getProperty("TELEGRAM_CHAT_ID") || "";
  const handlers = ScriptApp.getProjectTriggers().map(function (t) { return t.getHandlerFunction(); });

  return {
    spreadsheetName: book.getName(),
    spreadsheetUrl: book.getUrl(),
    tabs: tabs,
    domains: domains,
    thresholds: NOTIFICATION_THRESHOLDS,
    timezone: tz,
    telegram: {
      tokenSet: !!props.getProperty("TELEGRAM_BOT_TOKEN"),
      chatId: chatId
    },
    triggers: {
      daily: handlers.indexOf("checkDomainExpirations") !== -1,
      onEdit: handlers.indexOf("handleEdit") !== -1
    }
  };
}

// Adds a domain to a tab (creating the tab if needed) and looks up its expiry.
// input: {domain, tab, tag, remarks, expiry ("YYYY-MM-DD", optional, for domains the registry can't look up)}
function addDomain(input) {
  input = input || {};
  const domain = normalizeDomain(input.domain || "");
  if (!domain || domain.indexOf(".") === -1) throw new Error("Enter a domain like example.com.");

  const existing = findDomainRow(domain);
  if (existing) throw new Error(domain + " is already in the \"" + existing.tab + "\" tab, row " + existing.row + ".");

  const book = getBook();
  const tabName = String(input.tab || "").trim() || "Domains";
  let sheet = book.getSheetByName(tabName);
  if (!sheet) {
    sheet = book.insertSheet(tabName);
    sheet.getRange(1, 1, 1, NEW_TAB_HEADERS.length).setValues([NEW_TAB_HEADERS]).setFontWeight("bold");
    sheet.setFrozenRows(1);
  }

  const expiryCol = getExpiryColIndex(sheet);
  const row = Math.max(sheet.getLastRow(), 1) + 1;
  sheet.getRange(row, DOMAIN_COL).setValue(domain);
  if (input.tag) sheet.getRange(row, TAG_COL).setValue(String(input.tag).trim());
  if (input.remarks) sheet.getRange(row, REMARKS_COL).setValue(String(input.remarks).trim());

  const manualDate = parseIsoDate(input.expiry);
  if (manualDate) {
    sheet.getRange(row, expiryCol).setValue(manualDate);
    return { ok: true, message: "Added " + domain + " with the date you entered." };
  }

  const ok = fetchExpiryForDomain(sheet, row, domain, expiryCol);
  return ok
    ? { ok: true, message: "Added " + domain + " and found its expiry date." }
    : { ok: false, message: "Added " + domain + ", but the registry lookup failed. Enter the expiry date by hand with Edit." };
}

// Re-reads one domain's expiry from the registry.
function refreshDomain(tab, row, domain) {
  const sheet = getRowSheet(tab, row, domain);
  const ok = fetchExpiryForDomain(sheet, row, domain, getExpiryColIndex(sheet));
  return ok
    ? { ok: true, message: "Updated " + domain + " from the registry." }
    : { ok: false, message: "The registry lookup for " + domain + " failed. You can enter the date by hand with Edit." };
}

// Saves edits to one row. Blank expiry leaves the current value alone.
function updateDomain(tab, row, domain, changes) {
  const sheet = getRowSheet(tab, row, domain);
  changes = changes || {};
  if ("tag" in changes) sheet.getRange(row, TAG_COL).setValue(String(changes.tag || "").trim());
  if ("remarks" in changes) sheet.getRange(row, REMARKS_COL).setValue(String(changes.remarks || "").trim());
  const date = parseIsoDate(changes.expiry);
  if (date) sheet.getRange(row, getExpiryColIndex(sheet)).setValue(date);
  return { ok: true, message: "Saved " + domain + "." };
}

// Deletes the domain's row from its tab. The panel asks for confirmation first.
function removeDomain(tab, row, domain) {
  const sheet = getRowSheet(tab, row, domain);
  sheet.deleteRow(row);
  return { ok: true, message: "Removed " + domain + " from \"" + tab + "\"." };
}

function runChecksNow() {
  const r = checkDomainExpirations();
  if (!r.sent) return { ok: false, message: lastTelegramError || "Some alerts couldn't be sent. Check the execution log." };
  const parts = [];
  parts.push(r.alerts ? r.alerts + " expiry alert" + (r.alerts === 1 ? "" : "s") + " sent" : "No domains hit an alert day today");
  if (r.renewed) parts.push(r.renewed + " renewal" + (r.renewed === 1 ? "" : "s") + " found");
  return { ok: true, message: parts.join(". ") + "." };
}

function runBackfill() {
  const r = backfillAllExpirationDates();
  let msg = "Filled " + r.filled + ", failed " + r.failed + ".";
  if (r.paused) msg += " Ran out of time. Run it again to finish the rest.";
  if (!r.filled && !r.failed) msg = "Every domain already has an expiry date.";
  return { ok: r.failed === 0, message: msg };
}

function runSetupTriggers() {
  return { ok: true, message: setupTriggers() };
}

// Saves Telegram settings. A blank token keeps the saved one. The token is checked with Telegram first.
function saveTelegramSettings(token, chatId) {
  const props = PropertiesService.getScriptProperties();
  token = String(token || "").trim();
  chatId = String(chatId || "").trim();

  if (token) {
    const res = UrlFetchApp.fetch("https://api.telegram.org/bot" + token + "/getMe", { muteHttpExceptions: true });
    let body = {};
    try { body = JSON.parse(res.getContentText()); } catch (e) { body = {}; }
    if (!body.ok) throw new Error("Telegram didn't accept that bot token. Copy it again from BotFather.");
    props.setProperty("TELEGRAM_BOT_TOKEN", token);
  }
  if (chatId) props.setProperty("TELEGRAM_CHAT_ID", chatId);
  if (!props.getProperty("TELEGRAM_BOT_TOKEN") || !props.getProperty("TELEGRAM_CHAT_ID")) {
    return { ok: false, message: "Saved. Telegram still needs both a bot token and a chat ID." };
  }
  return { ok: true, message: "Telegram settings saved." };
}

function sendTestMessage() {
  const ok = sendTelegramMessage("✅ *Domain Notifier* test message from \"" + esc(getBook().getName()) + "\". Alerts will arrive in this chat.");
  return ok
    ? { ok: true, message: "Test message sent. Check the Telegram chat." }
    : { ok: false, message: lastTelegramError || "The test message didn't send." };
}

// ---------- Panel helpers ----------

function findDomainRow(domain) {
  const target = normalizeDomain(domain);
  const sheets = getBook().getSheets();
  for (let s = 0; s < sheets.length; s++) {
    const rows = readDomainRows(sheets[s]).rows;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].domain && normalizeDomain(rows[i].domain) === target) {
        return { tab: sheets[s].getName(), row: rows[i].rowNumber };
      }
    }
  }
  return null;
}

// Returns the tab, after checking the row still holds that domain (rows shift when others are deleted).
function getRowSheet(tab, row, domain) {
  const sheet = getBook().getSheetByName(tab);
  if (!sheet) throw new Error("The tab \"" + tab + "\" no longer exists. Reload the panel.");
  const current = String(sheet.getRange(row, DOMAIN_COL).getValue()).trim();
  if (normalizeDomain(current) !== normalizeDomain(domain)) {
    throw new Error("The sheet changed since the panel loaded. Reload the panel and try again.");
  }
  return sheet;
}

function parseIsoDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || "").trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return isNaN(d.getTime()) ? null : d;
}

function cellText(value, tz) {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return Utilities.formatDate(value, tz, "MMM dd, yyyy");
  return String(value);
}
