const { PrismaClient } = require('@prisma/client');

const globalForPrisma = globalThis;

function buildDatasourceUrl() {
  const url = process.env.DATABASE_URL;
  if (!url) return undefined;
  if (url.includes('pgbouncer=')) return url;
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}pgbouncer=true`;
}

function createPrisma() {
  const datasourceUrl = buildDatasourceUrl();
  const options = {
    log: process.env.NODE_ENV === 'production' ? ['error'] : ['error', 'warn'],
  };
  if (datasourceUrl) {
    options.datasources = { db: { url: datasourceUrl } };
  }
  return new PrismaClient(options);
}

const prisma = globalForPrisma.prisma || createPrisma();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

module.exports = { prisma };
