import { jsPDF } from 'jspdf';

export interface NestingPlacedPanel {
  x: number;
  y: number;
  w: number;
  h: number;
  partName?: string;
  cabinet?: string;
  edgeBanding?: string;
  grain?: string;
  rotated?: boolean;
}

export interface NestingSheetData {
  totalW?: number;
  totalH?: number;
  width?: number;
  height?: number;
  trimMm?: number;
  trim?: number;
  kerfMm?: number;
  kerf?: number;
  efficiency?: number;
  placedPanels: NestingPlacedPanel[];
}

export interface WorkshopPdfPayload {
  lang: string;
  projectTitle?: string;
  screenshotUrl?: string | null;
  stats: {
    totalParts: number;
    carcassSqM: string;
    facadeSqM: string;
    totalSqM: string;
    edgeMeters: number;
    estimatedSheets: number;
    hingesCount: number;
    slidesCount: number;
    handlesCount: number;
    totalCost: number;
  };
  currency: string;
  parts: Array<{
    cabinet?: string;
    partName?: string;
    lengthMm: number;
    widthMm: number;
    thicknessMm?: number;
    qty?: number;
    material?: string;
    edgeBanding?: string;
  }>;
  nestingSheets: NestingSheetData[];
  nestingSheetDataUrls?: string[];
  blueprintDataUrl?: string | null;
}

function dxfRect(
  layer: string,
  x: number,
  y: number,
  w: number,
  h: number,
  colorCode?: number
): string {
  const colorLine = colorCode !== undefined ? `62\n${colorCode}\n` : '';
  const x2 = x + w;
  const y2 = y + h;
  return [
    '0',
    'LWPOLYLINE',
    '8',
    layer,
    ...(colorLine ? ['62', String(colorCode)] : []),
    '90',
    '4',
    '70',
    '1',
    '10',
    x.toFixed(2),
    '20',
    y.toFixed(2),
    '10',
    x2.toFixed(2),
    '20',
    y.toFixed(2),
    '10',
    x2.toFixed(2),
    '20',
    y2.toFixed(2),
    '10',
    x.toFixed(2),
    '20',
    y2.toFixed(2)
  ].join('\n');
}

function sanitizeDxfText(text: string): string {
  return (text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function dxfText(
  layer: string,
  x: number,
  y: number,
  height: number,
  text: string,
  colorCode?: number
): string {
  const safe = sanitizeDxfText(text);
  return [
    '0',
    'TEXT',
    '8',
    layer,
    ...(colorCode !== undefined ? ['62', String(colorCode)] : []),
    '10',
    x.toFixed(2),
    '20',
    y.toFixed(2),
    '40',
    height.toFixed(2),
    '1',
    safe
  ].join('\n');
}

/**
 * Generates an AutoCAD R2000-compatible ASCII DXF file containing one or all 2D cutting nesting sheets
 * (with separate layers for SHEET_OUTLINE, TRIM_MARGIN, PANELS, and LABELS in millimeter coordinates).
 */
export function generateNestingSheetsDxf(sheets: NestingSheetData[]): string {
  const entities: string[] = [];
  const SHEET_SPACING_Y = 300; // 300 mm vertical gap between stacked sheets
  let offsetY = 0;

  sheets.forEach((sheet, sIdx) => {
    const sheetW = sheet.totalW || sheet.width || 2800;
    const sheetH = sheet.totalH || sheet.height || 2070;
    const trim = sheet.trimMm || sheet.trim || 15;

    // Sheet outer boundary (white/grey)
    entities.push(dxfRect('SHEET_OUTLINE', 0, offsetY, sheetW, sheetH, 7));

    // Trim margin border (red)
    entities.push(
      dxfRect('TRIM_MARGIN', trim, offsetY + trim, sheetW - trim * 2, sheetH - trim * 2, 1)
    );

    // Sheet title
    entities.push(
      dxfText(
        'LABELS',
        0,
        offsetY + sheetH + 45,
        36,
        `SHEET ${sIdx + 1} (${sheetW} x ${sheetH} mm | ${sheet.placedPanels.length} panels)`,
        5
      )
    );

    // Individual placed panels (flip Y relative to sheet top so DXF Y-up matches workshop view)
    sheet.placedPanels.forEach((p, pIdx) => {
      const px = p.x;
      const py = offsetY + (sheetH - p.y - p.h);
      entities.push(dxfRect('PANELS', px, py, p.w, p.h, 4));

      const labelHeight = Math.max(12, Math.min(28, Math.min(p.w, p.h) * 0.14));
      const labelText = `${pIdx + 1}. ${p.partName || 'Panel'} (${p.w}x${p.h})`;
      entities.push(
        dxfText('LABELS', px + 10, py + p.h / 2 - labelHeight / 2, labelHeight, labelText, 2)
      );
    });

    offsetY += sheetH + SHEET_SPACING_Y;
  });

  return [
    '0',
    'SECTION',
    '2',
    'HEADER',
    '9',
    '$INSUNITS',
    '70',
    '4', // Millimeters
    '0',
    'ENDSEC',
    '0',
    'SECTION',
    '2',
    'ENTITIES',
    ...entities,
    '0',
    'ENDSEC',
    '0',
    'EOF'
  ].join('\n');
}

export function triggerTextDownload(content: string, filename: string, mimeType = 'text/plain;charset=utf-8') {
  if (typeof window === 'undefined') return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Generates and downloads a multi-page A4 workshop PDF report directly in the browser
 * without opening a print dialog.
 */
export function exportWorkshopReportPdf(payload: WorkshopPdfPayload): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 14;
  const contentW = pageW - margin * 2;
  const isRo = payload.lang === 'ro';

  const cleanText = (s: string) => sanitizeDxfText(s);

  // Header Banner
  doc.setFillColor(15, 87, 115);
  doc.rect(0, 0, pageW, 24, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(
    cleanText(
      payload.projectTitle ||
        (isRo ? 'Fisa Tehnica & Raport Fabricatie CAD' : 'CAD Workshop & Manufacturing Report')
    ),
    margin,
    11
  );
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(
    cleanText(`Generat: ${new Date().toLocaleString('ro-RO')} | 3design CAD Studio`),
    margin,
    18
  );

  let y = 32;

  // Optional 3D Render Preview + Summary Side-by-Side
  if (payload.screenshotUrl && payload.screenshotUrl.startsWith('data:image/')) {
    try {
      const imgType = payload.screenshotUrl.includes('image/png') ? 'PNG' : 'JPEG';
      doc.addImage(payload.screenshotUrl, imgType, margin, y, 86, 52);
    } catch {
      // Skip if image fails
    }
  }

  const summaryX = payload.screenshotUrl ? margin + 92 : margin;
  doc.setTextColor(20, 23, 28);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(cleanText(isRo ? 'Sumar Materiale & Feronerie' : 'Material & Hardware Summary'), summaryX, y + 4);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  const summaryLines = [
    `${isRo ? 'Total piese debitate' : 'Total cut panels'}: ${payload.stats.totalParts} buc`,
    `${isRo ? 'Suprafata carcasa (PAL)' : 'Carcass area'}: ${payload.stats.carcassSqM} m2`,
    `${isRo ? 'Suprafata fatade' : 'Facade area'}: ${payload.stats.facadeSqM} m2`,
    `${isRo ? 'Total material' : 'Total board area'}: ${payload.stats.totalSqM} m2 (~${payload.stats.estimatedSheets} placi)`,
    `${isRo ? 'Canturi ABS' : 'Edge banding'}: ~${payload.stats.edgeMeters} ml`,
    `${isRo ? 'Balamale' : 'Hinges'}: ${payload.stats.hingesCount} | ${isRo ? 'Glisiere' : 'Slides'}: ${payload.stats.slidesCount} | ${isRo ? 'Manere' : 'Handles'}: ${payload.stats.handlesCount}`,
    `${isRo ? 'Total estimativ' : 'Estimated total'}: ${payload.stats.totalCost.toLocaleString('en-US')} ${payload.currency}`
  ];
  summaryLines.forEach((line, idx) => {
    doc.text(cleanText(line), summaryX, y + 12 + idx * 6);
  });

  y += 60;

  // BOM Cutting List Table
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 87, 115);
  doc.text(cleanText(isRo ? 'Lista Detaliata Debitare Panouri (mm)' : 'Detailed Panel Cutting List (mm)'), margin, y);
  y += 5;

  const colX = [margin, margin + 36, margin + 88, margin + 114, margin + 128, margin + 148];
  const drawTableHeader = (topY: number) => {
    doc.setFillColor(238, 242, 247);
    doc.rect(margin, topY, contentW, 7, 'F');
    doc.setTextColor(30, 41, 59);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text('Corp', colX[0] + 1, topY + 4.8);
    doc.text('Piesa', colX[1] + 1, topY + 4.8);
    doc.text('Dim (mm)', colX[2] + 1, topY + 4.8);
    doc.text('Cant.', colX[3] + 1, topY + 4.8);
    doc.text('Material', colX[4] + 1, topY + 4.8);
    doc.text('Cant ABS', colX[5] + 1, topY + 4.8);
  };

  drawTableHeader(y);
  y += 8;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(30, 41, 59);

  for (const part of payload.parts) {
    if (y > pageH - 18) {
      doc.addPage();
      y = 18;
      drawTableHeader(y);
      y += 8;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.8);
    }

    doc.text(cleanText((part.cabinet || '-').slice(0, 20)), colX[0] + 1, y + 3.5);
    doc.text(cleanText((part.partName || '-').slice(0, 28)), colX[1] + 1, y + 3.5);
    doc.text(`${part.lengthMm}x${part.widthMm}x${part.thicknessMm || 18}`, colX[2] + 1, y + 3.5);
    doc.text(`${part.qty || 1}`, colX[3] + 2, y + 3.5);
    doc.text(cleanText((part.material || 'PAL 18').slice(0, 12)), colX[4] + 1, y + 3.5);
    doc.text(cleanText((part.edgeBanding || '-').slice(0, 16)), colX[5] + 1, y + 3.5);

    doc.setDrawColor(226, 232, 240);
    doc.line(margin, y + 5.5, pageW - margin, y + 5.5);
    y += 6.2;
  }

  // Embed 2D Cutting Nesting Sheets on dedicated pages
  (payload.nestingSheetDataUrls || []).forEach((sheetUrl, idx) => {
    if (!sheetUrl || !sheetUrl.startsWith('data:image/')) return;
    doc.addPage();
    doc.setFillColor(15, 87, 115);
    doc.rect(0, 0, pageW, 18, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    const sheetMeta = payload.nestingSheets[idx];
    const wMm = sheetMeta?.totalW || sheetMeta?.width || 2800;
    const hMm = sheetMeta?.totalH || sheetMeta?.height || 2070;
    doc.text(
      cleanText(
        `${isRo ? 'Harta Debitare (Raskroy) - Foaia' : '2D Cutting Sheet'} #${idx + 1} (${wMm} x ${hMm} mm)`
      ),
      margin,
      11.5
    );
    try {
      doc.addImage(sheetUrl, 'PNG', margin, 26, contentW, contentW * 0.66);
    } catch {
      // Skip invalid image
    }
  });

  // Embed Active 2D Panel Blueprint if captured
  if (payload.blueprintDataUrl && payload.blueprintDataUrl.startsWith('data:image/')) {
    doc.addPage();
    doc.setFillColor(15, 87, 115);
    doc.rect(0, 0, pageW, 18, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.text(
      cleanText(isRo ? 'Plansa Tehnica Detaliu Panou (2D CAD)' : '2D Workshop Panel Blueprint'),
      margin,
      11.5
    );
    try {
      doc.addImage(payload.blueprintDataUrl, 'PNG', margin, 26, contentW, contentW * 0.7);
    } catch {
      // Skip invalid image
    }
  }

  doc.save(`raport_fabricatie_cad_${Date.now()}.pdf`);
}
