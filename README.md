# IMA360 Commitment Metrics — Data-Driven Playwright Tests

Automates creating Commitment Metrics contracts on the IMA360 Platform from an Excel file. Each row in the Excel becomes one Playwright test; results are written back to the Excel after each run.

## Quick start

```bash
# 1. Install dependencies
npm install
npx playwright install chromium

# 2. Configure credentials
cp .env.example .env
# (edit .env if your credentials differ)

# 3. Make sure your Excel is at data/Playwright_Test.xlsx
# (the file is already in place if you cloned the project)

# 4. Run all scenarios
npm run test:cm

# 5. View the report
npm run report
```

## How it works

```
data/Playwright_Test.xlsx
        │
        ▼
utils/excelReaderSync.ts   ← parses every row into a ScenarioData object
        │
        ▼
tests/create-commitment.spec.ts   ← registers one Playwright test per row
        │
        ▼
For each row:
  LoginPage → AppLauncherPage → CommitmentMetricsPage
       │
       ├─ Click Add → fill modal → click ✓
       ├─ General tab → fill Group, Subgroup, Origin, Frequency → Next
       ├─ Eligibility Rules tab → fill row 1 grid → Validate → Next
       ├─ Calculation Rules tab → fill row 1 grid → Next
       ├─ Notes → Next
       └─ Approval tab → set status → Save
        │
        ▼
Result written back to Excel: Status / Actual Result / Test Date / Comments
```

## Excel structure

The script expects this layout (already in `data/Playwright_Test.xlsx`):

- **Row 1**: section labels — "General Tab", "Eligibilty Rules Tab", "Calculation Rules Tab"
- **Row 2**: field names — Commitment Type, Description, Start Date, End Date, ...
- **Rows 3+**: data — one contract per row

After running, four more columns appear on the right: Status, Actual Result, Test Date, Comments.

### Field reference

| Excel column | Used for |
|---|---|
| Commitment Type | Modal's Commitment Type dropdown |
| Description | Modal's Description input |
| Start Date | Modal's Start Date (also Valid From in Eligibility, Start Date in Calculation) |
| End Date | Modal's End Date (also Valid To in Eligibility, End Date in Calculation) |
| Source Data | (Display only — UI default used) |
| Calculation Frequency | General tab dropdown |
| Group | General tab dropdown |
| Contract Subgroup | General tab dropdown |
| Origin | General tab dropdown |
| Eligibilty Type | (Stored but not currently injected — could be added to grid if needed) |
| Attribute Name | Parsed: "Sales Org-8000/Customer No-166911" → Sales Org=8000, Customer Number=166911 |
| Option | (Stored — could be added to grid if a dropdown for this exists) |
| Condition ID | (Stored — could be used in grid) |
| Formula ID | Calculation Rules grid Formula 1 dropdown |
| Operator | Calculation Rules grid Operator dropdown |
| Value Type | Calculation Rules grid Value Type dropdown |
| Value | Calculation Rules grid Value cell |
| Unit | Calculation Rules grid Unit dropdown |

Constants (not read from Excel):
- **Calc Level 1** = `contract`
- **Approval Status** = `New`
- **Exclusive Formula** = ON

## Running in VS Code

1. Open the folder in VS Code
2. Install the **"Playwright Test for VSCode"** extension
3. Click the **Testing icon** (🧪) in the sidebar
4. You'll see one test per Excel row:
   - `[Row 3] SG Testing Paywright test1`
   - `[Row 4] SG Testing Paywright test2`
   - ...
5. Click ▶ next to any test to run just that scenario
6. Or click ▶ at the top to run all of them

## Adding new scenarios

Just add a new row to `data/Playwright_Test.xlsx` and run the test again. The new row will appear as a new test automatically.

## Project structure

```
.
├── data/
│   └── Playwright_Test.xlsx          ← test scenarios + results
├── pages/
│   ├── LoginPage.ts                  ← /login
│   ├── AppLauncherPage.ts            ← /applauncher + top-nav
│   └── CommitmentMetricsPage.ts      ← create modal + 5 tabs + Handsontable
├── utils/
│   ├── excelReaderSync.ts            ← sync read at test-registration time
│   └── excelReader.ts                ← async write-back of results
├── tests/
│   └── create-commitment.spec.ts     ← dynamic tests (one per row)
├── playwright.config.ts
└── package.json
```

## Troubleshooting

**"Excel file not found"** — make sure `data/Playwright_Test.xlsx` exists.

**Login fails** — check `.env` has correct credentials, and that you can log in manually at https://dev.ima360.app.

**Dropdown won't open** — IMA360 sometimes updates UI components. If a specific dropdown breaks, the error tells you which one. Check `Available options: [...]` in the error to see what options ARE available, vs what the Excel asked for. Often a tiny mismatch (e.g. "MHS" in Excel vs "MHS - McKesson Health Systems" in UI).

**Grid cells won't accept values** — IMA360 uses Handsontable. The script handles common cases; if a specific column breaks, send the column name + value and we can add a custom interaction for that cell type.

**Excel won't update** — make sure the Excel file isn't open in Excel/another app when the test runs (it locks the file). Close it first.
