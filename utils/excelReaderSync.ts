import * as XLSX from 'xlsx';
import * as fs from 'fs';
import { Contract, ContractHeader, GridRow, Scale } from './types';

/**
 * Synchronous Excel reader.
 *
 * Layout expected:
 *   Row 1: section labels ("General Tab", "Eligibility Rules Tab",
 *          "Calculation Rules Tab", "Scale Tab", etc.)
 *   Row 2: field names ("Commitment Type", "Description", ..., "Scale Operator",
 *          "Scale Value", "Scale Unit", "Scale Outcome Value", "Scale Outcome Unit",
 *          "Incremental Basis")
 *   Row 3+: data rows
 *
 * Row classification (for Calculation Rules + Scales):
 *   - A "calc row" has a Formula ID filled. It defines a Calculation Rules row.
 *   - A "scale tier row" has Formula ID BLANK but has a Scale Operator filled.
 *     It belongs to the most recent calc row above it (same Description group).
 *   - A row with both blank Formula ID and blank Scale Operator is skipped as empty.
 *
 * Rows are grouped by Description. All rows in a group must share the same
 * General Tab values; if they don't, a header mismatch error is returned.
 */

export interface ContractOrError {
  contract: Contract;
  headerValidationError?: string;
}

export function readContractsSync(excelPath: string): ContractOrError[] {
  if (!fs.existsSync(excelPath)) {
    console.error(`[excel] File not found: ${excelPath}`);
    return [];
  }

  const workbook = XLSX.readFile(excelPath, { cellDates: true });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];

  const rows = XLSX.utils.sheet_to_json<any[]>(sheet, {
    header: 1,
    raw: false,
    dateNF: 'mm/dd/yyyy',
  });

  if (rows.length < 3) {
    console.error('[excel] Not enough rows');
    return [];
  }

  const headerRow: string[] = rows[1].map((c: any) => String(c ?? '').trim());
  const colMap: Record<string, number> = {};
  headerRow.forEach((name, idx) => {
    if (name) colMap[normalize(name)] = idx;
  });

  const get = (row: any[], header: string): string => {
    const idx = colMap[normalize(header)];
    if (idx === undefined) return '';
    const val = row[idx];
    if (val == null || val === '') return '';
    if (val instanceof Date) return formatDateObj(val);
    return String(val).trim();
  };

  const getDate = (row: any[], header: string): string => {
    const idx = colMap[normalize(header)];
    if (idx === undefined) return '';
    const val = row[idx];
    if (val == null || val === '') return '';
    if (val instanceof Date) return formatDateObj(val);
    if (typeof val === 'number') return formatDateObj(excelSerialToDate(val));

    const str = String(val).trim();
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(str)) return str;

    const shortMatch = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
    if (shortMatch) {
      const [, m, d, y] = shortMatch;
      const fullYear = parseInt(y, 10) < 50 ? 2000 + parseInt(y, 10) : 1900 + parseInt(y, 10);
      return `${m.padStart(2, '0')}/${d.padStart(2, '0')}/${fullYear}`;
    }

    const longMatch = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (longMatch) {
      const [, m, d, y] = longMatch;
      return `${m.padStart(2, '0')}/${d.padStart(2, '0')}/${y}`;
    }

    const parsed = new Date(str);
    if (!isNaN(parsed.getTime())) return formatDateObj(parsed);
    return str;
  };

  const getBool = (row: any[], header: string): boolean => {
    const v = get(row, header).toLowerCase();
    return v === 'true' || v === 'yes' || v === '1' || v === 'y' || v === 'on';
  };

  // ------------------------------------------------------------------
  // Step 1: Parse each Excel row, classifying as calc row or scale tier
  // ------------------------------------------------------------------
  interface FlatRow {
    excelRow: number;
    description: string;
    header: ContractHeader;
    rowKind: 'calc' | 'scale';
    gridRow?: GridRow;     // populated when rowKind === 'calc'
    scale?: Scale;         // populated when rowKind === 'scale'
  }

  const flatRows: FlatRow[] = [];

  for (let r = 2; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row.length === 0) continue;

    const description = get(row, 'Description');
    const formulaId = get(row, 'Formula ID');
    const scaleOperator = get(row, 'Scale Operator');

    // Skip fully blank rows
    if (!description && !formulaId && !scaleOperator) continue;

    // CASE: Scale tier row (no Description, no Formula ID, but has Scale Operator)
    if (!formulaId && scaleOperator) {
      const scale: Scale = {
        operator: scaleOperator,
        value: get(row, 'Scale Value'),
        unit: get(row, 'Scale Unit'),
        outcomeValue: get(row, 'Scale Outcome Value'),
        shortfallValue: get(row, 'Scale Shortfall Value'),
        shortfallScale: get(row, 'Scale Shortfall Scale'),
        shortfallUnit: get(row, 'Scale Shortfall Unit'),
      };
      flatRows.push({
        excelRow: r + 1,
        description: '',           // inherits from previous calc row
        header: {} as ContractHeader,
        rowKind: 'scale',
        scale,
      });
      continue;
    }

    // CASE: Calc row (has a Description and a Formula ID)
    if (!description) continue;  // can't process without Description

    const attributeName = get(row, 'Attribute Name');
    const { salesOrg, customerNumber } = parseAttributeName(attributeName);

    const gridRow: GridRow = {
      validFrom: getDate(row, 'Valid From') || getDate(row, 'Start Date'),
      validTo: getDate(row, 'Valid To') || getDate(row, 'End Date'),
      salesOrg,
      customerNumber,
      eligibilityType: get(row, 'Eligibilty Type') || get(row, 'Eligibility Type'),
      eligibilityOption: get(row, 'Option'),
      conditionId: get(row, 'Condition ID'),
      formulaId,
      operator: get(row, 'Operator'),
      valueType: get(row, 'Value Type'),
      value: get(row, 'Value'),
      unit: get(row, 'Unit'),
      incrementalBasis: getBool(row, 'Incremental Basis'),
      scales: [],   // populated below (same-row) and/or by scale rows beneath
    };

    // SAME-ROW SCALE: if this calc row also carries scale data in the Scale
    // columns (the Excel format where the first tier sits on the calc row
    // itself), read it as tier 1. Additional tiers can still be added on
    // separate rows below (Formula ID blank + Scale Operator filled).
    if (scaleOperator) {
      gridRow.scales.push({
        operator: scaleOperator,
        value: get(row, 'Scale Value'),
        unit: get(row, 'Scale Unit'),
        outcomeValue: get(row, 'Scale Outcome Value'),
        shortfallValue: get(row, 'Scale Shortfall Value'),
        shortfallScale: get(row, 'Scale Shortfall Scale'),
        shortfallUnit: get(row, 'Scale Shortfall Unit'),
      });
    }

    const header: ContractHeader = {
      commitmentType: get(row, 'Commitment Type'),
      description,
      startDate: getDate(row, 'Start Date'),
      endDate: getDate(row, 'End Date'),
      sourceData: get(row, 'Source Data'),
      calculationFrequency: get(row, 'Calculation Frequency'),
      group: get(row, 'Group'),
      contractSubgroup: get(row, 'Contract Subgroup'),
      origin: get(row, 'Origin'),
    };

    flatRows.push({
      excelRow: r + 1,
      description,
      header,
      rowKind: 'calc',
      gridRow,
    });
  }

  // ------------------------------------------------------------------
  // Step 2: Attach scale rows to the most recent preceding calc row
  // ------------------------------------------------------------------
  let lastCalcGridRow: GridRow | null = null;
  let lastCalcDescription = '';
  for (const fr of flatRows) {
    if (fr.rowKind === 'calc') {
      lastCalcGridRow = fr.gridRow!;
      lastCalcDescription = fr.description;
    } else if (fr.rowKind === 'scale' && lastCalcGridRow) {
      // Scale belongs to the most recent calc row of the same contract.
      // We propagate the description forward so scale rows belong to the
      // right group.
      fr.description = lastCalcDescription;
      lastCalcGridRow.scales.push(fr.scale!);
    }
  }

  // ------------------------------------------------------------------
  // Step 3: Keep only calc rows (scale rows are now attached to their
  // parent gridRow). Group calc rows by Description preserving order.
  // ------------------------------------------------------------------
  const calcRows = flatRows.filter((fr) => fr.rowKind === 'calc');

  const groups: FlatRow[][] = [];
  let currentGroup: FlatRow[] = [];

  for (const fr of calcRows) {
    if (currentGroup.length === 0) {
      currentGroup.push(fr);
    } else if (currentGroup[0].description === fr.description) {
      currentGroup.push(fr);
    } else {
      groups.push(currentGroup);
      currentGroup = [fr];
    }
  }
  if (currentGroup.length > 0) groups.push(currentGroup);

  // ------------------------------------------------------------------
  // Step 4: Build Contracts, validate header consistency
  // ------------------------------------------------------------------
  const results: ContractOrError[] = [];

  for (const group of groups) {
    const firstRow = group[0];
    const validationError = validateHeaderConsistency(group);

    // Last excel row in this group = max of the calc row excelRow plus any
    // scale rows attached (which appear after their calc row in the Excel).
    const allExcelRows = group.flatMap((g) => {
      const baseRow = g.excelRow;
      // Scale rows aren't tracked individually after attach, but their
      // numeric positions are right after baseRow. For display we use
      // the calc row's excelRow as the anchor.
      return [baseRow];
    });
    const firstExcelRow = Math.min(...allExcelRows);
    const lastExcelRow = Math.max(...allExcelRows);

    const contract: Contract = {
      description: firstRow.description,
      firstExcelRow,
      lastExcelRow,
      header: firstRow.header,
      rows: group.map((g) => g.gridRow!),
      calcLevel: 'contract',
      approvalStatus: 'New',
    };

    results.push({
      contract,
      headerValidationError: validationError,
    });
  }

  return results;
}

function validateHeaderConsistency(group: { excelRow: number; header: ContractHeader }[]): string | undefined {
  if (group.length <= 1) return undefined;

  const first = group[0].header;
  const fieldsToCheck: (keyof ContractHeader)[] = [
    'commitmentType',
    'startDate',
    'endDate',
    'sourceData',
    'calculationFrequency',
    'group',
    'contractSubgroup',
    'origin',
  ];

  const mismatches: string[] = [];
  for (let i = 1; i < group.length; i++) {
    for (const field of fieldsToCheck) {
      if (first[field] !== group[i].header[field]) {
        mismatches.push(
          `Row ${group[i].excelRow} has ${field}="${group[i].header[field]}" but row ${group[0].excelRow} has "${first[field]}"`
        );
      }
    }
  }

  if (mismatches.length === 0) return undefined;
  return (
    `General Tab data mismatch in contract "${first.description}". ` +
    `All rows of a contract must share identical General Tab fields. Mismatches:\n  - ` +
    mismatches.join('\n  - ')
  );
}

function excelSerialToDate(serial: number): Date {
  const utcDays = serial - 25569;
  const utcMillis = utcDays * 86400 * 1000;
  const date = new Date(utcMillis);
  return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function normalize(s: string): string {
  return s.toLowerCase().replace(/[\s\u2009\u200B\u00A0]/g, '');
}

function parseAttributeName(raw: string): { salesOrg: string; customerNumber: string } {
  const result = { salesOrg: '', customerNumber: '' };
  if (!raw) return result;
  for (const part of raw.split('/')) {
    const trimmed = part.trim();
    if (/sales\s*org/i.test(trimmed)) {
      result.salesOrg = trimmed.split('-').slice(-1)[0].trim();
    } else if (/customer\s*no/i.test(trimmed)) {
      result.customerNumber = trimmed.split('-').slice(-1)[0].trim();
    }
  }
  return result;
}

function formatDateObj(d: Date): string {
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${mm}/${dd}/${yyyy}`;
}
