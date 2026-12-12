const express = require('express');
const cors = require('cors');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 10000;

const CLIPS_DIR = path.join(__dirname, 'clips');
const TEMP_DIR = path.join(__dirname, 'temp');
fs.mkdirSync(CLIPS_DIR, { recursive: true });
fs.mkdirSync(TEMP_DIR, { recursive: true });

// Optional YouTube cookies support via env var (Netscape format)
const COOKIES_PATH = path.join(TEMP_DIR, 'yt_cookies.txt');
if (process.env.YOUTUBE_COOKIES && process.env.YOUTUBE_COOKIES.trim()) {
  fs.writeFileSync(COOKIES_PATH, process.env.YOUTUBE_COOKIES, 'utf8');
}

app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'Range'],
  exposedHeaders: ['Content-Range', 'Accept-Ranges', 'Content-Length']
}));
app.use(express.json({ limit: '10mb' }));

// Clean up generated clips older than 30 minutes
function cleanupOldClips() {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const dir of [CLIPS_DIR, TEMP_DIR]) {
    try {
      for (const file of fs.readdirSync(dir)) {
        if (file === 'yt_cookies.txt') continue;
        const full = path.join(dir, file);
        const stat = fs.statSync(full);
        if (stat.mtimeMs < cutoff) {
          fs.unlinkSync(full);
        }
      }
    } catch (_) {}
  }
}
setInterval(cleanupOldClips, 10 * 60 * 1000);

function runCmd(bin, args, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch (_) {}
      reject(new Error(`${bin} timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);

    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(stderr.trim() || `${bin} exited with code ${code}`));
    });
  });
}

function isValidHttpUrl(str) {
  try {
    const u = new URL(str);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

async function getVideoMeta(url) {
  const args = ['--no-playlist', '--dump-single-json', '--no-warnings', url];
  if (fs.existsSync(COOKIES_PATH)) args.unshift('--cookies', COOKIES_PATH);
  try {
    const { stdout } = await runCmd('yt-dlp', args, 30000);
    const json = JSON.parse(stdout);
    return {
      title: json.title || 'ScaleReach Viral Video',
      duration: Math.round(Number(json.duration) || 60),
      thumbnail: json.thumbnail || ''
    };
  } catch {
    return { title: 'ScaleReach Viral Video', duration: 60, thumbnail: '' };
  }
}

async function downloadWithFallback(url, outputPath) {
  const cookieArgs = fs.existsSync(COOKIES_PATH) ? ['--cookies', COOKIES_PATH] : [];

  const strategies = [
    [
      ...cookieArgs,
      '--no-playlist',
      '--no-warnings',
      '--extractor-args', 'youtube:player_client=android,web',
      '-f', 'bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080][ext=mp4]/b[ext=mp4]/bv*+ba/b',
      '--merge-output-format', 'mp4',
      '-o', outputPath,
      url
    ],
    [
      ...cookieArgs,
      '--no-playlist',
      '--no-warnings',
      '--extractor-args', 'youtube:player_client=ios,mweb',
      '-f', 'b[ext=mp4]/bv*+ba/b',
      '--merge-output-format', 'mp4',
      '-o', outputPath,
      url
    ],
    [
      ...cookieArgs,
      '--no-playlist',
      '--no-warnings',
      '--merge-output-format', 'mp4',
      '-o', outputPath,
      url
    ]
  ];

  let lastError = null;
  for (const args of strategies) {
    try {
      if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
      await runCmd('yt-dlp', args, 240000);
      if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0) {
        return true;
      }
    } catch (err) {
      lastError = err;
      console.warn('[yt-dlp strategy failed]:', err.message.slice(0, 300));
    }
  }
  throw lastError || new Error('All yt-dlp download strategies failed');
}

app.get('/', (req, res) => {
  res.json({
    ok: true,
    service: 'ScaleReach AI Video Backend',
    endpoints: ['/api/health', '/api/process-video', '/api/export-clip', '/clips/:file']
  });
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, status: 'healthy', timestamp: new Date().toISOString() });
});

async function handleProcessVideo(req, res) {
  try {
    const rawUrl = (req.body && (req.body.url || req.body.videoUrl)) || '';
    const inputUrl = String(rawUrl).trim();
    if (!isValidHttpUrl(inputUrl)) {
      return res.status(400).json({ success: false, error: 'Valid http/https video URL is required.' });
    }

    cleanupOldClips();
    const jobId = Date.now().toString();
    const fileName = `clip_${jobId}.mp4`;
    const outputPath = path.join(CLIPS_DIR, fileName);

    const [meta] = await Promise.all([
      getVideoMeta(inputUrl),
      downloadWithFallback(inputUrl, outputPath)
    ]);

    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    const host = req.get('host');
    const fullClipUrl = `${proto}://${host}/clips/${fileName}`;

    return res.json({
      success: true,
      jobId,
      clipUrl: fullClipUrl,
      downloadUrl: fullClipUrl,
      relativeUrl: `clips/${fileName}`,
      title: meta.title,
      duration: meta.duration,
      thumbnail: meta.thumbnail
    });
  } catch (err) {
    console.error('[/api/process-video error]:', err);
    return res.status(500).json({
      success: false,
      error: err.message || 'Video download failed on backend.'
    });
  }
}

app.post('/api/process-video', handleProcessVideo);
app.post('/api/download', handleProcessVideo);

// Server-side 9:16 FFmpeg clip cutter & cropper
app.post('/api/export-clip', async (req, res) => {
  try {
    const { clipFile, start = 0, end = 30, vertical = true } = req.body || {};
    const safeName = path.basename(String(clipFile || ''));
    const inputPath = path.join(CLIPS_DIR, safeName);
    if (!safeName || !fs.existsSync(inputPath)) {
      return res.status(404).json({ success: false, error: 'Source clip file not found on server.' });
    }

    const startSec = Math.max(0, Number(start) || 0);
    const durSec = Math.max(2, Math.min(180, (Number(end) || 30) - startSec));
    const outName = `short_${Date.now()}.mp4`;
    const outPath = path.join(CLIPS_DIR, outName);

    const vf = vertical
      ? 'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920'
      : 'scale=trunc(iw/2)*2:trunc(ih/2)*2';

    await runCmd('ffmpeg', [
      '-y',
      '-ss', String(startSec),
      '-i', inputPath,
      '-t', String(durSec),
      '-vf', vf,
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '22',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-movflags', '+faststart',
      outPath
    ], 180000);

    const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    const host = req.get('host');
    const url = `${proto}://${host}/clips/${outName}`;
    return res.json({ success: true, clipUrl: url, downloadUrl: url });
  } catch (err) {
    console.error('[/api/export-clip error]:', err);
    return res.status(500).json({ success: false, error: err.message || 'Export failed.' });
  }
});

// Stream / download MP4 with HTTP Range support for smooth <video> seeking
app.get('/clips/:filename', (req, res) => {
  const safeName = path.basename(req.params.filename || '');
  const filePath = path.join(CLIPS_DIR, safeName);
  if (!safeName || !fs.existsSync(filePath)) {
    return res.status(404).send('Clip not found');
  }

  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const range = req.headers.range;

  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Content-Length': chunkSize
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { 'Content-Length': fileSize });
    fs.createReadStream(filePath).pipe(res);
  }
});

app.listen(PORT, () => {
  console.log(`ScaleReach AI Backend listening on port ${PORT}`);
});
