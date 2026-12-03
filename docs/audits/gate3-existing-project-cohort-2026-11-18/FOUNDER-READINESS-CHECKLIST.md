# Founder readiness checklist: the two remaining cohort projects

Qualification runs only on disposable databases from local copies of real files. Nothing is uploaded to
production. For each project, provide what is listed below. Then say which project is which.

## 1. A new complete project (a finished job)

- [ ] **Project name and folder** of the original files (not a production upload).
- [ ] **The executed contract**, plus every amendment, in the order they govern.
- [ ] **The rate schedule:**
  - the page range of each price sheet or exhibit (the "guidance" range);
  - a native PDF if one exists, since OCR rates stay review-required.
- [ ] **Every invoice** for the job, final invoice included.
- [ ] **The ticket or transaction export** for the whole job, and which file is authoritative if there are
  versions.
- [ ] **Expected values** you can confirm from the documents. These become the frozen expectation:
  - contract and effective dates, end date, and owner and contractor names;
  - the governing rates, with item, unit and rate;
  - each invoice's number, date, total and period;
  - the ticket count and total quantity.
- [ ] **The required document families** for "complete": contract, rate schedule, invoices, ticket export.
  Name anything else, such as permits or a closeout.
- [ ] **Known gaps:** any document you know is missing, scanned, or superseded.

## 2. A new ongoing / incremental project (a job still in progress)

- [ ] **Project name and folder.**
- [ ] **The starting set:** the contract, the rate schedule and its page range, the first invoice or invoices,
  and the first ticket export.
- [ ] **At least one later arrival**, a document that came after the start, such as a new invoice.
- [ ] **A replaced source file for the same document:** a corrected or re-scanned version of a document
  already in the set. This is the one lifecycle case not yet tested.
- [ ] **A superseding document if one exists**, such as an amendment that changes rates. Say which rates it
  changes.
- [ ] **Expected values at each step:** what should be governing after the start, after the arrival, and
  after the replacement.
- [ ] **Order and dates** of the arrivals, as they happened.

## Already decided for both projects (no action needed)

- [ ] OCR rates stay `review_required` until a person confirms them.
- [ ] `current_amount_due` is served only when it is explicit on the invoice.
- [ ] Duplicate uploads of the same bytes contribute nothing.

## Decisions needed before contract facts can count (defect D1 in `REPORT.md`)

- [ ] **Positional contract dates:** may a positional date rule such as `date_ordinal_2` ever verify
  `effective_date` or `expiration_date`? The recommendation is no: require a label-bound date that parses
  as a calendar date.
- [ ] **Party names:** must they be label-bound, so that headings like "Billing Address" are rejected?
- [ ] **Clause excerpts (insurance, bonding):** should these be diagnostic until a section-bound rule exists?

## Also needed for the existing Golden project

- [ ] **Restore the Golden transaction workbook** `ticket_query_20260404_191302.xlsx`
  (sha256 `86cb49a0…`, 5,063 data rows). It is no longer in the corpus folder.
