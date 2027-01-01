# Changelog

Every change people can notice, newest first. Releases are tagged from 0.1.0 on; earlier entries are grouped by the date they reached the main branch. The app shows this file at /changelog.

When you change something people can notice, add a line under Unreleased in the same pull request. Keep to the format below, because the page reads it: `##` for a date, `###` for a group, `-` for one line of plain text.

## Unreleased

### Added

- Side panel in the Chrome extension. It stays open next to the page and shows the application in the tab you are looking at: the form's fields, with the AI drafts to check and the empty required fields first. In its chat you say how to answer: a message about the whole application ("I expect 25,000 PLN on B2B, I can start in March") is kept as an instruction and the drafts already in the form are written again; click a field in the form or in the panel and the next message rewrites only that field. An instruction can be kept for every application. The instructions stay in the browser and go to the app only with a fill.
- Applications in progress, in the side panel: every offer on your apply list with its CV's state, the tab it is open in and how far its form is (open, filled with drafts to check, sent). "Apply" opens the offer in a new tab, "Go to the tab" returns to a form that is waiting.
- A form opened from an offer on your apply list fills by itself, without a click on "Fill". You still send every form yourself, and a switch in the side panel turns this off.

### Changed

- Applications, "Active": the list is split into sections. Applications past "Applied" come first, with the furthest stage on top. Below them are the ones to follow up on, the ones still waiting for a reply, and the ones with no reply for 21 days, which are collapsed. Nothing changes status by itself: "Mark all as No response" closes the silent ones after you confirm, and you can undo it. A note or a mail on an application restarts the wait.
- The other tabs, the Google Sheet and the MCP list now put later stages first, then "Applied", then closed applications.
- The file of a CV or cover letter written for an offer has the company in its name, for example Jan_Kowalski_CV_Acme.pdf.
- With your instructions, answers are drafted by the model instead of being copied from the answer bank, so they are marked as drafts to check.
- The extension needs Chrome 116 or newer.
- Find work is now a list of well-matched offers from the job index (the jobs lab running next to newrole.it) that opens at once, with no search to start and no wait. The filters beside the list are proposed from your profile, the country from your home city or locations (else Poland), and only the filters and the interface language go to the index, never your name or CV. The list follows the country and work mode strictly: with Poland and remote you see remote offers for Poland and remote offers open across the EU, EMEA or the whole world, and nothing else. Offers come best fit first, good and strong matches only, with weaker ones when you ask for them; each shows the title, company, place and work mode, the pay (marked when the posting states it), the date, the fit with its main strength and risk, and opens to what the role covers. While you look, newrole.it reads the top of the list live and evaluates it against your CV until 10 offers fit or 20 were tried; closed postings and ones that clearly don't fit leave the list, and any other offer can be evaluated with one click. Add puts an offer into your offers, Dismiss hides it for good, and offers you already have do not show. The filters can be saved to your profile. It is on only when JOB_SEARCH_URL and JOB_SEARCH_TOKEN are set. It replaces the search you had to start and wait for.
- The jobs lab's API for newrole.it gets POST /api/browse, which answers the list from the index straight away.

### Fixed

- The "Copy" button now says "Not copied" for 2 seconds when the browser refuses access to the clipboard or has none, instead of doing nothing, so you do not paste old clipboard content by mistake.
- Offers on theprotocol.it can be tailored again. The site refuses newrole.it's own request for the page (it answers 403), so the CV used to be written from the title alone or the offer could not be read at all. On a job board the extension now sends the offer's text from the page you have open, and an offer ticked on a results list whose page cannot be read waits as "Needs the offer text" until you open it, instead of getting a CV written blind. LinkedIn works as before.
- "Tailor CV" in the extension no longer ends with nothing saved when newrole.it cannot read the page by itself: when the page names the company and the role, the offer is added to your offers and your apply list from them.

## 0.4.0 (2027-01-01)

### Nowe

- Napraw test, który raz przechodzi, a raz nie: „Testy całych dróg”
- Przycisk „Kopiuj” mówi, gdy kopiowanie się nie uda
- Find work as a list that opens at once, from the jobs lab's /api/browse (#54)
- sections in the active list, silent applications sink by themselves (#49)
- side panel with a chat for answers, applications in progress, forms of listed offers fill by themselves

### Poprawki

- on a job board the extension sends the offer's text from the open page (#53)

## 0.3.0 (2026-12-06)

### Added

- Apply list in the Chrome extension: tick offers on justjoin.it, theprotocol.it and LinkedIn result lists and newrole.it tailors a CV for each in the background. The popup lists every offer with its state, a link, "Download CV", "Open in the editor", "Remove from the list", "Try again" for one that failed and "Tailor anyway" for a likely duplicate. The offer panel and the form panel get "Download CV". On LinkedIn only the text of the offer you opened yourself is sent, and nothing is clicked or fetched for you; next to Easy Apply you get "Download CV" and upload it yourself. The extension sends the ticked cards' address, title and company; npm run worker can run the tailoring as a process of its own (TAILOR_WORKER=external on the server).
- After you open an offer from the apply list and click Apply, the form on the company's recruitment system or on justjoin.it gets the CV written for that offer, and the form panel names the offer.
- Find work, a tab of its own: newrole.it proposes search filters from your profile, and on Search the job index (the jobs lab running next to newrole.it, which reads offers straight from employers' recruitment systems and career sites) runs a full search with those filters only, without your name or CV. newrole.it reads up to 60 of the best matches live, drops closed postings and ones that clearly don't fit, evaluates up to 30 as "Is it worth applying" against your CV and filters, and shows them in one table you can sort, with the pay range (marked when the posting states it), place, work mode, publication date, the main strength and risk, and a row that opens to what the role covers. The rest can be evaluated one by one. Add puts an offer into your offers, Dismiss hides it from later searches. It is on only when JOB_SEARCH_URL and JOB_SEARCH_TOKEN are set, and deleting your profile also deletes your searches in the index.
- The jobs lab gets a token-protected search API for newrole.it, and runs on zod 4 and Next 16.4.6 like newrole.it.

### Changed

- "Tailor CV" in the extension runs as a background task, like the apply list: its steps survive a restart of the app, and the offer joins your apply list so the form gets its CV.

### Security

- Dependencies with open security alerts were updated: vitest in the jobs lab (which drops old vite, esbuild and tinypool), hono, @hono/node-server, cross-spawn, and effect through an override.

## 0.2.0 (2026-11-23)

### Changed

- My CV is one table of all your CVs, with a filter (all, general, for offers) and a search by name, company or role. Each CV shows when it was created and changed, the applications sent with it and where they ended up (offers, in process, waiting, rejections, no response, withdrawn), and how many employers replied. Each CV can show the applications sent with it, its cover letter and a preview; cover letters are listed below the CVs, by the CV they belong to.

### Fixed

- The extension no longer records a form as a job application because it has a file to upload or a job word somewhere in its text. Outside the known recruitment systems it now records only on a page whose address or title is about a job. Before, pull requests, a mail and an admin panel form were saved as applications, and what was typed in them went to the saved answers.

## 0.1.0 (2026-11-23)

The first tagged release. Everything below Unreleased up to here reached the main branch before it.

### Changed

- The contributor licence agreement is gone. A contribution is licensed under AGPL-3.0, like the rest of the project; the pull request template no longer asks you to agree to anything else.
- The match score's readings and targets no longer name the skills they come from; the line at the end of the page still credits them.
- The banner at the top of the README shows the newrole.it name only.

### Fixed

- The extension now leaves out a form field hidden by a clip-path such as inset(0 100% 0 0). Chrome reports those zeros as 0px, which the extension did not read as zero, so it could fill such a hidden field and send what was in it.

### Changed

- The Chrome extension and Claude Code's newrole tools now speak English as well as Polish. The extension follows the browser's language: its popup, options, the panel on application forms, the panel on offers and the LinkedIn panel. The MCP server's prompt titles and tool replies follow the system's language, or NEWROLE_LOCALE=pl or en when you set it. A note or a default company name that the extension writes into your applications is in your browser's language. The web app manifest describes the app in your language.
- Offers and Applications are one tab now: Applications. Its first group, To apply, has the offers you added and have not applied to yet, with Add offer at the top; Applied on an offer turns it into an application and moves it to Active. The Offers tab is gone and /offers opens To apply. Each offer keeps its own page.
- The repository is now github.com/newrole-it/CEO. Clone it with git clone https://github.com/newrole-it/CEO.git newrole.it. Security problems are reported privately on its Security → Advisories page.

### Added

- Each offer has Is it worth applying (/offers/<id>/evaluation, and a card on the offer's page): an answer before you tailor a CV. Code scores five things against your general CV and your profile: the requirements (with the same check as the match score), the level of the role against yours, the pay against the expectations in your profile, the work mode and place, and the posting itself (how old it is, who published it, its warning signs). A part with no data says unknown and stays out of the score; without the requirements there is no score at all. The weights are 45, 15, 15, 10 and 15; from 60 the answer is worth applying, from 50 worth considering, below that better to skip. A required item your CV does not show at all, or a closed posting, makes it better to skip whatever the score; pay under your minimum or a posting that shows little sign of hiring keeps it at worth considering. Each gap comes with an honest way to handle it, and the page says when your CV, the offer's text or your profile changed since.
- Stories (/stories, in the menu): your interview stories, each as situation, task, action, result and what you took from it, with the themes it suits. The model can draft stories from your CV; a draft keeps only sentences whose numbers and names are in your data, leaves the result empty when your CV states none, and stays a draft until you save it.
- Each offer has Interview preparation (/offers/<id>/interview, and a card on the offer's page and, during interviews, in the application's drawer): likely questions by who asks (a recruiter, the hiring manager, the team), each tied to a requirement of the offer or marked as a general one; which of your stories answers each requirement and which have none yet; the required items your CV does not show, with a way to talk about them; and questions for you to ask, drawn from what the offer says or leaves out. It works without a model too, from rules.
- Each offer has About the company (/offers/<id>/company, and a card on the offer's page): the company's other open postings, your earlier applications and offers there, and statements on its product and strategy, recent moves, engineering culture, likely challenges and competitors. Every statement carries its source, and code checks it: a quote must be in the offer's text, or on a web page newrole.it read itself (politely, under the same source rules as offers) and found the quote on. A statement code cannot confirm is not shown, so an axis with nothing confirmed says it is unknown. Web research runs only with Claude Code as the model; the page also gives your angle for the role, built from your own CV, and questions worth asking.
- The statistics page shows patterns in your results: which kinds of application (by the CV's match score, the offer's evaluation, a tailored CV, a cover letter, work mode, who published the offer, the posting's age, and how it reached the tracker) got replies and interviews more often than the rest, and the stage most rejections come at. Nothing shows before 5 applications have an outcome; a group is compared only with at least 8 on each side, and a difference of 20 points or more is marked clear. Every row shows its counts.
- The statistics page lists who is due a follow-up: an application with no reply after 7 days, and again a week later; after 21 days of silence it is cold and can be marked No response; after a reply, every 3 days of quiet; your own next-step date comes first.
- Claude Code's newrole tools have offer_evaluate, company_brief, interview_prep, stories_list, story_save and applications_patterns.

- The home page is a dashboard once you have a profile. It shows how your applications are going (sent, replied, interviews, job offers, counted over all time, with a link to the full statistics), your general CVs, and the eight CVs for offers changed last with each application's status. Dashboard is the first item in the menu, and signing in and the logo lead to it.
- The dashboard has Gather everything into the general CV. It finds what you changed by hand in your other CVs (a CV for an offer is compared with what the model last wrote for it, so the model's own rewording does not count), and the model writes those changes into the general CV you pick: one clear line where two say the same thing, nothing removed, nothing about the company a CV was written for. You see its notes and the CV before and after, and nothing is saved until you choose Save as a new version; the state before stays in the version history. A line that would add a number none of your CVs has keeps its old text, and so does one whose new version would lose something the general CV had. Once you save, the same changes are not offered again; each CV they came from gets a version in its history that says so.
- An offer's page can delete the CV or the cover letter written for that offer (the bin next to each under Documents for this offer). The offer, its application and the other document stay, and you can tailor a CV again.
- The Chrome extension has Tailor CV on the offer you have open. One click adds the offer to yours and tailors your default CV to it without leaving the page; the panel shows the steps and then the match score, the required requirements you meet, what is missing, the ATS keywords before and after, and a link to the editor. An offer that already has a CV shows its score right away.
- Tailoring a CV to an offer runs in steps you can watch: reading the offer, checking your CV, the match score, tailoring, checking and rewriting bullets, an ATS check and a check of numbers and names, then the cover letter and its check. Each step shows what it found; one that fails is marked and the rest go on without it.
- Each offer with a tailored CV has a match score page (Match score on the offer's page, /offers/<id>/match). Code counts the score from the offer's requirements: required 70 %, nice to have 30 %, a partial match counts as half, and a requirement only counts as met with a fragment of your CV or profile that shows it. The page also shows each requirement with its evidence, your strengths, what the CV leads with, points for the letter, the offer's keywords with how often each appears before and after tailoring, an ATS checklist, questions about numbers you could add, the offer's warning signs, and what each step did. A CV tailored earlier shows it after Generate again.
- Profile has LinkedIn and CV (/profile/linkedin): your default CV beside the LinkedIn profile kept here (roles, titles, years, skills, headline, About), and texts for LinkedIn written from the CV for you to paste: a headline, About, role descriptions and skills.
- The repository carries 22 CV and job-search skills from paramchoudhary/resumeskills in .claude/skills, linked from .agents/skills, so Claude Code finds them in any clone. Tailoring, the match score, the bullet check, the cover letter and the LinkedIn texts follow job-description-analyzer, resume-tailor, resume-ats-optimizer, resume-bullet-writer, resume-quantifier, cover-letter-generator and linkedin-profile-optimizer, under newrole.it's rule that nothing you have not said goes into a CV: where a skill would estimate a number, the app asks you for it instead.

### Changed

- Save as general also works for a CV for an offer whose general CV was deleted: you pick which general CV to save into, or make it a new general CV, and the two are linked from then on.
- An uploaded PDF and its editable version are one CV. "Create an editable version" makes the same CV editable instead of adding a second one next to it, so it has one card, one letter and one default; the uploaded file stays in its history as the original, to download from the CV's row. From then on the CV's PDF, the one the extension attaches included, is made from the editable version. CVs made the old way, a PDF with an editable copy beside it, are merged into one when the app starts: the copy keeps its edits and takes the PDF's title, default, applications and letter.
- Every PDF of a CV or letter that leaves the app, downloaded, attached to a form by the extension or saved by Claude's cv_export_pdf, is kept in its version history with the version it was made from, and each such version has a PDF button. Making the same PDF again adds nothing.
- My CV keeps a cover letter next to each general CV: General shows one card per CV, the default on top, with the CV and its letter as rows, the way For offers shows an offer. A CV without a letter has "Add a letter": the model writes one with no company or role, you paste your own (the greeting, paragraphs and sign-off are found by their layout), or it starts blank. A letter for an offer, on its page, when tailoring or in the extension's form, is now made from the general letter of the CV it was tailored from (else the default CV's), and keeps your greeting and sign-off when it is in the same language. In the editor, a general CV and its letter switch like an offer's. Duplicating a CV copies its letter; deleting one asks whether to delete the letter too. Claude Code's cv_list names each CV's letter.
- My CV is easier to scan. For offers shows one card per offer, the one changed last on top, with the application's status in the tracker's colours or "Not applied", the CV and letter as compact rows, a "Write a letter" row when the letter is missing, and a search from four offers up. General lists its CVs as the same rows.
- newrole.it is now the CV app: your profile, My CV, Offers, Applications, Answers. The offer feed, saved offers, companies, sources, sync and coverage are gone from it, with the worker's crawling: the engine that finds offers on its own moved to the @newrole/ats and @newrole/job-index packages, for a separate deployment, and apps/jobs-lab tests it (npm run jobs-lab, npm run jobs-lab:smoke).
- Add offer reads the whole posting from its link (the employer's ATS or the page's structured data) and keeps it for you: each offer has its own page with its text, which you can edit, paste or read again, the CV and letter written for it, its application and a note. A page without structured data comes back with the text read from it, for you to check before it is added. Tailoring a CV or writing a letter reads that text first.
- Tailoring a CV or cover letter reads the offer's text from its page on any site, job boards such as justjoin.it included, so you no longer paste it by hand. From a job board or LinkedIn it is read when you tailor, kept in memory for 15 minutes and never stored. robots.txt, a site owner's opt-out, an AI opt-out on the page and login or bot walls still stop it; LinkedIn's robots.txt disallows every page, so a LinkedIn offer still needs its text pasted. The engine's crawler still never reads job boards or LinkedIn.
- My CV has two tabs: General, the CVs everything starts from, and For offers, the CVs and letters written for one offer, grouped by offer with the application's status.
- Links to /jobs/… open the offer under /offers.
- The extension's popup has Add this offer to newrole.it: the app reads the offer on the open tab and keeps its whole text, then its page opens; a page that needs checking opens Offers with the link filled in.
- Claude Code: offers_list, offer_add and offer_get replace the job search, feedback and company tools, and the hunt and review prompts.
- The repository is laid out as apps and packages: newrole.it in apps/newrole, the Chrome extension in apps/extension. npm run go, dev, build, start, worker and mcp still run from the root, and .env stays there.
- The repository holds three apps, each with its own packages and docs: newrole.it in apps/resume-engine-optimization, the Chrome extension in apps/reo-extension, and jobs lab, the offer search over ATS boards, in apps/jobs-lab. npm run go, dev, build, start and mcp still run from the root, and .env stays there.
- .env has a flag per app, "on" or "off": APP_RESUME_ENGINE_OPTIMIZATION, APP_REO_EXTENSION and, written in by npm run go the first time it sees jobs lab, APP_JOBS_LAB (off). npm run go prepares and starts only the apps that are on, and skips one whose folder is gone.

### Removed

- newrole CV (apps/cv) and npm run export:cv: newrole.it itself is the CV app now.
- The setup step for the offer index, and the taste section of the profile (what you liked in offers of the feed).

### Added

- Improve with AI in the CV editor: the sparkles icon on a section's title or text, or the panel's tab of the same name, rewrites one section to polish it, shorten it or make it stronger for a recruiter, with your own notes if you like. It works under the rules of tailoring (companies, roles, dates and numbers stay, names nothing backs are listed to check), shows the changes before you apply them, and keeps the state before in the versions.
- The extension writes the cover letter a form has a place for: the app reads the whole offer and writes a letter for that offer and company from your CV, after your last 3 letters (the ones in My CV and the ones you sent in forms). When the app knows the offer or can read it from its link, the letter is kept as the offer's letter. A text box gets its text and a file field its PDF, both marked as a draft to read. An offer that already has a letter gets that one. A field for a reference letter or a letter of recommendation never gets the cover letter. Writing a letter on an offer's page reads your last 3 letters too.
- First steps: a card at the top of Offers and My CV leads a new account from its profile to the first offer, a CV tailored to it and the application, one step at a time. Hide puts it away; the account menu brings it back.
- How to edit: the CV editor explains itself on the first visit, pasting a photo, the buttons next to entries, links, the outline and the shortcuts included. The question-mark button in its toolbar opens it again.
- /features explains every screen, button and switch of newrole.it and the Chrome extension. It is linked from the header, the footer, the account menu, the home page, First steps and the extension's popup.
- The extension's popup says under each switch what it does, and "Co robią te opcje?" opens /features.
- CONTRIBUTING.md, CODE_OF_CONDUCT.md, SECURITY.md, issue forms, a pull request checklist, .editorconfig and .nvmrc.
- Saved has a CV ready tab: offers you tailored a CV or cover letter for and haven't applied to yet, liked or not. Each saved offer shows the CV and letter written for it; a ready one has Download PDF and Applied, a sent one links to its application. Tailoring adds no Like, so it doesn't change what your feed learns.
- Add offer under Offers: paste the link to an offer newrole.it doesn't have and it is read from the page (ATS, structured data, or the page text), checked by you and added, so you can tailor your CV and cover letter to it, save it or mark it as applied like any other offer. It shows as Added by you. LinkedIn links are refused; for a job board that is never read you enter the company and role and paste the offer's text when tailoring. A Google Careers link from your recommendations, which asks for a Google sign-in, is read from its public page instead.
- Tailoring a CV picks up to 15 keywords from the offer, in its own words, and works those your CV or profile backs into the bullets, skills and profile where they belong, once or twice each, never as a list. The Tailoring tab shows how many are in the CV, which you have but this version leaves out, and which your data doesn't show. A keyword the model added without backing is listed under Check before sending.
- An AI usage tab (/usage): every model run, per task, with its input, cache and output tokens and its cost at API prices, in dollars and złoty, for the last 24 hours, 7 days, 30 days or all time. With Claude Code the cost is the one it reports itself; on a Claude subscription that figure is not billed, it is what the same work would cost on the API. Runs that timed out are counted apart. The tab is there for every account on a local install and for admins elsewhere.
- The offer search takes tags: roles from a list in ten groups (Leadership, Software development, Technologies, Architecture, Data & AI, DevOps & cloud, Testing & QA, Security, Product & delivery, IT operations & support), titles from the offers in the index with how many there are, or free text, where every word has to be in the title or the employer's name. An offer is shown when it matches any of up to 12 tags, and each tag stays in the link. Words match whole, ignoring case and diacritics, so "cto" no longer finds "Director".
- With a country picked, the Where filter can hide remote roles tied to another country: a remote offer stored with another country (such as "Remote" with a company address in the US) is left out, and one open to a region that covers the country, such as EMEA, stays.
- The CV photo can be pasted (a screenshot or a copied image) and framed in a circle or a square, on the sheet and in the PDF.
- Applications has an Open sheet button once you saved a Google Sheet's link in Settings.
- npm run export:cv writes newrole CV as a repository of its own, with every package it needs, its own README, CI and commands, ready to push; run again in a clone of it, it brings in what changed and leaves local data alone. docs/publishing.md has the steps.
- newrole CV, a separate app in apps/cv: build your profile from a CV PDF, pasted text, LinkedIn's data export or your LinkedIn page read by Claude in your own Chrome, then paste a link to a job offer and get your CV tailored to it, with a cover letter, in the same A4 editor, with versions, the CV audit, a print view and PDF. It also makes a CV from the profile, keeps form details for the CV header and audits the profile. It runs on its own (npm run cv, port 43124), keeps everything in files rather than a database, reads offers with the same source policy and robots.txt rules as newrole.it, and keeps at most 300 characters of an offer on disk.
- The index holds IT offers only, and all of them: QA, developers, DevOps, data, security, product, design, IT project and program managers, analysts, IT support, directors and VPs. Offers outside IT, test posts and candidate pools are left out on every read.
- Every offer stores its countries and remote regions, from the ATS's own fields where it has them, then from the location text (with a GeoNames list of large cities). An offer that says nowhere it is is left out.
- BLOCKED_COUNTRIES: countries whose offers never enter the index. Russia and Belarus by default.
- An outside board catalog: npm run catalog imports freehire's board list as candidates and checks each board on its own platform (it exists, it is the company, it has placed IT offers) before it reaches the index, and again on every daily read.
- Offer cards show the date the employer posted an offer beside the day the index first saw it, and mark an offer posted over a year ago. Such an offer loses 10 points in the ranking.
- Salaries convert with NBP table A rates, read every 12 hours, for every currency NBP lists.
- Workday tenants are read from the career site's own job search, every posting instead of the first 100 in the sitemap, and freehire's list of 7,587 Workday tenants is imported as catalog candidates.
- Personio companies that turned their XML feed off are read from their career page's search, so their offers are no longer missed as "not found".
- npm run catalog -- discover finds boards in Common Crawl's URL index (Traffit, Workday, Teamtailor, Recruitee, Personio, BambooHR, Breezy, Pinpoint, Greenhouse, Lever, Ashby, Workable) and adds them as candidates; each is checked on its platform before it reaches the index.
- Offers a recruiter or job platform lists for an employer it does not name are marked: the card shows "Firma nieznana" and "Pośrednik: name", the offer page explains it, and Claude's tools say so.

- A Sync tab (/sync): whether the worker runs, what it reads now, what waits, what failed, every board's last and next read, the task queue, and the offers cloud agents brought in.
- Offers can be read while this computer is off: a scheduled Claude Code, Cursor or Codex task runs npm run harvest, which pushes the offers to a private git branch, and the worker brings them in when it runs again. /sync gives the prompt and the hosts to allow.
- Search in a country: the list shows offers there plus remote roles open to people there. Your profile's country is the default, or your browser's region before you have a profile. Pick another country in the Where filter, type it in the search ("w USA", "Germany"), or choose All countries. Claude's jobs_search and jobs_for_me take a country too.
- Offers are placed in a country from their location text in any country, including US, Canadian and Australian states, so many more of them show their country.
- A public changelog: CHANGELOG.md and the /changelog page, linked from the footer.
- The project is now licensed under AGPL-3.0, with a contributor licence agreement for pull requests.
- A /bot page that says what the crawler does and how a site can make it stop.
- OFFER_INDEX=off runs newrole.it without an index of offers, for a service run for other people.

### Changed

- My CV lists the documents for specific offers under their offer, with the step it is at (CV ready, Applied, Passed), a Probably closed mark and a link to the application.
- Offer cards say Open CV once a CV was tailored to the offer.
- Tailoring reads the whole text of a company's job page that has no structured data, from its main part without menus and footers, instead of using the excerpt in the index.
- Tailored CVs follow the content rules of the cv-resume skill (github.com/trfi/skills): a profile of 2 to 4 sentences with the offer's terms your data backs, bullets that start with an action verb, a role's number near the top, acronyms written out once, past tense for earlier roles.
- Tailored CVs, cover letters and drafted answers follow rules against text that reads as generated: Polish ones after the miodkuj skill, English ones after humanizer-zh. Both skills are in .claude/skills for Claude Code, and the apply prompt uses them.
- Sorting by Newest in For you orders the whole list by the earliest date an offer is known, the employer's posting date when it is before the day the index first saw it, instead of reordering only the page shown by that first day.
- The seniority, company site, listed salary, last 7 days and company filters run while the list is read, so every page of results fills up instead of coming back short.
- Clearing the filters clears your own country too, so the list shows every country instead of going straight back to yours. On a phone the sort sits in the filter row.
- An editable copy of an uploaded CV takes the language of the CV's text instead of the one stored with the upload, so an English CV gets English labels and consent clause. Reading it keeps a role's summary to two sentences and puts every further sentence in its own bullet, word for word, and a bullet that starts with a short project name and a colon shows the name in bold.
- The apply prompt and the newrole skill ask Claude for the same keyword and layout rules as tailoring in the app.
- The repository is a set of npm workspaces: the CV model, the CV writing and audit, the CV editor, the profile and its screens, the matching pack, the model clients, the design system and the polite reading of job postings are packages under packages/ (@newrole/cv-core, cv-engine, cv-editor, profile, profile-ui, matching, llm, ui, offers, app-kit) that newrole.it and newrole CV both use. The matching pack no longer needs its own npm install. Tailoring a CV, the editor, the profile and the pages look and work as before. docs/architecture.md has the map.
- The crawler waits 1 second between requests to one host instead of 5 (longer when robots.txt sets a Crawl-delay).
- Candidate pools and standing posts ("Talent Pipeline", "(Evergreen)", "Future Openings", "Open Applications", "Spontanansökan", "(Internal Only)") and freelance AI-training, data-annotation and data-collection gigs are left out, as are roles that only borrow an IT word (PLC programmer, marketing automation, account manager, landscape architect).
- ERP and CRM consultants (Dynamics 365, SAP, Salesforce, ServiceNow, NetSuite) count as IT even when the title names a finance module, and Polish titles such as "Ekspert ds. Cyberbezpieczeństwa" and "Analityk Biznesowo-Systemowy" are recognised.
- Electrical and hardware engineering are no longer IT offers. Design counts only for the web, UI/UX, apps, 3D and games; graphic, brand and industrial design are left out. A title that says only "Engineer" ("Project Engineer", "Senior Engineer") counts as IT only at a company whose offers are mostly IT.
- Query expansion and the neutral profile no longer assume a technology leader in Poland: any IT role, and the country the search names.

- The product is now called newrole.it, and the repository is github.com/newrole-it/CEO. The MCP server is now called newrole: if you added it as nowarola, run claude mcp remove nowarola -s user, then claude mcp add newrole -s user -- npm --prefix /path/to/newrole.it run --silent mcp (inside the repo, approve newrole once). NOWAROLA_USER_EMAIL still works; the new name is NEWROLE_USER_EMAIL. Reload the Chrome extension at chrome://extensions after npm run go rebuilds it. The crawler now sends NewRoleBot, and robots.txt rules for NowaRolaBot still apply.
- The interface opens in your browser's language: Polish for a Polish browser, English for any other. The switch in the header still overrides it.
- Gmail is no longer searched in the background. Open a company's reply in Gmail, click the extension and pick "Użyj tego maila w aplikacji" to move that application to the next stage. A mailbox connected earlier can be disconnected in Settings to revoke its token.
- The SmartRecruiters Posting API is off by default, because its robots.txt disallows other crawlers.
- On a public address, a new email has to confirm a sign-in link before it can use an account.
- Next.js 16. The app and its production build use webpack, which Blitz needs.
- A sign-in link asks before it signs you in and shows which account it opens.
- Guest CVs, answers and applications move to your account only when you asked for the sign-in link in the same browser.
- Setting or changing a password signs out your other devices and disconnects the Chrome extension. Connect it again afterwards.
- Reading a CV needs a session, which is created for you, and is limited per hour. Very long pasted text is refused.
- A reply from a company no longer moves an application when it names a different role, or when only a recruiting system's sender name points to it. The app asks you first.
- "Only shortlisted candidates will be contacted" and similar sentences no longer count as a next stage.
- Company suggestions leave out companies you liked or applied to, and offices outside your profile's country. "Go" and "data" in ordinary phrases no longer count as skills.
- Company aliases removed from the list stop matching.
- iCIMS boards are linked, not fetched, because the vendor terms ban robots.
- The privacy policy lists every place your data goes to a language model or a search provider, and says the uploaded PDF is read in memory.
- "Why it fits" chips follow the interface language.

### Fixed

- The sign-in page's loading line and the changelog's tab title follow the interface language; before, they were in English for everyone.
- The extension attaches the CV written for the offer when there is one; before, it always attached the default CV.
- A CV uploaded as a PDF keeps its line breaks, so its sections are found and a CV made from the profile has them too. Before, the whole text arrived as one line and landed in a single section.
- After /setup and after saving a profile, newrole.it sends you to add your first offer instead of an empty My CV.
- The profile screens, /setup and the page title no longer talk about matches, scores or a job feed that newrole.it does not have.
- The profile's "Szukam też" chips are now labelled "Wcześniejsze stanowiska" (Earlier roles): they hold the earlier job titles read from your CV, and that is how the model gets them.
- Settings, the tracker's empty state and the MCP sheet_sync tool say what really happens: the Google Sheet sync goes both ways, and an offer is tracked with "Add to applications" on its page.
- The offer list in a country loads in milliseconds instead of seconds: the database keeps the offers in newest-first order, and the country filter reads the stored countries instead of matching dozens of place names in every offer's location text.
- Importing a CV or a pasted profile reads the expected salary: the minimum, the target, the currency and the contract. A yearly amount is saved as a monthly one, also when you confirm a draft that came in yearly.
- Workable and SmartRecruiters offers with an empty department, city or contract type are kept instead of skipped.
- npm run go works on a fresh clone again: packages install from package-lock.json, the site starts with webpack, and sign-in no longer fails on a package that was removed.
- A career site whose sitemap fails to load (an error, a reset connection, a not-modified answer or one broken child sitemap) no longer has its offers marked as possibly closed or closed.
- A board that answers "not modified" after an unfinished crawl is read in full instead of being parked for a day.
- Traffit boards whose later pages fail, or that run past the page limit, no longer close the offers they could not read. The same holds for capped Avature, Phenom and eRecruiter boards.
- Watched company sites close offers that disappear from the careers page.
- Offers on employer-hosted Greenhouse pages (Stripe, Databricks, Elastic, MongoDB and others) are told apart again, and closed ones close.
- Two employers using the same job number on Traffit or another per-employer system no longer overwrite each other's offer; feedback and applications stay with the right employer.
- Descriptions no longer disappear when a board's list has no text, as on Greenhouse.
- Offers that are still listed stay fresh in "For you" even when their page is not read again.
- Password sign-in works in a production build. It failed with an error because the password library was bundled without its binary.
- The production build no longer stops on two ESLint comments for a rule that was not loaded.
- Saving a CV from an old tab no longer overwrites newer changes; the editor asks you to reload.
- A missing page shows a page-not-found screen with navigation, and a database error shows an error page instead of "offer no longer available" or an empty profile.
- Offer pages and the privacy page no longer tell search engines they are the home page.
- Watching a suggested company from the empty list keeps why it was suggested.
- The one-request-per-5-seconds limit per host holds across the worker, the web app and the MCP server, not only inside each process.
- Filter pills can be cleared from the keyboard, and filter and taste popovers move focus in and back.
- The coverage page, page titles and footer navigation are translated.

### Security

- A server on a public address refuses to start with the sample secrets or passwords from .env.example.
- Resolver inputs and results are no longer written to the log, so passwords and extension tokens stay out of it.
- Password sign-in is limited per email and per address. Set TRUST_PROXY=1 behind a reverse proxy so the real client address is used.
- Routes that change data check that the request comes from the app itself, which also stops DNS-rebinding pages.
- Redirects after sign-in stay on the app's own address.
- Every redirect hop of a fetched page keeps its DNS pin, and more IPv6 forms of local addresses are refused.
- The extension never sends ID numbers, religion, LGBTQ+ or gender answers, ignores form fields you cannot see, and ignores form submissions a page fakes.
- Offer text sent to Claude through MCP is marked as page content, not instructions. CV PDF export writes only .pdf files and never replaces a file that is not a PDF.
- Security headers on every page: no framing by other sites, no MIME sniffing, a strict referrer policy.
- The Docker image runs as an unprivileged user.

### Removed

- Unused code: the old search screens, the password-reset and sign-up forms, the forgot-password mail, the pre-WXT extension files, unused components and resolvers, and unused packages. pnpm-lock.yaml is gone; the project uses npm.

## 2026-10-31

### Added

- Application stages can update from Gmail, through your own Google OAuth client. Message bodies are not stored.
- Statistics for the application tracker.
- CV versions, tailoring a CV to an offer, and a CV audit.
- Answers from application forms are kept on the application.
- Adapters for Phenom, Avature, eRecruiter and Jobvite, plus shared adapters for more JSON and HTML boards.
- Company names and aliases are matched, so an application is recognised under another form of the company's name.
- Documentation for configuration, sources, accounts and applications.
- Screenshots and a demo recording of the app.

## 2026-10-30

### Added

- An MCP server, so Claude Code can search offers and work with your profile, applications, CV and answers.
- A Chrome extension for application forms, tracking and your LinkedIn profile.
- An application tracker.
- A CV editor with printable output.
- An answer bank for application questions.
- Watched companies.
- Likes and dislikes on offers, with what you liked about them, feeding your preferences.
- A setup checklist at /setup, and the npm run go command that takes a fresh clone to a running app.
- Model calls through the local Claude Code on your own subscription.
- Polish and English copy, with a language switch.
- The source and the raw text of a salary are kept with the offer.

## 2026-10-11

### Added

- Export and delete your account data.
- Roles are matched from an uploaded LinkedIn PDF profile.

### Changed

- The project is now called Nowa Rola, and results lead with personal matches.
- The site is restyled, search is open to guests, and Polish is the default language.
- The score shown on each match now includes profile fit.

### Fixed

- Saved searches are deduplicated, and the highlight on the landing page stays visible.

## 2026-10-10

### Added

- The first version, called Jobscanner: a personal scanner for public ATS boards, starting with Greenhouse, Lever, Ashby, Workable and SmartRecruiters.
- Polish-market ATS coverage in the seed scan.
- Career sites, fetched only when the terms review allows it.
- More career channels from the link-only check.
- A local index of the full allowed catalog, and search over that index.
- Accounts, profile matching and one shared search layout.
- A LinkedIn profile audit with exact highlights and counted offer gaps.
- Offer triage with swipe, undo and a light rejection penalty.
- The last crawl time on the coverage page.

### Changed

- Career sitemaps that hit the cap prefer engineering-leadership URLs.

### Fixed

- Breezy locations are parsed when the country is an object.
- DNS lookups are pinned in the form Node 22 expects.
- Nested SuccessFactors salary and location fields are read.
- UoP and B2B posts that share a city are paired.
- A denied redirect no longer kills the worker.
- A finished career listing counts as a complete index.
- Career sites that a short cache had marked complete keep backfilling.
- Each career offer keeps its own identity when JSON-LD names the employer.
- A failed sitemap fetch no longer closes a career catalog.
- "Due now" appears only when the next crawl is overdue.
- Keyword gaps are counted from the latest search for each target role.
- A swipe keeps going when the browser refuses pointer capture.
