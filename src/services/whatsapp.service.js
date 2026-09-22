const axios = require('axios');
const { prisma } = require('../lib/prisma');

const GRAPH_URL = 'https://graph.facebook.com/v20.0';

async function sendTemplateMessage(toNumber, templateName, params = [], triggerType = 'MANUAL', userId = null) {
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;

  let status = 'FAILED';
  let providerMessageId = null;
  let errorMessage = null;

  try {
    if (!phoneNumberId || !accessToken) {
      throw new Error('WhatsApp credentials are not configured');
    }

    const parameters = (params || []).map((p) => ({ type: 'text', text: String(p) }));

    const response = await axios.post(
      `${GRAPH_URL}/${phoneNumberId}/messages`,
      {
        messaging_product: 'whatsapp',
        to: toNumber,
        type: 'template',
        template: {
          name: templateName,
          language: { code: 'en' },
          components: [{ type: 'body', parameters }],
        },
      },
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        timeout: 10000,
      }
    );

    status = 'SENT';
    providerMessageId = response.data?.messages?.[0]?.id || null;
  } catch (err) {
    status = 'FAILED';
    errorMessage =
      err.response?.data?.error?.message || err.message || 'Unknown error sending WhatsApp message';
  }

  if (userId) {
    try {
      await prisma.messageLog.create({
        data: {
          userId,
          templateName,
          triggerType,
          status,
          providerMessageId,
          errorMessage,
        },
      });
    } catch (logErr) {
      console.error('Failed to write MessageLog', logErr);
    }
  }

  return { status, providerMessageId, errorMessage };
}

module.exports = { sendTemplateMessage };
