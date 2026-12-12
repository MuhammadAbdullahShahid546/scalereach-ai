const PIPED_INSTANCES = [
  'https://pipedapi.kavin.rocks',
  'https://pipedapi.adminforge.de',
  'https://api.piped.private.coffee',
  'https://pipedapi.in.projectsegfau.lt'
];

const INVIDIOUS_INSTANCES = [
  'https://inv.nadeko.net',
  'https://invidious.nerdvpn.de',
  'https://yewtu.be',
  'https://invidious.privacyredirect.com'
];

function extractYouTubeId(url) {
  try {
    const u = new URL(url);
    if (u.hostname.includes('youtu.be')) {
      return u.pathname.replace('/', '').split('/')[0] || null;
    }
    if (u.pathname.includes('/shorts/')) {
      return u.pathname.split('/shorts/')[1].split(/[/?#]/)[0] || null;
    }
    if (u.pathname.includes('/embed/')) {
      return u.pathname.split('/embed/')[1].split(/[/?#]/)[0] || null;
    }
    return u.searchParams.get('v');
  } catch {
    return null;
  }
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 5500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'Accept': 'application/json',
        'User-Agent': 'ScaleReach-AI/2.0',
        ...(options.headers || {})
      }
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchNoembedMeta(videoUrl) {
  try {
    const data = await fetchJsonWithTimeout(
      `https://noembed.com/embed?url=${encodeURIComponent(videoUrl)}`,
      {},
      3500
    );
    return {
      title: data.title || '',
      thumbnail: data.thumbnail_url || ''
    };
  } catch {
    return { title: '', thumbnail: '' };
  }
}

async function tryPiped(videoId) {
  for (const base of PIPED_INSTANCES) {
    try {
      const data = await fetchJsonWithTimeout(`${base}/streams/${videoId}`, {}, 5000);
      const streams = Array.isArray(data.videoStreams) ? data.videoStreams : [];
      // Prefer muxed MP4 stream (has both audio + video)
      const muxed = streams
        .filter((s) => s && s.url && s.videoOnly === false && (!s.mimeType || s.mimeType.includes('mp4')))
        .sort((a, b) => (parseInt(b.quality, 10) || 0) - (parseInt(a.quality, 10) || 0));

      const chosen = muxed[0] || streams.find((s) => s && s.url && s.videoOnly === false) || streams[0];
      if (chosen && chosen.url) {
        return {
          clipUrl: chosen.url,
          title: data.title || '',
          duration: Number(data.duration) || 60,
          thumbnail: data.thumbnailUrl || '',
          provider: `piped (${base})`
        };
      }
    } catch (_) {}
  }
  return null;
}

async function tryInvidious(videoId) {
  for (const base of INVIDIOUS_INSTANCES) {
    try {
      const data = await fetchJsonWithTimeout(`${base}/api/v1/videos/${videoId}`, {}, 5000);
      const formats = Array.isArray(data.formatStreams) ? data.formatStreams : [];
      const mp4Formats = formats
        .filter((f) => f && f.url && (!f.type || f.type.includes('video/mp4')))
        .sort((a, b) => (parseInt(b.qualityLabel, 10) || 0) - (parseInt(a.qualityLabel, 10) || 0));

      const chosen = mp4Formats[0] || formats[0];
      if (chosen && chosen.url) {
        const thumbs = Array.isArray(data.videoThumbnails) ? data.videoThumbnails : [];
        return {
          clipUrl: chosen.url,
          title: data.title || '',
          duration: Number(data.lengthSeconds) || 60,
          thumbnail: (thumbs[0] && thumbs[0].url) || '',
          provider: `invidious (${base})`
        };
      }
    } catch (_) {}
  }
  return null;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed. Use POST.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const inputUrl = String(body.url || body.videoUrl || '').trim();

    if (!inputUrl || (!inputUrl.startsWith('http://') && !inputUrl.startsWith('https://'))) {
      return res.status(400).json({ success: false, error: 'Valid http/https video URL is required.' });
    }

    // Direct MP4/WebM/MOV link passthrough
    if (/\.(mp4|webm|mov)(\?.*)?$/i.test(inputUrl)) {
      return res.status(200).json({
        success: true,
        jobId: Date.now().toString(),
        clipUrl: inputUrl,
        downloadUrl: inputUrl,
        title: 'Direct Video Stream',
        duration: 60,
        provider: 'direct-url'
      });
    }

    const ytId = extractYouTubeId(inputUrl);
    if (!ytId) {
      return res.status(422).json({
        success: false,
        fallbackToEmbed: true,
        error: 'Unsupported URL format for direct extraction.'
      });
    }

    const [meta, pipedResult] = await Promise.all([
      fetchNoembedMeta(inputUrl),
      tryPiped(ytId)
    ]);

    const extracted = pipedResult || (await tryInvidious(ytId));

    if (extracted && extracted.clipUrl) {
      return res.status(200).json({
        success: true,
        jobId: Date.now().toString(),
        clipUrl: extracted.clipUrl,
        downloadUrl: extracted.clipUrl,
        title: extracted.title || meta.title || 'ScaleReach Viral Video',
        duration: extracted.duration || 60,
        thumbnail: extracted.thumbnail || meta.thumbnail || `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
        provider: extracted.provider
      });
    }

    return res.status(502).json({
      success: false,
      fallbackToEmbed: true,
      title: meta.title || 'YouTube Video',
      thumbnail: meta.thumbnail || `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
      error: 'All public stream mirrors were busy; falling back to player.'
    });
  } catch (err) {
    return res.status(500).json({
      success: false,
      fallbackToEmbed: true,
      error: err.message || 'Server error while processing video URL.'
    });
  }
};
