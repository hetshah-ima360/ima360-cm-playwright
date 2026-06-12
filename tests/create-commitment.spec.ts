import { test, Page, BrowserContext } from '@playwright/test';
import path from 'path';
import { LoginPage } from '../pages/LoginPage';
import { AppLauncherPage } from '../pages/AppLauncherPage';
import { CommitmentMetricsPage } from '../pages/CommitmentMetricsPage';
import { readContractsSync, ContractOrError } from '../utils/excelReaderSync';

/**
 * Data-driven test suite for IMA360 Commitment Metrics.
 *
 * Login happens ONCE for the whole suite. After each contract is saved
 * successfully, the next test reuses the same browser session and simply
 * navigates back to the Commitment Metrics list (Contract Setup) to start
 * the next contract — no repeated logins.
 *
 * Each unique Description in the Excel becomes ONE contract. Multiple rows
 * with the same Description = multiple grid rows. Scale rows (blank Description
 * + Scale Operator filled) attach to the calc row directly above them.
 */

const EXCEL_PATH = path.join(__dirname, '..', 'data', 'Playwright_Test.xlsx');

const contractsOrErrors: ContractOrError[] = readContractsSync(EXCEL_PATH);

console.log(`\n[setup] Loaded ${contractsOrErrors.length} contract(s) from Excel:`);
contractsOrErrors.forEach((co, i) => {
  const c = co.contract;
  const rowRange = c.firstExcelRow === c.lastExcelRow
    ? `Row ${c.firstExcelRow}`
    : `Rows ${c.firstExcelRow}-${c.lastExcelRow}`;
  const flag = co.headerValidationError ? ' ⚠ HEADER MISMATCH' : '';
  console.log(`  ${i + 1}. [${rowRange}] ${c.description} (${c.rows.length} grid row${c.rows.length > 1 ? 's' : ''})${flag}`);
});
console.log('');

// =============================================================================
// SHARED SESSION
// We create ONE browser context + page for the whole suite, log in once in
// beforeAll, and reuse it for every contract. Because the suite runs in
// serial mode, tests never overlap on this shared page.
// =============================================================================

test.describe('Commitment Metrics - Multi-Row Contracts from Excel', () => {
  test.describe.configure({ mode: 'serial' });

  let context: BrowserContext;
  let page: Page;
  let loggedIn = false;

  test.beforeAll(async ({ browser }) => {
    const username = process.env.IMA360_USERNAME;
    const password = process.env.IMA360_PASSWORD;
    if (!username || !password) {
      throw new Error('IMA360_USERNAME and IMA360_PASSWORD must be set in .env');
    }

    // Create one shared context + page for the entire suite.
    // We don't pass viewport options here — the Desktop Chrome device preset
    // (from playwright.config.ts) sets deviceScaleFactor, which conflicts with
    // viewport: null. The --start-maximized launch arg handles window sizing.
    context = await browser.newContext();
    page = await context.newPage();

    // Log in ONCE
    const login = new LoginPage(page);
    await login.goto();
    await login.login(username, password);
    console.log('✓ Logged in (once for the whole suite)');

    // Open the Contract Compliance app once
    const launcher = new AppLauncherPage(page);
    await launcher.openContractCompliance();
    console.log('✓ Opened Contract Compliance');

    loggedIn = true;
  });

  test.afterAll(async () => {
    await context?.close();
  });

  for (const contractOrError of contractsOrErrors) {
    const c = contractOrError.contract;
    const rowRange = c.firstExcelRow === c.lastExcelRow
      ? `Row ${c.firstExcelRow}`
      : `Rows ${c.firstExcelRow}-${c.lastExcelRow}`;
    const testName = `[${rowRange}] ${c.description}`;

    test(testName, async () => {
      // ---- HEADER VALIDATION ----
      if (contractOrError.headerValidationError) {
        console.error(`\n✗ SKIPPING contract "${c.description}" due to header mismatch:`);
        console.error(`  ${contractOrError.headerValidationError}`);
        throw new Error(contractOrError.headerValidationError);
      }

      if (!loggedIn || !page) {
        throw new Error('Shared session was not initialised (login failed in beforeAll)');
      }

      console.log(`\n>>> Running: ${c.description}`);
      console.log(`    ${c.rows.length} grid row(s)`);
      console.log(`    Dates: ${c.header.startDate} → ${c.header.endDate}`);
      c.rows.forEach((r, i) => {
        const scaleInfo = r.incrementalBasis ? ` [Incremental Basis, ${r.scales.length} scale(s)]` : '';
        console.log(`    Row ${i + 1}: SalesOrg=${r.salesOrg}, Cust=${r.customerNumber}, ` +
                    `Formula=${r.formulaId}, Op=${r.operator}, Val=${r.value}${r.unit}${scaleInfo}`);
      });

      const cm = new CommitmentMetricsPage(page);
      const launcher = new AppLauncherPage(page);

      // Navigate to the Commitment Metrics list (Contract Setup).
      // No login — we reuse the session from beforeAll / previous test.
      await launcher.openCommitmentMetricsList();
      console.log('✓ Navigated to Commitment Metrics list');

      // Create the contract
      await cm.clickAddFromList();
      await cm.fillCreateModal(c);

      await cm.fillGeneralTab(c);
      await cm.clickNext();
      console.log('→ Eligibility Rules');

      await cm.fillEligibilityRows(c);
      await cm.validateEligibility();
      await cm.clickNext();
      console.log('→ Calculation Rules');

      await cm.fillCalculationRows(c);
      await cm.clickNext();
      console.log('→ Notes & Attachments');

      await cm.clickNext();
      console.log('→ Approval');

      await cm.setApprovalStatus(c.approvalStatus);

      await cm.clickSave();
      await cm.assertSaveSuccessful();

      try {
        const commitmentNumber = await cm.getCommitmentNumber();
        console.log(`\n✓ PASS: ${c.description} → ${commitmentNumber}\n`);
      } catch {
        console.log(`\n✓ PASS: ${c.description}\n`);
      }
      // After success, the next test simply navigates back to the list —
      // the session persists, so no re-login is needed.
    });
  }
});
