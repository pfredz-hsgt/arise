import { chromium } from 'playwright';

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
 * Automates the PhIS Indent process.
 * @param {Array} items - Array of items to indent { item_code, requested_qty }
 * @param {Object} options - Options { headless, logCallback }
 */
async function runPhisIndent(items, options = {}) {
    const logCallback = options.logCallback || console.log;
    const headless = options.headless !== undefined ? options.headless : true;

    logCallback("Launching browser...");
    const browser = await chromium.launch({ headless });
    options.browser = browser;
    const page = await browser.newPage();

    try {
        logCallback("Opening PhIS...");
        await page.goto('http://10.77.232.70:8080/iphis/login.zul');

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

        // double click menu Inventory
        await page.dblclick('span.z-treecell-text:has-text(" Inventory")');
        await page.waitForTimeout(500);

        // dblclick menu Inventory Management
        await page.dblclick('span.z-treecell-text:has-text(" Inventory Management")');
        await page.waitForTimeout(500);

        // dblclick menu Distribution
        await page.dblclick('span.z-treecell-text:has-text(" Distribution")');
        await page.waitForTimeout(500);

        // dblclick menu Indent
        await page.dblclick('span.z-treecell-text:has-text(" Indent")');
        await page.waitForTimeout(500);

        // click menu Intra Facility (Sent)
        await page.click('span.z-treecell-text:has-text(" Intra Facility (Sent)")');

        logCallback("Creating new indent...");

        // click button "[+]"
        await page.waitForSelector('button[_comp="button_IndentList_NewList"]');
        await page.click('button[_comp="button_IndentList_NewList"]');

        // click on selector combox_IndentDialog_SendIndentTo dropdown
        const substoreBtn = await page.$('span[_comp="combox_IndentDialog_SendIndentTo"] a.z-combobox-button');
        if (substoreBtn) {
            await substoreBtn.click();
        } else {
            await page.waitForSelector('span[_comp="combox_IndentDialog_SendIndentTo"] input');
            await page.click('span[_comp="combox_IndentDialog_SendIndentTo"] input', { force: true });
        }

        // click on the list item OUTPATIENT PHARMACY SUBSTORE
        const substoreItemSelector = 'li.z-comboitem:has-text("OUTPATIENT PHARMACY SUBSTORE")';
        await page.waitForSelector(substoreItemSelector);
        await page.click(substoreItemSelector);

        logCallback("Starting to add items");

        // click "Add Item"
        await page.waitForSelector('button[_comp="button_IndentDialog_AddNewItem"]');
        await page.click('button[_comp="button_IndentDialog_AddNewItem"]');

        const skippedItems = [];

        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const { item_code, requested_qty, item_name } = item;

            if (!item_code || requested_qty === undefined || requested_qty === null || requested_qty === 0) {
                logCallback(`Skipping invalid item at index ${i} (Code: ${item_code}, Qty: ${requested_qty})`);
                continue;
            }

            const nameDisplay = item_name ? ` (${item_name})` : '';
            logCallback(`Adding item ${i + 1}/${items.length}: Code ${item_code}${nameDisplay}, Qty ${requested_qty}`);

            // wait for a while and click selector bandbox_DrugNonDrug
            await page.waitForTimeout(1000);
            await page.click('span[_comp="bandbox_DrugNonDrug"] input.z-bandbox-input');

            await page.waitForTimeout(1000);

            // input drug code here
            await page.waitForSelector('input[name="drugCode"]');
            await page.fill('input[name="drugCode"]', item_code);
            await page.waitForTimeout(1000);

            // click btn "Search" or kbd press "Enter"
            await page.keyboard.press('Enter');

            // wait for results to load
            await page.waitForTimeout(1000);

            // dblclick on item from list (that has same code as entered previously)
            const rowSelector = `div.z-listbox-body table tr.z-listitem:has(div.z-listcell-content:has-text("${item_code}"))`;
            try {
                await page.waitForSelector(rowSelector, { timeout: 15000 });
                await page.dblclick(rowSelector);
            } catch (e) {
                logCallback(`Skipping item due to error: ${item_code} ${item_name ? `(${item_name})` : ''} - Item not found or unable to be searched`);
                skippedItems.push({ item_code, item_name, reason: "Item not found or search yielded no results" });

                // press escape to close the bandbox/search popup and reset for the next item
                await page.keyboard.press('Escape');
                await page.waitForTimeout(1000);
                continue;
            }

            // wait for the item details to load from the server and populate the default values
            await page.waitForTimeout(1500);

            // input/replace the indent qty
            await page.waitForSelector('input[_comp="lb_IndentAddItem_ItemQty"]');
            await page.click('input[_comp="lb_IndentAddItem_ItemQty"]');
            await page.keyboard.press('Control+A');
            await page.keyboard.press('Backspace');
            await page.keyboard.type(requested_qty.toString());
            await page.waitForTimeout(1000);

            // click on save button
            await page.click('button[_comp="button_IndentAddItem_Save"]');
            await page.waitForTimeout(1000);

            // click on yes confirmation
            await page.waitForSelector('button.z-messagebox-button:has-text("Yes")');
            await page.click('button.z-messagebox-button:has-text("Yes")');

            // wait a bit for save to register before proceeding to next item
            await page.waitForTimeout(2000);

            // check if there is an error message about max storage quantity or back order warning
            try {
                // look for an OK button in a messagebox, which might indicate an error or warning
                const okButtonSelector = 'button.z-messagebox-button:has-text("OK")';
                const okButton = await page.$(okButtonSelector);
                if (okButton) {
                    const errorMsgSelector = 'div.z-messagebox span.z-label';
                    const errorMsg = await page.$eval(errorMsgSelector, el => el.textContent).catch(() => "");
                    if (errorMsg && errorMsg.includes("cannot be greater than")) {
                        logCallback(`Skipping item due to error: ${item_code} ${item_name ? `(${item_name})` : ''} - Exceeds max storage quantity`);
                        skippedItems.push({ item_code, item_name, reason: "Exceeds max storage quantity" });
                        await page.click(okButtonSelector);
                        await page.waitForTimeout(1000);
                        continue;
                    } else if (errorMsg && errorMsg.includes("back order quantities")) {
                        logCallback(`Item ${item_code} ${item_name ? `(${item_name})` : ''} - Warning: Still have back order quantities. Proceeding.`);
                        await page.click(okButtonSelector);
                        await page.waitForTimeout(1000);
                    }
                }
            } catch (e) {
                // ignore if error handling fails, just proceed
            }
        }

        logCallback("Finished adding all items. Closing the window...");
        await page.waitForTimeout(1000);

        // after finishing click on X button
        await page.waitForSelector('button[_comp="button_IndentAddItem_btnClose"]');
        await page.click('button[_comp="button_IndentAddItem_btnClose"]');

        logCallback("Saving the indent record...");

        // click on the main save button
        await page.waitForTimeout(2000);
        await page.waitForSelector('button[_comp="button_IndentDialog_Save"]');
        await page.click('button[_comp="button_IndentDialog_Save"]');

        // click on confirmation yes
        await page.waitForSelector('button.z-messagebox-button:has-text("Yes")');
        await page.click('button.z-messagebox-button:has-text("Yes")');
        await page.waitForTimeout(1500);
        // click on confirmation OK
        await page.waitForSelector('button.z-messagebox-button:has-text("OK")');
        await page.click('button.z-messagebox-button:has-text("OK")');

        logCallback("Sending for approval...");
        await page.waitForTimeout(1500);

        // Click on Send For Approval
        await page.waitForSelector('button[_comp="button_IndentDialog_SendForApproval"]');
        await page.click('button[_comp="button_IndentDialog_SendForApproval"]');
        await page.waitForTimeout(1500);

        // Confirmation: Are you sure want to send this record for approval?
        await page.waitForSelector('button.z-messagebox-button:has-text("Yes")');
        await page.click('button.z-messagebox-button:has-text("Yes")');
        await page.waitForTimeout(1500);

        // Info: Record has been sent for approval successfully
        await page.waitForSelector('button.z-messagebox-button:has-text("OK")');
        await page.click('button.z-messagebox-button:has-text("OK")');
        await page.waitForTimeout(1500);

        logCallback("Approving record...");

        // Click on Approve button
        await page.waitForSelector('button[_comp="button_IndentApprovalDialog_btnApprove"]');
        await page.click('button[_comp="button_IndentApprovalDialog_btnApprove"]');
        await page.waitForTimeout(1500);

        // Confirmation: Are you sure you want to approve the record?
        await page.waitForSelector('button.z-messagebox-button:has-text("Yes")');
        await page.click('button.z-messagebox-button:has-text("Yes")');
        await page.waitForTimeout(1500);

        // Info: Record approved successfully.
        await page.waitForSelector('button.z-messagebox-button:has-text("OK")');
        await page.click('button.z-messagebox-button:has-text("OK")');
        await page.waitForTimeout(2000);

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
            console.error(error);
        }
    } finally {
        logCallback("Finished script execution.");
        await browser.close();
    }
}

export {
    runPhisIndent,
    waitForPhisLoginOutcome
};
