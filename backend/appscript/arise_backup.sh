#!/bin/bash

# ==============================================================================
# PostgreSQL Database Backup Script with Rotation
# ==============================================================================
# This script creates a compressed database backup and keeps only the
# specified number of most recent backup files.
#
# Cron Job Setup (Runs everyday at 2am):
# Run `EDITOR=nano crontab -e` and add the following line:
# 0 2 * * * /usr/local/bin/arise_backup.sh >> /usr/local/bin/arise_backup.log 2>&1
# ==============================================================================

# --- Configuration ---
DB_NAME="arise"
DB_USER="postgres"
DB_HOST="localhost"
DB_PORT="5432"
export PGPASSWORD="user"

# The directory where backups will be stored
BACKUP_DIR="/var/backups/arise"

# Number of backup files to keep (Rotation)
MAX_BACKUPS=7

# Google Drive backup via Google Apps Script Web App (see google_apps_script_backup.gs)
# Leave GDRIVE_APPS_SCRIPT_URL empty to skip Google Drive upload.
# Generate token with: openssl rand -hex 32 (avoid quotes/backslashes for JSON safety)
GDRIVE_APPS_SCRIPT_URL="https://script.google.com/macros/s/AKfycbyjpHbbAq02cjzfvu23_PNejOotVJuC46xbP4C4833Rr2yu-v9UK2UH62P6_5X8E_WOxg/exec"
GDRIVE_UPLOAD_TOKEN="ee2b44a74ef2254026cccd9074b36024f44a947eda4dfc6849fab4fcfe325ce6"

# Apps Script Web App requests + DriveApp blobs cap at 50 MB (~35 MB binary before base64)
MAX_GDRIVE_UPLOAD_BYTES=36700160

# --- Execution ---
# Exit on any error (including failed pg_dump inside a pipe)
set -eo pipefail

# Ensure backup directory exists
mkdir -p "$BACKUP_DIR"

# Generate backup filename based on current timestamp
TIMESTAMP=$(date +"%Y%m%d_%H%M%S")
BACKUP_FILE="$BACKUP_DIR/${DB_NAME}_backup_${TIMESTAMP}.sql.gz"

echo "[$(date +'%Y-%m-%d %H:%M:%S')] Starting backup of database '$DB_NAME'..."

# Perform the backup
# Note: For password authentication, configure a ~/.pgpass file for the cron user:
# hostname:port:database:username:password
# Do not hardcode passwords in this script for security reasons.
#
# If you need host/port, uncomment and add: -h "$DB_HOST" -p "$DB_PORT"
pg_dump -U "$DB_USER" -d "$DB_NAME" | gzip > "$BACKUP_FILE"

echo "[$(date +'%Y-%m-%d %H:%M:%S')] Backup successful: $BACKUP_FILE"

echo "[$(date +'%Y-%m-%d %H:%M:%S')] Rotating backups: keeping only the $MAX_BACKUPS most recent files..."

# Go to backup directory
cd "$BACKUP_DIR" || exit

# Count total backup files
TOTAL_FILES=$(ls -1 "${DB_NAME}_backup_"*.sql.gz 2>/dev/null | wc -l)

if [ "$TOTAL_FILES" -gt "$MAX_BACKUPS" ]; then
    # Calculate how many old files we need to delete
    DELETE_COUNT=$((TOTAL_FILES - MAX_BACKUPS))

    # List files sorted by time (oldest first), grab the oldest $DELETE_COUNT files, and delete them
    ls -1tr "${DB_NAME}_backup_"*.sql.gz 2>/dev/null | head -n "$DELETE_COUNT" | xargs rm -f
    echo "[$(date +'%Y-%m-%d %H:%M:%S')] Deleted $DELETE_COUNT old backup(s)."
else
    echo "[$(date +'%Y-%m-%d %H:%M:%S')] Only $TOTAL_FILES backup(s) exist. No rotation needed."
fi

# --- Google Drive Upload (via Google Apps Script Web App) ---
if [ -n "$GDRIVE_APPS_SCRIPT_URL" ]; then
    if [ -z "$GDRIVE_UPLOAD_TOKEN" ]; then
        echo "[$(date +'%Y-%m-%d %H:%M:%S')] ERROR: GDRIVE_UPLOAD_TOKEN is not set."
        exit 1
    fi

    if [ ! -s "$BACKUP_FILE" ]; then
        echo "[$(date +'%Y-%m-%d %H:%M:%S')] ERROR: Backup file is missing or empty; skipping Google Drive upload."
        exit 1
    fi

    FILE_SIZE=$(wc -c < "$BACKUP_FILE" | tr -d '[:space:]')
    if [ "$FILE_SIZE" -gt "$MAX_GDRIVE_UPLOAD_BYTES" ]; then
        echo "[$(date +'%Y-%m-%d %H:%M:%S')] ERROR: Backup size ($FILE_SIZE bytes) exceeds Apps Script safe upload limit ($MAX_GDRIVE_UPLOAD_BYTES bytes)."
        exit 1
    fi

    echo "[$(date +'%Y-%m-%d %H:%M:%S')] Uploading $(basename "$BACKUP_FILE") ($FILE_SIZE bytes) to Google Drive..."

    TMP_JSON=$(mktemp)
    trap 'rm -f "$TMP_JSON"' EXIT

    # Stream JSON payload directly to temp file to avoid ARG_MAX or large shell variables
    {
        printf '{"token":"%s","filename":"%s","data":"' "$GDRIVE_UPLOAD_TOKEN" "$(basename "$BACKUP_FILE")"
        base64 < "$BACKUP_FILE" | tr -d '\r\n'
        printf '"}'
    } > "$TMP_JSON"

    # Follow 302 redirect from script.google.com without -X POST so curl switches to GET on the response URL
    GDRIVE_RESPONSE=$(curl -sS -L \
        -H "Content-Type: application/json" \
        --data-binary @"$TMP_JSON" \
        "$GDRIVE_APPS_SCRIPT_URL")

    rm -f "$TMP_JSON"
    trap - EXIT

    case "$GDRIVE_RESPONSE" in
        OK*)
            echo "[$(date +'%Y-%m-%d %H:%M:%S')] Google Drive upload complete: $GDRIVE_RESPONSE"
            ;;
        *)
            echo "[$(date +'%Y-%m-%d %H:%M:%S')] ERROR uploading to Google Drive: ${GDRIVE_RESPONSE:0:300}"
            exit 1
            ;;
    esac
else
    echo "[$(date +'%Y-%m-%d %H:%M:%S')] Google Drive upload skipped (GDRIVE_APPS_SCRIPT_URL is empty)."
fi

echo "[$(date +'%Y-%m-%d %H:%M:%S')] Backup process complete."