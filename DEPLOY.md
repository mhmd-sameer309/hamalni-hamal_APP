# Deploy حمّلني حمّل Web (Free, No Ads, HTTPS)

## Option 1: Render (Easiest — free, no ads)
1. Push this folder (`hamalni-hamal-web`) to a **GitHub** repo.
2. Go to https://render.com → **New +** → **Web Service** → connect your repo.
3. Render detects `Dockerfile` automatically. Choose the **Free** plan and click **Create Web Service**.
4. You get a permanent HTTPS link like `https://hamalni-hamal.onrender.com`.
   - *Note:* Free tier sleeps after ~15 min of inactivity; first open takes ~30–50s to wake up.

## Option 2: Hugging Face Spaces (Free, Docker)
1. Create a free account at https://huggingface.co → **New Space** → **Docker** (Blank).
2. Upload `Dockerfile`, `server.js`, and the `public/` folder.
3. Change `EXPOSE 8080` / `ENV PORT=8080` to `7860` if needed (or set `PORT=7860` in Space Settings).

## Add to iPhone Home Screen
1. Open the HTTPS link in **Safari** on the iPhone.
2. Tap **Share** → **Add to Home Screen**.
3. It installs as **حمّلني حمّل** with the glossy Arabic icon and opens full-screen like an app.

## Updating later
Push your changes (or trigger a redeploy in Render) — your brother gets the update automatically when he opens the app.
