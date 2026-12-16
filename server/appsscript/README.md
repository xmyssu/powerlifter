# Cloud sync setup

Twenty minutes, once. You end up with a Google Sheet that holds every set you
log, a Drive folder of full backups, and a Discord channel that gets one message
per session.

Nothing here goes into the repo — the repo is public. The sheet, the token and
the webhook all live in your own Google and Discord accounts.

---

## 1. The sheet and the script

1. Go to [sheets.new](https://sheets.new). Name it something like
   **Powerlifter log**. Don't add any tabs — the script creates them.
2. **Extensions › Apps Script**. Delete the `myFunction` stub in `Code.gs`.
3. Paste in the entire contents of [`Code.gs`](./Code.gs). Save (⌘S).

## 2. The token

The token is the only thing stopping a stranger who guesses your web app URL
from writing to your sheet. Make it long and random.

1. In the Apps Script editor: **Project Settings** (gear, left sidebar).
2. Scroll to **Script properties** › **Add script property**.
   - Property: `SYNC_TOKEN`
   - Value: a long random string. Generate one in a terminal:
     ```
     openssl rand -hex 24
     ```
3. **Save script properties**.

   The script refuses tokens shorter than 24 characters (since v7). It also
   holds your Anthropic key and GitHub token, so a guessable token is a key to
   all of them.

Keep that value somewhere you can paste it from — you'll type it into the app
once, and you'll want it again if you ever set up a second device.

## 3. Deploy it

1. **Deploy › New deployment**.
2. Gear icon next to "Select type" › **Web app**.
3. Settings:
   - Description: `powerlifter sync`
   - **Execute as: Me**
   - **Who has access: Anyone** ← this matters. Not "Anyone with Google account".
     The app is not signed in to Google; the token is what does the
     authorising. With any other setting you get a login page instead of data,
     and the app will tell you so.
4. **Deploy**. Google asks you to authorise the script — it wants Sheets, Drive
   and external-request access. It will warn that the app "isn't verified";
   that's just because it's your own unpublished script. **Advanced › Go to
   (unsafe)** › **Allow**.
5. Copy the **Web app URL**. It ends in `/exec`.

## 4. Point the app at it

In Powerlifter: **Settings › Cloud sync › Set up cloud sync**. Paste the URL and
the token, hit **Test the connection**, then **Turn on sync**.

Turning it on for the first time queues your whole existing history, so the
first upload takes a few seconds longer than the ones after it.

## 5. Discord (optional, do it after sync works)

A webhook is not a bot. No application to register, nothing to host, and it
doesn't show up in your member list as an app.

1. In Discord, make a server for yourself if you don't have one: **+** at the
   bottom of the server rail › **Create My Own** › **For me and my friends**.
   Add one channel, e.g. `#training-log`.
2. Webhooks post to a channel, never to a DM — that's why the private server is
   necessary rather than just tidy.
3. Right-click the channel › **Edit Channel** › **Integrations** › **Webhooks**
   › **New Webhook**. Name it whatever you want the messages to be signed as.
   **Copy Webhook URL**.
4. Back in Apps Script: **Project Settings › Script properties › Add**:
   - Property: `DISCORD_WEBHOOK_URL`
   - Value: the URL you copied.
5. Save. No redeploy needed — properties are read live.
6. Optional: right-click the channel › **Notification Settings › All Messages**
   so your phone buzzes when a session lands.

Treat that URL like a password. Anyone holding it can post into your channel.

### What lands in the channel

- **One embed per finished session**: volume, sets, time, your average RPE beside
  the prescribed one, a text sparkline of the estimated max for each competition
  lift you trained, any new bests, anything that fell short of the prescription,
  and every set. The title links to your dashboard.
- **Colour tells you the shape of it at a glance**: gold for a new estimated max,
  amber when something came up short, blue for a deload, orange otherwise.
- **A weekly summary**, once per week: sessions hit against planned, volume with
  the change on the week before, RPE against what was prescribed, volume as
  blocks over the last few weeks, and where each lift stands. It arrives on the
  first sync after a week closes — usually your first session of the new week —
  rather than on a timer, because an Apps Script trigger is one more thing that
  can quietly stop. `LAST_WEEKLY_POSTED` in the script properties is what keeps
  it to once per week.
- **Corrections rewrite the original message.** Fix a mis-typed entry in the app
  and the message already in the channel is edited in place, so the channel never
  keeps a number you have since fixed. That needs the `discordMessageId` and
  `discordHash` columns in the `sessions` tab, which the script adds by itself.

Two guards keep the channel readable, and they're worth knowing about because
they also explain the silences:

- **Only sessions that finished in the last 24 hours are posted.** Switching sync
  on uploads your entire back catalogue in one go, and restoring onto a new phone
  does it again — neither should replay months of workouts. Older sessions get
  marked `backfill` in the `sessions` tab and are never sent.
- **Each session posts at most once**, guarded by the `discordPostedAt` column.

So the way to test it is to finish a workout. If you want to test it right now
without training, log a session today — even a single set — and it'll post. If
you'd rather see an old one, clear that session's `discordPostedAt` cell and
temporarily raise `FRESH_HOURS` at the top of `Code.gs` (then redeploy).

### Morning weight in its own channel

The weight you type into **Morning weight** on the Today screen can go to a
different channel from the training log, through a second webhook.

1. Make the channel (e.g. `#morning-weight`), then **Edit Channel ›
   Integrations › Webhooks › New Webhook › Copy Webhook URL**, as above.
2. **Project Settings › Script properties › Add**:
   - Property: `DISCORD_WEIGHT_WEBHOOK_URL`
   - Value: that URL.
3. This needs script **v8**, so re-paste `Code.gs` and redeploy a new version
   (see *Keeping `Code.gs` in step with the app* below) if you have not yet.

What it posts: one message per date, with the weight, the 7-day average against
the week before, the trend over the last four weeks, and a 14-day sparkline
once there are enough mornings for them. The app pushes as soon as you save a
weight, and every later sync carries the last two days again, so a weigh-in
saved offline goes out with the next sync. Saving a different weight for the
same day edits that day's message instead of posting another one. Only today
and yesterday are ever posted; older days are marked `backfill` in the
`bodyweight` tab, like old sessions.

Leave the property unset and weigh-ins still land in the `bodyweight` tab; they
just are not posted anywhere.


## 6. The public dashboard (optional)

A page anyone can open — `https://<your-github-user>.github.io/powerlifter/dash.html` —
showing estimated maxes, trends, volume, consistency and PRs. It updates itself
after every sync.

**What is on it, and what is not.** The app builds a curated file
(`publicSnapshot` in `app/js/sync.js`) containing only: lifts, loads, reps, RPE,
dates, estimated maxes, PRs and bodyweight. Deliberately excluded — and asserted
by name in `sync.test.mjs`, so a future change that leaks one fails CI:

- session notes and per-exercise notes (free text)
- readiness check-ins (sleep, stress, soreness, motivation)
- the session difficulty rating
- your surname — only a first name is published

It is an allowlist, so a new field added to the log never becomes public by
accident. Everything is in kilograms; the page has a kg/lb toggle.

**Bear in mind it is genuinely public.** Search engines index it and archive
sites cache it, so removing it later does not reliably un-publish it.

### Setup

1. Make a fine-grained personal access token:
   [github.com/settings/personal-access-tokens/new](https://github.com/settings/personal-access-tokens/new)
   - Repository access: **Only select repositories** → your `powerlifter` repo
   - Permissions → Repository permissions → **Contents: Read and write**
   - Nothing else. Set an expiry you are happy to renew.
2. In Apps Script: **Project Settings › Script properties**, add both:
   - `GITHUB_TOKEN` — the token you just made
   - `GITHUB_REPO` — `owner/name`, e.g. `xmyssu/powerlifter`
3. Save. No redeploy needed.

Sync once, and the script commits `app/data/stats.json`, which redeploys Pages.
The dashboard is live about 40 seconds later. **Settings › Cloud sync › Test the
connection** confirms whether publishing is configured.

Leave those two properties unset and nothing is published — the dashboard is
opt-in on top of a working sync, and the committed `stats.json` stays an empty
placeholder.

### Notes

- Each sync is one commit and one Pages rebuild. At four workouts a week that is
  nothing; the script also skips the commit entirely when the data has not
  changed, so a re-sync does not churn the repo.
- If the token expires, syncing still works — only publishing stops. The push
  reports the failure rather than failing the workout.
- To stop publishing, delete `GITHUB_TOKEN`. To take the dashboard down, delete
  `app/dash.html` and `app/data/stats.json` from the repo.

## 7. The coach (optional)

The app's **Ask** tab sends questions to Claude through this same script. The
script holds the API key and chooses the model, so neither is ever in the app or
in this repo. The coach's tools — the RPE calculator, your log, your maxes — run
on your phone, so only the conversation and what those tools return leave it.

1. Get an API key at [console.anthropic.com](https://console.anthropic.com) ›
   **API keys** › **Create key**. While you are there, set a monthly spend
   limit under **Billing › Limits**. That limit is the real ceiling on what this
   can cost you.
2. Apps Script › **Project Settings › Script properties › Add**:
   - Property: `ANTHROPIC_API_KEY`
   - Value: the key (starts `sk-ant-`).
3. Re-paste `Code.gs` and redeploy as a **new version**, as in
   [Keeping Code.gs in step](#keeping-codegs-in-step-with-the-app). This step is
   needed once, because the coach is new code. The first run asks you to
   re-authorise, since the script now calls an outside API.
4. In the app: **Settings › Cloud sync › Test the connection** should report
   the coach as set up. Then open **Ask**.

Optional properties:

| Property | Default | What it does |
| --- | --- | --- |
| `ANTHROPIC_MODEL` | `claude-opus-5-5` | Which Claude model answers. |
| `ASK_EFFORT` | `medium` | How hard it thinks: `low`, `medium` or `high`. Higher is slower and costs more. |
| `ASK_DAILY_LIMIT` | `80` | Model calls per day. A question is usually two to five calls, one per round of checking your data. Stops a stuck loop or a leaked token from running up a bill. |

Each question costs a few cents, depending on how much of your log it reads.
Check **Usage** in the console after your first few questions for real numbers.

### Books the coach can search

The app has its own short summaries of the Pyramid book built in. For the
coach to search a whole book, give it a passage index of that book:

1. On your Mac, from the repo folder (needs `pip install pypdf` once):

   ```
   python3 tools/build_book_index.py BOOK.pdf --title "The Muscle & Strength Pyramid: Training" \
     --authors "Eric Helms, Andy Morgan, Andrea Valdez" --edition "2nd ed." --year 2019 \
     --header "THE MUSCLE & STRENGTH PYRAMID: TRAINING"
   ```

   This writes `private/<title>.json`. The `private/` folder is git-ignored:
   the file is the book's own text, so it must never go in this public repo.
2. In Google Drive, make a folder named exactly **Powerlifter library** (in the
   same account as the script) and drag the `.json` file into it.
3. **Test the connection** in the app now lists how many books it has.

To add another book, run the script on its PDF and drop the new file in the
folder. To remove one, delete its file. No other changes are needed. Each
passage keeps the page number printed in the book, so the coach cites the
page you would turn to.

### Notes the coach keeps

**Ask › Notes** holds short standing instructions the coach reads before every
answer, for example "Keep accessories to 2 sets in the peak". You can write
them, or tell the coach to remember something. Every note shows who wrote it
and can be deleted. Notes sync and back up with the rest of your data, and never
go into the public dashboard file.

---

## What lands where

| Tab | One row per | Good for |
| --- | --- | --- |
| `sets` | logged set | the raw table; pivot and chart from here |
| `sessions` | session | volume, avg RPE, duration, bodyweight over time |
| `readiness` | day | sleep/stress/soreness against performance |
| `bodyweight` | weigh-in | bodyweight trend; `discord*` columns are the weight channel's bookkeeping |
| `maxes` | lift | current working maxes |
| `snapshots` | sync | audit trail of backups, with a link to the folder |

Loads appear twice in `sets` and `sessions`: `load`/`tonnage` in the unit you
actually logged in (`unit` column), and `loadKg`/`tonnageKg` normalised. Chart
the kg columns — those are the ones that stay on a single axis if you ever
switch units or log a lift in pounds.

`e1rmKg` is blank for sets logged without an RPE, deliberately. An estimated max
invented from a default RPE would sit in the same column as the measured ones
and quietly bend every trend line.

`failed` is TRUE for a weight you loaded and missed. Its reps are 0, so filter
on `failed` rather than reps when you want to see your misses. Sheets made before
script v5 get the column at the far right on the next sync.

Full backups: **Drive › Powerlifter snapshots**. `latest.json` is what
**Restore from the sheet** reads. The dated files are history, newest 60 kept.

## Charting it

Everything below is done in the Sheet, not in the app — change it as often as
you like without touching any code.

- **Est. 1RM over time**: `sets` › Insert › Pivot table. Rows `date`, Columns
  `exercise`, Values `e1rmKg` summarised by MAX. Then Insert › Chart › Line.
- **Weekly volume**: pivot `sessions` with Rows `week`, Values `tonnageKg` (SUM).
- **Are you actually getting close to your RPE targets**: in `sets`, chart
  `rpe` against `targetRPE`.

## When something breaks

| What you see | What it is |
| --- | --- |
| "The endpoint answered with a page, not data" | Deployed with access set to anything other than **Anyone**. Redeploy. |
| "Bad token." | The token in the app doesn't match `SYNC_TOKEN`. Watch for a trailing space. |
| "Could not reach the sheet" | Wrong URL, or no connection. The URL must end in `/exec`, not `/dev`. |
| Rows sync but Discord is silent | `DISCORD_WEBHOOK_URL` isn't set, or that session's `discordPostedAt` already says `backfill` or a timestamp. |
| Weights sync but the weight channel is silent | `DISCORD_WEIGHT_WEBHOOK_URL` isn't set, the sheet runs a script older than v8, or that date's `discordPostedAt` in `bodyweight` already says `backfill` or a timestamp. |
| Ask says "Your Apps Script is older than this app" | Re-paste `Code.gs` and redeploy a new version. |
| "ANTHROPIC_API_KEY is not set" / "The API rejected the key" | Add or fix the key in Script properties. No redeploy needed. |
| "The coach has hit today's limit" | `ASK_DAILY_LIMIT` reached. It resets at midnight, script time zone. |
| Sessions stuck in "waiting to upload" | Failures back off up to 30 minutes. **Sync now** forces an immediate retry and shows the real error. |

### Keeping `Code.gs` in step with the app

**This is the one that catches people.** The script lives in Google's editor, not
in the app, so updating the app does *not* update it. When they drift, new
features quietly do nothing instead of erroring.

After any change to `Code.gs` in this repo:

1. Copy the whole file again into the Apps Script editor, replacing what's there.
2. **Deploy › Manage deployments** › pencil icon › **Version: New version** ›
   **Deploy**. The URL does not change, so the app needs no edit.

**Settings › Cloud sync › Test the connection** compares versions and warns you
if the sheet is running an older script than the app expects. `SCRIPT_VERSION` at
the top of `Code.gs` is what it checks.

### Nothing appears on the dashboard

Run **`diagnosePublish`** from the Apps Script editor: pick it in the function
dropdown, press **Run**, and read the Execution log. It checks the properties,
then proves read and write access against the GitHub API with a real commit that
changes nothing. That separates a bad token from a stale script from an app that
has not synced yet — three causes with the same symptom.

Remember publishing only happens on a **push**, so after fixing anything, finish
a session or use **Re-sync everything**.

## Cost and limits

Sync is free. The coach is not: it is billed per question by Anthropic, see
[section 7](#7-the-coach-optional). Apps Script's free quota is 20,000 outbound requests and 90 minutes of
runtime per day; four workouts a week uses a rounding error of that.
