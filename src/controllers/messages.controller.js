const { z } = require('zod');
const { prisma } = require('../lib/prisma');
const { sendTemplateMessage, sendMessage: sendRaw } = require('../services/whatsapp.service');

const sendSchema = z
  .object({
    userIds: z.array(z.string().min(1)).min(1, 'userIds must contain at least one id'),
    templateName: z.string().min(1).optional(),
    text: z.string().min(1).max(4000).optional(),
    params: z.array(z.union([z.string(), z.number()])).optional().default([]),
  })
  .refine((d) => d.templateName || d.text, 'templateName or text is required');

async function sendMessage(req, res, next) {
  try {
    const parsed = sendSchema.parse(req.body);

    const users = await prisma.user.findMany({ where: { id: { in: parsed.userIds } } });
    if (users.length === 0) return res.status(400).json({ error: 'No matching users' });

    const results = await Promise.all(
      users.map((u) => {
        if (parsed.text) {
          const personalized = parsed.text.split('{name}').join(u.name);
          return sendRaw(u.wpNo, personalized, 'MANUAL', u.id, 'custom_offer');
        }
        return sendTemplateMessage(u.wpNo, parsed.templateName, parsed.params, 'MANUAL', u.id);
      })
    );

    const sent = results.filter((r) => r.status === 'SENT').length;
    const skipped = results.filter((r) => r.status === 'SKIPPED').length;
    return res.json({ total: results.length, sent, skipped, failed: results.length - sent - skipped });
  } catch (err) {
    return next(err);
  }
}

async function listMessageLogs(req, res, next) {
  try {
    const { trigger, status } = req.query;
    const where = {};
    if (trigger) where.triggerType = trigger;
    if (status) where.status = status;

    const logs = await prisma.messageLog.findMany({ where, orderBy: { sentAt: 'desc' } });
    return res.json(logs);
  } catch (err) {
    return next(err);
  }
}

module.exports = { sendMessage, listMessageLogs };
