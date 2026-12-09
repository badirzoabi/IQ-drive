# 💡 IQ Drive

A private, shared drive of chip / HW / SW interview questions.

- **Add** a question: text, optional drawings (built-in drawing pad) or images (upload or paste a screenshot), role checkboxes, the companies where it was asked, and a difficulty level (1–5).
- **Formatting:** Markdown (`**bold**`, `*italic*`, lists, tables), code blocks with syntax colours (` ```verilog `, ` ```systemverilog `, ` ```c `, ` ```python `, ` ```tcl `…), and math formulas (`$t_{su}+t_h$`, `$$rac{a}{b}$$`). Use the *Preview* tab to check before publishing. **Hebrew and Arabic** text is aligned right-to-left automatically, paragraph by paragraph.
- **Browse** by scrolling through the feed. **Search** questions *and* solutions, and **filter** by role, company and level. Within one group a question matches any selected tag; across groups it must match all. There are also *Unanswered*, *My favourites* and *Not practiced yet* filters.
- **Solutions:** each question can have several solutions, hidden until someone clicks *Show solutions*. One of them can be marked **★ Best**, which shows it first.
- **⭐ Favourites and ✔ Practiced** marks are personal: they're saved in each person's browser.
- **🎯 Practice mode:** shows a random question from your current filters, with a button to reveal the solution. It can skip questions you've already practiced.
- **🔗 Link** copies a direct link to one question (the person still has to sign in).
- **Export to PDF:** tick questions (or *Select all shown*), give the PDF a title, choose whether to include solutions and tags, then click *Export PDF* and pick **Save as PDF** in the print window.
- **🗑 Recycle bin** (⋯ menu): deleted questions and solutions can be restored for 30 days. Every delete also shows an *Undo* button.
- **⬇ Backup / ⬆ Restore** (⋯ menu): download everything (questions, solutions, drawings, bin) as one file, and restore it later. Restoring overwrites items with the same ID and deletes nothing.
- New roles and companies can be added from the *Add question* form.
- Everyone can share **one username and password**, or you can give people personal logins (see below). The optional *Your name* box (top right) is shown on what you add.

It's a static site (HTML, CSS and JS, no build step) hosted on GitHub Pages. **Firebase** (free plan) handles the login and stores the data.

---

## One-time setup (about 10 minutes)

### 1. Create a Firebase project
1. Open https://console.firebase.google.com and click **Create a project** (Google Analytics isn't needed).

### 2. Create the shared login
1. **Build → Authentication → Get started**.
2. **Sign-in method** tab: enable **Email/Password**.
3. **Users** tab: **Add user**
   - Email: `team@iq-drive.app` (people will sign in with the username **`team`**)
   - Password: whatever you want to share.

> To use a different username, e.g. `vlsi`, create `vlsi@iq-drive.app` instead and change the email in `firestore.rules` to match.

### 3. Create the database and lock it down
1. **Build → Firestore Database → Create database**, pick a region close to you (e.g. `europe-west`), and start in **production mode**.
2. Open the **Rules** tab, paste the contents of [`firestore.rules`](firestore.rules), and click **Publish**.
   These rules allow only that one account to read or write. Even if someone creates another Firebase account, they won't see anything.

### 4. Connect the website to Firebase
1. **Project settings** (⚙️) → **Your apps** → click the **`</>`** (Web) icon and register an app (no Firebase Hosting needed).
2. Copy the `firebaseConfig` values into [`firebase-config.js`](firebase-config.js).
   These values aren't secrets. They only identify the project. Access is protected by the login and the rules.

### 5. Publish on GitHub Pages
1. Push the files to the `main` branch of this repo.
2. On GitHub: **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)`**.
3. The site will be at `https://badirzoabi.github.io/IQ-drive/`.
4. Back in Firebase: **Authentication → Settings → Authorized domains → Add domain** → `badirzoabi.github.io`.

Done. Share the link, the username (`team`) and the password.

---

## Day-to-day

| Task | How |
| --- | --- |
| Give someone a personal login | Firebase → Authentication → Users → **Add user** `dana@iq-drive.app`, then add `"dana@iq-drive.app"` to the list in `firestore.rules` and paste the rules into Firebase → Firestore → Rules → **Publish**. Dana signs in as `dana`, and the name is filled in automatically. To remove the login, delete the user (and the line in the rules). |
| Change the shared password | Firebase → Authentication → Users → ⋮ next to the user → **Delete**, then **Add user** again with the same email and a new password. (*Reset password* sends an email, which doesn't work for a made-up address.) Everyone has to sign in again. |
| Back up everything | ⋯ menu → **Download backup**. Keep the file somewhere safe, e.g. once a month. |
| Run locally | `python -m http.server 8000` in this folder, then open http://localhost:8000 (`localhost` is authorized by default). Opening `index.html` directly as a file won't work. |

## Notes and limits
- **Free plan limits:** 1 GiB stored and 50k document reads a day. That's plenty for a few thousand questions and a small team.
- **Images** are stored in Firestore, not Firebase Storage, because Storage now requires a paid plan. Each image is shrunk to about 500 KB or less, and drawings are cropped to what was drawn.
- On a free GitHub account, Pages requires the repo to be **public**. That only exposes the *code*. The questions live in Firebase behind the login.
- Since everyone shares one account, anyone signed in can edit or delete anything. Deleting asks for confirmation.

## Files
| File | Purpose |
| --- | --- |
| `index.html` | Page structure: login, feed, add-question form, drawing pad |
| `styles.css` | Styling |
| `app.js` | All the logic: login, live feed, search and filters, solutions, drawing, images, practice, bin, backup |
| `richtext.js` | Markdown, code highlighting, math and right-to-left text |
| `firebase-config.js` | Your Firebase project keys and the login domain |
| `firestore.rules` | Database security rules (paste them into the Firebase console) |
