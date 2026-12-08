# Contract Job Hunter (Outside IR35)

A Chrome extension that finds UK contract roles matching your CV(s), flags each role's **IR35 status**, and **fills in application forms** for you to check and submit.

It uses **your existing Claude subscription** through Claude Code, so you don't need an API key or any pay-per-use billing. A small local "bridge" program connects the two. It runs in VS Code, in a terminal, or in a Chromebook's Linux environment. Without the bridge, the extension still works using keyword matching.

> **It never presses Submit.** Job sites such as LinkedIn and Indeed ban bots that apply automatically. This tool does the slow part (reading, ranking, filling forms) and leaves the final check and click to you.

## What it does

| Feature | With Claude bridge | Without (keyword mode) |
|---|---|---|
| Open contract searches on LinkedIn, Indeed UK, Reed, CWJobs, Totaljobs, Jobserve | ✓ | ✓ |
| IR35 badges on job cards (Outside / Inside / unclear / not stated); inside-IR35 cards are dimmed | ✓ | ✓ |
| Rank every job on a results page against your CVs | Claude scores fit and picks your best CV | Keyword overlap |
| Analyse one advert: IR35 evidence, requirements met / not met, gaps, CV tailoring tips | ✓ | Basic |
| Cover note | ✓ | – |
| Fill application forms (any site, including Workday, Greenhouse and agency forms) | Every field, including free-text questions | Name, email, phone, rate, CV upload, etc. |
| Attach the right CV file automatically | ✓ | ✓ |
| Tracker (applied / interview / offer…) with CSV export | ✓ | ✓ |

Field colours after filling: **green** = from your profile, **amber** = check the wording, **red** = needs you (for example, consent boxes, which are never ticked for you).

## Setup

### 1. Install the Chrome extension
1. Download this repo (Code → Download ZIP) and unzip it, or `git clone` it.
2. Open `chrome://extensions`, turn on **Developer mode**, then click **Load unpacked** and select the `extension` folder.
3. Pin the extension and click its icon to open the side panel. The Settings page opens on first install.

### 2. Start the Claude bridge (choose one)

You need [Claude Code](https://code.claude.com) installed and logged in **once** with your Claude Pro/Max account (run `claude` in a terminal and follow the login). The bridge removes `ANTHROPIC_API_KEY` from its environment so Claude Code always uses your subscription.

**Option A – Chromebook (no VS Code needed)**
1. Settings → About ChromeOS → Developers → **Linux development environment** → Turn on.
2. In the Linux terminal:
   ```bash
   sudo apt-get update && sudo apt-get install -y nodejs npm git   # or install Node 18+ via nvm
   curl -fsSL https://claude.ai/install.sh | bash                    # installs Claude Code
   claude                                                            # log in once, then /exit
   git clone https://github.com/mayank-gokarna/job-browser-extension.git
   cd job-browser-extension/bridge && npm install
   npm start -- --chromebook
   ```
3. It prints the **bridge URL** (`http://penguin.linux.test:8765`) and a **token**. In the extension Settings, click **Use Chromebook URL**, paste the token, then click **Save & test**.
4. Keep that terminal open while you job-hunt.
   > To load the extension on a Chromebook, copy the `extension` folder from Linux files to *My files* first (Chrome can't load it from inside Linux).

**Option B – Any terminal (Mac / Windows / Linux)**
```bash
cd bridge && npm install && npm start
```
Paste the printed token into Settings. The URL stays `http://127.0.0.1:8765`.

**Option C – VS Code extension**
```bash
cd bridge && npm install && npm run package     # creates claude-job-bridge-1.0.0.vsix
```
In VS Code, open the Command Palette → *Extensions: Install from VSIX…* and pick the file. The bridge then starts with VS Code. Click **Job Bridge** in the status bar (or run *Job Bridge: Copy connection token*) to copy the token. If `claude` isn't on your PATH, the bridge also tries the CLI bundled with the Claude Code VS Code extension, or you can set `jobBridge.claudePath`.

Bridge options: `--model sonnet` (or `haiku`) uses less of your subscription allowance, `--port 8765`, `--new-token`.

### 3. Add your CVs and profile
In Settings:
- Upload one or more CVs (PDF, DOCX or TXT). Claude extracts your skills and suggests search keywords.
- Fill in your profile (rate, right to work, clearance, availability, Ltd company…). These are the facts used to answer forms.
- Choose the IR35 filter: *Outside only*, *Outside + not stated* (default), or *Any*.

## Daily use
1. **Find** tab → pick a keyword → **Open searches** opens contract searches on each board.
2. On each results page, click **Scan & rank this page**. Jobs are scored, IR35-checked and badged on the page itself.
3. Open a promising job → **This job** tab → **Analyse this job** for the full fit report (and a cover note if you want one).
4. Click Apply on the site → **Apply** tab → **Fill form on this page**. For multi-step forms (for example, LinkedIn Easy Apply), repeat on each step.
5. Review → press Submit yourself → **Mark as applied**.

## Privacy and security
- Everything (CVs, profile, tracker) is stored in your browser's local extension storage.
- Data goes only to your own bridge, which sends it to Claude through your Claude Code login. Claude runs with **no tools** in an empty temp folder.
- The bridge requires a secret token, rejects requests from web pages (only `chrome-extension://` origins are allowed), and blocks DNS rebinding.
- Job adverts are treated as untrusted. Instructions hidden in an advert (for example, "ignore previous instructions…") are ignored. This was tested.

## Limitations
- Job sites change their HTML often. If a board's cards aren't detected, the generic scanner and *This job* still work on most pages.
- Jobserve search URLs can't be pre-filled. Your keywords are copied to the clipboard so you can paste them.
- Custom JavaScript dropdowns (some Workday or react-select widgets) may need a manual pick; they'll be listed under "Needs your attention".
- IR35 status in an advert is the client's claim. Always ask for the Status Determination Statement (SDS).

## Layout
```
extension/          Chrome MV3 extension (side panel, settings, content scripts)
  content/scanner.js  job cards / adverts / IR35 badges
  content/filler.js   form reading and filling (never submits)
  lib/ir35.js         local IR35 phrase detection
bridge/             Local Claude Code bridge (VS Code extension + standalone CLI)
  src/claude.js       runs `claude -p` headless with JSON-schema output
  src/server.js       127.0.0.1 HTTP API with token auth
  src/prompts.js      prompts and schemas (triage, analyse, form answers, cover note)
```
