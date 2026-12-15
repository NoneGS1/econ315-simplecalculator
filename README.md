# econ315-simplecalculator

A Telegram helper bot for the Economics & Data Science, Class of 2028 group chat. It started as a calculator for the ECON315 (Game Theory) 30% component and now also has a class app with grades, deadlines and course materials. It runs on Cloudflare Workers.

## Class app

`/app` (formerly `/calc`, which still works) opens a mini app (`public/app/`) covering all five Fall 2026 courses. It has three tabs at the bottom:

- **Grades**: the predicted grade in every course, the final exam score needed for the next grade, and a credit-weighted GPA. Deadlines due in the next 3 days are shown too. Tap a course to open its page, which has:
  - score inputs and an expected final (a box and a slider);
  - the predicted grade on the university scale;
  - the final needed for every letter grade (tap one to try it);
  - the course's upcoming deadlines and materials.
- **Deadlines**: upcoming deadlines from the class groups, grouped into Today, Tomorrow, Next 7 days and Later. Each one is labelled with its course or topic. Tap one to open its topic in the group. The tab icon shows how many are due within 3 days.
- **Materials**: each course's Drive folder, syllabus post and the professors' links.

Grading weights come from the syllabuses and live in `public/courses.js`, together with the links. Scores are calculated and saved only on the student's own device: in the browser's storage, and also in Telegram's device storage (Bot API 9.0+) in case the browser's storage is cleared. The app follows the Telegram theme (light or dark) and uses Telegram's back button, haptics and "Add to Home Screen".

Deadlines come from `/api/deadlines`. That endpoint checks Telegram's signed init data and only returns deadlines from groups the user is a member of.

**Opening a page directly.** `https://t.me/<bot>?startapp=<page>` opens the app on a given page: `deadlines`, `materials`, or a course id (`gt`, `cp2`, `ce`, `mgt`, `em`). The bot's buttons use these links in groups. In private chats they open `/app/?page=<page>` instead.

## Commands

| Where | Type | Who sees the answer |
|---|---|---|
| Group | `/score 72 85 10`, `/need A 70 20` or `/need 70 20` (every grade) | Only the sender (ephemeral message, Bot API 10.2+) |
| Any chat | `@YourBot 72 85 10` or `@YourBot need A 70 20` (don't send it; read the popup) | Only you, until you tap the result to post it |
| Private chat with the bot | `/score 72 85 10` | Only you |

The `/` menu shows just `/app` and `/help`. `/score`, `/need`, `/materials` and `/deadlines` still work and are listed in `/help`. In a course's topic, `/app` also gives a button straight to that course.

**Game Theory component.** `/score` and `/need` calculate the ECON315 30% component:

```
component = min(100, (1/3 × midterm + 2/3 × final) × (1 + bonus%))
```

Midterm and final are out of 100. A bonus of 10 means ×1.10. The bot also shows the component's points out of 30, and the course total: 30% midterm + 40% final + 30% component. `/score` also gives the letter grade (A+ 93+, A 85+, B+ 75+, B 65+, C+ 60+, C 50+, D 40+, F below 40). `/need` gives the lowest final exam score for a grade. The bonus is optional (`/score 72 85`). Decimal commas work.

If an ephemeral reply isn't possible, the bot doesn't post marks in the group. It tries to delete the visible command, sends the answer by DM instead, and if that fails too, posts a hint about how to get a private answer. As a safety net, any reply Telegram posts as a normal message is deleted immediately.

**Deadlines.** Group admins add them with `/deadline 05.12 23:59 Game Theory HW3`, inside the topic where reminders should go. The bot announces the deadline, then reminds that topic 3 days, 1 day and 3 hours before. The announcement and each reminder have a button that opens the app's Deadlines tab. Anyone can see the list privately with `/deadlines`. Admins can remove one with `/deadline_delete <id>`. Times use `TIMEZONE` in `wrangler.toml` (Asia/Tashkent).

The list shows each deadline's topic. The bot learns a topic's name when `/deadline` is used in it, and when a topic is created or renamed.

**`/pin_app`** (admins) posts the app's buttons in the current topic and pins them: Open app, Deadlines and Materials, plus the course itself in a course's topic. Telegram has no menu button for bots in groups, so this is the quickest way in from the group. It needs the "Pin messages" admin right.

## Setup

1. In Telegram, open **@BotFather**:
   - `/newbot` → pick a name. Copy the token.
   - `/setinline` → choose the bot → enter a placeholder such as `midterm final bonus`. This enables `@YourBot 72 85 10`.
2. Deploy the Worker. Either connect this repo in the dashboard (**Workers & Pages → Create → Import a repository**), which redeploys on every push to `main`, or run:

   ```bash
   npm install
   ```

   ```bash
   npx wrangler deploy
   ```

3. Add the bot token as a secret named `BOT_TOKEN`. In the Cloudflare dashboard, go to **Workers & Pages → econ315-score-bot → Settings → Variables and Secrets → Add → Secret**. Or run:

   ```bash
   npx wrangler secret put BOT_TOKEN
   ```

4. Open `https://econ315-score-bot.<your-subdomain>.workers.dev/setup` once. This:
   - registers the Telegram webhook;
   - registers the `/app` and `/help` commands (admins also see `/deadline`, `/deadline_delete` and `/pin_app`);
   - adds an **App** menu button in private chats;
   - fills in the bot's description and short description, but only if they are empty, so texts written in @BotFather are kept.

   Repeat this step whenever the token or the command list changes.
5. Mini app: in @BotFather, open your bot → **Bot Settings** → **Configure Mini App** → enable it with the URL `https://econ315-score-bot.<your-subdomain>.workers.dev/app/`. This makes the app's buttons and `t.me/<bot>?startapp` links work in groups.
6. Add the bot to the group and **make it an admin** with the "Delete messages" right. The admin role lets it send ephemeral messages reliably, and lets it see topic names. The delete right lets it remove commands that people typed visibly.

Deadlines and topic names live in a SQLite Durable Object (`Store`), and a cron trigger checks for reminders every 15 minutes. Both are declared in `wrangler.toml`, so a deploy creates them.

Logs: `npx wrangler tail`, or the Worker's **Logs** tab in the dashboard.

## Tests

```bash
npm test
```
