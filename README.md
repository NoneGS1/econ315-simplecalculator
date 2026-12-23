# econ315-simplecalculator

A Telegram helper bot for the Economics & Data Science, Class of 2028 group chat. It started as a calculator for the ECON315 (Game Theory) 30% component and now also has a class app with grades, deadlines, each student's exam rooms and course materials, and grades, attendance and attendance scanning from Hero. It runs on Cloudflare Workers.

## Class app

`/app` (formerly `/calc`, which still works) opens a mini app (`public/app/`) covering all five Fall 2026 courses. It has three tabs at the bottom:

- **Grades**: a calculator that works from the scores you type: the predicted grade in every course, the final exam score needed for the next grade, and a credit-weighted GPA. If you connect [Hero](#hero), the university's learning platform, it fills in most of the scores, and this tab also shows your absences, new marks, other subjects and overall GPA. Everything else works the same without it. Above the courses, **Coming up** lists the first three deadlines and exams due in the next 3 days, and always your next final or midterm with its time and room (from your rows in the linked sheets, or class deadlines that name an exam). In the list of courses, the final a grade needs is rounded up to a whole score, so it's always enough (86 for 85.52), and totals have one decimal, never rounded up into the next grade; a course's page has the exact numbers. Tap a course to open its page, which has:
  - a countdown to that course's next exam, when there is one, with your room, seat and time for it, and what changed if it was moved;
  - score inputs and an expected final (a box and a slider);
  - the predicted grade on the university scale;
  - the final needed for every letter grade (tap one to try it);
  - with Hero, your attendance;
  - the course's upcoming deadlines and announcements (the exam at the top isn't listed again);
  - **Marks** (with Hero) and **Materials**, a line each. Tap one to open it; the app remembers which ones you left open, for every course.

  The **Finals planner**, also on the Grades tab, asks for the GPA you want and finds the final exam scores that get it: the grade to aim for in each course and the lowest final that gives it, keeping the hardest final as low as it can. One tap uses those scores as your expected finals. If the GPA is out of reach, it says the highest GPA you can still get. Courses without scores aren't counted. With Hero, your other subjects and the final grades that are in count as they stand.
- **Deadlines**: at the top, **Just for you**: your own rows from the sheets linked in your class groups (see [Exam rooms](#exam-rooms)), such as each exam's time and room. Below that, **Announcements** from the class groups (make-up classes, guest lectures, days off…), each with its date instead of a countdown, and "On now" for up to 2 hours after it starts. Then upcoming deadlines from the class groups, grouped into Today, Tomorrow, Next 7 days and Later. Each one is labelled with its course or topic. Tap one to open its topic in the group. The tab icon shows how many deadlines and exams are within 3 days (announcements don't count). **Add to your calendar** at the bottom puts the deadlines, announcements and your exams in Google Calendar, Apple Calendar or any other calendar app (see [Calendar feed](#calendar-feed)).
- **Materials**: each course's Drive folder, syllabus post and the professors' links, in a card per course. Tap a course to open or close it; the app remembers which ones you left open.

Grading weights come from the syllabuses and live in `public/courses.js`, together with the links. Scores are calculated on the student's own device and saved there: in the browser's storage, and also in Telegram's device storage (Bot API 9.0+) in case the browser's storage is cleared.

**Phone and computer.** The app also keeps a copy of the scores, student ID and settings in Telegram's cloud storage (Bot API 6.9+, `public/sync.js`), so they're the same wherever the student opens the app. Telegram keeps it for that user and this bot only; the bot's server can't read it. The newest save wins, and the app checks for changes when it comes back to the screen. The Hero login and what's read from Hero stay on each device; only the scores it filled in are in the copy. **Keep them only on this device**, under the Grades tab, turns it off on every device and removes the copy. The app follows the Telegram theme (light or dark) and uses Telegram's back button, haptics and "Add to Home Screen".

Deadlines come from `/api/deadlines`. That endpoint checks Telegram's signed init data and only returns deadlines, and rows from linked sheets, from groups the user is a member of.

### Calendar feed

**Add to your calendar** (Deadlines tab) asks `/api/calendar` for the student's own feed link, `/cal/<token>.ics`. The token is 32 random characters, one per Telegram user. Calendar apps read the feed every few hours: the deadlines of the groups the user is in (checked again on every read), and their exam times and rooms from the linked sheets. For that, the bot keeps the student ID or group the app last sent with the token. The app offers:

- **Google Calendar**: opens Google Calendar's "add by URL" for the feed. Google refreshes it every few hours to a day.
- **Apple Calendar**: opens `/cal/<token>`, a page that hands the `webcal://` link to the iPhone or Mac (Telegram can only open `https` links).
- **Copy link**, for Outlook and other apps.

**New link** makes a new token, so the old link stops working. **Turn off** deletes it, with the student ID kept for it. Anyone who has a link can read that feed, so the app says to keep it private.

**Opening a page directly.** `https://t.me/<bot>?startapp=<page>` opens the app on a given page: `deadlines`, `materials`, a course id (`gt`, `cp2`, `ce`, `mgt`, `em`), or `hero` (the page that connects Hero; the Grades tab once it's connected). The bot's buttons use these links in groups. In private chats they open `/app/?page=<page>` instead.

## Exam rooms

Rooms are published in Google Sheets, and not everyone takes an exam in the same room. A group admin links the sheet once, in the topic where updates should go:

```
/sheet https://docs.google.com/spreadsheets/d/… Final exams 04.01
```

The name (`Final exams`) is optional. So is the date, which is the first exam day: it's needed when the sheet only gives weekdays ("Monday M-1 9:45 AM"), as the university's room distribution does. Without it, the app shows "Monday, 09:45" and can't count down. The bot posts the result in the topic, with a **Find my room** button.

Students add their student ID once in the app (Deadlines tab), or let the app fill it in from [Hero](#hero). It's saved on their phone and sent only to look up their rows. The app then shows each of their exams with its time, room and seat, and the exam is also listed on the course page and under **Coming up** on the Grades tab. Anyone in the group can look up any ID, just as anyone with the link can read the sheet.

**Sheets the bot can read.** The sheet must be shared as **Anyone with the link** (Viewer). Downloads may be turned off. The bot finds the column of student IDs (or of group codes such as `JED3`) by itself, and reads either layout:

- one row per student, with a pair of columns per exam slot (the room, then the course). The day and time come from the slot's header, as in the university's room distribution;
- one row per exam, task or session, with columns such as Course, Date, Time, Room and Seat. A Deadline column works too, for deadlines that differ between students.

Without a tab in the link (`#gid=…`), every tab is read and tabs without IDs, such as a summary, are skipped. Only students who take at least one of our courses are kept, with every exam they have in the sheet. Courses are recognised by their code first, so another department's "MATH303 Game Theory" isn't taken for ECON315. Names are never stored, only the ID or group, course, time, room and seat. A sheet of groups (`Group | Room | Time`) works too: students then pick their group in the app.

**Changes.** Sheets aren't read on a timer. They're read when linked, and again when someone taps **Recheck** in the app. One download serves everyone for 2 minutes, however many people tap. When a recheck finds that rooms or times changed, the app marks each changed exam with its old room or time for 3 days ("Moved from MATH 106"), and the bot posts one short notice in the topic, at most every 2 hours. If the sheet can't be read any more (for example, it's no longer shared), the app keeps showing the last rows it read and says why.

`/sheets` lists the linked sheets, `/sheet_delete <id>` unlinks one, and `/sheet` with the same link again updates it (for example, with a new name or first exam day).

## Hero

Hero (`newuzbekistan.hero.study`) is the university's learning platform. Connecting it is optional: without it, the app is a grade calculator that works from the scores the student types, and never contacts Hero. For students who connect it, it has no tab of its own: their scores fill in, and the Grades tab and the course pages also show their absences, marks, other subjects and GPA.

- **Connect Hero** is on the Grades tab: in the first card until there are scores, and under the courses after that. It asks for the Hero email and password once. The app logs in to Hero's API straight from the phone, the same way Hero's own website does. The password isn't saved anywhere. Only Hero's login token is kept, in the app's storage on that phone. Grades and attendance never pass through the bot's server.
- **Student ID from Hero.** If no student ID is saved for exam rooms, the app fills it in from Hero's profile (the "ID" Hero shows), and the ID card on the Deadlines tab says "From Hero". It's then sent to look up exam rooms like a typed one. Nothing else is kept from the profile: no name or photo. The student can change or clear it; a cleared ID isn't filled in again. The profile is read again every 6 hours.
- **Scores from Hero.** Hero has some of the scores the app asks for: every course's midterm (Hero's midterm column, else a marked lesson named like a midterm), Programming 2's quizzes (its marked labs) and Circular Economy's group projects (its marked lessons), in date order and leaving out exams, and Management's participation (the average of its marked lessons). Which part a course's marked lessons are is `heroLessons` in `public/courses.js`. Empty boxes fill in from Hero on their own, when the app opens and whenever it reads Hero; the course page says which boxes are from Hero ("From Hero: Midterm, Quizzes 1–3"). A box the student typed something else in keeps it: the Grades tab then shows **Hero has different marks** with what differs, and one tap uses Hero's. Each course page offers the same for that course. Hero shows no mark as 0, so a quiz marked 0 looks like one not marked yet, and later quizzes move up a place.
- **What each mark counts as.** On a course's page, every mark names what it counts as, under the lesson: "Quiz 2", "Participation & activities", or "Not counted". **Group admins** (of any class group the bot is in) can tap a mark and pick another part of the course, **Not counted**, or **Automatic** to go back to the rule above. The choice is for everyone in the groups they're an admin of, and doesn't reach other groups: the bot keeps it by group, course and lesson name (`/api/mark-part`, in lower case: "lecture № 27"), and the members' apps get it with the deadlines and use it for that lesson's marks, for any student. For someone in several groups, the latest choice counts. Lessons with the same name in a course (all its "Laboratory" lessons, say) go together. Only the course, the lesson's name and the part are sent; no marks or names. Empty boxes fill in again with the new choice; a box that already holds a different score shows **Hero has different marks**.
- **Scan attendance.** In Telegram's phone apps, the Grades tab has a **Scan attendance** button, next to the Finals planner, that opens Telegram's QR scanner. Scanning the attendance code shown in class does what Hero's own scanner does: the code is a link to Hero's API, and the app opens it with the student's Hero login, and nothing else (no location or other data). Only links to `api.newuzbekistan.hero.study/v1/q-r/code` are opened, so the login can't go anywhere else; other codes are refused. Hero's answer shows as a card: present, late, not started yet, excused absence, or not a valid code, with the course, lesson type and time. After a scan that marks the student present or late, the gradebook is read again. Nothing about it goes to the bot's server. Telegram Desktop and the browser have no scanner, so the button isn't there.
- **New marks.** Marks that came in since the student last looked are marked **New**: on the course's row in the list ("New Seminar № 31: 93, Rating: 84.5"), at the top of its page, on its **Marks** line, and on the mark itself. The Grades tab's icon shows how many courses have new marks. Opening a course marks its marks seen. Which marks were seen is kept on the phone, per semester; a semester read for the first time (for example, right after connecting) counts as seen.
- **The list.** On the Grades tab, Hero's subjects are matched to our courses (by code first, then by name) in the Fall 2026 semester. The student's others, such as languages, come below, under **Other subjects**. Every row has the absences and how many more are allowed before the limit, counted the way Hero's gradebook counts them (amber when 2 or fewer are left, red when none are).
  - **Our courses go by the scores in the app** until their final grades are in, not by Hero's ratings and admission ratings, which don't follow the courses' formulas from their syllabuses.
  - **Other subjects** show their grade so far: the final grade with its letter on the university scale (P or F for a pass/fail course, "Passed with 68"), or else the exam, the admission rating, or the latest rating or average. Before the exam, **Next grade** shows the exam score needed for the grade above the one the admission rating is at, or for a pass/fail course, the score needed to pass.
  - **Final grades.** Once Hero has a course's final grade, the course shows that instead of a prediction, and the predicted GPA and the Finals planner count it. Hero can show a final grade before the exam. While a semester is going on, a final grade counts only once the exam (or its retake) is in; until then the course is shown as before its exam, and the Grades tab says which courses Hero shows an early final grade for.
  - When the next semester starts, its subjects come first and our Fall 2026 courses after them.
- **Course pages.** One of our courses has the page it has without Hero, and on it:
  - in **Final exam needed**, whether Hero shows the student as admitted to the exam;
  - **Attendance**: the absences, with a bar towards the limit that turns amber when 2 or fewer are left and red when none are; then the classes the student missed or was late for, one row per day ("Lecture № 27, 28");
  - **Marks**, a line with how many there are and the latest one. It opens to every lesson with a mark, newest first, then Hero's own numbers (average, self-study, rating, admission rating, exam, and a final grade shown before the exam), as Hero has them. Those numbers aren't used.

  Once the final grade is in, it comes first, and the scores and the prediction fold away.

  Another subject's page also ends with its attendance and marks. Above them it has:
  - **Grade**: admission rating + exam = final grade, as Hero counts it (60% admission rating, 40% exam), then Hero's other columns that have a mark: the average of the lesson marks, self-study, the midterm and the rating of each period. Its heading says whether the course is pass/fail, and its credits.
  - **Exam needed**: before the exam, the lowest whole exam score for each letter grade (for a pass/fail course, to pass), and whether Hero shows the student as admitted to the exam. ✓ means any score will do, ✕ that the grade is out of reach even with 100. Until Hero sets the admission rating, the scores are worked out from the period ratings so far, and the page says so.

  Lesson times are in Tashkent time.
- **GPA.** **Overall GPA**, at the top of the Grades tab, opens a page with the overall GPA of the semesters that are over, and what it is with the semester going on now counted so far ("With Fall 2026 so far"). Tap that line for a slider: drag it to any GPA from 1.00 to 4.50 for the semester going on now, and the line under it says what the overall GPA would be if the semester ended there, and how much it would go up or down. It opens at the semester's GPA so far; tap the line again to close it. The big number doesn't change. Then a line chart of the GPA by semester: tap a point (or drag along the chart, or use the arrow keys) to see that semester's GPA, credits and number of courses. Below the chart, every semester with courses is listed with the same numbers, newest first, with how much each went up or down from the one before; tap a semester to open its courses under it. The semester going on now has a GPA **so far** (a hollow point on a dashed line): courses with a final grade count with it; our courses count with the grade the app predicts (with the final exam score expected on their page), and not at all until they have scores, as Hero's ratings don't follow their formulas; other subjects count with the final grade they're heading for, taking the exam to go as well as the admission rating (before that, the ratings or average so far). That GPA so far is the **Predicted GPA** on the Grades tab. The note under the chart says which courses still need scores.

  Hero doesn't send a GPA, so the app works it out the university's way: each final grade gives its points on the 4.5 scale (A+ 4.5, A 4, B+ 3.5, B 3, C+ 2.75, C 2.5, D 2, F 0), averaged by credits. The credits are the ECTS credits on the course's page in Hero (else Hero's own credits), else in Hero's list of subjects (its "My subjects" page), found by Hero's subject ID, else by name. Courses with no credits don't count, and the page says how many were left out; if Hero sends no credits at all, every course counts the same, and the page says that too.

  **Pass/fail courses** don't count toward the GPA either: those whose final control on Hero's course page is a pass/fail test ("Pass/Fail", "Credit", "Зачёт", "Sinov", but not a differentiated, graded credit), and History of Uzbekistan and First Principles of NewUU whatever Hero says. They show **P** or **F** instead of a letter: P for a final grade of 40 or more (or Hero's own verdict), F below.
- **When it's read.** The app reads Hero again when it opens, when it comes back to the screen, and when a page is opened, if the grades on that page are more than 10 minutes old, or when you tap **Refresh**. The lists of semesters and subjects (with the credits) and the profile (for the student ID) are read again every 6 hours. For the GPA, the other semesters are read in the background, one at a time, the latest first, and again after 3 days; one that can't be read is tried again next time. Each course's page in Hero (its final control and credits) is read once, in the background, and kept on the phone; when Hero doesn't answer for three of them, the rest wait for the next visit. When Hero's login expires, the Grades tab and the course pages ask to log in again; the scores stay.
- **Disconnect Hero**, at the bottom of the GPA page, removes the login and everything read from Hero from the phone, including which marks were seen. The scores in the app stay.
- **Copy data layout**, next to it, copies the shape of Hero's answers with every value hidden (no grades, names or IDs), to help improve the app.

The Hero code is in `public/hero.js`, with tests against a fake Hero in `test/hero.test.js`.

## Commands

| Where | Type | Who sees the answer |
|---|---|---|
| Group | `/score 72 85 10`, `/need A 70 20` or `/need 70 20` (every grade) | Only the sender (ephemeral message, Bot API 10.2+) |
| Any chat | `@YourBot 72 85 10` or `@YourBot need A 70 20` (don't send it; read the popup) | Only you, until you tap the result to post it |
| Private chat with the bot | `/score 72 85 10` | Only you |

The `/` menu shows just `/app` and `/help`. `/score`, `/need`, `/materials`, `/deadlines` and `/sheets` still work and are listed in `/help`. In a course's topic, `/app` also gives a button straight to that course.

**Game Theory component.** `/score` and `/need` calculate the ECON315 30% component:

```
component = min(100, (1/3 × midterm + 2/3 × final) × (1 + bonus%))
```

Midterm and final are out of 100. A bonus of 10 means ×1.10. The bot also shows the component's points out of 30, and the course total: 30% midterm + 40% final + 30% component. `/score` also gives the letter grade (A+ 93+, A 85+, B+ 75+, B 65+, C+ 60+, C 50+, D 40+, F below 40). `/need` gives the lowest final exam score for a grade. The bonus is optional (`/score 72 85`). Decimal commas work.

If an ephemeral reply isn't possible, the bot doesn't post marks in the group. It tries to delete the visible command, sends the answer by DM instead, and if that fails too, posts a hint about how to get a private answer. As a safety net, any reply Telegram posts as a normal message is deleted immediately.

**Deadlines.** Group admins add them with `/deadline 05.12 23:59 Game Theory HW3`, inside the topic where reminders should go. The bot announces the deadline, then reminds that topic 3 days, 1 day and 3 hours before. The first two reminders come at the deadline's own time of day, or at 20:00 when it's due later than that, so "due tomorrow" is always posted the day before. If Telegram doesn't take a reminder, the bot tries again every 15 minutes until the deadline. The announcement and each reminder have a button that opens the app's Deadlines tab. Anyone can see the list privately with `/deadlines`. Admins can remove one with `/deadline_delete <id>`. Times use `TIMEZONE` in `wrangler.toml` (Asia/Tashkent).

**Announcements.** For things that aren't due, such as a make-up class or a guest lecture, admins use `/announce 20.12 14:00 Make-up class for Game Theory, room 204` (or `/event`) in the topic it's about. Without a time (`/announce 22.12 No classes`) it's for the whole day. The bot posts it in the topic with a button to the app, and it shows in the app's Deadlines tab, on its course's page and in the calendar feed. There are no reminders. `/deadlines` lists announcements apart from deadlines, and `/deadline_delete <id>` (or `/announce_delete`) removes one.

**Editing in the app.** Group admins see **Edit** on the Deadlines tab. It turns the deadlines and announcements into buttons; tapping one opens a form to change its text, date and time (an announcement with no time is for the whole day, a deadline with no time is due at 23:59), or to delete it. The app sends this to `/api/item`, which checks that the user is an admin of that item's group. The bot then updates its own post about it in the topic, and when the time changes or it's deleted, posts a short note there too, since Telegram doesn't tell anyone about edits. A deadline's reminders start again from its new time. Calendars pick up the change on their next refresh.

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
   - registers the `/app` and `/help` commands (admins also see `/deadline`, `/deadline_delete`, `/announce`, `/pin_app`, `/sheet`, `/sheets` and `/sheet_delete`);
   - adds an **App** menu button in private chats;
   - fills in the bot's description and short description, but only if they are empty, so texts written in @BotFather are kept.

   Repeat this step if the token changes. When a deploy changes the commands or the app's address, the bot registers them again by itself on its next message or app request, so there's no need to open `/setup` after each deploy.
5. Mini app: in @BotFather, open your bot → **Bot Settings** → **Configure Mini App** → enable it with the URL `https://econ315-score-bot.<your-subdomain>.workers.dev/app/`. This makes the app's buttons and `t.me/<bot>?startapp` links work in groups.
6. Add the bot to the group and **make it an admin** with the "Delete messages" right. The admin role lets it send ephemeral messages reliably, and lets it see topic names. The delete right lets it remove commands that people typed visibly.

Anyone can add the bot to a group of their own, too. What they add there (deadlines, sheets, what a Hero mark counts as) reaches only that group's members.

Deadlines, topic names and the rows read from linked sheets live in a SQLite Durable Object (`Store`), which also does the reading. A cron trigger checks for deadline reminders every 15 minutes. Both are declared in `wrangler.toml`, so a deploy creates them.

Logs: `npx wrangler tail`, or the Worker's **Logs** tab in the dashboard.

## Tests

```bash
npm test
```
