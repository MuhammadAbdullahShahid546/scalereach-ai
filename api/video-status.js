// Vercel serverless function: polls the generation queue for a task's status.
// GET /api/video-status?taskId=<request_id>
// Requires SEEDANCE_API_KEY in Vercel project environment variables.

const QUEUE_STATUS_ENDPOINT = 'https://queue.fal.run/fal-ai/requests';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed. Use GET.' });
  }

  const apiKey = process.env.SEEDANCE_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      error: 'Video generation is not configured. Set SEEDANCE_API_KEY in your environment.'
    });
  }

  const { taskId } = req.query;
  if (typeof taskId !== 'string' || !/^[a-zA-Z0-9._:-]+$/.test(taskId)) {
    return res.status(400).json({ error: 'A valid taskId is required.' });
  }

  const statusUrl = `${QUEUE_STATUS_ENDPOINT}/${encodeURIComponent(taskId)}/status`;

  try {
    const statusResponse = await fetch(statusUrl, {
      headers: { Authorization: `Key ${apiKey}` }
    });

    if (statusResponse.status === 404) {
      return res.status(404).json({ status: 'not_found' });
    }

    if (!statusResponse.ok) {
      return res.status(503).json({
        error: 'Our AI is currently processing high volumes. Please try again in a moment.'
      });
    }

    const statusData = await statusResponse.json();
    const queueStatus = statusData.status; // IN_QUEUE | IN_PROGRESS | COMPLETED

    if (queueStatus !== 'COMPLETED') {
      return res.status(200).json({ status: 'processing', queueStatus });
    }

    // Task finished: fetch the result payload containing the video URL.
    const resultUrl = `${QUEUE_STATUS_ENDPOINT}/${encodeURIComponent(taskId)}`;
    const resultResponse = await fetch(resultUrl, {
      headers: { Authorization: `Key ${apiKey}` }
    });

    if (!resultResponse.ok) {
      return res.status(503).json({
        error: 'Our AI is currently processing high volumes. Please try again in a moment.'
      });
    }

    const result = await resultResponse.json();
    const videoUrl = result?.video?.url || result?.video_url || null;

    if (!videoUrl) {
      return res.status(502).json({
        error: 'Our AI is currently processing high volumes. Please try again in a moment.'
      });
    }

    return res.status(200).json({ status: 'completed', videoUrl });
  } catch {
    return res.status(502).json({
      error: 'Our AI is currently processing high volumes. Please try again in a moment.'
    });
  }
}
