/**
 * SIS Marketplace Gmail OTP sender (Admin + Customer).
 *
 * This file replaces the Code.gs in the EXISTING SIS Admin OTP Apps Script.
 * Keep the existing Script Property:
 *   SIS_ADMIN_OTP_SECRET = the same secret already configured in Cloudflare.
 *
 * After replacing this file, Deploy -> Manage deployments -> Edit -> New version -> Deploy.
 * The existing Web App URL stays the same.
 */
function doPost(e) {
  try {
    const data = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    const expected = PropertiesService.getScriptProperties().getProperty("SIS_ADMIN_OTP_SECRET");
    if (!expected || !data.secret || data.secret !== expected) {
      return output({ ok: false, error: "Unauthorized request." });
    }

    // Admin requests send no "to" field and continue to go to the SIS admin Gmail.
    // Customer requests include "to" and receive their own one-time login code.
    const isCustomer = !!data.to;
    const to = String(data.to || "sureshintergratedservices@gmail.com").trim().toLowerCase();
    const otp = String(data.otp || "").trim();
    if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(to) || !/^\\d{6}$/.test(otp)) {
      return output({ ok: false, error: "Invalid recipient or OTP." });
    }

    const subject = isCustomer ? "Your SIS Marketplace login OTP" : "SIS Admin Login OTP";
    const body =
      "Your SIS " + (isCustomer ? "Marketplace" : "Admin") + " verification code is " + otp + ".\\n\\n" +
      "This code expires in 5 minutes. Do not share it with anyone.\\n\\n" +
      "If you did not request this code, you can ignore this email.";
    const htmlBody =
      '<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:24px;color:#222">' +
      '<h2 style="color:#16834a">SIS ' + (isCustomer ? "Marketplace" : "Admin") + '</h2>' +
      '<p>Your verification code is:</p>' +
      '<div style="font-size:32px;font-weight:700;letter-spacing:8px;padding:16px;background:#f4f7f5;border-radius:10px;text-align:center">' + otp + '</div>' +
      '<p>This code expires in <b>5 minutes</b>. Never share it with anyone.</p>' +
      '<p style="color:#777;font-size:12px">If you did not request this code, ignore this email.</p></div>';

    MailApp.sendEmail({ to: to, subject: subject, body: body, htmlBody: htmlBody, name: "SIS Marketplace" });
    return output({ ok: true, message: "OTP email sent." });
  } catch (err) {
    return output({ ok: false, error: String(err && err.message || err).slice(0, 200) });
  }
}

function output(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}
