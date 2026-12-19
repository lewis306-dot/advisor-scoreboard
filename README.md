# Service Advisor Scoreboard (Netlify)

TV scoreboard of service advisors across Lewis Ford, Lewis CDJR and Springdale Ford, month to date: a store strip, advisors ranked by total hours sold (10 per page, rotating every 15 seconds) and category leaders.

**Now:** Muse uploads the Service Top Gun MTD workbook (or board JSON) → the site saves it → TVs refresh themselves.
**Later:** a scheduled Tekion API sync posts the same JSON to the same endpoint, and the board doesn't change.

```
Muse ──POST xlsx/json──▶ /api/ingest ──▶ Netlify Blobs "advisor-scoreboard/latest"
                                                          │
TVs: /?key=… ◀── page checks /api/board every 5 min ◀─────┘
```

Same setup as `lfs-tech-board` and `cdjr-tech-board`: its own repo, its own Netlify site, an upload token for Muse and a view key for the TVs.

## What's in here

| Path | What it does |
|---|---|
| `public/index.html` | The board. Loads `/api/board`, checks for new data every 5 minutes, and redraws when it changes. Settings (`PAGE_SECONDS`, `MIN_RO_RANK`, `MIN_RO_LEADER`) are at the top of the script. |
| `public/upload.html` | Browser upload page for Muse or a person: token, workbook or JSON, then the result. |
| `netlify/functions/ingest.mjs` | `POST /api/ingest`. Takes the workbook (raw bytes or multipart field `file`) or board JSON, then parses, checks and saves it: as `latest`, as `months/<YYYY-MM>` and under `history/`. |
| `netlify/functions/board.mjs` | `GET /api/board` returns the latest upload. `GET /api/status` returns when the last upload came in, how old it is, and any warnings. |
| `netlify/lib/handlers.mjs` | The logic behind both endpoints. |
| `netlify/lib/parse-workbook.mjs` | Reads the Service Top Gun workbook's advisor table, with columns found by header name, and the dates from its title lines. |
| `netlify/lib/clean.mjs` | Checks every upload, fills in derived numbers, adds up store totals and keeps only what the board shows. |
| `scripts/parse-local.mjs` | `npm run parse -- path/to/workbook.xlsx` (or a `.json`) shows what the site would read, without uploading it. |
| `samples/board-2026-12.json` | The Dec 1–17, 2026 prototype data in the board JSON shape. |

## Setup

### 1. Deploy to Netlify
This repo deploys to the Netlify project `advisor-scoreboard` (team Lewis Automotive): Project configuration › Build & deploy › Link repository › GitHub › `lewis306-dot/advisor-scoreboard`, branch `main`. Pushes to `main` deploy automatically, and no build command is needed.

### 2. Netlify environment variables
Site configuration › Environment variables (already set on the project):

| Variable | Value |
|---|---|
| `INGEST_TOKEN` | A long random string. Muse sends it with every upload. |
| `BOARD_VIEW_KEY` | TV links need it, and the board and its data won't load without it. |

Redeploy after changing them.

### 3. Point the TVs at the board

```
https://advisor-scoreboard.netlify.app/?key=BOARD_VIEW_KEY
```

One store only: add `&store=LFS`, `&store=LCD` or `&store=SFS`. The store strip, ranking and leaders then cover that store alone.

### iPhone and iPad

The same link works on phones and tablets. Touch screens and narrow or squarish windows get a scrolling layout with every ranked advisor on one list (no page rotation):
- **iPhone:** store cards stacked, each advisor as a card (rank, name, store, hours bar, then ROs · Hrs/RO · CP $/RO · Sales · Text %), leaders in a 2×2 grid.
- **iPad:** the full table; leaders beside it in landscape and below it in portrait. Rotating redraws it.
- In Safari, Share › Add to Home Screen opens it full screen as "Advisor Board".
- `&view=tv` or `&view=mobile` forces a layout (for example, a TV browser that reports itself as a touch screen).

## What Muse sends

**From a browser:** open `https://advisor-scoreboard.netlify.app/upload.html`, enter the upload token, choose the workbook (or paste JSON) and click Upload. The page shows the month, the closed-RO and text dates, the number of advisors, total hours and any warnings.

**Straight to the endpoint:** use either option below. Both need the same token.

**A. The workbook (Service Top Gun MTD)**

```bash
curl -X POST "https://advisor-scoreboard.netlify.app/api/ingest" \
  -H "Authorization: Bearer $INGEST_TOKEN" \
  -H "Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" \
  --data-binary @Service-Top-Gun-Dec-2026-MTD.xlsx
```

The workbook has to keep the current layout of its advisor sheet:
- A title line with the closed-RO range and year, such as `SERVICE TOP GUN — December 1–17, 2026 MTD` (gives the month and the closed-RO date).
- A subtitle with the text range, such as `Text/MPVI/video Dec 1–16` (gives the text date).
- A header row with `Advisor` and `Store`, then one row per advisor. Columns are found by header name, so they can move: `Advisor`, `Store`, `CP $ per RO`, `CP # Tickets`, `Total Sales Customer Pay`, `Total Sales`, `Total Hours Sold`, `Total # Tickets`, `Hours per RO`, `ROs w/ Sent Texts`, `Text %`, `ROs w/ MPVI`, `ROs w/ Inspection Video`.
- Store codes are `LFS`, `LCD`, `SFS`.

**B. JSON (more reliable if Muse can build it):** `Content-Type: application/json` with this shape:

```json
{
  "month": "2026-12",
  "rosThrough": "2026-12-17",
  "textsThrough": "2026-12-16",
  "asOf": "2026-12-17T18:00:00-06:00",
  "stores": {
    "LFS": { "sales": 215878.61, "ros": 479, "hours": 726.1, "cpSales": 100394.76, "cpRos": 402 }
  },
  "advisors": [
    { "name": "Christian Clegg", "store": "LFS", "hours": 162.7, "ros": 110, "sales": 48024.98,
      "cpSales": 14910.81, "cpRos": 101, "textRos": 41, "textPct": 0.4409, "mpviRos": 91, "videoRos": 0 }
  ]
}
```

| Field | Meaning |
|---|---|
| `month` | `YYYY-MM` of the data. |
| `rosThrough` | Last closed-RO date in the Advisor Performance pull (Tekion, per store, Pay Type Closed Time). The board's period label comes from this. |
| `textsThrough` | Last closed date in the Technology Utilization pull (it lags about a day). Optional. |
| `asOf` | Optional. When the data was pulled; without it the upload time is used. The TV freshness dot goes by this. |
| `stores` | Optional. Store totals for the strip. **Leave it out** and the site adds them up from every advisor row, including advisors the board hides for having fewer than 10 ROs. If you send it, a warning comes back when it doesn't match the advisor rows. |
| `advisors[]` | One row per advisor. `store` is `LFS`, `LCD` or `SFS`. `hours` = Total Hours Sold (Bill Hrs), `ros` = Total # Tickets, `sales` = Total Sales (all pay types), `cpSales` / `cpRos` = customer-pay sales and tickets. |
| `hrsPerRo`, `cpPerRo` | Optional. Worked out as `hours / ros` and `cpSales / cpRos` when left out. |
| `textPct` | Share of the advisor's Technology Utilization ROs with a sent text, as a fraction (`0.97`; `97` is read as a percent). Use `null` when the advisor has no Technology Utilization row: the board shows "—", not 0%. Don't divide `textRos` by `ros`; the denominators differ. |
| `textRos`, `mpviRos`, `videoRos` | Optional counts, saved for later boards. |

**What comes back:** `200 {"ok":true,"month":"2026-12","rosThrough":"2026-12-17","textsThrough":"2026-12-16","advisors":20,"hours":1139.26,"storesFrom":"advisors","warnings":[…]}`. On failure: `401` bad token, `415` not an xlsx, `400`/`422` with the reason.

## What the board shows

- **Store strip:** total sales, ROs, hours sold and hours per RO for each store, counting every advisor.
- **Ranking:** advisors with at least `MIN_RO_RANK` (10) ROs, by total hours sold, 10 to a page, rotating every `PAGE_SECONDS` (15). Columns: ROs, hours per RO, CP $ per RO, total sales, text %.
- **Category leaders:** total sales, hours per RO and text % (both need `MIN_RO_LEADER`, 30, ROs), and ROs written.

## Is it current?

- **On the TV:** the footer says `Updated Sat 3:29 PM` with a green dot, plus the closed-RO and text dates. It turns yellow (`Data delayed`) once the data is 26 hours old and red after 50 hours.
- **Monitoring:** `GET /api/status?key=<BOARD_VIEW_KEY>` returns `ok:false` when the data is more than 26 hours old.
- The page reloads itself at 4 AM each day so TVs pick up any change to it.

## Phase 2: Tekion API

Add `netlify/functions/tekion-sync.mjs` as a scheduled function (`export const config = { schedule: "*/30 * * * *" }`). It pulls Advisor Performance (each store, all pay types and Customer Pay) and Technology Utilization (Role = Service Advisor), merges on advisor name + store, builds the JSON above, and saves it with the same `clean()` + `setJSON('latest')` calls. The board and TV links stay the same, and Muse is switched off.
