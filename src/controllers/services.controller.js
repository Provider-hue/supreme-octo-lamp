const { z } = require('zod');
const { prisma } = require('../lib/prisma');

const createServiceSchema = z.object({
  name: z.string().min(1).max(200),
  category: z.string().min(1).max(100).optional().default('Custom'),
  description: z.string().max(2000).optional(),
  active: z.boolean().optional(),
});

const updateServiceSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    category: z.string().min(1).max(100).optional(),
    description: z.string().max(2000).optional(),
    active: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, 'No fields to update');

async function listServices(req, res, next) {
  try {
    const services = await prisma.service.findMany({ orderBy: { createdAt: 'desc' } });
    return res.json(services);
  } catch (err) {
    return next(err);
  }
}

async function createService(req, res, next) {
  try {
    const parsed = createServiceSchema.parse(req.body);
    const service = await prisma.service.create({
      data: {
        name: parsed.name,
        category: parsed.category,
        description: parsed.description,
        active: parsed.active ?? true,
      },
    });
    return res.status(201).json(service);
  } catch (err) {
    console.error('SERVICE CREATE ERROR:', err);
    return res.status(500).json({ error: 'Create failed', detail: err.message, code: err.code });
  }
}

async function updateService(req, res, next) {
  try {
    const parsed = updateServiceSchema.parse(req.body);
    const data = {};
    if (parsed.name !== undefined) data.name = parsed.name;
    if (parsed.category !== undefined) data.category = parsed.category;
    if (parsed.description !== undefined) data.description = parsed.description;
    if (parsed.active !== undefined) data.active = parsed.active;

    const service = await prisma.service.update({ where: { id: req.params.id }, data });
    return res.json(service);
  } catch (err) {
    return next(err);
  }
}

module.exports = { listServices, createService, updateService };
