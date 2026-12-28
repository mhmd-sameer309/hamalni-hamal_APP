const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { spawn } = require("child_process");

const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 8080;
const BASE_DIR = __dirname;
const PUBLIC_DIR = path.join(BASE_DIR, "public");
const JOBS_DIR = path.join(BASE_DIR, "jobs");
const YT_DLP_PATH = path.join(BASE_DIR, "..", "video-downloader", "yt-dlp.exe");
const FALLBACK_YTDLP = "yt-dlp";
const YTDLP_BIN = fs.existsSync(YT_DLP_PATH) ? YT_DLP_PATH : FALLBACK_YTDLP;
const NODE_BIN = process.execPath;

if (!fs.existsSync(JOBS_DIR)) fs.mkdirSync(JOBS_DIR, { recursive: true });

const jobs = new Map();

const PROGRESS_RE = /\[download\]\s+([\d.]+)%\s+of\s+~?(\S+)\s+at\s+(\S+)\s+ETA\s+(\S+)/;
const ITEM_RE = /\[download\]\s+Downloading\s+item\s+(\d+)\s+of\s+(\d+)/;

function getLocalIPv4s() {
  const result = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === "IPv4" && !net.internal) {
        result.push(net.address);
      }
    }
  }
  return result;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body)
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error("Payload too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function formatDuration(secs) {
  const total = Math.floor(Number(secs) || 0);
  if (total <= 0) return "";
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

function baseYtArgs() {
  return ["--no-update", "--js-runtimes", `node:${NODE_BIN}`];
}

function buildFormatArgs(quality) {
  if (quality === "audio") {
    return ["-x", "--audio-format", "mp3", "--audio-quality", "0"];
  }
  if (quality === "best") {
    return ["-f", "bestvideo+bestaudio/best", "--merge-output-format", "mp4"];
  }
  const h = parseInt(quality, 10);
  if (!Number.isNaN(h) && h > 0) {
    return [
      "-f",
      `bestvideo[height<=${h}]+bestaudio/best[height<=${h}]`,
      "--merge-output-format",
      "mp4"
    ];
  }
  return ["-f", "bestvideo[height<=720]+bestaudio/best[height<=720]", "--merge-output-format", "mp4"];
}

function serveStatic(res, filePath, contentType) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    res.writeHead(200, { "Content-Type": contentType });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = parsedUrl.pathname;

  try {
    if (req.method === "GET" && pathname === "/") {
      return serveStatic(res, path.join(PUBLIC_DIR, "index.html"), "text/html; charset=utf-8");
    }
    if (req.method === "GET" && pathname === "/manifest.json") {
      return serveStatic(res, path.join(PUBLIC_DIR, "manifest.json"), "application/manifest+json; charset=utf-8");
    }
    if (req.method === "GET" && (pathname === "/icon.png" || pathname === "/apple-touch-icon.png")) {
      return serveStatic(res, path.join(PUBLIC_DIR, "icon.png"), "image/png");
    }

    if (req.method === "POST" && pathname === "/api/info") {
      const body = await readJsonBody(req);
      const url = String(body.url || "").trim();
      if (!url) return sendJson(res, 400, { error: "Missing video URL" });

      const args = [...baseYtArgs(), "--flat-playlist", "-J", url];
      const proc = spawn(YTDLP_BIN, args, { windowsHide: true });
      let stdout = "";
      let stderr = "";

      proc.stdout.on("data", (d) => (stdout += d.toString("utf8")));
      proc.stderr.on("data", (d) => (stderr += d.toString("utf8")));

      proc.on("close", (code) => {
        if (code !== 0 || !stdout.trim()) {
          return sendJson(res, 500, { error: stderr.trim() || `yt-dlp exited with code ${code}` });
        }
        try {
          const info = JSON.parse(stdout);
          if (info._type === "playlist" && Array.isArray(info.entries)) {
            const entries = info.entries.map((entry, idx) => ({
              index: idx + 1,
              title: (entry && entry.title) || `Video ${idx + 1}`,
              duration: entry ? formatDuration(entry.duration) : ""
            }));
            return sendJson(res, 200, {
              type: "playlist",
              title: info.title || "Playlist",
              entries
            });
          }

          const heightSet = new Set();
          if (Array.isArray(info.formats)) {
            for (const f of info.formats) {
              if (f && f.height > 0 && f.vcodec && f.vcodec !== "none") {
                heightSet.add(f.height);
              }
            }
          }
          const heights = Array.from(heightSet).sort((a, b) => b - a);
          return sendJson(res, 200, {
            type: "video",
            site: info.extractor_key || "Video",
            title: info.title || "Untitled",
            duration: formatDuration(info.duration),
            heights
          });
        } catch (e) {
          return sendJson(res, 500, { error: "Could not parse video metadata" });
        }
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/download") {
      const body = await readJsonBody(req);
      const url = String(body.url || "").trim();
      const quality = String(body.quality || "720");
      const isPlaylist = Boolean(body.isPlaylist);
      const playlistItems = Array.isArray(body.playlistItems) ? body.playlistItems : [];

      if (!url) return sendJson(res, 400, { error: "Missing video URL" });

      const jobId = crypto.randomBytes(8).toString("hex");
      const jobDir = path.join(JOBS_DIR, jobId);
      fs.mkdirSync(jobDir, { recursive: true });

      const args = [
        ...baseYtArgs(),
        "--newline",
        "--continue",
        "--fragment-retries",
        "20",
        "--retries",
        "10",
        "--retry-sleep",
        "3",
        "-P",
        jobDir
      ];
      if (isPlaylist) {
        args.push("--yes-playlist");
        if (playlistItems.length > 0) {
          args.push("--playlist-items", playlistItems.join(","));
        }
        args.push("-o", "%(playlist_index)02d - %(title)s [%(id)s].%(ext)s");
      } else {
        args.push("-o", "%(title)s [%(id)s].%(ext)s");
      }
      args.push(...buildFormatArgs(quality), url);

      const job = {
        id: jobId,
        dir: jobDir,
        status: "running",
        progress: 0,
        statusText: "Starting download...",
        speedText: "",
        itemPrefix: "",
        logs: [],
        files: [],
        proc: null
      };
      jobs.set(jobId, job);

      const proc = spawn(YTDLP_BIN, args, { windowsHide: true });
      job.proc = proc;

      const handleLine = (raw) => {
        const line = raw.trim();
        if (!line) return;
        const im = line.match(ITEM_RE);
        const pm = line.match(PROGRESS_RE);
        if (im) {
          job.itemPrefix = `Item ${im[1]}/${im[2]} • `;
          job.statusText = `${job.itemPrefix}Starting...`;
          job.logs.push(line);
        } else if (pm) {
          job.progress = Math.min(100, Math.max(0, parseFloat(pm[1]) || 0));
          job.statusText = `${job.itemPrefix}Downloading... ${pm[1]}% of ${pm[2]}`;
          job.speedText = `${pm[3]} • ETA ${pm[4]}`;
        } else if (line.includes("[Merger]") || line.includes("[ExtractAudio]")) {
          job.statusText = `${job.itemPrefix}Merging / converting...`;
          job.speedText = "";
          job.logs.push(line);
        } else if (line.includes("[download] 100%")) {
          job.progress = 100;
          job.statusText = `${job.itemPrefix}Finalizing...`;
          job.speedText = "";
        } else {
          job.logs.push(line);
        }
        if (job.logs.length > 200) job.logs.shift();
      };

      let outBuf = "";
      proc.stdout.on("data", (d) => {
        outBuf += d.toString("utf8");
        const lines = outBuf.split(/\r?\n/);
        outBuf = lines.pop();
        lines.forEach(handleLine);
      });
      let errBuf = "";
      proc.stderr.on("data", (d) => {
        errBuf += d.toString("utf8");
        const lines = errBuf.split(/\r?\n/);
        errBuf = lines.pop();
        lines.forEach(handleLine);
      });

      proc.on("close", (code) => {
        if (outBuf.trim()) handleLine(outBuf);
        if (errBuf.trim()) handleLine(errBuf);
        job.proc = null;

        if (job.status === "cancelled") {
          job.statusText = "Cancelled";
          job.speedText = "";
          return;
        }
        if (code === 0) {
          const files = fs
            .readdirSync(jobDir)
            .filter((f) => !f.endsWith(".part") && !f.endsWith(".ytdl"))
            .sort()
            .map((name) => {
              const st = fs.statSync(path.join(jobDir, name));
              return { name, size: st.size };
            });
          job.files = files;
          job.progress = 100;
          job.status = "done";
          job.statusText = files.length > 0 ? "Ready to save to iPhone!" : "Done!";
          job.speedText = "";
        } else {
          job.status = "error";
          job.statusText = `Download failed (code ${code})`;
          job.speedText = "";
        }
      });

      return sendJson(res, 200, { jobId });
    }

    if (req.method === "GET" && pathname.startsWith("/api/status/")) {
      const jobId = pathname.slice("/api/status/".length);
      const job = jobs.get(jobId);
      if (!job) return sendJson(res, 404, { error: "Job not found" });
      return sendJson(res, 200, {
        status: job.status,
        progress: job.progress,
        statusText: job.statusText,
        speedText: job.speedText,
        logs: job.logs,
        files: job.files
      });
    }

    if (req.method === "POST" && pathname.startsWith("/api/cancel/")) {
      const jobId = pathname.slice("/api/cancel/".length);
      const job = jobs.get(jobId);
      if (!job) return sendJson(res, 404, { error: "Job not found" });
      job.status = "cancelled";
      if (job.proc) {
        try { job.proc.kill(); } catch (_) {}
      }
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === "GET" && pathname.startsWith("/api/file/")) {
      const rest = pathname.slice("/api/file/".length);
      const slashIdx = rest.indexOf("/");
      if (slashIdx === -1) return sendJson(res, 400, { error: "Invalid file URL" });
      const jobId = rest.slice(0, slashIdx);
      const fileName = decodeURIComponent(rest.slice(slashIdx + 1));
      const job = jobs.get(jobId);
      if (!job) return sendJson(res, 404, { error: "Job not found" });

      const safePath = path.join(job.dir, path.basename(fileName));
      if (!fs.existsSync(safePath)) return sendJson(res, 404, { error: "File not found" });

      const st = fs.statSync(safePath);
      const ext = path.extname(safePath).toLowerCase();
      const mime =
        ext === ".mp3"
          ? "audio/mpeg"
          : ext === ".m4a"
          ? "audio/mp4"
          : ext === ".webm"
          ? "video/webm"
          : "video/mp4";

      const encodedName = encodeURIComponent(path.basename(safePath));
      res.writeHead(200, {
        "Content-Type": mime,
        "Content-Length": st.size,
        "Content-Disposition": `attachment; filename*=UTF-8''${encodedName}`
      });
      fs.createReadStream(safePath).pipe(res);
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  } catch (err) {
    sendJson(res, 500, { error: err.message || "Server error" });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("");
  console.log("  حمّلني حمّل Web is running!");
  console.log(`  Local:   http://localhost:${PORT}`);
  const ips = getLocalIPv4s();
  for (const ip of ips) {
    console.log(`  iPhone:  http://${ip}:${PORT}`);
  }
  console.log("");
  console.log(`  Using yt-dlp: ${YTDLP_BIN}`);
  console.log(`  JS runtime:   node:${NODE_BIN}`);
  console.log("");
});
