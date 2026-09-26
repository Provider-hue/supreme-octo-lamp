const { z } = require('zod');
const broadcastService = require('../services/broadcast.service');

const IMAGE_B64_MAX = 2_000_000; // ~1MB binary after base64

const startSchema = z.object({
  message: z.string().min(1, 'Message is required').max(4000),
  label: z.string().max(120).optional(),
  dailyCap: z.number().int().min(1).max(1000).optional(),
  imageBase64: z.string().max(IMAGE_B64_MAX, 'Image too large').optional(),
  imageName: z.string().max(200).optional(),
});

const bannerSchema = z
  .object({
    imageBase64: z.string().max(IMAGE_B64_MAX, 'Image too large').optional(),
    imageName: z.string().max(200).optional(),
    remove: z.boolean().optional(),
  })
  .refine((d) => (d.remove && !d.imageBase64) || (!d.remove && d.imageBase64), {
    message: 'Provide an image, or set remove:true',
  });

async function getBroadcastStatus(req, res, next) {
  try {
    return res.json(await broadcastService.getStatus());
  } catch (err) {
    return next(err);
  }
}

async function startBroadcast(req, res, next) {
  try {
    const parsed = startSchema.parse(req.body);
    const campaign = await broadcastService.start(parsed);
    return res.status(201).json({ campaign });
  } catch (err) {
    return next(err);
  }
}

async function broadcastAction(req, res, next) {
  try {
    const action = req.params.action;
    if (!['pause', 'resume', 'stop'].includes(action)) {
      return res.status(400).json({ error: 'Invalid action' });
    }
    const campaign = await broadcastService.setStatus(action);
    return res.json({ campaign });
  } catch (err) {
    return next(err);
  }
}

/* POST /broadcast/banner — attach/replace (imageBase64) or remove:true on active campaign */
async function uploadBanner(req, res, next) {
  try {
    const parsed = bannerSchema.parse(req.body);
    return res.json(await broadcastService.setBanner(parsed));
  } catch (err) {
    return next(err);
  }
}

/* GET /broadcast/banner — raw bytes for admin preview */
async function getBroadcastBanner(req, res, next) {
  try {
    const banner = await broadcastService.getBanner();
    if (!banner) return res.status(404).json({ error: 'No banner' });
    const isPng = banner.buffer[0] === 0x89 && banner.buffer[1] === 0x50;
    res.set('Content-Type', isPng ? 'image/png' : 'image/jpeg');
    res.set('Cache-Control', 'private, max-age=60');
    return res.send(banner.buffer);
  } catch (err) {
    return next(err);
  }
}

module.exports = { getBroadcastStatus, startBroadcast, broadcastAction, uploadBanner, getBroadcastBanner };
