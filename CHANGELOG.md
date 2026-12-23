# Changelog

All notable changes to the Economics & Data Science, Class of 2028 helper bot.
Newest first. Each entry links to its pull request.

## 2026-12-23

### Changed
- **Shorter course pages** ([#40](https://github.com/NoneGS1/econ315-simplecalculator/pull/40)): **Marks** and **Materials** are now one line each at the bottom of a course's page. Tap a line to open it; the app remembers which ones you left open. With Hero, the marks' line shows the latest mark, and Hero's own numbers are inside it.
- **Each exam once on a course's page** ([#40](https://github.com/NoneGS1/econ315-simplecalculator/pull/40)): the next exam is only in the card at the top, no longer in **Upcoming** as well. The card now also shows when the exam ends and whether its room or time changed.
- **Urgent things come first on the Grades tab** ([#39](https://github.com/NoneGS1/econ315-simplecalculator/pull/39)): deadlines in the next 3 days and your next exam are now one list, **Coming up**, above your courses. Before, a deadline due in a few hours was at the very bottom.
- **Simpler numbers in the list of courses** ([#39](https://github.com/NoneGS1/econ315-simplecalculator/pull/39)): the final you need is a whole score that is always enough, such as "A needs 86" instead of 85.52. Totals have one decimal. A course's page still has the exact numbers.
- **Scan attendance and the Finals planner side by side** ([#39](https://github.com/NoneGS1/econ315-simplecalculator/pull/39)), so they take half the space. Without Hero, the planner is a row as before.
- **Small grey text is darker in light mode** ([#39](https://github.com/NoneGS1/econ315-simplecalculator/pull/39)), so it's easier to read. Dark mode is the same.

### Fixed
- **Tidier deadlines** ([#39](https://github.com/NoneGS1/econ315-simplecalculator/pull/39)): the time left, such as "1d 21h", no longer touches the edges of its box, a date and its time stay on one line, and the note on the Deadlines tab no longer touches **Add to your calendar**.

## 2026-12-22

### Changed
- **Hero is now part of the Grades tab** ([#37](https://github.com/NoneGS1/econ315-simplecalculator/pull/37)): the Grades and Hero tabs showed nearly the same list of courses, so now there's one. Without Hero, it's the calculator it always was: type your scores and see the grades they predict, the final you need and your GPA. If you connect Hero, the same tab also shows your absences, new marks, other subjects and overall GPA, and scans attendance codes.
  - **One page per course**: your scores, the predicted grade and the final you need, then your attendance and marks from Hero. Before, each course had two pages. Once Hero has the final grade, it comes first and the prediction folds away.
  - **Absences on every course**: how many you have and how many are left, in amber when it's 2 or fewer and in red when there are none.
  - **Overall GPA**, at the top of the tab, opens the GPA chart and every semester. Tap a semester to see its courses right there.
- **Your GPA counts all your subjects** ([#37](https://github.com/NoneGS1/econ315-simplecalculator/pull/37)): with Hero connected, the predicted GPA and the Finals planner also count your other subjects, such as languages, and the final grades that are in. Before, they counted only the five courses.
- **Semesters without courses are left out** ([#38](https://github.com/NoneGS1/econ315-simplecalculator/pull/38)): the list on the GPA page no longer shows a semester with no courses in Hero, such as a summer.

### Added
- **Connect Hero from the first screen** ([#37](https://github.com/NoneGS1/econ315-simplecalculator/pull/37)): the welcome card now offers to connect Hero, which fills in most of your scores. You can also skip it and type them in.

### Fixed
- **Newer scores are no longer replaced** ([#37](https://github.com/NoneGS1/econ315-simplecalculator/pull/37)): opening the app straight on a course, from one of the bot's buttons, could put the phone's older scores over newer ones typed on another device. Now only a change you make is saved.
- **"Due tomorrow" on the right day** ([#36](https://github.com/NoneGS1/econ315-simplecalculator/pull/36)): for deadlines late in the evening (23:59 when no time is given), the bot's reminders came just after midnight, so "due tomorrow" was posted on the day it was due. The 3-day and 1-day reminders now come by 20:00.
- **No more lost reminders** ([#36](https://github.com/NoneGS1/econ315-simplecalculator/pull/36)): when Telegram doesn't take a reminder, the bot tries again every 15 minutes until the deadline. A late reminder says how long is really left, such as "today" or "in 2 hours".
- **Groups are kept apart** ([#36](https://github.com/NoneGS1/econ315-simplecalculator/pull/36)): when a group admin says what a Hero mark counts as, it now changes only for that admin's groups. Before, an admin of any group with the bot could change it for everyone, and a very long list of deadlines in one group could push another group's deadlines out of the app.
- **One countdown per exam** ([#36](https://github.com/NoneGS1/econ315-simplecalculator/pull/36)): the days left next to an exam or deadline are now the same number as in its big countdown. Before, one could say 14 days and the other 13.
- **No extra 0.01 on the final you need** ([#36](https://github.com/NoneGS1/econ315-simplecalculator/pull/36)): when a round score is exactly enough, the app and the bot now say so (73, not 73.01). A total that is exactly a grade's minimum always gets that grade.

## 2026-12-19

### Added
- **Edit deadlines and announcements in the app** ([#35](https://github.com/NoneGS1/econ315-simplecalculator/pull/35)): group admins see **Edit** on the Deadlines tab. Tap a deadline or announcement to change its text, date or time, or to delete it. The bot updates its post in the topic, and when the time changes or it's deleted it posts a short note there so everyone sees it. A deadline's reminders follow its new time.
- **Announcements** ([#33](https://github.com/NoneGS1/econ315-simplecalculator/pull/33)): group admins can post make-up classes, guest lectures, days off and the like with `/announce 20.12 14:00 Make-up class, room 204` in the topic it's about (leave out the time for a whole-day one). They show in their own **Announcements** section at the top of the Deadlines tab, with the date instead of a countdown, and on the course's page and in your calendar. Unlike deadlines, the bot sends no reminders for them.
- **Try a GPA for this semester** ([#32](https://github.com/NoneGS1/econ315-simplecalculator/pull/32)): in the Hero tab, tap **With Fall 2026 so far** under your overall GPA to open a slider. Drag it to the GPA you might get this semester, and the app shows what your overall GPA would be and how much it would go up or down. Tap the line again to close it.

### Fixed
- **Easier to copy the bot's examples** ([#34](https://github.com/NoneGS1/econ315-simplecalculator/pull/34)): when `/deadline` or `/announce` is sent without a date, the examples in the bot's answer now copy when tapped (before, tapping one just sent the bare command again), and "DD.MM" is no longer shown as a link.

## 2026-12-18

### Added
- **Admins say what a Hero mark counts as** ([#30](https://github.com/NoneGS1/econ315-simplecalculator/pull/30)): each mark on a course's page in the Hero tab now says what it counts as in the Grades tab, such as "Quiz 2" or "Participation & activities". Group admins can tap a mark and choose another part, **Not counted**, or **Automatic**. It changes for everyone in the class, by lesson name, with no update to the app needed.
- **Add to your calendar** ([#27](https://github.com/NoneGS1/econ315-simplecalculator/pull/27)): on the Deadlines tab, one tap adds the class deadlines and your own exam times and rooms to Google Calendar or Apple Calendar, or copies a link for any other calendar app. The calendar keeps itself up to date. The link is private to you; **New link** replaces it and **Turn off** removes it.
- **The same scores on your phone and computer** ([#27](https://github.com/NoneGS1/econ315-simplecalculator/pull/27)): your scores, student ID and settings are now also saved in your Telegram, so the app shows the same thing wherever you open it. The bot can't read this copy. Hero stays connected only on the device where you connected it. **Keep them only on this device**, at the bottom of the Grades tab, turns this off.
- **Finals planner** ([#26](https://github.com/NoneGS1/econ315-simplecalculator/pull/26)): on the Grades tab, pick the GPA you want and the planner shows the grade to aim for in each course and the lowest final exam score that gets it. It keeps the hardest final as low as it can. **Use these as my expected finals** puts those scores into each course with one tap. When the GPA is out of reach, it says the highest one you can still get.
- **Exam countdown** ([#26](https://github.com/NoneGS1/econ315-simplecalculator/pull/26)): a **Next exam** card on the Grades tab counts down the days to your next exam, with its time and room, and each course page shows its own countdown. Exams come from your rows in the linked sheets and from class deadlines that name a final, midterm or exam.
- **Scan attendance from the class app** ([#25](https://github.com/NoneGS1/econ315-simplecalculator/pull/25)): the Hero tab has a **Scan attendance** button (in Telegram on your phone). Scan the QR code shown in class and the app tells you what Hero says: present, late, not started yet, or not a valid code. It works like Hero's own scanner, with your Hero login, just faster.
- **New marks from Hero** ([#25](https://github.com/NoneGS1/econ315-simplecalculator/pull/25)): marks that came in since you last looked are tagged **New** in the Hero tab, and its icon shows how many courses have new marks. Opening a course marks them as seen.
- **Quizzes and projects from Hero** ([#24](https://github.com/NoneGS1/econ315-simplecalculator/pull/24)): the Grades tab now takes more than the midterm from Hero. Programming 2's labs fill its quizzes and Circular Economy's marked lessons fill its group projects, in date order. Every course's midterm comes from Hero too.
  - Empty boxes fill in on their own, and each course page says which boxes are from Hero.
  - Where you typed something different, **Hero has different marks** shows what differs, and one tap uses Hero's. Nothing you typed changes without that tap.

### Fixed
- **Hero's marks fill the Grades tab sooner** ([#30](https://github.com/NoneGS1/econ315-simplecalculator/pull/30)): when the app reads Hero in the background, empty boxes in the Grades tab now fill in right away, not on the next start. It still waits while you're on a course page.
- **Management participation from Hero** ([#29](https://github.com/NoneGS1/econ315-simplecalculator/pull/29)): Management's marked lessons in Hero now fill its **Participation & activities** box in the Grades tab (their average, if there are several), like Programming 2's quizzes and Circular Economy's projects.
- **Marks on lessons you missed** ([#28](https://github.com/NoneGS1/econ315-simplecalculator/pull/28)): when Hero has you as absent for a lesson but still gives it a mark (a group project handed in by your group, for example), the app now shows that mark, like Hero does. Before, it was left out, so a Circular Economy project could be missing from the Hero tab and the Grades tab.
- **First Principles of NewUU is pass/fail** ([#25](https://github.com/NoneGS1/econ315-simplecalculator/pull/25)): it now shows P or F and doesn't count toward the GPA, like History of Uzbekistan.

## 2026-12-17

### Added
- **Hero for everyone, midterms and your student ID from Hero** ([#23](https://github.com/NoneGS1/econ315-simplecalculator/pull/23)): the Hero tab is out of testing. Everyone in the class groups sees it, and nothing changes for those who don't connect Hero.
  - **Midterms from Hero**: when Hero has a midterm that isn't in the Grades tab yet, one tap puts it there: **Use your midterms from Hero** on the Grades tab does every course at once, and each course page (and its page in the Hero tab) has its own button. Nothing changes until you tap.
  - **Your student ID from Hero**: if you haven't added your student ID for exam rooms, connecting Hero fills it in, and the ID card says "From Hero". You can still change it or clear it, and a cleared ID isn't filled in again. Only the ID is taken from Hero's profile, not your name or photo.
- **Pass/fail courses, and the GPA with this semester** ([#21](https://github.com/NoneGS1/econ315-simplecalculator/pull/21)): in the Hero tab, pass/fail courses such as History of Uzbekistan show **P** or **F** instead of a letter grade, and don't count toward the GPA. Before their exam, they show the exam score needed to pass.
  - The app reads each course's page in Hero once, to see whether it's pass/fail and how many credits it has, and keeps it on your phone.
  - Fall 2026, still going on, now counts each of your courses with the grade the Grades tab predicts, once you've entered your scores there.
  - Every semester is listed under the GPA chart, without opening **Show N semesters** first. The overall GPA also shows what it is with Fall 2026 so far.
  - Like before, only group admins and a few testers see the Hero tab.
- **GPA from Hero, in testing** ([#20](https://github.com/NoneGS1/econ315-simplecalculator/pull/20)): the Hero tab now shows your GPA and how it has changed from semester to semester. Hero doesn't send a GPA, so the app works it out from your final grades and the credits in Hero, on the university's 4.5 scale.
  - **Overall GPA** of the semesters that are over, at the top.
  - A **chart of your GPA by semester**. Tap a point to see that semester's GPA, credits and courses. The semester going on now shows a GPA **so far**, an estimate until its final grades are in.
  - **Show N semesters** lists the same numbers, with how much each semester went up or down. Tap one to see its courses.
  - The semester menu shows the GPA of the semester you picked, and semester names read "Fall 2026" instead of "FALL 2026".
  - Like before, only group admins and a few testers see the Hero tab.
- **Exam needed, from Hero** ([#19](https://github.com/NoneGS1/econ315-simplecalculator/pull/19)): before an exam, the Hero tab shows the lowest exam score you need for each grade. Hero's final grade is 60% admission rating + 40% exam. Until Hero sets your admission rating, the scores come from your rating so far.
  - The course list shows the score needed for the next grade up, as the Grades tab does.
  - Each course now opens its own page, which is less cluttered than the long card before. It shows admission rating + exam = final grade, then **Exam needed**, then **Attendance**: a bar towards the absence limit, with missed classes grouped by day. **Marks** come last.
  - Like before, only group admins and a few testers see the Hero tab.
- **Hero tab, in testing** ([#18](https://github.com/NoneGS1/econ315-simplecalculator/pull/18)): Hero now has its own tab, with your grades as well as your attendance.
  - It opens on the semester going on now, and a menu at the top switches to any other semester. Before, it always showed the first semester in Hero's list.
  - Each course shows its grade so far (the final grade with its letter, or the latest rating or average) and its absences.
  - Tap a course to see all of Hero's grade columns: average, midterm, rating, admission rating, exam and final grade. Below them is every marked lesson and every class you were late for or missed.
  - Like before, only group admins and a few testers see it.
- **Attendance from Hero, in testing** ([#17](https://github.com/NoneGS1/econ315-simplecalculator/pull/17)): the Grades tab can connect to Hero, the university's platform, and show the absences you've used and have left in each course. The badge turns amber when 2 or fewer are left, and red when none are.
  - The app logs in to Hero from your phone. Your password isn't saved, and Hero's login stays only on your phone. Nothing from Hero goes through the bot's server.
  - **Disconnect** removes the login from your phone.
  - For now, only group admins and a few testers see it.

### Changed
- **Collapsible materials** ([#16](https://github.com/NoneGS1/econ315-simplecalculator/pull/16)): the Materials tab shows one card per course with its code and number of links. Tap a course to open or close it. The app remembers which ones you left open.

### Fixed
- **Hero tab: our courses use their own formulas** ([#22](https://github.com/NoneGS1/econ315-simplecalculator/pull/22)): Hero's ratings and admission ratings don't follow our courses' formulas, so the exam scores the tab showed for them were wrong. Until their final grades are in, our five courses now go by the Grades tab, which uses each course's formula from its syllabus.
  - The course list shows the grade the Grades tab predicts, and the final exam score the next grade needs. A course without scores there asks you to add them.
  - Each course's page shows the predicted grade, with **Edit your scores** (back returns to the page), and the final exam score each grade needs. Hero's own numbers are listed below them, but not used.
  - Hero sometimes shows a final grade before the exam. It now counts only once the exam is in, in the list, on the course's page and in the GPA so far. The tab says which courses Hero does this for.
  - The GPA so far counts our courses with the Grades tab's prediction, and leaves out those without scores there instead of guessing from Hero's ratings.
  - Other subjects, such as languages, still go by Hero's admission rating and its 60/40 rule.

## 2026-12-16

### Added
- **Your exam rooms in the app** ([#14](https://github.com/NoneGS1/econ315-simplecalculator/pull/14)):
  - Admins link the Google Sheet of rooms with `/sheet <link> [name] [first exam day]`, in the topic where updates should go. The bot reads the university's room distribution as it is, and other layouts too: one row per exam, task or group session.
  - Add your student ID once in the Deadlines tab. It's saved on your phone. The app then shows each of your exams with its time and room, under **Just for you**. Your exams also appear under Due soon and on each course's page.
  - Sheets of groups work too: pick your group in the app.
  - Deadlines that differ between students can come from a sheet the same way.
  - `/sheets` lists the linked sheets, and `/sheet_delete` unlinks one.
- **Recheck** ([#14](https://github.com/NoneGS1/econ315-simplecalculator/pull/14)): tap it in the app to read the sheet again. Sheets are never read on a timer, only when linked and when someone taps Recheck, and one read serves everyone for 2 minutes. Changed rooms and times are marked with what they were ("Moved from MATH 106"), and the bot posts one short notice in the topic, at most every 2 hours.

### Changed
- **Student ID before the room list is out** ([#15](https://github.com/NoneGS1/econ315-simplecalculator/pull/15)): the Deadlines tab now asks for your student ID even before any sheet is linked, so you can save it early. Your rooms show up as soon as an admin links the sheet.
- **No `/setup` after deploys** ([#15](https://github.com/NoneGS1/econ315-simplecalculator/pull/15)): when a deploy changes the command menu or the app button, the bot registers them again by itself.

## 2026-12-15

### Added
- **Redesigned class app** ([#13](https://github.com/NoneGS1/econ315-simplecalculator/pull/13)):
  - Three tabs at the bottom: **Grades**, **Deadlines** and **Materials**. Tap a course to open its own page, and use Telegram's back button to return.
  - Grades shows your predicted GPA, each course's grade with the final you need for the next grade, and deadlines due in the next 3 days.
  - Each course page shows your grade on the university scale, a slider and a box for the final that move together, and the final needed for every grade (tap one to try it). The course's own deadlines and materials are at the bottom.
  - Deadlines are grouped into Today, Tomorrow, Next 7 days and Later, with the time left and the course or topic. The tab shows how many are due within 3 days.
  - The app follows Telegram's light or dark theme and colours, with haptic feedback and an **Add to Home Screen** shortcut.
  - Your scores are also backed up in Telegram's storage on your phone, so they aren't lost if the app's web storage is cleared.
- **Buttons into the app** ([#13](https://github.com/NoneGS1/econ315-simplecalculator/pull/13)):
  - `/app` and `/pin_app` give Open app, Deadlines and Materials buttons. In a course's topic, there is also a button straight to that course.
  - Deadline announcements and reminders have a button to the app's Deadlines tab.
  - `/start` has an Open app button.
- **Topic names in the deadline list** ([#13](https://github.com/NoneGS1/econ315-simplecalculator/pull/13)): `/deadlines` and the app show the topic each deadline belongs to. The bot learns a topic's name when `/deadline` is used in it, and when a topic is created or renamed.
- **Bot description** ([#13](https://github.com/NoneGS1/econ315-simplecalculator/pull/13)): `/setup` fills in the text people see before they start the bot, if it's empty.

### Changed
- A score above 100 is now marked red and ignored until you fix it, instead of silently counting as 100 ([#13](https://github.com/NoneGS1/econ315-simplecalculator/pull/13)).

### Fixed
- "Quizs" is now "Quizzes" in the Programming 2 page ([#13](https://github.com/NoneGS1/econ315-simplecalculator/pull/13)).

## 2026-11-25

### Added
- **Deadlines in the app** ([#12](https://github.com/NoneGS1/econ315-simplecalculator/pull/12)): a Deadlines tab, plus the next three on the Overview. Deadlines due within 1 day are marked red and within 3 days amber. Tap one to open its topic. The app proves who you are with Telegram's signed login data, and only shows deadlines from groups you're in.
- **`/pin_app`** (admins): posts an "Open app" button in the current topic and pins it. This is the quickest way into the app from the group, because Telegram only offers bots a menu button in private chats ([#11](https://github.com/NoneGS1/econ315-simplecalculator/pull/11)).
- **Professors' official links** for each course ([#9](https://github.com/NoneGS1/econ315-simplecalculator/pull/9)):
  - Game Theory: the professor's course page, plus the bonus-points sheets for the 13:30–15:30 and 15:30–17:30 tutorials.
  - Programming 2, Circular Economy and Econometrics: the professor's Telegram channel.
  - Principles of Management: the class participation sheet. Its Drive is the professor's own.
- **Course materials** ([#8](https://github.com/NoneGS1/econ315-simplecalculator/pull/8)): every course tab in the app has a Materials card with the class Drive folder and the syllabus post. New `/materials` command gives the same links as buttons.
- **All five Fall 2026 courses in the calculator app** ([#7](https://github.com/NoneGS1/econ315-simplecalculator/pull/7)), using the grading weights from each syllabus:
  - Each course tab has score inputs and an expected-final slider, and shows your grade, the points you have before the final, and the final score needed for every letter grade.
  - The Overview tab shows each course's predicted grade, the final needed for an A and an A+, and a credit-weighted GPA.
  - A switch sets whether ungraded items count as 100 or 0.
  - Everything is calculated and saved only on your own device.

### Changed
- The `/` menu now shows just **`/app`** and **`/help`**, since the app covers everything ([#12](https://github.com/NoneGS1/econ315-simplecalculator/pull/12)). `/score`, `/need`, `/materials` and `/deadlines` still work as shortcuts and are listed in `/help`. Admins also see `/deadline`, `/deadline_delete` and `/pin_app`.
- The app is now called **Class app** ([#12](https://github.com/NoneGS1/econ315-simplecalculator/pull/12)).
- `/calc` is now **`/app`**, since the app also has course materials. `/calc` still works. The menu button in private chats is now called **App** ([#11](https://github.com/NoneGS1/econ315-simplecalculator/pull/11)).

### Removed
- Tracking parameters (`authuser`, `ouid`) from the shared links ([#9](https://github.com/NoneGS1/econ315-simplecalculator/pull/9)).

## 2026-11-24

### Added
- **Deadline reminders** ([#6](https://github.com/NoneGS1/econ315-simplecalculator/pull/6)):
  - Admins add a deadline with `/deadline 05.12 23:59 Title` in a topic.
  - The bot announces it in that topic, then reminds the topic 3 days, 1 day and 3 hours before. Times are Tashkent time.
  - `/deadlines` lists upcoming deadlines privately. `/deadline_delete` removes one.
- **Calculator mini app** (`/calc`) with sliders, the letter grade and a final-needed table ([#6](https://github.com/NoneGS1/econ315-simplecalculator/pull/6)).
- **Letter grades** from the university scale: A+ 93, A 85, B+ 75, B 65, C+ 60, C 50, D 40 ([#3](https://github.com/NoneGS1/econ315-simplecalculator/pull/3)):
  - `/need A 70 20` gives the final needed for one grade.
  - `/need 70 20` gives a table for every grade.
  - `/score` now shows the letter grade.
- **`/need`** and nicer formatted replies, with the working in a collapsible block ([#2](https://github.com/NoneGS1/econ315-simplecalculator/pull/2)).
- **First version** on Cloudflare Workers ([#1](https://github.com/NoneGS1/econ315-simplecalculator/pull/1)):
  - `/score` calculates the Game Theory 30% component.
  - In the group, answers are private to the person who asked (ephemeral messages).
  - Inline mode: type `@bot 72 85 10` in any chat.

### Changed
- `/start` is a short introduction, and `/help` lists the commands ([#3](https://github.com/NoneGS1/econ315-simplecalculator/pull/3)).
- Examples use made-up scores ([#4](https://github.com/NoneGS1/econ315-simplecalculator/pull/4)).

### Fixed
- In groups with topics, replies now appear in the topic where the command was typed, not in General ([#5](https://github.com/NoneGS1/econ315-simplecalculator/pull/5)).
- The bot's web address stays switched on after every deploy ([#2](https://github.com/NoneGS1/econ315-simplecalculator/pull/2)).
