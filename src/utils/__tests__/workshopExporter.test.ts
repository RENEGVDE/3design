import { describe, it, expect } from 'vitest';
import { generateNestingSheetsDxf, type NestingSheetData } from '../workshopExporter';

describe('workshopExporter DXF generation', () => {
  const sampleSheets: NestingSheetData[] = [
    {
      totalW: 2800,
      totalH: 2070,
      trimMm: 15,
      placedPanels: [
        {
          x: 15,
          y: 15,
          w: 720,
          h: 560,
          partName: 'Laterală Stânga Șifonier',
          cabinet: 'Corp Bază 60'
        },
        {
          x: 740,
          y: 15,
          w: 600,
          h: 560,
          partName: 'Poliță Mijloc',
          cabinet: 'Corp Bază 60'
        }
      ]
    },
    {
      totalW: 2800,
      totalH: 2070,
      trimMm: 15,
      placedPanels: [
        {
          x: 15,
          y: 15,
          w: 800,
          h: 400,
          partName: 'Fațadă Sertar',
          cabinet: 'Corp Sertare'
        }
      ]
    }
  ];

  it('produces valid AutoCAD DXF structure with millimeter units and EOF marker', () => {
    const dxf = generateNestingSheetsDxf(sampleSheets);
    expect(dxf).toContain('SECTION\n2\nHEADER');
    expect(dxf).toContain('$INSUNITS\n70\n4');
    expect(dxf).toContain('SECTION\n2\nENTITIES');
    expect(dxf.trim().endsWith('EOF')).toBe(true);
  });

  it('creates separate layers for sheet outlines, trim margins, panels, and labels', () => {
    const dxf = generateNestingSheetsDxf(sampleSheets);
    expect(dxf).toContain('8\nSHEET_OUTLINE');
    expect(dxf).toContain('8\nTRIM_MARGIN');
    expect(dxf).toContain('8\nPANELS');
    expect(dxf).toContain('8\nLABELS');
    expect(dxf).toContain('SHEET 1 (2800 x 2070 mm | 2 panels)');
    expect(dxf).toContain('SHEET 2 (2800 x 2070 mm | 1 panels)');
  });

  it('sanitizes Romanian diacritics to pure ASCII for legacy CNC/AutoCAD compatibility', () => {
    const dxf = generateNestingSheetsDxf(sampleSheets);
    expect(dxf).toContain('1. Laterala Stanga Sifonier (720x560)');
    expect(dxf).toContain('2. Polita Mijloc (600x560)');
    expect(dxf).toContain('1. Fatada Sertar (800x400)');
    // Verify pure printable ASCII + newlines
    expect(/^[\x20-\x7E\n]+$/.test(dxf)).toBe(true);
  });
});
