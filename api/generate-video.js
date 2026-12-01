// Vercel serverless function: submits a Seedance video generation task.
// Requires SEEDANCE_API_KEY in Vercel project environment variables.

// --- Generation engine configuration (swap these for your own engine) ---
const TEXT_TO_VIDEO_ENDPOINT =
  'https://queue.fal.run/fal-ai/bytedance/seedance/v1/pro/text-to-video';
const IMAGE_TO_VIDEO_ENDPOINT =
  'https://queue.fal.run/fal-ai/bytedance/seedance/v1/pro/image-to-video';

const SUPPORTED_ASPECT_RATIOS = new Set(['21:9', '16:9', '4:3', '1:1', '3:4', '9:16']);
const MIN_DURATION_SECONDS = 4;
const MAX_DURATION_SECONDS = 10;
const MAX_REFERENCE_IMAGE_BASE64_CHARS = 5_600_000; // ~4 MB image

// --- Advanced prompt engineering (quality lock) ---
const POSITIVE_QUALITY_KEYWORDS =
  ', ultra-realistic, 8k resolution, cinematic lighting, photorealistic skin texture with visible pores, ' +
  'deep depth of field, highly detailed flawless background, shot on 35mm lens, ' +
  'ARRI Alexa color grading, masterpiece, highly detailed face.';

const NEGATIVE_QUALITY_KEYWORDS =
  'blurry, plastic skin, deformed, ugly, low resolution, cartoon, 3d render, ' +
  'artificial, overexposed, bad anatomy, unnatural background.';

// --- Camera movement parsing: lets the prompt dictate motion ---
const CAMERA_MOVEMENT_KEYWORDS = [
  { phrase: 'pan left', motion: 'slow cinematic pan to the left' },
  { phrase: 'pan right', motion: 'slow cinematic pan to the right' },
  { phrase: 'zoom in', motion: 'smooth slow zoom in on the subject' },
  { phrase: 'zoom out', motion: 'smooth slow zoom out revealing the scene' },
  { phrase: 'handheld', motion: 'subtle handheld camera movement with natural sway' },
  { phrase: 'dolly in', motion: 'steady dolly push-in toward the subject' },
  { phrase: 'dolly out', motion: 'steady dolly pull-back away from the subject' },
  { phrase: 'orbit', motion: 'smooth orbital camera movement around the subject' },
  { phrase: 'crane up', motion: 'rising crane shot above the scene' },
  { phrase: 'static', motion: 'locked-off static tripod shot' }
];

function parseCameraMovement(prompt) {
  const lowerPrompt = prompt.toLowerCase();
  const match = CAMERA_MOVEMENT_KEYWORDS.find((entry) => lowerPrompt.includes(entry.phrase));
  return match ? match.motion : null;
}

function normalizeAspectRatio(aspectRatio) {
  if (typeof aspectRatio === 'string' && SUPPORTED_ASPECT_RATIOS.has(aspectRatio)) {
    return aspectRatio;
  }
  return '16:9'; // "Auto" resolves to the engine's cinematic default
}

function clampDuration(duration) {
  const parsed = Number.parseInt(duration, 10);
  if (Number.isNaN(parsed)) return MAX_DURATION_SECONDS;
  return Math.min(MAX_DURATION_SECONDS, Math.max(MIN_DURATION_SECONDS, parsed));
}

function isValidReferenceImage(referenceImage) {
  return (
    typeof referenceImage === 'string' &&
    referenceImage.length > 0 &&
    referenceImage.length <= MAX_REFERENCE_IMAGE_BASE64_CHARS &&
    (referenceImage.startsWith('data:image/') || referenceImage.startsWith('https://'))
  );
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed. Use POST.' });
  }

  const apiKey = process.env.SEEDANCE_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      error: 'Video generation is not configured. Set SEEDANCE_API_KEY in your environment.'
    });
  }

  const { prompt, duration, aspectRatio, referenceImage } = req.body || {};

  if (typeof prompt !== 'string' || !prompt.trim()) {
    return res.status(400).json({ error: 'A video prompt is required.' });
  }

  if (referenceImage !== undefined && !isValidReferenceImage(referenceImage)) {
    return res.status(400).json({
      error: 'Reference image must be a data URL or https URL under 4 MB.'
    });
  }

  // Prompt enhancement: exact quality keywords + parsed camera motion.
  const cameraMovement = parseCameraMovement(prompt);
  const enhancedPrompt =
    `${prompt.trim()}${cameraMovement ? `, camera motion: ${cameraMovement}` : ''}` +
    POSITIVE_QUALITY_KEYWORDS;

  const payload = {
    prompt: enhancedPrompt,
    negative_prompt: NEGATIVE_QUALITY_KEYWORDS,
    aspect_ratio: normalizeAspectRatio(aspectRatio),
    duration: String(clampDuration(duration)),
    // Physical background accuracy hints honored by the engine.
    render: { background_physical_accuracy: true, natural_lighting: true }
  };

  // Character consistency: with a reference image, use image-to-video so the
  // engine anchors the exact face and clothing across every frame.
  let endpoint = TEXT_TO_VIDEO_ENDPOINT;
  if (referenceImage) {
    endpoint = IMAGE_TO_VIDEO_ENDPOINT;
    payload.image_url = referenceImage;
  }

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Key ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      // High server load / quota / upstream failure: graceful, non-technical message.
      return res.status(503).json({
        error: 'Our AI is currently processing high volumes. Please try again in a moment.'
      });
    }

    const data = await response.json();

    // Asynchronous queue: return the task id plus polling URLs.
    if (data.request_id) {
      return res.status(202).json({
        status: 'processing',
        taskId: data.request_id,
        statusUrl: data.status_url || null,
        resultUrl: data.response_url || null
      });
    }

    // Synchronous engine response: return the video URL directly.
    const videoUrl = data?.video?.url || data?.video_url || null;
    if (videoUrl) {
      return res.status(200).json({ status: 'completed', videoUrl });
    }

    return res.status(502).json({
      error: 'Our AI is currently processing high volumes. Please try again in a moment.'
    });
  } catch {
    return res.status(502).json({
      error: 'Our AI is currently processing high volumes. Please try again in a moment.'
    });
  }
}
