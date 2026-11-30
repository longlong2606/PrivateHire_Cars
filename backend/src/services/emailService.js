const nodemailer = require('nodemailer');

const APP_TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Ho_Chi_Minh';

function formatEmailDateTime(dateVal, timeZone = APP_TIMEZONE) {
  if (!dateVal) return '—';
  let d;
  if (dateVal instanceof Date) {
    d = dateVal;
  } else if (typeof dateVal === 'string') {
    let s = dateVal.trim();
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(s) && !s.endsWith('Z') && !/[+-]\d{2}(:?\d{2})?$/.test(s)) {
      s = s.replace(' ', 'T') + 'Z';
    }
    d = new Date(s);
  } else {
    d = new Date(dateVal);
  }
  if (isNaN(d.getTime())) return String(dateVal);
  try {
    return d.toLocaleString('en-GB', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch (_) {
    const shifted = new Date(d.getTime() + 7 * 60 * 60 * 1000);
    return shifted.toLocaleString('en-GB');
  }
}

// In-memory store for sent emails for testing and demo inspection
const emailLog = [];

function getCleanCredentials() {
  let user = process.env.SMTP_USER;
  let pass = process.env.SMTP_PASS;
  if (!user || !pass) return null;

  user = user.trim().replace(/^["']|["']$/g, '').trim();
  pass = pass.replace(/[\s"']/g, '');
  return { user, pass };
}

function createSmtpTransporter() {
  const creds = getCleanCredentials();
  if (!creds) return null;

  let host = (process.env.SMTP_HOST || 'smtp.gmail.com').trim().replace(/^["']|["']$/g, '');
  let port = Number(process.env.SMTP_PORT || 465);
  if (/^\d+$/.test(host)) {
    port = Number(host) === 456 ? 465 : Number(host);
    host = 'smtp.gmail.com';
  }

  // If host is Gmail or user is Gmail, use nodemailer's built-in 'service: gmail' profile
  // which handles ports, TLS handshake and cipher negotiation reliably on all cloud platforms
  if (host === 'smtp.gmail.com' || creds.user.toLowerCase().endsWith('@gmail.com')) {
    return nodemailer.createTransport({
      service: 'gmail',
      auth: { user: creds.user, pass: creds.pass },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 20000,
    });
  }

  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user: creds.user, pass: creds.pass },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });
}

/**
 * Send account registration confirmation email under AC5
 * AC5: After successful registration, a confirmation email is sent to the registered email address.
 */
const sendConfirmationEmail = async ({ toEmail, name, accountCode, mockCardRef, registeredAt }) => {
  const regTime = formatEmailDateTime(registeredAt || new Date());
  const subject = `[Registration Confirmation] Welcome ${name} to PrivateHire Cars!`;
  const textContent = `Hello ${name},\n\nYour account has been successfully registered with PrivateHire Cars.\n\nAccount Details:\n- Account Code: ${accountCode}\n- Email: ${toEmail}\n- Linked Mock Card: ${mockCardRef}\n- Registration Time: ${regTime}\n\nThank you for choosing PrivateHire Cars!`;
  
  const htmlContent = `
    <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden;">
      <div style="background-color: #164B3B; color: #fff; padding: 20px; text-align: center;">
        <h2 style="margin: 0; letter-spacing: 0.5px;">🎉 Registration Successful!</h2>
      </div>
      <div style="padding: 24px;">
        <p>Hello <strong>${name}</strong>,</p>
        <p>Thank you for registering your account with <strong>PrivateHire Cars</strong>. Here are your account details:</p>
        <table style="width: 100%; border-collapse: collapse; margin: 20px 0;">
          <tr>
            <td style="padding: 10px; border-bottom: 1px solid #ddd; color: #666;">Account Code:</td>
            <td style="padding: 10px; border-bottom: 1px solid #ddd; font-weight: bold; color: #164B3B;">${accountCode}</td>
          </tr>
          <tr>
            <td style="padding: 10px; border-bottom: 1px solid #ddd; color: #666;">Registered Email:</td>
            <td style="padding: 10px; border-bottom: 1px solid #ddd; font-weight: bold;">${toEmail}</td>
          </tr>
          <tr>
            <td style="padding: 10px; border-bottom: 1px solid #ddd; color: #666;">Mock Card Reference:</td>
            <td style="padding: 10px; border-bottom: 1px solid #ddd; font-weight: bold;">${mockCardRef}</td>
          </tr>
          <tr>
            <td style="padding: 10px; border-bottom: 1px solid #ddd; color: #666;">Registration Time:</td>
            <td style="padding: 10px; border-bottom: 1px solid #ddd; font-weight: bold;">${regTime}</td>
          </tr>
        </table>
        <p>You can now use your registered email and password to sign in.</p>
        <div style="text-align: center; margin-top: 30px;">
          <a href="http://localhost:5173/login.html" style="background: #164B3B; color: white; padding: 12px 24px; border-radius: 6px; font-weight: bold; text-decoration: none; display: inline-block;">
            Sign In to PrivateHire Cars
          </a>
        </div>
      </div>
      <div style="background-color: #f8fafc; padding: 14px; text-align: center; font-size: 12px; color: #64748b; border-top: 1px solid #e2e8f0;">
        PrivateHire Cars System &bull; Automated notification email under AC5
      </div>
    </div>
  `;

  const emailRecord = {
    id: emailLog.length + 1,
    to: toEmail,
    subject,
    preview: textContent,
    html: htmlContent,
    sentAt: new Date().toISOString(),
    status: 'SENT',
  };

  try {
    const creds = getCleanCredentials();
    const senderName = process.env.EMAIL_FROM_NAME || 'PrivateHIre Cars';

    let delivered = false;

    // --- Ưu tiên 1: Gửi qua HTTPS API (Bypass 100% việc Render chặn cổng SMTP 25/465/587) ---
    if (!delivered && process.env.EMAIL_WEBHOOK_URL) {
      try {
        const webhookUrl = process.env.EMAIL_WEBHOOK_URL.trim();
        const response = await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            to: toEmail,
            name,
            subject,
            text: textContent,
            html: htmlContent,
          }),
        });
        const rawText = await response.text();
        let data = {};
        try { data = JSON.parse(rawText); } catch (_) { data = { message: rawText }; }
        if (response.ok && response.status < 400) {
          emailRecord.deliveryStatus = 'SMTP_ACCEPTED';
          emailRecord.messageId = data.messageId || 'WEBHOOK_HTTPS_OK';
          delivered = true;
          console.log(`✅ [AC5 Real Email] Đã gửi email thật thành công tới: ${toEmail} qua Google Apps Script Webhook!`);
        }
      } catch (whErr) {
        console.warn(`⚠️ [AC5 Webhook Error] ${whErr.message}. Falling back to next provider...`);
      }
    }

    if (!delivered && process.env.BREVO_API_KEY) {
      // 2. Brevo API (Gửi được tới BẤT KỲ email nào, miễn phí 300 email/ngày, không cần custom domain)
      try {
        const apiKey = process.env.BREVO_API_KEY.trim();
        const senderEmail = (creds?.user || process.env.EMAIL_FROM || 'rotds123456@gmail.com').trim();
        const response = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: {
            'accept': 'application/json',
            'api-key': apiKey,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            sender: { name: senderName, email: senderEmail },
            to: [{ email: toEmail, name: name }],
            subject,
            htmlContent,
            textContent,
          }),
        });
        const data = await response.json();
        if (response.ok) {
          emailRecord.deliveryStatus = 'SMTP_ACCEPTED';
          emailRecord.messageId = data.messageId || 'BREVO_HTTPS_OK';
          delivered = true;
          console.log(`✅ [AC5 Real Email] Đã gửi email thật thành công tới: ${toEmail} qua Brevo HTTPS API!`);
        } else {
          console.warn(`⚠️ [AC5 Brevo Error] (${response.status}): ${JSON.stringify(data)}. Falling back to next provider...`);
        }
      } catch (brevoErr) {
        console.warn(`⚠️ [AC5 Brevo Error] ${brevoErr.message}. Falling back to next provider...`);
      }
    }

    if (!delivered && process.env.RESEND_API_KEY) {
      // 3. Resend API
      try {
        const apiKey = process.env.RESEND_API_KEY.trim();
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: `${senderName} <onboarding@resend.dev>`,
            to: [toEmail],
            subject,
            html: htmlContent,
            text: textContent,
          }),
        });
        const data = await response.json();
        if (response.ok) {
          emailRecord.deliveryStatus = 'SMTP_ACCEPTED';
          emailRecord.messageId = data.id || 'RESEND_HTTPS_OK';
          delivered = true;
          console.log(`✅ [AC5 Real Email] Đã gửi email thật thành công tới: ${toEmail} qua Resend HTTPS API!`);
        } else {
          console.warn(`⚠️ [AC5 Resend Warning] Resend free tier restricted: ${data.message || JSON.stringify(data)}. Automatically falling back to Gmail SMTP...`);
        }
      } catch (resendErr) {
        console.warn(`⚠️ [AC5 Resend Error] ${resendErr.message}. Automatically falling back to Gmail SMTP...`);
      }
    }

    // --- Phương thức fallback: Gửi qua Gmail SMTP (Hoạt động tốt khi chạy trên máy tính hoặc host không chặn SMTP) ---
    if (!delivered) {
      const transporter = createSmtpTransporter();
      if (transporter && creds) {
        let info;
        try {
          info = await transporter.sendMail({
            from: `"${senderName}" <${creds.user}>`,
            to: toEmail,
            subject,
            text: textContent,
            html: htmlContent,
          });
          delivered = true;
        } catch (firstAttemptErr) {
          console.warn(`⚠️ [AC5 Email Info] Lần 1 gửi qua Gmail Service chưa thành công (${firstAttemptErr.message}). Đang tự động chuyển sang Port 587 STARTTLS...`);
          // Fallback to Port 587 STARTTLS
          const fallbackTransporter = nodemailer.createTransport({
            host: 'smtp.gmail.com',
            port: 587,
            secure: false,
            requireTLS: true,
            auth: { user: creds.user, pass: creds.pass },
            connectionTimeout: 15000,
            greetingTimeout: 15000,
            socketTimeout: 20000,
          });
          info = await fallbackTransporter.sendMail({
            from: `"${senderName}" <${creds.user}>`,
            to: toEmail,
            subject,
            text: textContent,
            html: htmlContent,
          });
          delivered = true;
        }

        emailRecord.deliveryStatus = 'SMTP_ACCEPTED';
        emailRecord.messageId = info.messageId;
        console.log('======================================================');
        console.log(`✅ [AC5 Real Email] Đã gửi email thật thành công tới: ${toEmail} qua Gmail SMTP!`);
        console.log(`   MessageId: ${info.messageId}`);
        console.log('======================================================');
      } else {
        console.log('======================================================');
        console.log(`📧 [AC5 Email Service] Confirmation email sent to: ${toEmail}`);
        console.log(`   Subject: ${subject}`);
        console.log(`   Account Code: ${accountCode}`);
        console.log('======================================================');
      }
    }
  } catch (err) {
    console.warn(`⚠️ [AC5 Email Warning] Lỗi gửi email qua SMTP: ${err.message}. Đã lưu preview vào hệ thống.`);
    emailRecord.deliveryStatus = 'SMTP_FAILED';
    emailRecord.error = err.message;
  }

  emailLog.unshift(emailRecord);
  return emailRecord;
};

async function dispatchRealEmail({ toEmail, subject, textContent, htmlContent, label = 'Email' }) {
  const creds = getCleanCredentials();
  const senderName = process.env.EMAIL_FROM_NAME || 'PrivateHire Cars';

  // 1. Google Apps Script Webhook (Ưu tiên cao nhất trên Cloud: bypass 100% cổng SMTP bị chặn, gửi từ Gmail thật)
  if (process.env.EMAIL_WEBHOOK_URL) {
    try {
      const webhookUrl = process.env.EMAIL_WEBHOOK_URL.trim();
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: toEmail,
          subject,
          text: textContent,
          html: htmlContent,
        }),
      });
      const rawText = await response.text();
      let data = {};
      try { data = JSON.parse(rawText); } catch (_) { data = { message: rawText }; }
      if (response.ok && response.status < 400) {
        console.log(`✅ [${label}] Sent successfully to ${toEmail} via Google Apps Script Webhook`);
        return true;
      }
      console.warn(`⚠️ [${label}] Webhook response (${response.status}): ${rawText}. Falling back to next provider...`);
    } catch (whErr) {
      console.warn(`⚠️ [${label}] Webhook error: ${whErr.message}. Falling back to next provider...`);
    }
  }

  // 2. Try Brevo HTTPS API if configured
  if (process.env.BREVO_API_KEY) {
    try {
      const apiKey = process.env.BREVO_API_KEY.trim();
      const senderEmail = creds ? creds.user : 'contact@privatehirecars.co.uk';
      const response = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': apiKey,
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify({
          sender: { name: senderName, email: senderEmail },
          to: [{ email: toEmail }],
          subject,
          htmlContent,
          textContent,
        }),
      });
      if (response.ok) {
        console.log(`✅ [${label}] Sent successfully to ${toEmail} via Brevo API`);
        return true;
      }
      const data = await response.json().catch(() => ({}));
      console.warn(`⚠️ [${label}] Brevo API error (${response.status}): ${JSON.stringify(data)}. Falling back...`);
    } catch (brevoErr) {
      console.warn(`⚠️ [${label}] Brevo API error: ${brevoErr.message}. Falling back...`);
    }
  }

  // 3. Try Resend HTTPS API if configured
  if (process.env.RESEND_API_KEY) {
    try {
      const apiKey = process.env.RESEND_API_KEY.trim();
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: `${senderName} <onboarding@resend.dev>`,
          to: [toEmail],
          subject,
          html: htmlContent,
          text: textContent,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok) {
        console.log(`✅ [${label}] Sent successfully to ${toEmail} via Resend API`);
        return true;
      }
      console.warn(`⚠️ [${label}] Resend restricted (${response.status}): ${data.message || JSON.stringify(data)}. Automatically falling back to Gmail SMTP...`);
    } catch (resendErr) {
      console.warn(`⚠️ [${label}] Resend error: ${resendErr.message}. Falling back to Gmail SMTP...`);
    }
  }

  // 4. Try Gmail SMTP (SSL Port 465 with fallback to Port 587 STARTTLS)
  if (creds) {
    try {
      const transporter = createSmtpTransporter();
      if (transporter) {
        await transporter.sendMail({
          from: `"${senderName}" <${creds.user}>`,
          to: toEmail,
          subject,
          text: textContent,
          html: htmlContent,
        });
        console.log(`✅ [${label}] Sent successfully to ${toEmail} via Gmail SMTP (465)`);
        return true;
      }
    } catch (smtpErr) {
      console.warn(`⚠️ [${label}] First attempt on Port 465 failed (${smtpErr.message}). Falling back to Port 587 STARTTLS...`);
      try {
        const fallbackTransporter = nodemailer.createTransport({
          host: 'smtp.gmail.com',
          port: 587,
          secure: false,
          requireTLS: true,
          auth: { user: creds.user, pass: creds.pass },
          connectionTimeout: 15000,
          greetingTimeout: 15000,
          socketTimeout: 20000,
        });
        await fallbackTransporter.sendMail({
          from: `"${senderName}" <${creds.user}>`,
          to: toEmail,
          subject,
          text: textContent,
          html: htmlContent,
        });
        console.log(`✅ [${label}] Sent successfully to ${toEmail} via Gmail Port 587 STARTTLS`);
        return true;
      } catch (fallbackErr) {
        console.warn(`⚠️ [${label}] Fallback to 587 also failed: ${fallbackErr.message}`);
      }
    }
  }

  console.log(`📧 [${label} Logged] Simulated delivery to ${toEmail}`);
  return false;
}

const sendBookingConfirmationEmail = async ({
  toEmail,
  name,
  bookingCode,
  pickupAddress,
  dropoffAddress,
  pickupTime,
  bookingTime,
  serviceName,
  vehicleCapacity,
  fareAmount,
  paymentMethod,
  paymentStatus,
}) => {
  const formattedPickupTime = formatEmailDateTime(pickupTime);
  const formattedBookingTime = formatEmailDateTime(bookingTime || new Date());
  const subject = `[PrivateHire Cars] Booking Confirmed — ${bookingCode}`;
  const textContent = `Hello ${name},\n\nYour booking ${bookingCode} has been confirmed.\n\nJourney Details:\n- Service: ${serviceName}\n- Booking Time: ${formattedBookingTime}\n- Pickup: ${pickupAddress}\n- Destination: ${dropoffAddress}\n- Pickup Time: ${formattedPickupTime}\n- Capacity: ${vehicleCapacity} passengers\n- Total Fare: £${Number(fareAmount).toFixed(2)} GBP\n- Payment: ${paymentMethod} (${paymentStatus})\n\nThank you for choosing PrivateHire Cars London!`;
  
  const htmlContent = `
    <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #25352e; max-width: 600px; margin: 0 auto; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden;">
      <div style="background-color: #164B3B; color: #fff; padding: 20px; text-align: center;">
        <h2 style="margin: 0;">🚖 Booking Confirmed: ${bookingCode}</h2>
      </div>
      <div style="padding: 24px;">
        <p>Hello <strong>${name}</strong>,</p>
        <p>Your executive chauffeur booking has been confirmed with PrivateHire Cars London.</p>
        <table style="width: 100%; border-collapse: collapse; margin: 20px 0;">
          <tr><td style="padding: 8px 10px; border-bottom: 1px solid #ddd; color: #666;">Booking Code:</td><td style="padding: 8px 10px; border-bottom: 1px solid #ddd; font-weight: bold; color: #164B3B;">${bookingCode}</td></tr>
          <tr><td style="padding: 8px 10px; border-bottom: 1px solid #ddd; color: #666;">Booking Time:</td><td style="padding: 8px 10px; border-bottom: 1px solid #ddd; font-weight: bold;">${formattedBookingTime}</td></tr>
          <tr><td style="padding: 8px 10px; border-bottom: 1px solid #ddd; color: #666;">Service:</td><td style="padding: 8px 10px; border-bottom: 1px solid #ddd; font-weight: bold;">${serviceName}</td></tr>
          <tr><td style="padding: 8px 10px; border-bottom: 1px solid #ddd; color: #666;">Pickup:</td><td style="padding: 8px 10px; border-bottom: 1px solid #ddd;">${pickupAddress}</td></tr>
          <tr><td style="padding: 8px 10px; border-bottom: 1px solid #ddd; color: #666;">Destination:</td><td style="padding: 8px 10px; border-bottom: 1px solid #ddd;">${dropoffAddress}</td></tr>
          <tr><td style="padding: 8px 10px; border-bottom: 1px solid #ddd; color: #666;">Pickup Time:</td><td style="padding: 8px 10px; border-bottom: 1px solid #ddd; font-weight: bold; color: #164B3B;">${formattedPickupTime}</td></tr>
          <tr><td style="padding: 8px 10px; border-bottom: 1px solid #ddd; color: #666;">Vehicle Capacity:</td><td style="padding: 8px 10px; border-bottom: 1px solid #ddd;">${vehicleCapacity} Passengers</td></tr>
          <tr><td style="padding: 8px 10px; border-bottom: 1px solid #ddd; color: #666;">Total Fare:</td><td style="padding: 8px 10px; border-bottom: 1px solid #ddd; font-weight: bold; color: #3A8B68;">£${Number(fareAmount).toFixed(2)} GBP</td></tr>
          <tr><td style="padding: 8px 10px; border-bottom: 1px solid #ddd; color: #666;">Payment:</td><td style="padding: 8px 10px; border-bottom: 1px solid #ddd;">${paymentMethod} (${paymentStatus})</td></tr>
        </table>
        <p style="font-size: 13px; color: #555;">Note: Cancellations and amendments must be requested at least 24 hours prior to scheduled pickup time.</p>
      </div>
      <div style="background-color: #f8fafc; padding: 14px; text-align: center; font-size: 12px; color: #64748b; border-top: 1px solid #e2e8f0;">
        PrivateHire Cars London &bull; Automated notification under PRD P04
      </div>
    </div>
  `;

  await dispatchRealEmail({
    toEmail,
    subject,
    textContent,
    htmlContent,
    label: 'P04 Booking Confirmation Email',
  });
};

const sendSpecialOfferEmail = async ({ toEmail, name, promoCode, discountAmount }) => {
  const subject = `[PrivateHire Cars] Special Loyalty Reward — £${discountAmount} Off Your Next Journey!`;
  const textContent = `Hello ${name},\n\nCongratulations! Because you have completed 3 or more journeys with PrivateHire Cars, we are pleased to award you a special loyalty voucher:\n\nPromo Code: ${promoCode}\nDiscount: £${discountAmount} GBP\n\nYou can apply this voucher at checkout on your next online booking!\n\nPrivateHire Cars London`;
  
  const htmlContent = `
    <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #25352e; max-width: 600px; margin: 0 auto; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden;">
      <div style="background-color: #164B3B; color: #fff; padding: 20px; text-align: center;">
        <h2 style="margin: 0; letter-spacing: 0.5px;">🎁 Special Loyalty Reward Voucher!</h2>
      </div>
      <div style="padding: 24px;">
        <p>Hello <strong>${name}</strong>,</p>
        <p>Congratulations! Because you have reached loyalty milestones with PrivateHire Cars London, we are pleased to award you an exclusive discount voucher:</p>
        <div style="background: #FAF7F2; border: 2px dashed #C5A059; border-radius: 8px; padding: 18px; text-align: center; margin: 20px 0;">
          <div style="font-size: 13px; color: #718479; text-transform: uppercase; font-weight: 700; letter-spacing: 1px;">Your Loyalty Voucher Code</div>
          <div style="font-size: 26px; font-weight: 800; color: #164B3B; letter-spacing: 2px; margin: 8px 0;">${promoCode}</div>
          <div style="font-size: 16px; font-weight: 700; color: #3A8B68;">Save £${Number(discountAmount).toFixed(2)} GBP on your next booking!</div>
        </div>
        <p>You can apply this voucher during checkout on your next minicab journey.</p>
        <div style="text-align: center; margin-top: 24px;">
          <a href="http://localhost:5173/booking.html" style="background: #164B3B; color: white; padding: 12px 24px; border-radius: 6px; font-weight: bold; text-decoration: none; display: inline-block;">
            Book Your Next Journey
          </a>
        </div>
      </div>
      <div style="background-color: #f8fafc; padding: 14px; text-align: center; font-size: 12px; color: #64748b; border-top: 1px solid #e2e8f0;">
        PrivateHire Cars London &bull; Automated loyalty reward under PRD P09
      </div>
    </div>
  `;

  await dispatchRealEmail({
    toEmail,
    subject,
    textContent,
    htmlContent,
    label: 'P09 Special Offer Email',
  });
};

/**
 * Generic email dispatcher (Customer enquiries, direct staff notices, etc.)
 */
const sendEmail = async ({ toEmail, subject, textContent, htmlContent, text, html, label = 'Customer Enquiry Reply Email' }) => {
  return await dispatchRealEmail({
    toEmail,
    subject,
    textContent: textContent || text || '',
    htmlContent: htmlContent || html || '',
    label,
  });
};

/**
 * Send real email to customer replying to their enquiry
 */
const sendEnquiryReplyEmail = async ({ toEmail, customerName, enquiryCode, subject, originalMessage, replyContent, staffName, repliedAt, createdAt }) => {
  const formattedReplyTime = formatEmailDateTime(repliedAt || new Date());
  const formattedEnquiryTime = createdAt ? formatEmailDateTime(createdAt) : null;
  const emailSubject = `[PrivateHire Cars] Response to enquiry ${enquiryCode}: ${subject || 'Customer Support'}`;
  const textContent = `Hello ${customerName || 'Valued Customer'},\n\nOur operations team has reviewed your enquiry (${enquiryCode})${formattedEnquiryTime ? ` submitted on ${formattedEnquiryTime}` : ''}:\n\n"${originalMessage || ''}"\n\nStaff Response:\n${replyContent}\n\nReplied by: ${staffName || 'Customer Operations Desk'} at ${formattedReplyTime}\n\nPrivateHire Cars London`;
  const emailHtml = `
    <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #25352E; max-width: 600px; margin: 0 auto; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden;">
      <div style="background-color: #164B3B; color: #fff; padding: 20px; text-align: center;">
        <h2 style="margin: 0; letter-spacing: 0.5px;">PrivateHire Cars — Customer Support Response</h2>
      </div>
      <div style="padding: 24px;">
        <p>Dear <strong>${customerName || 'Valued Customer'}</strong>,</p>
        <p>Thank you for contacting PrivateHire Cars Customer Service. Our operations team has reviewed your enquiry (Reference: <strong>${enquiryCode}</strong>${formattedEnquiryTime ? ` &bull; Submitted: <strong>${formattedEnquiryTime}</strong>` : ''}):</p>
        <div style="background: #F4F1EA; border-left: 4px solid #164B3B; padding: 12px 16px; margin: 16px 0; border-radius: 4px;">
          <p style="margin: 0; font-style: italic; color: #5E7168;">"${originalMessage || ''}"</p>
        </div>
        <h3 style="color: #164B3B; margin-top: 20px;">Staff Response:</h3>
        <div style="background: #E8F5E9; border-left: 4px solid #2E7D32; padding: 12px 16px; margin: 16px 0; border-radius: 4px;">
          <p style="margin: 0; font-weight: 500;">${replyContent.replace(/\n/g, '<br>')}</p>
        </div>
        <p style="font-size: 12px; color: #84988F; margin-top: 24px;">Replied by: <strong>${staffName || 'Customer Operations Desk'}</strong> at ${formattedReplyTime}</p>
      </div>
      <div style="background-color: #f8fafc; padding: 14px; text-align: center; font-size: 12px; color: #64748b; border-top: 1px solid #e2e8f0;">
        PrivateHire Cars London &bull; Licensed Minicab Dispatch Service
      </div>
    </div>
  `;

  return await dispatchRealEmail({
    toEmail,
    subject: emailSubject,
    textContent,
    htmlContent: emailHtml,
    label: 'Customer Enquiry Response Email',
  });
};

const getEmailHistory = () => {
  return [...emailLog];
};

module.exports = {
  formatEmailDateTime,
  sendConfirmationEmail,
  sendBookingConfirmationEmail,
  sendSpecialOfferEmail,
  sendEnquiryReplyEmail,
  sendEmail,
  getEmailHistory,
};

