/**
 * Google Apps Script Web App receiver for ARISE PostgreSQL backups.
 *
 * Setup:
 * 1. Create a folder in Google Drive (e.g. "arise_backups") and copy its ID
 *    from the URL: https://drive.google.com/drive/folders/<FOLDER_ID>
 * 2. Open https://script.google.com -> New project -> paste this file.
 * 3. Set FOLDER_ID and SECRET_TOKEN below (use e.g. `openssl rand -hex 32`).
 * 4. Click Deploy -> New deployment -> Web app:
 *      - Execute as: Me
 *      - Who has access: Anyone
 * 5. Authorize Drive access when prompted, then copy the Web App URL into
 *    GDRIVE_APPS_SCRIPT_URL in arise_backup.sh.
 *
 * Note: Any time you edit this script, create a New deployment (or update the
 * active deployment version) so the Web App serves the updated code.
 */

const FOLDER_ID = '1cpCLezmGBUM8x0PHPxWEUToM0mMevSeT';
const SECRET_TOKEN = 'ee2b44a74ef2254026cccd9074b36024f44a947eda4dfc6849fab4fcfe325ce6';
const FILE_PREFIX = 'arise_backup_';
const FILE_SUFFIX = '.sql.gz';
const MAX_BACKUPS = 7;

function doPost(e) {
  if (!e || !e.postData || !e.postData.contents) {
    return ContentService.createTextOutput('Missing request body');
  }

  let payload;
  try {
    payload = JSON.parse(e.postData.contents);
  } catch (err) {
    return ContentService.createTextOutput('Invalid JSON payload');
  }

  if (!payload.token || payload.token !== SECRET_TOKEN) {
    return ContentService.createTextOutput('Unauthorized');
  }

  const filename = String(payload.filename || '');
  if (
    !filename.startsWith(FILE_PREFIX) ||
    !filename.endsWith(FILE_SUFFIX) ||
    filename.includes('/') ||
    filename.includes('..')
  ) {
    return ContentService.createTextOutput('Invalid filename');
  }

  if (!payload.data || typeof payload.data !== 'string') {
    return ContentService.createTextOutput('Missing file data');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);

  try {
    const folder = DriveApp.getFolderById(FOLDER_ID);
    const bytes = Utilities.base64Decode(payload.data);
    const blob = Utilities.newBlob(bytes, 'application/gzip', filename);
    folder.createFile(blob);

    // Rotate backups: folder.getFiles() returns active (non-trashed) files only.
    // Filenames contain YYYYMMDD_HHMMSS, so alphabetical sort = oldest first.
    const files = [];
    const iter = folder.getFiles();
    while (iter.hasNext()) {
      const file = iter.next();
      const name = file.getName();
      if (!file.isTrashed() && name.startsWith(FILE_PREFIX) && name.endsWith(FILE_SUFFIX)) {
        files.push(file);
      }
    }

    files.sort((a, b) => a.getName().localeCompare(b.getName()));

    let trashedCount = 0;
    while (files.length > MAX_BACKUPS) {
      files.shift().setTrashed(true);
      trashedCount++;
    }

    return ContentService.createTextOutput(
      trashedCount > 0
        ? `OK (saved ${filename}, trashed ${trashedCount} old backup(s))`
        : `OK (saved ${filename}, total ${files.length})`
    );
  } finally {
    lock.releaseLock();
  }
}
