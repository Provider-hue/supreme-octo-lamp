const { z } = require('zod');
const { prisma } = require('../lib/prisma');

const SYSTEM_TEMPLATES = [
  {
    key: 'birthday_wish',
    name: 'Birthday Wish',
    body: 'Happy Birthday, {name}! 🎂\n{salon} wishes you a wonderful year ahead.\nGift for you: {offer} — valid till {date}.\nMake your day special with us! ✨',
    isSystem: true,
  },
  {
    key: 'reengagement_nudge',
    name: 'We Miss You (60 days)',
    body: "Hi {name}, it's been a while! 💇\nYour favourite chair at {salon} is waiting.\nCome by this week — something special is on us. 💙",
    isSystem: true,
  },
  {
    key: 'thank_you',
    name: 'Thank You (after visit)',
    body: 'Thank you, {name}! 🙏\nLoved having you at {salon} today. Hope you loved your {service}!\nSee you soon. 💙',
    isSystem: true,
  },
  {
    key: 'thank_you_review',
    name: 'Thank You + Review',
    body: 'Thanks for visiting us today, {name}! ✨\nGlad you liked your {service}.\nA quick Google review would mean a lot to us! 🙏',
    isSystem: true,
  },
  {
    key: 'default_offer',
    name: 'Special Offer',
    body: 'Hello {name} 👋\n\nWe have a special offer for you at {salon}.\nGet {offer} on your next visit.\nOffer valid till {date}.\n\nContact us to book your appointment. ✨',
    isSystem: true,
  },
];

const createSchema = z.object({
  name: z.string().min(1).max(80),
  body: z.string().min(1).max(4000),
  key: z.string().min(1).max(80).optional(),
});

const updateSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  body: z.string().min(1).max(4000),
});

async function ensureSeeded() {
  const count = await prisma.messageTemplate.count();
  if (count === 0) {
    await prisma.messageTemplate.createMany({ data: SYSTEM_TEMPLATES, skipDuplicates: true });
  }
}

async function listTemplates(req, res, next) {
  try {
    await ensureSeeded();
    const templates = await prisma.messageTemplate.findMany({ orderBy: [{ isSystem: 'desc' }, { name: 'asc' }] });
    return res.json(templates);
  } catch (err) {
    return next(err);
  }
}

async function createTemplate(req, res, next) {
  try {
    const parsed = createSchema.parse(req.body);
    const key = parsed.key || `custom_${Date.now()}`;
    const existing = await prisma.messageTemplate.findUnique({ where: { key } });
    if (existing) return res.status(409).json({ error: 'A template with this key already exists' });
    const template = await prisma.messageTemplate.create({
      data: { key, name: parsed.name, body: parsed.body, isSystem: false },
    });
    return res.status(201).json(template);
  } catch (err) {
    return next(err);
  }
}

async function updateTemplate(req, res, next) {
  try {
    const parsed = updateSchema.parse(req.body);
    const existing = await prisma.messageTemplate.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Template not found' });
    const template = await prisma.messageTemplate.update({
      where: { id: req.params.id },
      data: { name: parsed.name ?? existing.name, body: parsed.body },
    });
    return res.json(template);
  } catch (err) {
    return next(err);
  }
}

async function deleteTemplate(req, res, next) {
  try {
    const existing = await prisma.messageTemplate.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: 'Template not found' });
    if (existing.isSystem) return res.status(400).json({ error: 'System templates cannot be deleted (you can edit them)' });
    await prisma.messageTemplate.delete({ where: { id: req.params.id } });
    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
}

module.exports = { listTemplates, createTemplate, updateTemplate, deleteTemplate, SYSTEM_TEMPLATES, ensureSeeded };
