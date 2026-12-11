# PHFA HUD Billing Forms: Colors, Fonts and Logo Spec

Pulled from HOI's October 2026 PHFA submission. The blank files in `templates/` already carry everything below; this spec exists for checking output or rebuilding by hand.

## What's in this kit
- `templates/PAR_TEMPLATE.xlsx`, `CML_TEMPLATE.xlsx`, `CAL_TEMPLATE.xlsx`, `TAL_TEMPLATE.xlsx`, `INV_TEMPLATE.xlsx`
  - October's PHFA forms with HOI's data cleared
  - Logo, fills, borders, fonts, merged cells, formulas and print setup kept
- `logos/PHFA_logo_forms.png`: 1185 × 270 px, transparent PNG (used on PAR, CML, CAL, TAL)
- `logos/PHFA_logo_invoice.png`: 1108 × 170 px, transparent PNG (used on INV only)

## Color palette
| Hex | Name | Role |
|---|---|---|
| #D8D8D8 | Light gray | Headers, labels, cells not to fill in (PHFA's "highlighted, do not enter") |
| #FFC000 | Orange/gold | Total cells (formulas) |
| #D6E3BC | Pale green | Agency-customizable Section 4 labels (PAR) |
| #92D050 | Green | Customizable NICRA lines (INV) |
| #FFFF00 | Yellow | Time key values on the PAR (.25 / .50 / .75 / 1.00) |
| #BFBFBF | Mid gray | TAL column header row |
| #FF0000 | Red text | "Send to: hudbilling@phfa.org" and "Other – prior approval required" lines |
| #333333 | Dark gray text | One stray cell on the October CAL (B40); not part of the design |
| Black | Thin borders | Gridded tables on every form |

## Where each color goes

### PAR
- Gray #D8D8D8
  - Header rows 18–19 and 96–97 (Type/Activity, Day of Month)
  - Column B on every activity row
  - Subcategory rows (22–33, 35–39, 41, 43–44, 47–50, 53–57, 65–73, 81–87): label and day cells O:AT shaded, meaning no entry
  - Activity title rows 45, 51, 63, 79
  - Section total rows 58, 74, 88, 106 (B:C and O:AT)
  - Key labels AM10:AN11, AQ10:AR11
- Orange #FFC000
  - Column AT (row totals) on category rows 21, 34, 40, 42, 46, 52, 64, 80, 98–105
  - Row 109, TOTAL EMPLOYEE HOURS (B and O:AT)
- Pale green #D6E3BC: C98:C105 (Section 4 category labels)
- Yellow #FFFF00: AP10, AS10, AP11, AS11
- Red text: B9, D73, D87
- Day-entry cells on category rows stay white (no fill)
- Two white cells (AH103, U105) are a quirk in PHFA's file; ignore

### CML
- Gray: A3 (title) and A18:D18 (column headers)
- Orange: total row (A and D, row 49 in the template)

### CAL
- Gray: A3 (title), A13 and D13 (staff block headers), A22:H23 (column header rows)
- Orange: total row (A55 and H55)

### TAL
- Gray #D8D8D8: A6 (title)
- Mid gray #BFBFBF: A18:H18 (column headers)
- Orange: total row (A43:F43 and H43)

### INV
- Gray: B5:M5 title band, B25:M25 column headers, columns B and M down the Section 1, 3 and 4 frames, H36:J36
- Orange
  - B18, B19 (certification statement), B21 (instructions)
  - K26:L36 (salary and total cost formulas)
  - K43, K48:K54 (training and indirect totals)
  - B58 and H58 (TOTAL ACTUAL COST FOR MONTH)
- Green #92D050: K51 and B53 (other-NICRA lines)
- Red text: B8

## Fonts
- PAR: Calibri 11; bold for labels and section headers; Calibri 9 for subcategory text; Calibri 14 bold for titles
- CML: Calibri 11; Calibri 12–14 bold for title and headers
- CAL: Arial 12 for log entries; Calibri 12–16 for headers
- TAL: Calibri 11 for entries; Calibri 10 for the column guide at the bottom
- INV: Calibri 11–12; bold labels; Calibri 14 for the title
- PHFA address block in the top right is a small Calibri 8 bold text cell, not an image

## Logo placement
Each logo is a picture anchored to one cell (it moves with the cell, not stretched across a range). Match these display sizes exactly. PHFA's own forms stretch the logo wider than its native shape on the PAR, CML, CAL and TAL, so copying their sizes keeps the forms looking like theirs.

| Form | Image file | Anchor cell | Width × height (in) | Width × height (px @96 dpi) | EMU (cx × cy) |
|---|---|---|---|---|---|
| PAR | PHFA_logo_forms.png | B1 (+1 px right) | 5.81 × 0.77 | 558 × 74 | 5314950 × 704850 |
| CML | PHFA_logo_forms.png | A1 | 4.28 × 0.81 | 411 × 78 | 3914775 × 742950 |
| CAL | PHFA_logo_forms.png | A1 | 3.62 × 0.70 | 348 × 67 | 3314700 × 638175 |
| TAL | PHFA_logo_forms.png | A1 | 4.23 × 0.81 | 406 × 78 | 3867150 × 742950 |
| INV | PHFA_logo_invoice.png | B1 | 5.02 × 0.78 | 482 × 75 | 4591050 × 714375 |

## Current November export vs PHFA
- No logo on any file
- No fills at all, except a lavender #E8E8FF header row on the CMLs that PHFA's forms don't use
- No borders (PHFA forms have 89–2,813 bordered cells each)
- No orange total cells; totals are typed-in numbers instead of formulas
- No gray "do not enter" shading, green customizable labels or yellow key
- No red "Send to" line
- Fonts default to Calibri 11 throughout; CAL entries should be Arial 12
- Pages print portrait with fit-to-width; PHFA's PAR, CAL and TAL print landscape
