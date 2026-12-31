# Beginner's Guide to Running and Deploying Clearcut

Welcome! This guide assumes you have **never** run or published a website before. Everything is explained step by step in plain English.

---

## What is this app?

**Clearcut** is an AI background remover that runs completely inside your web browser (like Chrome, Edge, Safari, or Firefox).

- Your photos are **never uploaded** to any server — they stay on your computer.
- The **very first time** you remove a background, your browser downloads a small AI brain (about 85 MB) from the internet and saves it locally. After that, every image works much faster and reuses the saved model.
- This project already includes the special speed settings (`vite.config.ts`, `vercel.json`, `netlify.toml`, and `public/_headers`) so the AI runs quickly using multiple parts of your computer's processor.

---

## Part 1: One-Time Setup on Your Computer

You only have to do this section **once**.

### Step 1 — Install Node.js (the tool that runs the app)
1. Open your browser and go to **https://nodejs.org**.
2. Click the big green button labeled **LTS** (this means the safest, most stable version).
3. Open the downloaded installer and click **Next / Continue** with the default options until it finishes.

### Step 2 — Put the project folder somewhere easy to find
Make sure the `bg-remover` folder is saved somewhere simple, like your **Desktop** or **Documents** folder.

### Step 3 — Open a Terminal window inside the `bg-remover` folder
A **Terminal** (also called Command Prompt on Windows) is simply a text window where you type short commands instead of clicking buttons.

- **On Windows:**
  1. Open File Explorer and open the `bg-remover` folder (the one that has `package.json` inside it).
  2. Click the address bar at the top of File Explorer.
  3. Type `cmd` and press **Enter**. A black text window opens, already inside your project folder.

- **On Mac:**
  1. Open Finder and find the `bg-remover` folder.
  2. Right-click (or two-finger click) the `bg-remover` folder.
  3. Click **New Terminal at Folder**. A small text window opens, already inside your project folder.

### Step 4 — Install the app's building blocks
In that Terminal window, type this exact command and press **Enter**:

```bash
npm install
```

Wait 20–60 seconds while it downloads the needed helper packages. When it finishes and gives you a blinking cursor again, you're ready! *(Ignore any harmless "funding" or "audit" messages.)*

---

## Part 2: Start, Stop, and Reopen the App Locally

### How to START the app
1. Open a Terminal inside the `bg-remover` folder (same way as Step 3 above).
2. Type this command and press **Enter**:

   ```bash
   npm run dev
   ```

3. After 1–2 seconds, you will see a line that looks like:

   ```text
   ➜  Local:   http://localhost:5173/
   ```

4. Hold **Ctrl** (or **Cmd** on Mac) and click that link — **or** open your web browser and type `http://localhost:5173` into the address bar and press **Enter**.

> **Important:** Keep the Terminal window open while you use the app! Closing that window turns the app off.

### How to STOP the app
1. Click inside the Terminal window where the app is running.
2. Press **Ctrl + C** on your keyboard *(yes, even on Mac — press `Control` + `C`, not `Command` + `C`)*.
3. If it asks *"Terminate batch job (Y/N)?"* on Windows, type `Y` and press **Enter**.
4. You can now safely close the Terminal window.

### How to REOPEN the app later (tomorrow, next week, anytime)
You do **not** need to install Node.js or run `npm install` again! Just:
1. Open a Terminal inside the `bg-remover` folder.
2. Type `npm run dev` and press **Enter**.
3. Open `http://localhost:5173` in your browser.

---

## Part 3: Put Your App Online for Free

When you're ready to share your app with friends or open it from any device via a real website link (like `https://my-clearcut.netlify.app`), pick **one** of the free options below.

### Option 1: Netlify Drag-and-Drop (Easiest — No GitHub Needed!)

This takes about 2 minutes.

1. **Create the finished website folder:**
   - Open a Terminal inside the `bg-remover` folder.
   - Type this command and press **Enter**:

     ```bash
     npm run build
     ```

   - Wait a few seconds. When it finishes, a brand-new folder called **`dist`** appears inside `bg-remover`. This `dist` folder is the finished, ready-to-publish website (and it already contains `_headers` for fast multi-threaded AI!).

2. **Sign up for Netlify:**
   - Go to **https://app.netlify.com/signup** and create a free account using your email or Google account.

3. **Upload your `dist` folder:**
   - After signing in, open **https://app.netlify.com/drop** (or in the Netlify dashboard go to **Sites** → **Add new site** → **Deploy manually**).
   - Open File Explorer (Windows) or Finder (Mac) and look inside your `bg-remover` folder to find the **`dist`** folder.
   - **Drag the entire `dist` folder** (not the whole `bg-remover` folder — just `dist`!) onto the big dashed drop box on the Netlify webpage.

4. **Open your live website:**
   - Wait about 10–20 seconds while Netlify uploads it.
   - Netlify gives you a free live web link (like `https://sunny-otter-12345.netlify.app`). Click it!
   - *(Optional)* To rename the link, click **Site configuration** → **Change site name** → type a custom name → **Save**.

---

### Option 2: Netlify via GitHub (Best for Easy Updates Later)

If you use GitHub, any time you update a file in the future, your live website updates automatically.

1. **Create a free GitHub account:**
   - Go to **https://github.com** → click **Sign up** → follow the prompts.

2. **Create a new repository (an online folder for your code):**
   - Click the **+** icon at the top-right of GitHub → **New repository**.
   - Name it `bg-remover`.
   - Leave everything else as default and click the green **Create repository** button.

3. **Upload your project files:**
   - On the new empty repository page, click the small link that says **uploading an existing file**.
   - Open your `bg-remover` folder on your computer.
   - Select **all** files and folders inside `bg-remover` **EXCEPT** `node_modules` and `dist` (those are huge generated folders — Netlify rebuilds them automatically!).
     - Be sure to include: `index.html`, `package.json`, `vite.config.ts`, `tsconfig*.json`, `netlify.toml`, `vercel.json`, `src/`, and `public/`.
   - Drag them onto the GitHub upload area.
   - Wait for the upload bars to finish, then click the green **Commit changes** button.

4. **Connect GitHub to Netlify:**
   - Go to **https://app.netlify.com** and sign in.
   - Click **Add new site** → **Import an existing project**.
   - Click **Deploy with GitHub**.
   - A popup asks permission for Netlify to see your GitHub — click **Authorize Netlify**.
   - Click on your **`bg-remover`** repository.
   - Netlify automatically detects the settings from `netlify.toml`:
     - **Build command:** `npm run build`
     - **Publish directory:** `dist`
   - Click **Deploy bg-remover** (or **Deploy site**).
   - Wait ~1 minute. Your live link appears at the top of the page!

---

### Option 3: Vercel via GitHub (Fast Global Hosting — Every Click in Order)

Vercel also connects seamlessly to GitHub and reads your included `vercel.json` automatically for fast multi-threaded AI.

1. **Put your project on GitHub first:**
   - Follow **Steps 1–3 from Option 2 above** so your `bg-remover` project (including `vercel.json`, `src/`, `public/`, and `package.json`, but **not** `node_modules` or `dist`) is uploaded to GitHub.

2. **Create a free Vercel account:**
   - Go to **https://vercel.com/signup**.
   - Choose **Hobby** (that's the free personal plan).
   - Click **Continue with GitHub** and authorize Vercel.

3. **Import your project:**
   - From your Vercel dashboard, click **Add New…** → **Project**.
   - Find **`bg-remover`** in the list and click **Import**.

4. **Verify the auto-detected settings:**
   - **Framework Preset:** `Vite` (Vercel detects this automatically).
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
   - You don't need to touch any Environment Variables — this app needs no API keys!

5. **Deploy:**
   - Click the **Deploy** button.
   - Wait about 1 minute while Vercel builds and publishes your app.
   - Click the **Continue to Dashboard** button or click the preview image to open your live `https://bg-remover-xxxx.vercel.app` link!

---

### Option 4: Vercel Direct Upload (From Your Computer, No GitHub Needed)

Vercel's website dashboard works best with GitHub rather than folder drag-and-drop. If you want to upload directly to Vercel **without** creating a GitHub account, run this single command in your Terminal inside the `bg-remover` folder:

```bash
npx vercel --prod
```

1. Follow the prompt to log in via your web browser.
2. Press **Enter** to accept each default question (*Set up and deploy? Yes → Link to existing project? No → Project name? bg-remover → Directory? `./`*).
3. Vercel automatically reads your `vercel.json`, builds the app, uploads it, and prints your live `https://...vercel.app` link right in the Terminal!

---

## Troubleshooting (Plain-English Fixes)

### "`npm` is not recognized" or "command not found"
Node.js wasn't finished installing when you opened the Terminal.
- Close your Terminal window completely, open a new one, and try again.
- If it still says that, reinstall Node.js (LTS) from **https://nodejs.org** and restart your computer.

### "Port 5173 is already in use"
You probably already have the app running in another Terminal window.
- Just open `http://localhost:5173` in your browser — or close the other Terminal window first.

### Why did the very first image take 15–45 seconds?
The first time you click a sample or upload a photo, your browser downloads the AI model (~85 MB) so it can work privately on your computer without sending your photo anywhere. Every photo after that skips the download and runs right away.

### Why does the app feel slower on some free hosts?
This project includes `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` in `vite.config.ts`, `vercel.json`, `netlify.toml`, and `public/_headers`. If you ever upload manually to another host, make sure those two headers are enabled so multi-threaded WebAssembly stays turned on!

### How do I make sure I'm not charged?
Netlify's Free tier and Vercel's Hobby tier are both completely free for personal projects with no credit card required to get started.
