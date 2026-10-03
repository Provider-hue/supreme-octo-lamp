/* OTP reset-password email template.
   Usage: resetPasswordTemplate(firstName, resetCode, extras?)
   Placeholders: {{OTP}} {{firstName}} {{email}} {{address}} {{phone}}
                 {{facebook_url}} {{instagram_url}} {{website_url}}
   Contact/social values come from env (SALON_ADDRESS, SALON_PHONE,
   SALON_WEBSITE, SALON_FACEBOOK, SALON_INSTAGRAM, BREVO_FROM) unless
   passed via `extras`. */

const TEMPLATE = `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>Reset your password - EQUALS UNISEX SALON</title>
<!--[if mso]>
<noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript>
<style>table,td,div,p,a{font-family:Arial,Helvetica,sans-serif !important;}</style>
<![endif]-->
<style>
  body { margin:0; padding:0; width:100% !important; -webkit-text-size-adjust:100%; -ms-text-size-adjust:100%; }
  table { border-collapse:collapse; mso-table-lspace:0; mso-table-rspace:0; }
  a { text-decoration:none; }
  @media (max-width:620px) {
    .container { width:100% !important; border-radius:0 !important; }
    .px { padding-left:22px !important; padding-right:22px !important; }
    .otp { font-size:30px !important; letter-spacing:6px !important; }
  }
  @media (prefers-color-scheme: dark) {
    .bg-page { background-color:#141414 !important; }
    .bg-card { background-color:#1e1e1e !important; }
    .bg-soft { background-color:#262626 !important; border-color:#3a3a3a !important; }
    .bg-otp { background-color:#141414 !important; border-color:#4a4a4a !important; }
    .t-dark { color:#f2f2f2 !important; }
    .t-body { color:#cfcfcf !important; }
    .t-muted { color:#9a9a9a !important; }
    .bg-footer { background-color:#171717 !important; border-color:#333333 !important; }
    .bg-alert { background-color:#2e1c1c !important; }
  }
</style>
</head>
<body class="bg-page" style="margin:0; padding:0; background-color:#f2f2f0; font-family:'Segoe UI',Tahoma,Geneva,Verdana,Arial,sans-serif;">

<!-- Preheader (inbox preview text) -->
<div style="display:none; max-height:0; overflow:hidden; mso-hide:all; font-size:1px; line-height:1px; color:#f2f2f0;">
  Your one-time password is {{OTP}}. It expires in 10 minutes.
  &#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;
</div>

<table role="presentation" class="bg-page" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f2f2f0;">
  <tr>
    <td align="center" style="padding:32px 12px;">

      <table role="presentation" class="container bg-card" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px; max-width:600px; background-color:#ffffff; border-radius:12px; overflow:hidden; box-shadow:0 4px 18px rgba(0,0,0,0.08);">

        <!-- Header -->
        <tr>
          <td align="center" bgcolor="#2c2c2c" style="background-color:#2c2c2c; background-image:linear-gradient(135deg,#232323 0%,#404040 100%); padding:44px 20px 38px 20px;">
            <h1 style="margin:0; color:#ffffff; font-size:30px; line-height:1.1; font-weight:700; letter-spacing:6px;">EQUALS</h1>
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:12px auto 0 auto;">
              <tr>
                <td width="28" style="border-top:1px solid #8a8a8a; font-size:0; line-height:0;">&nbsp;</td>
                <td style="padding:0 12px; color:#c4c4c4; font-size:12px; letter-spacing:3px; white-space:nowrap;">UNISEX SALON</td>
                <td width="28" style="border-top:1px solid #8a8a8a; font-size:0; line-height:0;">&nbsp;</td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- Body -->
        <tr>
          <td class="px" style="padding:40px 36px 12px 36px;">
            <h2 class="t-dark" style="margin:0 0 18px 0; color:#2c2c2c; font-size:24px; line-height:1.3; font-weight:600;">Reset your password</h2>
            <p class="t-body" style="margin:0 0 14px 0; color:#555555; font-size:16px; line-height:1.65;">Hi {{firstName}},</p>
            <p class="t-body" style="margin:0 0 8px 0; color:#555555; font-size:16px; line-height:1.65;">We received a request to reset your password. Enter the code below on the reset page to continue.</p>
          </td>
        </tr>

        <!-- OTP -->
        <tr>
          <td class="px" style="padding:20px 36px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td class="bg-soft" align="center" style="background-color:#f8f8f7; border:1px solid #e3e3e0; border-radius:10px; padding:26px 20px;">
                  <p class="t-muted" style="margin:0 0 14px 0; color:#8a8a8a; font-size:13px; letter-spacing:0.5px;">Your one-time password</p>
                  <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center">
                    <tr>
                      <td class="bg-otp" align="center" style="background-color:#ffffff; border:2px dashed #2c2c2c; border-radius:8px; padding:14px 26px;">
                        <span class="otp t-dark" style="display:block; color:#2c2c2c; font-family:'Courier New',Courier,monospace; font-size:38px; line-height:1.2; font-weight:700; letter-spacing:10px; padding-left:10px; user-select:all; -webkit-user-select:all;">{{OTP}}</span>
                      </td>
                    </tr>
                  </table>
                  <p class="t-muted" style="margin:16px 0 0 0; color:#6b6b6b; font-size:13px; line-height:1.5;">This code expires in <strong>10 minutes</strong> and can be used once.</p>
                </td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- Steps -->
        <tr>
          <td class="px" style="padding:12px 36px 8px 36px;">
            <p class="t-dark" style="margin:0 0 12px 0; color:#2c2c2c; font-size:15px; font-weight:600;">How to use your code</p>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td width="30" valign="top" style="padding:0 0 10px 0;"><div class="bg-soft t-dark" style="width:22px; height:22px; line-height:22px; border-radius:11px; background-color:#2c2c2c; color:#ffffff; font-size:12px; font-weight:700; text-align:center;">1</div></td>
                <td class="t-body" valign="top" style="padding:1px 0 10px 0; color:#555555; font-size:15px; line-height:1.5;">Return to the password reset page.</td>
              </tr>
              <tr>
                <td width="30" valign="top" style="padding:0 0 10px 0;"><div style="width:22px; height:22px; line-height:22px; border-radius:11px; background-color:#2c2c2c; color:#ffffff; font-size:12px; font-weight:700; text-align:center;">2</div></td>
                <td class="t-body" valign="top" style="padding:1px 0 10px 0; color:#555555; font-size:15px; line-height:1.5;">Enter the code shown above.</td>
              </tr>
              <tr>
                <td width="30" valign="top" style="padding:0 0 10px 0;"><div style="width:22px; height:22px; line-height:22px; border-radius:11px; background-color:#2c2c2c; color:#ffffff; font-size:12px; font-weight:700; text-align:center;">3</div></td>
                <td class="t-body" valign="top" style="padding:1px 0 10px 0; color:#555555; font-size:15px; line-height:1.5;">Choose a new, strong password and confirm it.</td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- Security notice -->
        <tr>
          <td class="px" style="padding:12px 36px 8px 36px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td class="bg-alert" style="background-color:#fdf3f2; border-left:4px solid #d9534f; border-radius:4px; padding:16px 18px; color:#a94442; font-size:14px; line-height:1.6;">
                  <strong>Didn't request this?</strong> You can safely ignore this email and your password will stay the same. Never share this code with anyone. Our team will never ask for it.
                </td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- Help -->
        <tr>
          <td class="px" style="padding:20px 36px 40px 36px;">
            <p class="t-muted" style="margin:0; color:#777777; font-size:14px; line-height:1.65;">Need help? Reply to this email or reach us at <a href="mailto:{{email}}" style="color:#2c2c2c; font-weight:600; text-decoration:underline;">{{email}}</a>.</p>
          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td class="bg-footer px" align="center" style="background-color:#f5f5f3; border-top:1px solid #e3e3e0; padding:30px 30px 26px 30px;">
            <p class="t-dark" style="margin:0 0 10px 0; color:#2c2c2c; font-size:13px; font-weight:700; letter-spacing:2px;">EQUALS UNISEX SALON</p>
            <p class="t-muted" style="margin:0 0 18px 0; color:#8a8a8a; font-size:12px; line-height:1.7;">
              {{address}}<br>
              Phone: <a href="tel:{{phone}}" style="color:#8a8a8a; text-decoration:none;">{{phone}}</a><br>
              Email: <a href="mailto:{{email}}" style="color:#8a8a8a; text-decoration:none;">{{email}}</a>
            </p>
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center">
              <tr>
                <td style="padding:0 10px;"><a href="{{facebook_url}}" class="t-dark" style="color:#2c2c2c; font-size:13px; font-weight:600;">Facebook</a></td>
                <td class="t-muted" style="color:#cccccc;">|</td>
                <td style="padding:0 10px;"><a href="{{instagram_url}}" class="t-dark" style="color:#2c2c2c; font-size:13px; font-weight:600;">Instagram</a></td>
                <td class="t-muted" style="color:#cccccc;">|</td>
                <td style="padding:0 10px;"><a href="{{website_url}}" class="t-dark" style="color:#2c2c2c; font-size:13px; font-weight:600;">Website</a></td>
              </tr>
            </table>
            <p class="t-muted" style="margin:20px 0 0 0; color:#9a9a9a; font-size:11px; line-height:1.6;">
              This is an automated message about your account security.<br>
              &copy; 2026 EQUALS UNISEX SALON. All rights reserved.
            </p>
          </td>
        </tr>

      </table>
    </td>
  </tr>
</table>
</body>
</html>`;

function envValue(key, fallback = '') {
  const v = process.env[key];
  return v && String(v).trim() ? String(v).trim() : fallback;
}

function resetPasswordTemplate(firstName, resetCode, extras = {}) {
  const data = {
    email: envValue('BREVO_FROM') || envValue('BREVO_ADMIN_EMAIL'),
    address: envValue('SALON_ADDRESS'),
    phone: envValue('SALON_PHONE'),
    facebook_url: envValue('SALON_FACEBOOK', '#'),
    instagram_url: envValue('SALON_INSTAGRAM', '#'),
    website_url: envValue('SALON_WEBSITE', '#'),
    ...extras,
    OTP: String(resetCode || ''),
    firstName: String(firstName || 'Admin'),
  };

  return TEMPLATE.replace(/\{\{(\w+)\}\}/g, (_, key) =>
    Object.prototype.hasOwnProperty.call(data, key) ? String(data[key] ?? '') : ''
  );
}

module.exports = { resetPasswordTemplate, TEMPLATE };
