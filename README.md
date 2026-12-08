# beans

**Refried Index**: a leaderboard for canned refried beans, ranked by a weighted 1–5 taste score. Fiesta theme, plus a dancing bean.

![Desktop](docs/design/fiesta-desktop.png)

## Run it

It's one static file with no build step. Open `index.html` in a browser, or serve the folder:

```sh
python3 -m http.server 8000   # → http://localhost:8000
```

## Current standings

| # | Can | Bean flavor (3×) | Seasoning (2×) | Texture (2×) | Finish (2×) | Doctorability (1×) | Score |
|---|---|---|---|---|---|---|---|
| 1 | H-E-B Texas Style Refried Charro Beans | 4 | 5 | 5 | 5 | — | **4.67** |
| 2 | Amy's Organic Traditional Refried Beans | 3 | 2 | 2 | 3 | 4 | **2.70** |

Score = Σ(score × weight) ÷ Σ(weights of scored categories). A blank category counts as not scored; it doesn't count as zero.

## Layout

| Path | What |
|---|---|
| `index.html` | The whole app: HTML, CSS, JS, and the inline bean loader |
| `assets/bean-spinner.svg` | Standalone dancing-bean loader (CSS-animated SVG, about 3 KB) |
| `docs/design/` | Screenshots of the chosen Fiesta design and the bean preview |
| `docs/design/variants/` | The five UX directions explored before picking Fiesta |
| `CLAUDE.md` | Context and open work for picking this up in Claude Code |
