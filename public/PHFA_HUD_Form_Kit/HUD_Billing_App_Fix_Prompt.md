# Prompt: Make the Counseling App's HUD Billing Export Match PHFA's Format

## Goal
- Our counseling app exports the monthly PHFA HUD billing package (PAR, CML, CAL, TAL, INV)
- PHFA expects the exact PHFA workbooks we submitted for October 2026 (attached)
- The current export builds plain tables from scratch, so layout, cell positions, vocabulary, file names and totals don't match
- Rebuild the export so each file is the PHFA workbook with our data written into the right cells

## Core approach
- Use the October 2026 files as templates; do not generate workbooks from scratch
  - Copy each template, clear the data cells listed below, write the new month's values
  - Keep PHFA's headers, instructions, merged cells, column widths, print setup, formulas and sheet names untouched
- Write numbers as numbers, dates as real Excel dates, times as real Excel times (never text strings)
- Write dates with no time part and no timezone conversion
  - October's files show artifacts like 10/30/2026 9:00 PM where 10/31/2026 was meant; this must not happen
- Let the templates' formulas do every total; never hard-code totals

## Templates (from the attached PHFA_HUD_Form_Kit)
- Blank copies of October's PHFA forms, data cleared, everything else kept
  - `INV_TEMPLATE.xlsx` → invoice (sheet "Sheet1")
  - `PAR_TEMPLATE.xlsx` → PAR (sheet "Sheet1"); same layout for every employee
  - `CML_TEMPLATE.xlsx` → CML (sheet "Case Management Log")
  - `CAL_TEMPLATE.xlsx` → CAL (sheet "Sheet 1")
  - `TAL_TEMPLATE.xlsx` → TAL (sheet "Training Activity Log")
- Bundle these with the app and load them at export time
- If your Excel library drops pictures on load, re-insert the logo using the logo files and placement table in `HUD_Form_Style_Spec.md`

## Look and feel (must match PHFA's forms)
- Colors, fonts, borders, logo and print setup come from the templates; don't restyle anything
- Do not add fills, fonts or header colors of your own
  - Remove the lavender #E8E8FF header row the current CML export adds
- When inserting rows (CML, CAL, TAL with more lines than the template holds)
  - Copy the style of the row above: borders, font, number format, fill
  - Keep the orange #FFC000 total row below the new rows
- Write values only into white entry cells; never into gray #D8D8D8 or orange #FFC000 cells
- Logo on every form: PHFA logo, anchored to one cell, at the exact size in the spec
  - PAR, CML, CAL, TAL use `PHFA_logo_forms.png`; INV uses `PHFA_logo_invoice.png`
- Print setup: PAR, CAL, TAL landscape; CML and INV portrait
- Full color and placement reference: `HUD_Form_Style_Spec.md`

## File names
- Date stamp = last day of the month as YYYYMMDD (November 2026 → `20261130`)
- Per-employee files use the PHFA employee number, not the last name
  - `101_{EmpNo}_HUD_{YYYYMMDD}PAR.xlsx`
  - `101_{EmpNo}_HUD_{YYYYMMDD}CML.xlsx`
- Agency-wide files
  - `101_HUD_{YYYYMMDD}CAL.xlsx`
  - `101_HUD_{YYYYMMDD}TAL.xlsx`
  - `101_HUD_INV_{YYYYMMDD}.xlsx`
- Current wrong pattern to retire: `101_Lawson_HUD_11302026PAR.xlsx`

## Employee settings (store in app config)
| Emp # | Name | Invoice name code | Title | Base $/hr | Fringe $/hr |
|---|---|---|---|---|---|
| 38 | Daniel Bernabie (invoice: "Dan Bernabie") | HPF2JH | Housing Counselor | 25.00 | 2.09 |
| 40 | Zabriawn Smith | 8I53FV | Executive Director | 33.65 | 2.81 |
| 44 | Andrusa Lawson | NBU6P0 | Housing Counselor | 25.00 | 2.09 |

- Also store a pay-rate effective date per employee (written to the PAR)
- Make this table editable so new staff and rate changes don't need code changes

## PAR — Personnel Activity Report (one per employee)
- Header cells
  - W10 = period date (last day of month)
  - W12 = employee #
  - H14 = employee name
  - W14 = employee title
  - AG13 = base rate; AP13 = fringe rate
  - AG14 = pay-rate effective date
- Day columns: O = day 1 through AS = day 31 (column number = 14 + day); AT holds total formulas
  - Current export uses B–AF for days; that is wrong
- Write hours (in .25 increments) only into these category rows

| Row | Category | Source in app |
|---|---|---|
| 21 | Processing – Intake and follow-up | CML minutes for that day ÷ 60 |
| 34 | Processing – Billing | billing/invoice prep time |
| 40 | Supervision | staff oversight time |
| 42 | Management | review/audit time |
| 46 | Counseling | CAL minutes for that day ÷ 60 (all of it) |
| 52 | Group Education | workshop prep/presenting |
| 64 | Training/Certification | TAL rows with Type of Cost "T" |
| 80 | Marketing/Outreach | TAL rows with Type of Cost "M" |
| 98 | Individual counseling (non-PHFA) | Section 4 time |
| 99 | Group counseling (non-PHFA) | Section 4 time |
| 100 | Case Management Activity (non-PHFA) | Section 4 time |
| 101 | Housing Intake/Admin Duties | Section 4 time |
| 102 | Diversion Court Attendance | court appearances/representation |
| 103 | Agency Specific Activity/Prof Development | Section 4 time |
| 104 | Paid Time Off/Holiday | PTO and holidays (e.g., Thanksgiving) |
| 105 | Other Training | non-PHFA training |

- Do not write into subcategory rows (22–33, 35–39, 41, 43–44, 47–50, 53–57, 65–73, 81–87)
- Do not overwrite formula rows 58, 74, 88, 106, 109 or column AT
- Section 4 must be broken into rows 98–105; retire the single "Non-HUD Billable Hours" row
- Stop splitting CAL time between Intake and Counseling; Counseling (row 46) = full CAL time

## CML — Case Management Activity Log (one per employee)
- C10 = employee name; C12 = period date
- C18 header = "Description of Activity" (October's file has a stray "3" there)
- Data from row 19 down
  - A = date
  - B = staff name
  - C = activity description, then "; RX: " and the RX case number
    - Example: `upload documents, Update counseling app, update log, correspondence between lender and client; RX: 4263939`
    - Do not put client names in this column (current export does)
  - D = minutes, multiples of 15
- Total row: "Total Case Management Activity Hours" with `=SUM(D19:Dn)/60`
  - Template holds rows 19–48 with the total at row 49; insert rows when needed and extend the formula range
- Produce a CML for every employee who has a PAR, even if empty

## CAL — Counseling Activity Log (agency-wide)
- D9 = period date
- Staff block, rows 14–18: A = staff name, D = staff title, one line per counselor appearing in the log
- Data from row 24 down
  - A = date
  - B = RX case # as a number
  - C = counselor
  - D = client first name; E = client last name
  - F = counseling type, using PHFA's wording: "Face to face" or "Tele" (not "In-Person")
  - G = case status, using PHFA's wording: "In progress" (not "Under Progress"); map other RX statuses the same way
  - H = minutes, multiples of 15
- Total: `=(SUM(H24:Hn)/60)` in the H cell of the total row
  - Template holds rows 24–50 with the total at H55; November has 45 lines, so insert rows and extend the formula
- Pull counseling type from the session record; don't default every row to one type

## TAL — Training Activity Log (agency-wide)
- E13 = period date
- Data from row 19 down
  - A = date
  - B = start time (real time value, h:mm AM/PM)
  - C = PHFA staff number (currently blank)
  - D = staff name
  - E = description of activity
  - F = "Marketing and outreach" or "Training" (not "Marketing")
  - G = "M" or "T"; never blank
  - H = duration in hours (.25, .50, .75, 1, …)
- Total: `=SUM(H19:Hn)` in H of the "Total Training Activity" row
  - Template holds rows 19–42 with the total at row 43; insert rows and extend when needed
- Court appearances are not training
  - Keep them off the TAL; they go to PAR row 102 (Diversion Court Attendance)

## INV — HUD Monthly Invoice
- G14 = period date; G16 = authorized name ("Zabriawn Smith")
- Employee rows 26–35, sorted by employee #
  - C = emp #
  - D = name, spaces, then name code (e.g., `Dan Bernabie                            HPF2JH`)
  - H = base rate; I = fringe rate
  - J = that employee's PAR Sections 1 + 2 + 3 hours (PAR AT58 + AT74 + AT88)
    - Current export uses CAL hours only; that is wrong
  - Include every employee with any Section 1–3 hours (current export left out Smith's marketing hours)
- K41/K42 = hotel / registration costs for national certification, if any
- I50 = 0.10 (de minimis indirect rate); keep K50 formula
- Leave formulas in K26:L35, row 36, K43, K54 and H58 as they are

## Validation before export (block export and show errors if any fail)
- PAR row 46, per employee per day = that counselor's CAL minutes that day ÷ 60
- PAR row 21, per employee per day = that employee's CML minutes that day ÷ 60
- PAR row 80 = TAL "M" hours by person and day; PAR row 64 = TAL "T" hours by person and day
- INV hours per employee = PAR AT58 + AT74 + AT88
- Every date falls inside the period month
- Warn (don't block) on
  - any hours on a Saturday or Sunday
  - any day where an employee's PAR total exceeds 8 hours
  - CAL/CML minutes not in 15-minute steps; PAR/TAL hours not in .25 steps
  - blank Type of Cost, blank staff #, blank start time on the TAL
- Show a one-screen summary per employee: Sections 1–4 totals, invoice hours, salary cost, total cost, indirect, grand total

## Known November 2026 problems this should catch
- Lawson: PAR Counseling 56 hrs vs CAL 88 hrs; extra 4 counseling hrs on 11/20 with no CAL entry; a CAL session dated Sunday 11/01
- Bernabie: PAR Counseling 11 hrs vs CAL 9 hrs (extra 2 hrs on 11/23); two court appearances on 11/18 and 11/19 logged as "Training" with no cost type
- Smith: 3 marketing hours on the PAR but missing from the invoice
- Invoice: 88 / 9 hrs (CAL only) vs PAR Sections 1–3 of 100 / 21 / 3; no indirect cost line

## Done when
- Each November file, opened beside the matching October file, looks identical except for the data: same logo, colors, borders, fonts and print layout
- All validation checks pass
- Regenerated November package matches the October naming and file set
