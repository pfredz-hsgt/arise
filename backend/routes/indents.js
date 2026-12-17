import express from 'express';
import pool from '../db.js';
import { authenticateToken } from './auth.js';
import { runPhisIndent } from '../utils/phis_indent.js';
import { createPhisRunLogger } from '../utils/phis_run_logger.js';
import { decrypt } from '../utils/crypto.js';

const router = express.Router();
const activePhisProcesses = new Map();

// Helper to resolve permitted main_units based on role and requested unit
// Role Issuer from OPD can see items for ED as well (ED is part of OPD)
// IPD is strictly separated. Indenters remain restricted to their own unit.
function resolveUnits(req, requestedUnit) {
    const unit = requestedUnit || req.user.main_unit || 'OPD';
    if (req.user.role === 'Issuer') {
        if (unit === 'OPD' || unit === 'ALL_OPD_ED') {
            return ['OPD', 'ED'];
        }
    }
    return [unit];
}

// Get cart data for Issuer or Indenter
router.get('/cart', authenticateToken, async (req, res) => {
    try {
        const isIndenter = req.user.role?.toLowerCase() === 'indenter';

        // Role INDENTER: only see their own items from indent_requests with status 'Draft'
        // and do not see any routine indents (indent_items)
        if (isIndenter) {
            const requestsResult = await pool.query(`
                SELECT ir.*, u.name as profile_name, u.phis_username, u.phis_password, u.main_unit as user_main_unit, row_to_json(inv.*) as inventory_items
                FROM indent_requests ir
                LEFT JOIN users u ON ir.user_id = u.id
                LEFT JOIN inventory_items inv ON ir.item_id = inv.id
                WHERE ir.status = 'Draft' AND ir.user_id = $1
                ORDER BY ir.created_at ASC
            `, [req.user.id]);

            const requestsData = requestsResult.rows.map(item => {
                item.profiles = {
                    name: item.profile_name,
                    phis_username: item.phis_username,
                    phis_password: item.phis_password ? decrypt(item.phis_password) : item.phis_password
                };
                return item;
            });

            return res.json({ sessionsData: [], requestsData });
        }

        const isAll = req.query.all_units === 'true';
        const targetUnits = resolveUnits(req, req.query.main_unit);

        let sessionQuery = `
            SELECT s.*, u.name as profile_name, u.phis_username, u.phis_password, u.main_unit as user_main_unit
            FROM indent_sessions s
            LEFT JOIN users u ON s.user_id = u.id
            WHERE s.status = 'Submitted'
        `;
        const sessionParams = [];
        if (!isAll) {
            sessionParams.push(targetUnits);
            sessionQuery += ` AND u.main_unit = ANY($${sessionParams.length}::text[])`;
        }
        sessionQuery += ` ORDER BY s.created_at ASC`;
        const sessionsResult = await pool.query(sessionQuery, sessionParams);
        let sessions = sessionsResult.rows;

        for (let s of sessions) {
            const itemsResult = await pool.query(`
                SELECT i.*, row_to_json(inv.*) as inventory_items
                FROM indent_items i
                LEFT JOIN inventory_items inv ON i.item_id = inv.id
                WHERE i.session_id = $1
            `, [s.id]);
            s.profiles = { name: s.profile_name, phis_username: s.phis_username, phis_password: s.phis_password ? decrypt(s.phis_password) : s.phis_password };
            s.indent_items = itemsResult.rows;
        }

        let requestsQuery = `
            SELECT ir.*, u.name as profile_name, u.phis_username, u.phis_password, u.main_unit as user_main_unit, row_to_json(inv.*) as inventory_items
            FROM indent_requests ir
            LEFT JOIN users u ON ir.user_id = u.id
            LEFT JOIN inventory_items inv ON ir.item_id = inv.id
            WHERE ir.status = 'Pending'
        `;
        const requestParams = [];
        if (!isAll) {
            requestParams.push(targetUnits);
            requestsQuery += ` AND (inv.main_unit = ANY($${requestParams.length}::text[]) OR (inv.main_unit IS NULL AND u.main_unit = ANY($${requestParams.length}::text[])))`;
        }
        requestsQuery += ` ORDER BY ir.created_at ASC`;

        const requestsResult = await pool.query(requestsQuery, requestParams);
        const requestsData = requestsResult.rows.map(req => {
            req.profiles = { name: req.profile_name, phis_username: req.phis_username, phis_password: req.phis_password ? decrypt(req.phis_password) : req.phis_password };
            return req;
        });

        res.json({ sessionsData: sessions, requestsData });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Get records for IndentRecordPage
router.get('/records', authenticateToken, async (req, res) => {
    try {
        const isAll = req.query.all_units === 'true';
        const targetUnits = resolveUnits(req, req.query.main_unit);

        let usersQuery = 'SELECT id, name, main_unit FROM users';
        const userParams = [];
        if (!isAll) {
            userParams.push(targetUnits);
            usersQuery += ` WHERE main_unit = ANY($${userParams.length}::text[])`;
        }
        usersQuery += ' ORDER BY name';
        const usersResult = await pool.query(usersQuery, userParams);

        let sessionsQuery = `
            SELECT s.*, u.name as profile_name, u.main_unit as user_main_unit
            FROM indent_sessions s
            LEFT JOIN users u ON s.user_id = u.id
            WHERE s.status IN ('Submitted', 'Approved', 'Completed')
        `;
        const sessionParams = [];
        if (!isAll) {
            sessionParams.push(targetUnits);
            sessionsQuery += ` AND u.main_unit = ANY($${sessionParams.length}::text[])`;
        }
        sessionsQuery += ` ORDER BY s.created_at DESC`;
        const sessionsResult = await pool.query(sessionsQuery, sessionParams);
        let sessions = sessionsResult.rows;

        for (let s of sessions) {
            const itemsResult = await pool.query(`
                SELECT i.*, row_to_json(inv.*) as inventory_items
                FROM indent_items i
                LEFT JOIN inventory_items inv ON i.item_id = inv.id
                WHERE i.session_id = $1
            `, [s.id]);
            s.profiles = { name: s.profile_name };
            s.indent_items = itemsResult.rows;
        }

        let requestsQuery = `
            SELECT ir.*, u.name as profile_name, u.main_unit as user_main_unit, row_to_json(inv.*) as inventory_items
            FROM indent_requests ir
            LEFT JOIN users u ON ir.user_id = u.id
            LEFT JOIN inventory_items inv ON ir.item_id = inv.id
            WHERE ir.status IN ('Approved', 'Completed')
        `;
        const requestParams = [];
        if (!isAll) {
            requestParams.push(targetUnits);
            requestsQuery += ` AND (inv.main_unit = ANY($${requestParams.length}::text[]) OR (inv.main_unit IS NULL AND u.main_unit = ANY($${requestParams.length}::text[])))`;
        }
        requestsQuery += ` ORDER BY ir.created_at DESC`;

        const requestsResult = await pool.query(requestsQuery, requestParams);
        const requestsData = requestsResult.rows.map(req => {
            req.profiles = { name: req.profile_name };
            return req;
        });

        res.json({ usersData: usersResult.rows, sessionsData: sessions, requestsData });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Get approved dates
router.get('/approved-dates', authenticateToken, async (req, res) => {
    try {
        const isAll = req.query.all_units === 'true';
        const targetUnits = resolveUnits(req, req.query.main_unit);

        let query = `
            SELECT ir.created_at 
            FROM indent_requests ir
            LEFT JOIN inventory_items inv ON ir.item_id = inv.id
            LEFT JOIN users u ON ir.user_id = u.id
            WHERE ir.status = 'Approved'
        `;
        const params = [];
        if (!isAll) {
            params.push(targetUnits);
            query += ` AND (inv.main_unit = ANY($${params.length}::text[]) OR (inv.main_unit IS NULL AND u.main_unit = ANY($${params.length}::text[])))`;
        }
        query += ` ORDER BY ir.created_at DESC`;
        const result = await pool.query(query, params);
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Get approved requests in a date range
router.get('/approved', authenticateToken, async (req, res) => {
    const { start_date, end_date } = req.query;
    const isAll = req.query.all_units === 'true';
    const targetUnits = resolveUnits(req, req.query.main_unit);
    try {
        let query = `
            SELECT ir.*, row_to_json(inv.*) as inventory_items
            FROM indent_requests ir
            LEFT JOIN inventory_items inv ON ir.item_id = inv.id
            LEFT JOIN users u ON ir.user_id = u.id
            WHERE ir.status = 'Approved'
            AND ir.created_at >= $1 AND ir.created_at <= $2
        `;
        const params = [start_date, end_date];
        if (!isAll) {
            params.push(targetUnits);
            query += ` AND (inv.main_unit = ANY($${params.length}::text[]) OR (inv.main_unit IS NULL AND u.main_unit = ANY($${params.length}::text[])))`;
        }
        query += ` ORDER BY ir.created_at DESC`;

        const result = await pool.query(query, params);
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Get all indent requests with item details
router.get('/', authenticateToken, async (req, res) => {
    try {
        const isAll = req.query.all_units === 'true';
        const targetUnits = resolveUnits(req, req.query.main_unit);

        let query = `
            SELECT ir.*, 
                   row_to_json(ii.*) as inventory_items 
            FROM indent_requests ir
            LEFT JOIN inventory_items ii ON ir.item_id = ii.id
            LEFT JOIN users u ON ir.user_id = u.id
        `;
        const params = [];
        if (!isAll) {
            params.push(targetUnits);
            query += ` WHERE (ii.main_unit = ANY($${params.length}::text[]) OR (ii.main_unit IS NULL AND u.main_unit = ANY($${params.length}::text[])))`;
        }
        query += ` ORDER BY ir.created_at DESC`;
        const result = await pool.query(query, params);
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.post('/', authenticateToken, async (req, res) => {
    // Creating indents is strictly for Indenters; Issuers have view-only access
    if (req.user.role?.toLowerCase() === 'issuer') {
        return res.status(403).json({ error: 'Issuers cannot create indents. Indent creation is strictly for role Indenters.' });
    }

    const { item_id, requested_qty, status, snapshot_max_qty, snapshot_balance, indent_remarks } = req.body;
    try {
        if (req.user.main_unit) {
            const itemCheck = await pool.query('SELECT main_unit FROM inventory_items WHERE id = $1', [item_id]);
            if (itemCheck.rows.length > 0 && itemCheck.rows[0].main_unit && itemCheck.rows[0].main_unit !== req.user.main_unit) {
                return res.status(403).json({ error: `Cannot indent item belonging to ${itemCheck.rows[0].main_unit}` });
            }
        }

        const result = await pool.query(
            `INSERT INTO indent_requests (user_id, item_id, requested_qty, status, snapshot_max_qty, snapshot_balance, indent_remarks) 
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
            [req.user.id, item_id, requested_qty, status || 'Draft', snapshot_max_qty, snapshot_balance, indent_remarks]
        );
        res.status(201).json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Batch update status for multiple requests (e.g. Indenter submit Draft -> Pending, Issuer approve -> Approved)
router.post('/batch-update', authenticateToken, async (req, res) => {
    const { ids, status } = req.body;
    try {
        const isIndenter = req.user.role?.toLowerCase() === 'indenter';

        if (isIndenter) {
            if (status !== 'Pending') {
                return res.status(403).json({ error: 'Indenter can only submit Draft items to Pending' });
            }
            await pool.query(
                "UPDATE indent_requests SET status = 'Pending' WHERE id = ANY($1::uuid[]) AND user_id = $2 AND status = 'Draft'",
                [ids, req.user.id]
            );
            return res.json({ success: true });
        }

        await pool.query('UPDATE indent_requests SET status = $1 WHERE id = ANY($2::uuid[])', [status, ids]);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Update an indent request (e.g., status to Approved/Completed/Pending, or requested_qty)
router.put('/:id', authenticateToken, async (req, res) => {
    const { status, requested_qty } = req.body;
    try {
        const isIndenter = req.user.role?.toLowerCase() === 'indenter';
        if (isIndenter) {
            if (status && status !== 'Pending' && status !== 'Draft') {
                return res.status(403).json({ error: 'Unauthorized status transition' });
            }
            const result = await pool.query(
                `UPDATE indent_requests 
                 SET status = COALESCE($1, status), 
                     requested_qty = COALESCE($2, requested_qty) 
                 WHERE id = $3 AND user_id = $4 AND status = 'Draft' RETURNING *`,
                [status, requested_qty, req.params.id, req.user.id]
            );
            if (result.rows.length === 0) return res.status(404).json({ error: 'Request not found or not editable' });
            return res.json(result.rows[0]);
        }

        const result = await pool.query(
            `UPDATE indent_requests 
             SET status = COALESCE($1, status), 
                 requested_qty = COALESCE($2, requested_qty) 
             WHERE id = $3 RETURNING *`,
            [status, requested_qty, req.params.id]
        );
        if (result.rows.length === 0) return res.status(404).json({ error: 'Request not found' });
        res.json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Delete an indent request (e.g. removing from cart)
router.delete('/:id', authenticateToken, async (req, res) => {
    try {
        const isIndenter = req.user.role?.toLowerCase() === 'indenter';
        let result;
        if (isIndenter) {
            result = await pool.query(
                "DELETE FROM indent_requests WHERE id = $1 AND user_id = $2 AND status = 'Draft' RETURNING *",
                [req.params.id, req.user.id]
            );
        } else {
            result = await pool.query('DELETE FROM indent_requests WHERE id = $1 RETURNING *', [req.params.id]);
        }
        if (result.rows.length === 0) return res.status(404).json({ error: 'Request not found or not removable' });
        res.json({ message: 'Deleted successfully' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.post('/phis-indent', authenticateToken, async (req, res) => {
    const { items, username, password, sessionId } = req.body;

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Transfer-Encoding', 'chunked');

    const runLogger = createPhisRunLogger({
        sessionId,
        userId: req.user?.id,
        userRole: req.user?.role,
        itemCount: Array.isArray(items) ? items.length : 0
    });

    const logCallback = (msg) => {
        runLogger.log(msg);
        if (!res.writableEnded && !res.destroyed) {
            res.write(msg + '\n');
        }
    };

    const options = {
        headless: true, // Set to false if you want to see it running, true in production
        username,
        password,
        logCallback,
        runLogger,
        isAborted: false
    };

    if (sessionId) {
        activePhisProcesses.set(sessionId, options);
    }

    req.setTimeout(0);
    res.setTimeout(0);

    const abortProcess = () => {
        if (!options.isAborted && !res.writableEnded) {
            options.isAborted = true;
            console.log("Client disconnected. Aborting PhIS indent...");
            runLogger.log('[ABORT] Client disconnected. Aborting PhIS indent...');
            if (options.browser) {
                options.browser.close().catch(() => { });
            }
        }
    };

    req.on('aborted', abortProcess);
    res.on('close', abortProcess);

    let runFailed = false;
    try {
        await runPhisIndent(items, options);
    } catch (err) {
        if (options.isAborted || err.message.includes('browser has disconnected') || err.message.includes('Target page, context or browser has been closed')) {
            runLogger.log(`[ABORT] ${err.message}`);
        } else {
            runFailed = true;
            runLogger.log(`[ERROR] ${err.stack || err.message}`);
            logCallback(`ERROR: ${err.message}`);
        }
    } finally {
        if (sessionId) {
            activePhisProcesses.delete(sessionId);
        }
        runLogger.close({ aborted: options.isAborted, error: runFailed });
        if (!res.writableEnded) {
            res.end();
        }
    }
});

router.post('/abort-phis-indent', authenticateToken, async (req, res) => {
    const { sessionId } = req.body;
    if (!sessionId) {
        return res.status(400).json({ success: false, message: "Missing sessionId" });
    }
    const processOptions = activePhisProcesses.get(sessionId);
    if (processOptions) {
        processOptions.isAborted = true;
        processOptions.runLogger?.log('[ABORT] PhIS Indent process forcefully aborted via /abort-phis-indent.');
        if (processOptions.browser) {
            processOptions.browser.close().catch(() => { });
        }
        activePhisProcesses.delete(sessionId);
        res.json({ success: true, message: "PhIS Indent process forcefully aborted." });
    } else {
        res.json({ success: false, message: "No active PhIS Indent process found for this session." });
    }
});

export default router;
