/**
 * SIS B2B Gmail OTP mailer.
 * Deploy as a Google Apps Script Web App:
 *   Execute as: Me
 *   Who has access: Anyone
 * Then set Script Property SIS_OTP_SECRET to a long random secret.
 * Cloudflare calls this endpoint server-to-server; never expose the secret in browser code.
 */
function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    const expected = PropertiesService.getScriptProperties().getProperty("SIS_OTP_SECRET");
    if (!expected || !body.secret || !constantTimeEqual_(String(body.secret), expected)) {
      return output_({ ok: false, error: "Unauthorized" });
    }

    const to = String(body.to || "").trim().toLowerCase();
    const otp = String(body.otp || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || !/^\d{6}$/.test(otp)) {
      return output_({ ok: false, error: "Invalid request" });
    }

    const subject = "Your SIS B2B login verification code";
    const html = '<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:24px;color:#102a43">' +
      '<h2>SIS B2B Login Verification</h2>' +
      '<p>Your one-time login code is:</p>' +
      '<div style="font-size:32px;font-weight:700;letter-spacing:8px;padding:16px;background:#f2f6fa;border-radius:8px;text-align:center">' + otp + '</div>' +
      '<p>This code expires in 5 minutes. Do not share it with anyone.</p>' +
      '<p style="color:#627d98;font-size:12px">SURESH INTEGRATED SERVICES (SIS)</p></div>';

    MailApp.sendEmail({
      to: to,
      subject: subject,
      body: "Your SIS B2B login code is " + otp + ". It expires in 5 minutes. Do not share this code.",
      htmlBody: html,
      name: "SURESH INTEGRATED SERVICES"
    });
    return output_({ ok: true });
  } catch (err) {
    return output_({ ok: false, error: "Mail send failed" });
  }
}

function output_(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}

function constantTimeEqual_(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
