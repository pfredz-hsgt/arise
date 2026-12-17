import { chromium } from 'playwright';

const LOADING_SELECTOR = 'div.z-loading:visible, div.z-apply-loading:visible';

/**
 * Waits for any visible ZK loading indicator to finish.
 * Returns immediately if no loading indicator is currently visible.
 * @param {import('playwright').Page} page
 * @param {number} [timeoutMs=45000]
 * @returns {Promise<boolean>}
 */
async function waitForLoadingToFinish(page, timeoutMs = 45000) {
    const deadline = Date.now() + timeoutMs;
    const loadingLocator = page.locator(LOADING_SELECTOR).first();

    while (await loadingLocator.isVisible()) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
            return false;
        }
        try {
            await loadingLocator.waitFor({ state: 'hidden', timeout: remaining });
        } catch {
            return !(await loadingLocator.isVisible());
        }
        await page.waitForTimeout(150);
    }

    return true;
}

/**
 * Waits after login submission for either the PhIS Inventory menu (success)
 * or the invalid credentials error banner (failure).
 * @param {import('playwright').Page} page
 * @returns {Promise<{ authenticated: boolean, errorText?: string }>}
 */
async function waitForPhisLoginOutcome(page) {
    const inventoryMenuLocator = page.locator('span.z-treecell-text:has-text(" Inventory")');
    const loginFailedLocator = page.locator(
        '#zc_HtmlNativeComponent_12:has-text("Login Failed"), #zc_Label_7:has-text("Login Failed"), span.z-label:has-text("Login Failed")'
    );

    await inventoryMenuLocator.or(loginFailedLocator).first().waitFor({ state: 'visible', timeout: 0 });

    if (await loginFailedLocator.first().isVisible()) {
        const errorText = (await loginFailedLocator.first().textContent().catch(() => ''))?.trim();
        return {
            authenticated: false,
            errorText: errorText || 'Login Failed. Incorrect ID / Password. Please try again.'
        };
    }

    return { authenticated: true };
}

/**
 * Inspects visible PhIS ZK DOM features to identify the current UI stage.
 * Ordered from highest-priority modal/popup layer down to underlying views.
 * @param {import('playwright').Page} page
 * @returns {Promise<{
 *   stage: string,
 *   message?: string,
 *   hasYes?: boolean,
 *   hasNo?: boolean,
 *   hasOk?: boolean,
 *   hasDrugResults?: boolean,
 *   bandboxValue?: string,
 *   canAddNewItem?: boolean,
 *   canSaveIndent?: boolean,
 *   canSendForApproval?: boolean,
 *   isSaveEnabled?: boolean,
 *   isSendForApprovalEnabled?: boolean,
 *   canApprove?: boolean,
 *   hasIndentNo?: boolean
 * }>}
 */
async function detectPhisPageState(page) {
    const loadingLocator = page.locator(LOADING_SELECTOR).first();
    if (await loadingLocator.isVisible()) {
        return { stage: 'loading' };
    }

    const modalLocator = page
        .locator('div.z-window-content:visible:has(div.z-messagebox):has(button.z-messagebox-button)')
        .last();
    const hasModalBox = await modalLocator.isVisible();
    const hasStrayMsgBtn = hasModalBox || (await page.locator('button.z-messagebox-button:visible').first().isVisible());

    if (hasStrayMsgBtn) {
        const msgBoxContainer = hasModalBox ? modalLocator : page;
        const hasYes = await msgBoxContainer.locator('button.z-messagebox-button:has-text("Yes"):visible').last().isVisible();
        const hasNo = await msgBoxContainer.locator('button.z-messagebox-button:has-text("No"):visible').last().isVisible();
        const hasOk = await msgBoxContainer.locator('button.z-messagebox-button:has-text("OK"):visible').last().isVisible();
        const msgLocator = msgBoxContainer.locator('div.z-messagebox:visible').last();
        const message = (await msgLocator.isVisible())
            ? ((await msgLocator.textContent().catch(() => '')) || '').trim()
            : '';

        if (hasModalBox || hasYes || hasNo || hasOk) {
            return { stage: 'messagebox', message, hasYes, hasNo, hasOk };
        }
    }

    const drugCodeInput = page.locator('input[name="drugCode"]:visible').last();
    if (await drugCodeInput.isVisible()) {
        const hasDrugResults = await page.locator('div.z-listbox-body table tr.z-listitem:visible').first().isVisible();
        return { stage: 'add_item_search_popup', hasDrugResults };
    }

    const bandboxInput = page.locator('span[_comp="bandbox_DrugNonDrug"] input.z-bandbox-input:visible').first();
    const addItemSaveBtn = page.locator('button[_comp="button_IndentAddItem_Save"]:visible').first();
    if ((await bandboxInput.isVisible()) || (await addItemSaveBtn.isVisible())) {
        const bandboxValue = (await bandboxInput.isVisible())
            ? ((await bandboxInput.inputValue().catch(() => '')) || '').trim()
            : '';
        return { stage: 'add_item_form', bandboxValue };
    }

    const approveBtn = page.locator('button[_comp="button_IndentApprovalDialog_btnApprove"]:visible').first();
    if (await approveBtn.isVisible()) {
        const canApprove = await approveBtn.isEnabled().catch(() => false);
        if (canApprove) {
            return { stage: 'approval_dialog', canApprove: true };
        }
    }

    const indentNoInput = page.locator('input[_comp="tb_IndentApprovalDialog_IndentNo"]:visible').first();
    if (await indentNoInput.isVisible()) {
        return { stage: 'approval_complete', hasIndentNo: true };
    }

    const addNewItemBtn = page.locator('button[_comp="button_IndentDialog_AddNewItem"]:visible').first();
    const saveIndentBtn = page.locator('button[_comp="button_IndentDialog_Save"]:visible').first();
    const sendForApprovalBtn = page.locator('button[_comp="button_IndentDialog_SendForApproval"]:visible').first();
    const canAddNewItem = await addNewItemBtn.isVisible();
    const canSaveIndent = await saveIndentBtn.isVisible();
    const canSendForApproval = await sendForApprovalBtn.isVisible();
    if (canAddNewItem || canSaveIndent || canSendForApproval) {
        return {
            stage: 'indent_dialog',
            canAddNewItem,
            canSaveIndent,
            canSendForApproval,
            isSaveEnabled: canSaveIndent ? await saveIndentBtn.isEnabled().catch(() => false) : false,
            isSendForApprovalEnabled: canSendForApproval ? await sendForApprovalBtn.isEnabled().catch(() => false) : false
        };
    }

    if (await page.locator('button[_comp="button_IndentList_NewList"]:visible').first().isVisible()) {
        return { stage: 'indent_list' };
    }

    if (
        (await page.locator('span.z-treecell-text:has-text(" Intra Facility (Sent)"):visible').first().isVisible()) ||
        (await page.locator('span.z-treecell-text:has-text(" Inventory"):visible').first().isVisible())
    ) {
        return { stage: 'dashboard_menu' };
    }

    if (
        (await page.locator('input[name="j_username"]:visible').first().isVisible()) ||
        (await page.locator('#btnLogin:visible').first().isVisible())
    ) {
        return { stage: 'login_page' };
    }

    return { stage: 'unknown' };
}

/**
 * Resolves a single currently-visible ZK messagebox.
 * @param {import('playwright').Page} page
 * @param {Awaited<ReturnType<typeof detectPhisPageState>>} state
 * @param {{
 *   item?: { item_code: string, item_name?: string } | null,
 *   logCallback?: Function,
 *   skippedItems?: Array,
 *   mode?: 'post_save' | 'recovery',
 *   postYesWaitMs?: number,
 *   postOkWaitMs?: number
 * }} [options]
 * @returns {Promise<{ handled: boolean, skipped: boolean, alertMessage?: string }>}
 */
async function handleActiveMessagebox(page, state, options = {}) {
    const {
        item = null,
        logCallback = console.log,
        skippedItems = [],
        mode = 'post_save',
        postYesWaitMs = 1500,
        postOkWaitMs = 600,
        loadingTimeoutMs = 45000
    } = options;

    const modalLocator = page
        .locator('div.z-window-content:visible:has(div.z-messagebox):has(button.z-messagebox-button)')
        .last();
    const container = (await modalLocator.isVisible()) ? modalLocator : page;
    const message = state.message || '';
    const itemLabel = item
        ? `${item.item_code}${item.item_name ? ` (${item.item_name})` : ''}`
        : 'Unknown item';

    const yesButton = container.locator('button.z-messagebox-button:has-text("Yes"):visible').last();
    if (await yesButton.isVisible()) {
        if (message.includes('CONF7296') || message.toLowerCase().includes('minimum indent quantity')) {
            logCallback(`Item ${itemLabel} - Warning: Indent Quantity is smaller than Minimum Indent Quantity. Proceeding.`);
            await yesButton.click();
            await page.waitForTimeout(postYesWaitMs);
            await waitForLoadingToFinish(page, loadingTimeoutMs);
            return { handled: true, skipped: false };
        }
        if (mode === 'recovery') {
            const noButton = container.locator('button.z-messagebox-button:has-text("No"):visible').last();
            if (await noButton.isVisible()) {
                logCallback(`Warning: Canceling lingering confirmation dialog "${message}" to recover.`);
                await noButton.click();
                await page.waitForTimeout(postOkWaitMs);
                await waitForLoadingToFinish(page, loadingTimeoutMs);
                return { handled: true, skipped: false };
            }
        }
        return { handled: false, skipped: false };
    }

    const okButton = container.locator('button.z-messagebox-button:has-text("OK"):visible').last();
    if (await okButton.isVisible()) {
        if (message.includes('cannot be greater than')) {
            if (item) {
                logCallback(`Skipping item due to error: ${itemLabel} - Exceeds max storage quantity`);
                skippedItems.push({ item_code: item.item_code, item_name: item.item_name, reason: 'Exceeds max storage quantity' });
            } else {
                logCallback(`Warning: Dismissing max storage quantity error dialog.`);
            }
            await okButton.click();
            await page.waitForTimeout(postOkWaitMs);
            await waitForLoadingToFinish(page, loadingTimeoutMs);
            return { handled: true, skipped: Boolean(item) };
        }
        if (message.includes('back order quantities')) {
            logCallback(`Item ${itemLabel} - Warning: Still have back order quantities. Proceeding.`);
            await okButton.click();
            await page.waitForTimeout(postOkWaitMs);
            await waitForLoadingToFinish(page, loadingTimeoutMs);
            return { handled: true, skipped: false };
        }
        if (/\b(success|successfully|saved)\b/i.test(message)) {
            await okButton.click();
            await page.waitForTimeout(postOkWaitMs);
            await waitForLoadingToFinish(page, loadingTimeoutMs);
            return { handled: true, skipped: false };
        }
        if (mode === 'post_save') {
            if (item) {
                logCallback(`Skipping item due to error: ${itemLabel} - ${message || 'Unexpected PhIS alert'}`);
                skippedItems.push({ item_code: item.item_code, item_name: item.item_name, reason: message || 'Unexpected PhIS alert' });
            } else {
                logCallback(`Warning: Dismissing unexpected alert "${message}".`);
            }
            await okButton.click();
            await page.waitForTimeout(postOkWaitMs);
            await waitForLoadingToFinish(page, loadingTimeoutMs);
            return { handled: true, skipped: Boolean(item), alertMessage: message };
        }
        logCallback(`Warning: Dismissing unexpected dialog "${message}" to recover.`);
        await okButton.click();
        await page.waitForTimeout(postOkWaitMs);
        await waitForLoadingToFinish(page, loadingTimeoutMs);
        return { handled: true, skipped: false, alertMessage: message };
    }

    return { handled: false, skipped: false };
}

/**
 * Handles optional ZK confirmation/warning/error messageboxes after clicking Yes on item save.
 * @param {import('playwright').Page} page
 * @param {{ item_code: string, item_name?: string }} item
 * @param {{ logCallback?: Function, skippedItems?: Array, postYesWaitMs?: number, postOkWaitMs?: number, loadingTimeoutMs?: number }} [options]
 * @returns {Promise<{ skipped: boolean }>}
 */
async function handleAddItemSaveDialogs(page, item, options = {}) {
    const maxDialogs = 5;
    const loadingTimeoutMs = options.loadingTimeoutMs ?? 45000;

    for (let step = 0; step < maxDialogs; step++) {
        await waitForLoadingToFinish(page, loadingTimeoutMs);
        const state = await detectPhisPageState(page);
        if (state.stage === 'loading') {
            continue;
        }
        if (state.stage !== 'messagebox') {
            break;
        }
        const result = await handleActiveMessagebox(page, state, {
            ...options,
            item,
            mode: 'post_save',
            loadingTimeoutMs
        });
        if (result.skipped) {
            return { skipped: true };
        }
        if (!result.handled) {
            break;
        }
    }

    return { skipped: false };
}

/**
 * Selects the outpatient substore if not yet selected on the Indent dialog, then opens Add Item.
 * @param {import('playwright').Page} page
 */
async function openAddItemFromIndentDialog(page) {
    await waitForLoadingToFinish(page);
    const substoreInput = page.locator('span[_comp="combox_IndentDialog_SendIndentTo"] input:visible').first();
    if (await substoreInput.isVisible()) {
        const currentSubstore = ((await substoreInput.inputValue().catch(() => '')) || '').trim();
        if (!currentSubstore.includes('OUTPATIENT PHARMACY SUBSTORE')) {
            const substoreBtn = page.locator('span[_comp="combox_IndentDialog_SendIndentTo"] a.z-combobox-button:visible').first();
            if (await substoreBtn.isVisible()) {
                await substoreBtn.click();
            } else {
                await substoreInput.click({ force: true });
            }
            const substoreItemSelector = 'li.z-comboitem:has-text("OUTPATIENT PHARMACY SUBSTORE")';
            await page.waitForSelector(substoreItemSelector, { timeout: 25000 });
            await page.click(substoreItemSelector);
            await waitForLoadingToFinish(page);
        }
    }

    await page.waitForSelector('button[_comp="button_IndentDialog_AddNewItem"]', { timeout: 25000 });
    await page.click('button[_comp="button_IndentDialog_AddNewItem"]');
    await waitForLoadingToFinish(page);
}

/**
 * Navigates the PhIS tree menu to Intra Facility (Sent) when starting from the dashboard menu.
 * @param {import('playwright').Page} page
 */
async function navigateToIntraFacilitySent(page) {
    const targetSelector = 'span.z-treecell-text:has-text(" Intra Facility (Sent)")';
    const targetMenu = page.locator(`${targetSelector}:visible`).first();
    if (!(await targetMenu.isVisible())) {
        const steps = [
            'span.z-treecell-text:has-text(" Inventory")',
            'span.z-treecell-text:has-text(" Inventory Management")',
            'span.z-treecell-text:has-text(" Distribution")',
            'span.z-treecell-text:has-text(" Indent")'
        ];
        for (const selector of steps) {
            if (await targetMenu.isVisible()) {
                break;
            }
            await waitForLoadingToFinish(page);
            const node = page.locator(selector).first();
            await node.waitFor({ state: 'visible', timeout: 20000 });
            await node.dblclick();
            await page.waitForTimeout(300);
            await waitForLoadingToFinish(page);
        }
    }
    await page.waitForSelector(targetSelector, { timeout: 25000 });
    await page.click(targetSelector);
    await waitForLoadingToFinish(page);
}

/**
 * Closes an open drug search bandbox popup without closing the parent Add Item window.
 * @param {import('playwright').Page} page
 */
async function closeDrugSearchPopup(page) {
    const drugCodeInput = page.locator('input[name="drugCode"]:visible').last();
    if (!(await drugCodeInput.isVisible())) {
        return;
    }
    const bandboxBtn = page.locator('span[_comp="bandbox_DrugNonDrug"] a.z-bandbox-button:visible').first();
    if (await bandboxBtn.isVisible()) {
        await bandboxBtn.click().catch(() => {});
        await page.waitForTimeout(400);
    }
    if (await drugCodeInput.isVisible()) {
        await drugCodeInput.press('Escape').catch(() => {});
        await page.waitForTimeout(400);
    }
}

/**
 * Focuses the PhIS drugCode search input, enters the code, and verifies the value persists
 * before submitting Enter (preventing empty searches if ZK resets the field on popup open).
 * @param {import('playwright').Page} page
 * @param {import('playwright').Locator} drugCodeInput
 * @param {string} itemCode
 * @param {{ settleMs?: number, typeDelayMs?: number, loadingTimeoutMs?: number }} [options]
 */
async function fillAndVerifyDrugCode(page, drugCodeInput, itemCode, options = {}) {
    const expected = String(itemCode).trim();
    const settleMs = options.settleMs ?? 400;
    const typeDelayMs = options.typeDelayMs ?? 15;
    const loadingTimeoutMs = options.loadingTimeoutMs ?? 45000;

    await waitForLoadingToFinish(page, loadingTimeoutMs);
    await page.waitForTimeout(settleMs);

    for (let attempt = 1; attempt <= 3; attempt++) {
        await waitForLoadingToFinish(page, loadingTimeoutMs);
        await drugCodeInput.click({ timeout: 10000 });
        await drugCodeInput.press('Control+A').catch(() => {});
        await drugCodeInput.press('Backspace').catch(() => {});
        await drugCodeInput.pressSequentially(expected, { delay: typeDelayMs });
        await page.waitForTimeout(settleMs);

        const actual = ((await drugCodeInput.inputValue().catch(() => '')) || '').trim();
        if (actual === expected) {
            return;
        }

        await drugCodeInput.fill(expected, { timeout: 3000 }).catch(() => {});
        await page.waitForTimeout(settleMs);
        const afterFill = ((await drugCodeInput.inputValue().catch(() => '')) || '').trim();
        if (afterFill === expected) {
            return;
        }
    }

    throw new Error(`Failed to populate drugCode input with "${expected}"`);
}

/**
 * Inspects current page features and restores execution back to the Add Item form (bandbox ready).
 * @param {import('playwright').Page} page
 * @param {{
 *   logCallback?: Function,
 *   skippedItems?: Array,
 *   attributedItem?: { item_code: string, item_name?: string } | null,
 *   onClearAttributedItem?: Function,
 *   postYesWaitMs?: number,
 *   postOkWaitMs?: number,
 *   stepWaitMs?: number,
 *   loadingTimeoutMs?: number,
 *   maxLoadingWaits?: number
 * }} [options]
 * @returns {Promise<{ ready: boolean, skippedLastItem: boolean, lastStage: string }>}
 */
async function recoverToAddItemForm(page, options = {}) {
    const {
        logCallback = console.log,
        skippedItems = [],
        attributedItem = null,
        onClearAttributedItem = null,
        postYesWaitMs = 1500,
        postOkWaitMs = 600,
        stepWaitMs = 1000,
        loadingTimeoutMs = 45000,
        maxLoadingWaits = 2
    } = options;

    const maxSteps = 8;
    let loadingWaits = 0;
    let skippedLastItem = false;
    let lastStage = 'unknown';

    for (let step = 0; step < maxSteps; step++) {
        await waitForLoadingToFinish(page, loadingTimeoutMs);
        const state = await detectPhisPageState(page);
        lastStage = state.stage;

        if (state.stage === 'loading') {
            if (loadingWaits < maxLoadingWaits) {
                loadingWaits++;
                step--;
                await page.waitForTimeout(500);
                continue;
            }
            break;
        }

        if (state.stage === 'add_item_form') {
            return { ready: true, skippedLastItem, lastStage };
        }

        if (state.stage === 'messagebox') {
            const result = await handleActiveMessagebox(page, state, {
                item: attributedItem,
                logCallback,
                skippedItems,
                mode: 'recovery',
                postYesWaitMs,
                postOkWaitMs,
                loadingTimeoutMs
            });
            if (result.skipped) {
                skippedLastItem = true;
                if (onClearAttributedItem) {
                    onClearAttributedItem();
                }
            }
            if (!result.handled) {
                await page.waitForTimeout(stepWaitMs);
            }
            continue;
        }

        if (state.stage === 'add_item_search_popup') {
            logCallback("Recovering: closing open drug search popup to return to Add Item form.");
            await closeDrugSearchPopup(page);
            continue;
        }

        if (state.stage === 'indent_dialog') {
            logCallback("Recovering: Add Item window was closed. Reopening Add Item form...");
            await openAddItemFromIndentDialog(page);
            await page.waitForTimeout(stepWaitMs);
            continue;
        }

        if (state.stage === 'indent_list') {
            logCallback("Recovering: Returned to Indent List. Opening new indent dialog...");
            await page.click('button[_comp="button_IndentList_NewList"]');
            await waitForLoadingToFinish(page, loadingTimeoutMs);
            await page.waitForTimeout(stepWaitMs);
            continue;
        }

        if (state.stage === 'dashboard_menu') {
            logCallback("Recovering: On PhIS menu. Navigating back to Intra Facility (Sent)...");
            await navigateToIntraFacilitySent(page);
            await page.waitForTimeout(stepWaitMs);
            continue;
        }

        if (state.stage === 'login_page') {
            throw new Error('PhIS session ended or returned to login page.');
        }

        if (state.stage === 'approval_dialog' || state.stage === 'approval_complete') {
            break;
        }

        await page.waitForTimeout(stepWaitMs);
    }

    return { ready: false, skippedLastItem, lastStage };
}

/**
 * Clicks a workflow button (Save / SendForApproval / Approve) and confirms resulting Yes/OK messageboxes.
 * @param {import('playwright').Page} page
 * @param {string} buttonSelector
 * @param {{ logCallback?: Function, loadingTimeoutMs?: number }} [options]
 */
async function clickActionAndConfirmDialogs(page, buttonSelector, options = {}) {
    const logCallback = options.logCallback || console.log;
    const loadingTimeoutMs = options.loadingTimeoutMs ?? 45000;
    await waitForLoadingToFinish(page, loadingTimeoutMs);
    await page.waitForSelector(buttonSelector, { timeout: 30000 });
    await page.click(buttonSelector);
    await page.waitForTimeout(800);
    await waitForLoadingToFinish(page, loadingTimeoutMs);

    for (let step = 0; step < 5; step++) {
        await waitForLoadingToFinish(page, loadingTimeoutMs);
        let state = await detectPhisPageState(page);
        if (state.stage !== 'messagebox') {
            await page.locator('button.z-messagebox-button:visible').first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
            await waitForLoadingToFinish(page, loadingTimeoutMs);
            state = await detectPhisPageState(page);
        }
        if (state.stage !== 'messagebox') {
            break;
        }
        if (state.hasYes) {
            await page.locator('button.z-messagebox-button:has-text("Yes"):visible').last().click();
            await page.waitForTimeout(1000);
            await waitForLoadingToFinish(page, loadingTimeoutMs);
            continue;
        }
        if (state.hasOk) {
            if (state.message && /\b(error|failed|cannot|invalid|please)\b/i.test(state.message)) {
                logCallback(`Warning during PhIS confirmation: ${state.message}`);
            }
            await page.locator('button.z-messagebox-button:has-text("OK"):visible').last().click();
            await page.waitForTimeout(800);
            await waitForLoadingToFinish(page, loadingTimeoutMs);
            break;
        }
        break;
    }
}

/**
 * Automates the PhIS Indent process.
 * @param {Array} items - Array of items to indent { item_code, requested_qty }
 * @param {Object} options - Options { headless, logCallback }
 */
async function runPhisIndent(items, options = {}) {
    const logCallback = options.logCallback || console.log;
    const headless = options.headless !== undefined ? options.headless : true;

    const itemList = Array.isArray(items) ? items : [];
    const hasValidItem = itemList.some((entry) => {
        const code = typeof entry?.item_code === 'string' ? entry.item_code.trim() : entry?.item_code;
        return Boolean(code) && Number(entry?.requested_qty) > 0;
    });
    if (!hasValidItem) {
        const missingCodeSkipped = itemList
            .filter((entry) => {
                const code = typeof entry?.item_code === 'string' ? entry.item_code.trim() : entry?.item_code;
                return !code && Number(entry?.requested_qty) > 0;
            })
            .map((entry) => ({
                item_code: null,
                item_name: entry.item_name,
                requested_qty: entry.requested_qty,
                reason: `No item code configured (Qty: ${entry.requested_qty})`
            }));
        if (missingCodeSkipped.length > 0) {
            logCallback("JSON_SKIPPED_ITEMS:" + JSON.stringify(missingCodeSkipped));
        }
        logCallback("Error: No valid items (with code and qty > 0) to indent.");
        return { success: false, reason: 'no_valid_items' };
    }

    logCallback("Launching browser...");
    const browser = await chromium.launch({ headless });
    options.browser = browser;
    const page = await browser.newPage();

    try {
        logCallback("Opening PhIS...");
        await page.goto('http://10.77.232.70:8080/iphis/login.zul', { timeout: 60000 });

        logCallback("Waiting for login...");
        if (options.username && options.password) {
            logCallback("Entering credentials...");
            await page.fill('input[name="j_username"]', options.username);
            await page.fill('input[name="j_password"]', options.password);
        }

        logCallback("Selecting Outpatient Pharmacy Counter...");
        // click dropdown arrow button or input to open popup
        const comboBtn = await page.$('a.z-combobox-button');
        if (comboBtn) {
            await comboBtn.click();
        } else {
            await page.waitForSelector('input[name="combo_loc"]');
            await page.click('input[name="combo_loc"]', { force: true });
        }

        // wait for the dropdown item and click it
        const listItemSelector = 'li.z-comboitem:has-text("Outpatient Pharmacy Counter")';
        await page.waitForSelector(listItemSelector);
        await page.click(listItemSelector);

        await page.waitForTimeout(1000);

        if (options.username && options.password) {
            logCallback("Clicking login button...");
            await page.click('#btnLogin');
        } else {
            logCallback("No credentials provided. Please try again.");
        }

        logCallback("Loading...");

        // Monitor for either successful dashboard load (Inventory menu) or invalid credential banner
        const loginOutcome = await waitForPhisLoginOutcome(page);
        if (!loginOutcome.authenticated) {
            logCallback(`Error: ${loginOutcome.errorText}`);
            logCallback("Error: Invalid PhIS credentials. Please update your PhIS credentials and try again.");
            logCallback("PHIS_INVALID_CREDENTIALS");
            return { success: false, reason: 'invalid_credentials' };
        }

        try {
            const userInfoText = await page.locator('th.z-column div.z-column-content:has-text("User:")').textContent({ timeout: 5000 });
            if (userInfoText) {
                const match = userInfoText.match(/User:\s*([^;]+)/);
                if (match && match[1]) {
                    logCallback(`Login Successful. Logged in as user ${match[1].trim()}`);
                } else {
                    logCallback(`Login Successful. ${userInfoText}`);
                }
            } else {
                logCallback("Login successful. Navigating to Intra Facility (Sent)...");
            }
        } catch (e) {
            logCallback("Login successful. Navigating to Intra Facility (Sent)...");
        }

        await navigateToIntraFacilitySent(page);

        logCallback("Creating new indent...");

        // click button "[+]"
        await page.waitForSelector('button[_comp="button_IndentList_NewList"]', { timeout: 30000 });
        await page.click('button[_comp="button_IndentList_NewList"]');
        await waitForLoadingToFinish(page);

        logCallback("Starting to add items");
        await openAddItemFromIndentDialog(page);

        const skippedItems = [];
        let lastSubmittedItem = null;
        const maxItemAttempts = 3;

        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const rawCode = item?.item_code;
            const item_code = typeof rawCode === 'string' ? rawCode.trim() : rawCode;
            const { requested_qty, item_name } = item;

            if (requested_qty === undefined || requested_qty === null || Number(requested_qty) <= 0) {
                logCallback(`Skipping invalid item at index ${i} (Code: ${item_code}, Qty: ${requested_qty})`);
                continue;
            }

            if (!item_code) {
                const missingName = item_name || `Item #${i + 1}`;
                logCallback(`Skipping item ${i + 1}/${items.length}: ${missingName} (Qty ${requested_qty}) - No item code configured`);
                skippedItems.push({
                    item_code: null,
                    item_name,
                    requested_qty,
                    reason: `No item code configured (Qty: ${requested_qty})`
                });
                continue;
            }

            const nameDisplay = item_name ? ` (${item_name})` : '';
            logCallback(`Adding item ${i + 1}/${items.length}: Code ${item_code}${nameDisplay}, Qty ${requested_qty}`);

            let itemDone = false;
            let lastError = null;

            for (let attempt = 1; attempt <= maxItemAttempts; attempt++) {
                let saveConfirmed = false;

                try {
                    const recovery = await recoverToAddItemForm(page, {
                        logCallback,
                        skippedItems,
                        attributedItem: lastSubmittedItem,
                        onClearAttributedItem: () => { lastSubmittedItem = null; }
                    });
                    if (!recovery.ready) {
                        throw new Error(`Unable to reach Add Item form (stuck at stage: ${recovery.lastStage})`);
                    }
                    lastSubmittedItem = null;

                    // wait for any loading to clear and click selector bandbox_DrugNonDrug
                    const drugCodeInput = page.locator('input[name="drugCode"]:visible').last();
                    if (!(await drugCodeInput.isVisible())) {
                        await waitForLoadingToFinish(page);
                        await page.waitForTimeout(300);
                        await page.locator('span[_comp="bandbox_DrugNonDrug"] input.z-bandbox-input:visible').first().click({ timeout: 20000 });
                        await drugCodeInput.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});

                        if (!(await drugCodeInput.isVisible())) {
                            await waitForLoadingToFinish(page);
                            if (!(await drugCodeInput.isVisible())) {
                                const bandboxBtn = page.locator('span[_comp="bandbox_DrugNonDrug"] a.z-bandbox-button:visible').first();
                                if (await bandboxBtn.isVisible()) {
                                    await bandboxBtn.click().catch(() => {});
                                }
                                await drugCodeInput.waitFor({ state: 'visible', timeout: 25000 });
                            }
                        }
                    }

                    // input drug code here and verify it persisted before pressing Enter
                    await fillAndVerifyDrugCode(page, drugCodeInput, item_code);

                    // click btn "Search" or kbd press "Enter"
                    await drugCodeInput.press('Enter');

                    // wait for search request / loading indicator to finish
                    await page.waitForTimeout(400);
                    await waitForLoadingToFinish(page);

                    // dblclick on item from list (that has same code as entered previously)
                    const rowSelector = `div.z-listbox-body table tr.z-listitem:has(div.z-listcell-content:has-text("${item_code}"))`;
                    try {
                        await page.waitForSelector(rowSelector, { timeout: 25000 });
                        await page.locator(rowSelector).first().dblclick({ timeout: 15000 });
                    } catch (e) {
                        await waitForLoadingToFinish(page);
                        const searchState = await detectPhisPageState(page);
                        if (searchState.stage === 'add_item_search_popup') {
                            const currentCode = ((await drugCodeInput.inputValue().catch(() => '')) || '').trim();
                            if (currentCode !== String(item_code).trim()) {
                                throw new Error(`Drug search input changed or cleared ("${currentCode}") before search completed`);
                            }
                            logCallback(`Skipping item due to error: ${item_code}${nameDisplay} - Item not found or unable to be searched`);
                            skippedItems.push({ item_code, item_name, reason: "Item not found or search yielded no results" });
                            await closeDrugSearchPopup(page);
                            await page.waitForTimeout(400);
                            itemDone = true;
                            break;
                        }
                        throw new Error(`Search popup interrupted (stage: ${searchState.stage})`);
                    }

                    // wait for popup to close and server to finish populating item details
                    await drugCodeInput.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
                    await waitForLoadingToFinish(page);
                    await page.waitForTimeout(1000);

                    // check if selecting the item triggered a messagebox or left the popup open
                    const afterSelectState = await detectPhisPageState(page);
                    if (afterSelectState.stage === 'messagebox') {
                        const { skipped } = await handleAddItemSaveDialogs(page, item, { logCallback, skippedItems });
                        if (skipped) {
                            itemDone = true;
                            break;
                        }
                    } else if (afterSelectState.stage === 'add_item_search_popup') {
                        const rowLocator = page.locator(rowSelector).first();
                        if (await rowLocator.isVisible()) {
                            await rowLocator.dblclick({ timeout: 15000 });
                            await drugCodeInput.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
                            await waitForLoadingToFinish(page);
                            await page.waitForTimeout(1000);
                        } else {
                            throw new Error('Drug search popup remained open after selection');
                        }
                    }

                    // input/replace the indent qty
                    const qtyInput = page.locator('input[_comp="lb_IndentAddItem_ItemQty"]:visible').first();
                    await qtyInput.waitFor({ state: 'visible', timeout: 20000 });
                    await qtyInput.click();
                    await page.keyboard.press('Control+A');
                    await page.keyboard.press('Backspace');
                    await page.keyboard.type(requested_qty.toString());
                    await page.waitForTimeout(400);

                    // click on save button
                    await page.locator('button[_comp="button_IndentAddItem_Save"]:visible').first().click({ timeout: 20000 });
                    await page.waitForTimeout(400);
                    await waitForLoadingToFinish(page);

                    // wait for either Yes confirmation or direct OK alert
                    const yesBtn = page.locator('button.z-messagebox-button:has-text("Yes"):visible').last();
                    const okBtn = page.locator('button.z-messagebox-button:has-text("OK"):visible').last();
                    await yesBtn.or(okBtn).first().waitFor({ state: 'visible', timeout: 25000 });

                    if (await yesBtn.isVisible()) {
                        await yesBtn.click();
                        saveConfirmed = true;
                        lastSubmittedItem = item;

                        // wait for save request and any loading indicator to register before proceeding
                        await page.waitForTimeout(1500);
                        await waitForLoadingToFinish(page);
                    }

                    // check for post-save confirmations (e.g. CONF7296 minimum indent qty), max storage errors, or back order warnings
                    await handleAddItemSaveDialogs(page, item, { logCallback, skippedItems });
                    itemDone = true;
                    break;
                } catch (e) {
                    if (options.isAborted) {
                        throw e;
                    }
                    lastError = e;
                    if (saveConfirmed) {
                        await waitForLoadingToFinish(page, 15000).catch(() => {});
                    }
                    const currentState = await detectPhisPageState(page).catch(() => ({ stage: 'unknown' }));
                    if (currentState.stage === 'login_page') {
                        throw new Error('PhIS session ended or returned to login page.');
                    }
                    if (saveConfirmed) {
                        if (currentState.stage === 'messagebox') {
                            await handleAddItemSaveDialogs(page, item, { logCallback, skippedItems }).catch(() => {});
                            itemDone = true;
                            break;
                        }
                        if (currentState.stage === 'add_item_form' && currentState.bandboxValue === '') {
                            logCallback(`Item ${item_code}${nameDisplay} - Save registered after delay. Continuing.`);
                            itemDone = true;
                            break;
                        }
                    }

                    const shortErr = (e?.message || String(e)).split('\n')[0];
                    logCallback(`Item ${item_code}${nameDisplay} - Interrupted at stage "${currentState.stage}" (${shortErr}). Recovering (attempt ${attempt}/${maxItemAttempts})...`);
                    await page.waitForTimeout(1000);
                }
            }

            if (!itemDone) {
                const shortErr = (lastError?.message || 'Failed after recovery attempts').split('\n')[0];
                logCallback(`Skipping item due to error: ${item_code}${nameDisplay} - ${shortErr}`);
                skippedItems.push({
                    item_code,
                    item_name,
                    reason: shortErr
                });
                await recoverToAddItemForm(page, {
                    logCallback,
                    skippedItems,
                    attributedItem: lastSubmittedItem,
                    onClearAttributedItem: () => { lastSubmittedItem = null; }
                }).catch(() => {});
            }
        }

        logCallback("Finished adding all items. Closing the window...");
        await page.waitForTimeout(500);
        await waitForLoadingToFinish(page);

        // Clear any trailing post-save messagebox (e.g. slow CONF7296/back order) before checking stage
        for (let step = 0; step < 5; step++) {
            await waitForLoadingToFinish(page);
            const postLoopState = await detectPhisPageState(page);
            if (postLoopState.stage === 'messagebox') {
                const res = await handleActiveMessagebox(page, postLoopState, {
                    item: lastSubmittedItem,
                    logCallback,
                    skippedItems,
                    mode: 'recovery'
                });
                if (res.skipped) {
                    lastSubmittedItem = null;
                }
                if (!res.handled) {
                    break;
                }
                continue;
            }
            if (postLoopState.stage === 'add_item_search_popup') {
                await closeDrugSearchPopup(page);
                continue;
            }
            break;
        }

        // after finishing click on X button if Add Item dialog is still open
        await waitForLoadingToFinish(page);
        let stageState = await detectPhisPageState(page);
        if (stageState.stage === 'add_item_form') {
            await page.waitForSelector('button[_comp="button_IndentAddItem_btnClose"]', { timeout: 25000 });
            await page.click('button[_comp="button_IndentAddItem_btnClose"]');
            await page
                .locator('button[_comp="button_IndentDialog_Save"]:visible, button[_comp="button_IndentDialog_SendForApproval"]:visible')
                .first()
                .waitFor({ state: 'visible', timeout: 25000 })
                .catch(() => {});
            await waitForLoadingToFinish(page);
            await page.waitForTimeout(800);
            stageState = await detectPhisPageState(page);
        }

        if (stageState.stage === 'indent_dialog' && stageState.canSaveIndent && stageState.isSaveEnabled !== false) {
            logCallback("Saving the indent record...");
            await clickActionAndConfirmDialogs(page, 'button[_comp="button_IndentDialog_Save"]', { logCallback });
            await page
                .locator('button[_comp="button_IndentDialog_SendForApproval"]:visible, button[_comp="button_IndentApprovalDialog_btnApprove"]:visible')
                .first()
                .waitFor({ state: 'visible', timeout: 25000 })
                .catch(() => {});
            await waitForLoadingToFinish(page);
            await page.waitForTimeout(800);
            stageState = await detectPhisPageState(page);
        }

        if (stageState.stage === 'indent_dialog' && stageState.canSendForApproval) {
            logCallback("Sending for approval...");
            await clickActionAndConfirmDialogs(page, 'button[_comp="button_IndentDialog_SendForApproval"]', { logCallback });
            await page
                .locator('button[_comp="button_IndentApprovalDialog_btnApprove"]:visible, input[_comp="tb_IndentApprovalDialog_IndentNo"]:visible')
                .first()
                .waitFor({ state: 'visible', timeout: 30000 })
                .catch(() => {});
            await waitForLoadingToFinish(page);
            await page.waitForTimeout(800);
            stageState = await detectPhisPageState(page);
        }

        if (stageState.stage === 'approval_dialog') {
            logCallback("Approving record...");
            await clickActionAndConfirmDialogs(page, 'button[_comp="button_IndentApprovalDialog_btnApprove"]', { logCallback });
            await waitForLoadingToFinish(page);
            await page.waitForTimeout(1500);
        }

        logCallback("Retrieving Indent details...");

        try {
            await page.waitForSelector('input[_comp="tb_IndentApprovalDialog_IndentNo"]', { timeout: 10000 });
            const indentNo = await page.$eval('input[_comp="tb_IndentApprovalDialog_IndentNo"]', el => el.value);
            logCallback(`The PhIS Indent Number is: ${indentNo}`);

            const indentDate = await page.$eval('input.z-datebox-input', el => el.value).catch(() => "");
            if (indentDate) {
                logCallback(`The PhIS Indent Date is: ${indentDate}`);
            }
        } catch (e) {
            logCallback("Could not retrieve the Indent details automatically.");
        }

        if (skippedItems.length > 0) {
            logCallback("JSON_SKIPPED_ITEMS:" + JSON.stringify(skippedItems));
        }

        logCallback("Indent process completed successfully!");

    } catch (error) {
        if (options.isAborted) {
            // Error was already logged by indents.js or handled gracefully
            // But we can log it here to be safe if indents.js doesn't catch it quickly
        } else {
            logCallback(`Error during PhIS Indent: ${error.message}`);
            options.runLogger?.log(`[STACK] ${error.stack || error.message}`);
            console.error(error);
        }
    } finally {
        logCallback("Finished script execution.");
        await browser.close();
    }
}

export {
    runPhisIndent,
    waitForPhisLoginOutcome,
    waitForLoadingToFinish,
    detectPhisPageState,
    handleAddItemSaveDialogs,
    recoverToAddItemForm,
    fillAndVerifyDrugCode
};
