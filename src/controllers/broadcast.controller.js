const { z } = require('zod');
const broadcastService = require('../services/broadcast.service');

const startSchema = z.object({
  message: z.string().min(1, 'Message is required').max(4000),
  label: z.string().max(120).optional(),
  dailyCap: z.number().int().min(1).max(1000).optional(),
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

module.exports = { getBroadcastStatus, startBroadcast, broadcastAction };
