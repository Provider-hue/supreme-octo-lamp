const { z } = require('zod');
const { prisma } = require('../lib/prisma');
const { sendTemplateMessage, sendMessage: sendRaw } = require('../services/whatsapp.service');
const { REASON } = require('../services/policy.service');

const sendSchema = z
  .object({
    userIds: z.array(z.string().min(1)).min(1, 'userIds must contain at least one id'),
    templateName: z.string().min(1).optional(),
    text: z.string().min(1).max(4000).optional(),
    params: z.array(z.union([z.string(), z.number()])).optional().default([]),
    // explicit classification is REQUIRED — marketing runs the consent gate
    messageType: z.enum(['MARKETING', 'TRANSACTIONAL', 'CUSTOMER_INITIATED'], {
      required_error: 'messageType is required (MARKETING | TRANSACTIONAL | CUSTOMER_INITIATED)',
    }),
  })
  .refine((d) => d.templateName || d.text, 'templateName or text is required');

async function sendMessage(req, res, next) {
  try {
    const parsed = sendSchema.parse(req.body);

    const users = await prisma.user.findMany({ where: { id: { in: parsed.userIds } } });
    if (users.length === 0) return res.status(400).json({ error: 'No matching users' });

    const results = await Promise.all(
      users.map((u) => {
        const opts = {
          triggerType: 'MANUAL',
          userId: u.id,
          messageType: parsed.messageType,
          templateName: parsed.templateName || 'custom_offer',
        };
        if (parsed.text) {
          const personalized = parsed.text.split('{name}').join(u.name);
          return sendRaw(u.wpNo, personalized, opts);
        }
        return sendTemplateMessage(u.wpNo, parsed.templateName, parsed.params, opts);
      })
    );

    const sent = results.filter((r) => r.status === 'SENT').length;
    const skipped = results.filter((r) => r.status === 'SKIPPED').length;
    const failed = results.length - sent - skipped;

    // per-reason breakdown for policy skips (e.g. NO_MARKETING_CONSENT)
    const skippedReasons = {};
    results.forEach((r, i) => {
      if (r.status === 'SKIPPED' && r.errorMessage && r.errorMessage !== 'Messaging is off (MESSAGING_STATUS=0)') {
        skippedReasons[r.errorMessage] = (skippedReasons[r.errorMessage] || 0) + 1;
      }
    });

    // §27: marketing send with zero deliveries → explicit reason, never silent success
    const blockedAll = parsed.messageType === 'MARKETING' && sent === 0 && skipped > 0;
    if (blockedAll) {
      const reason = Object.keys(skippedReasons)[0] || REASON.NO_MARKETING_CONSENT;
      return res.json({
        sent: false,
        reason,
        total: results.length,
        skipped,
        skippedReasons,
        results: results.map((r, i) => ({ userId: users[i].id, status: r.status, reason: r.errorMessage || null })),
      });
    }

    return res.json({
      total: results.length,
      sent,
      skipped,
      failed,
      skippedReasons,
      results: results.map((r, i) => ({ userId: users[i].id, status: r.status, reason: r.errorMessage || null })),
    });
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
