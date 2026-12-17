import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_LOG_DIR = path.resolve(__dirname, '../logs/phis-indent');
const DEFAULT_MAX_FILE_BYTES = 1024 * 1024; // 1 MB per run
const DEFAULT_MAX_TOTAL_BYTES = 10 * 1024 * 1024; // 10 MB total across retained runs
const DEFAULT_MAX_FILES = 50;
const TRUNCATION_NOTICE = '\n[LOG TRUNCATED: per-run log size limit reached]\n';

function parsePositiveInt(value, fallback) {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function sanitizeSegment(value, fallback = 'manual') {
    const raw = String(value ?? '').trim();
    if (!raw) return fallback;
    const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
    return cleaned || fallback;
}

/**
 * Removes oldest `.log` files in `logDir` until total size and file count fit within limits.
 * @param {string} logDir
 * @param {{ maxTotalBytes: number, maxFiles: number, excludeFilePath?: string | null }} limits
 */
function pruneLogDirectory(logDir, { maxTotalBytes, maxFiles, excludeFilePath = null }) {
    if (!fs.existsSync(logDir)) return;

    const entries = fs
        .readdirSync(logDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.log'))
        .map((entry) => {
            const filePath = path.join(logDir, entry.name);
            try {
                const stat = fs.statSync(filePath);
                return { filePath, name: entry.name, size: stat.size, mtimeMs: stat.mtimeMs };
            } catch {
                return null;
            }
        })
        .filter(Boolean)
        .sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));

    let totalBytes = entries.reduce((sum, item) => sum + item.size, 0);
    let remainingCount = entries.length;

    for (const entry of entries) {
        if (remainingCount <= maxFiles && totalBytes <= maxTotalBytes) {
            break;
        }
        if (excludeFilePath && entry.filePath === excludeFilePath) {
            continue;
        }
        try {
            fs.unlinkSync(entry.filePath);
            totalBytes -= entry.size;
            remainingCount -= 1;
        } catch {
            // Ignore unlink errors for already-removed or locked files
        }
    }
}

/**
 * Creates a server-only persistent logger for a single PhIS indent run,
 * enforcing both per-run file size limits and directory retention limits.
 * Never logs credentials.
 *
 * @param {{
 *   logDir?: string,
 *   sessionId?: string | number,
 *   userId?: string | number,
 *   userRole?: string,
 *   itemCount?: number,
 *   maxFileBytes?: number,
 *   maxTotalBytes?: number,
 *   maxFiles?: number
 * }} [options]
 */
function createPhisRunLogger(options = {}) {
    const logDir = options.logDir || process.env.PHIS_LOG_DIR || DEFAULT_LOG_DIR;
    const maxFileBytes = parsePositiveInt(
        options.maxFileBytes ?? process.env.PHIS_LOG_MAX_FILE_BYTES,
        DEFAULT_MAX_FILE_BYTES
    );
    const maxTotalBytes = parsePositiveInt(
        options.maxTotalBytes ?? process.env.PHIS_LOG_MAX_TOTAL_BYTES,
        DEFAULT_MAX_TOTAL_BYTES
    );
    const maxFiles = parsePositiveInt(
        options.maxFiles ?? process.env.PHIS_LOG_MAX_FILES,
        DEFAULT_MAX_FILES
    );

    const startedAt = new Date();
    const timestampSlug = startedAt.toISOString().replace(/[:.]/g, '-');
    const uniqueSuffix = crypto.randomBytes(3).toString('hex');
    const sessionPart = sanitizeSegment(options.sessionId, 'manual');
    const fileName = `${timestampSlug}_${sessionPart}_${uniqueSuffix}.log`;
    const filePath = path.join(logDir, fileName);

    let fd = null;
    let bytesWritten = 0;
    let truncated = false;
    let closed = false;

    const noticeBuf = Buffer.from(TRUNCATION_NOTICE, 'utf8');
    const effectiveCap = Math.max(0, maxFileBytes - noticeBuf.length);

    function writeBuffer(buf) {
        if (fd === null || closed || truncated || buf.length === 0) {
            return;
        }
        if (bytesWritten + buf.length <= effectiveCap) {
            fs.writeSync(fd, buf);
            bytesWritten += buf.length;
            return;
        }

        truncated = true;
        const remainingForNotice = Math.max(0, maxFileBytes - bytesWritten);
        if (remainingForNotice > 0) {
            const slice = noticeBuf.subarray(0, remainingForNotice);
            fs.writeSync(fd, slice);
            bytesWritten += slice.length;
        }
    }

    function writeLine(text) {
        try {
            const line = `[${new Date().toISOString()}] ${String(text ?? '')}\n`;
            writeBuffer(Buffer.from(line, 'utf8'));
        } catch {
            // Never let disk logging failures interrupt PhIS automation
        }
    }

    try {
        fs.mkdirSync(logDir, { recursive: true });
        pruneLogDirectory(logDir, {
            maxTotalBytes: Math.max(0, maxTotalBytes - maxFileBytes),
            maxFiles: Math.max(0, maxFiles - 1)
        });
        fd = fs.openSync(filePath, 'a');

        const headerLines = [
            '=== PhIS Indent Run Started ===',
            `Timestamp: ${startedAt.toISOString()}`,
            `SessionId: ${options.sessionId ?? 'N/A'}`,
            `UserId: ${options.userId ?? 'N/A'}${options.userRole ? ` (${options.userRole})` : ''}`,
            `ItemCount: ${options.itemCount ?? 0}`,
            `Limits: maxFileBytes=${maxFileBytes}, maxTotalBytes=${maxTotalBytes}, maxFiles=${maxFiles}`,
            '==============================='
        ];
        writeBuffer(Buffer.from(headerLines.join('\n') + '\n', 'utf8'));
    } catch (err) {
        console.error('Failed to initialize PhIS run logger:', err.message);
        fd = null;
    }

    return {
        filePath,
        get bytesWritten() {
            return bytesWritten;
        },
        get isTruncated() {
            return truncated;
        },
        log(message) {
            writeLine(message);
        },
        close(summary = {}) {
            if (closed) return;
            try {
                if (fd !== null) {
                    const endedAt = new Date();
                    const durationSec = ((endedAt.getTime() - startedAt.getTime()) / 1000).toFixed(1);
                    const status = summary.aborted ? 'aborted' : summary.error ? 'error' : 'completed';
                    writeLine(`=== PhIS Indent Run Ended (${status}, ${durationSec}s) ===`);
                    fs.closeSync(fd);
                }
            } catch {
                // Ignore close errors
            } finally {
                fd = null;
                closed = true;
                try {
                    pruneLogDirectory(logDir, {
                        maxTotalBytes,
                        maxFiles,
                        excludeFilePath: filePath
                    });
                } catch {
                    // Ignore retention cleanup errors
                }
            }
        }
    };
}

export {
    createPhisRunLogger,
    pruneLogDirectory,
    DEFAULT_LOG_DIR,
    DEFAULT_MAX_FILE_BYTES,
    DEFAULT_MAX_TOTAL_BYTES,
    DEFAULT_MAX_FILES
};
