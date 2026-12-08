# CLAUDE.md: Refried Index

This repo is a handover from a Claude chat session. The goal is to refine the app and publish it on GitHub Pages.

## What it is

A personal taste-test tracker for canned refried beans. Steven scores each can 1–5 across a few weighted categories, and the page ranks the cans. He mostly uses it on his phone in the kitchen, often mid-burrito, so the mobile flow matters as much as desktop.

## Hard constraints

- **One static `index.html`, no build step.** It must deploy to GH Pages as-is. The only external request is Google Fonts.
- **No backend.** Data lives in `localStorage` under key `refried-index-v2`. JSON export and import move data between devices.
- **Keep the Fiesta theme** (papel picado header, lotería-card podium, Talavera accents, Alfa Slab One + Karla). This direction was picked from five alternatives (see `docs/design/variants/`), so don't drift toward a generic dashboard look.
- **Keep the dancing bean.** He's used for the import/export overlay ("Refrying…") and for the empty state. The inline copy is in `<template id="beanTpl">`, and the standalone file is `assets/bean-spinner.svg`. The owner calls him "perfect", so don't redesign him.
- Desktop (above 800px) shows an editable table. Mobile (800px and below) shows a card list, a full-screen scoring sheet, and a fixed "Add a can" button.
- Respect `prefers-reduced-motion`.

## Scoring model

Defined in `CATS` in `index.html`:

| key | Label | Weight | Meaning |
|---|---|---|---|
| `flavor` | Bean flavor | 3 | Does it taste like beans (vs. bland, pasty, sweet) |
| `seasoning` | Seasoning | 2 | Salt, spice, sweetness, aromatics in balance |
| `texture` | Texture | 2 | Creamy and spreadable vs. gritty, gummy, runny |
| `finish` | Finish | 2 | Clean vs. tinny or metallic aftertaste |
| `doctor` | Doctorability | 1 | How much add-ins help. **Blank = didn't need any**, which is not a penalty |

- Weighted score = Σ(score × weight) ÷ Σ(weights of *scored* categories). Blanks are excluded.
- The owner deliberately cut this down from 11 categories ("too over-engineered"). Don't add categories back without asking.
- Weights are editable on the Weights tab (0–5 sliders).

Recorded can facts, which don't feed the score: brand, product, bean type, fat type, sodium (mg/serving), serving (g), ingredient count, net weight (oz), price, store, date, notes. Price per oz is computed.

## Seed data

`SEED_ROWS` in `index.html` holds the two real ratings. They load only when `localStorage` is empty.

| Can | flavor | seasoning | texture | finish | doctor | Score | Notes |
|---|---|---|---|---|---|---|---|
| H-E-B Texas Style Refried Charro Beans | 4 | 5 | 5 | 5 | — | 4.67 | "OMG fantastic." No doctoring needed. 630 mg sodium |
| Amy's Organic Traditional Refried Beans | 3 | 2 | 2 | 3 | 4 | 2.70 | Kinda sweet, gummy. Oat milk + seasonings help |

Prices are unknown for both cans, so "best $/oz" currently shows "–".

## Known issues and suggested next steps

Rough priority order:

1. **Deploy to GitHub Pages** from `main`, root. The owner wants it published, and `main` has been left untouched on purpose.
2. **Import replaces every row.** Make it merge by `id`, or ask whether to replace or merge. This is the biggest data-loss risk.
3. **Mobile footer collides with the fixed "Add a can" button** (see `docs/design/fiesta-mobile.png`). Add bottom padding about the height of the button plus the safe-area inset.
4. **Desktop table truncation:** the Net oz column cuts "15.4" down to "15.", and the Fat select cuts off "Vegetable oil". Widen those columns or shorten the option labels.
5. **Faster rating flow.** The owner's real workflow is snap a photo of the can, then give five numbers. Ideas: a "quick rate" mode that shows just the five pips, defaults to today's date, and leaves facts optional.
6. **Persistence across devices.** It's localStorage-only today. If shared or synced data is wanted, propose an option (a gist, or a JSON file in the repo committed by the user) before building it.
7. Optional: a sodium badge or flag, since 630 vs. 450 mg came up.

## Verifying changes

There are no tests. Check changes visually:

- Load in a headless browser at 1400×900 and at 390×844 (mobile emulation). There should be **zero console errors** and `document.documentElement.scrollWidth` should equal the viewport width (no horizontal scroll).
- With empty `localStorage`, the podium should show H-E-B as El Campeón at 4.67.
- Tapping a card on mobile should open the sheet, and scoring there should update the header score live.
