/**
 * One look for every FleetmaXx e-mail (alerts, reminders, support tickets, journeys, and later password reset).
 *
 * Table based with inline styles on purpose: Outlook, Gmail and phone mail apps ignore most modern CSS.
 * Width 600 on a desktop, fluid on a phone. The logo is a public file of the web app (public/mail/), so it
 * also shows in mail clients that block attachments. Nothing here is a secret.
 */

export const BRAND = {
  name: 'FleetmaXx',
  tagline: 'Intelligent Solution',
  green: '#15803d',
  greenDark: '#0b3d2e',
  greenSoft: '#ecfdf3',
  ink: '#0f172a',
  muted: '#64748b',
  line: '#e2e8f0',
  page: '#eef3f1',
  support: 'support@ltfms.com',
}

const escape = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** The tag pill colours: one word, one colour, so an alert is recognised before it is read. */
export const TAGS = {
  Low: { bg: '#f1f5f9', fg: '#475569' },
  Medium: { bg: '#fef3c7', fg: '#92400e' },
  High: { bg: '#fee2e2', fg: '#b91c1c' },
  Critical: { bg: '#7f1d1d', fg: '#ffffff' },
  Ticket: { bg: '#e0f2fe', fg: '#075985' },
  Reminder: { bg: '#fef3c7', fg: '#92400e' },
  Journey: { bg: '#ede9fe', fg: '#5b21b6' },
  Account: { bg: '#ecfdf3', fg: '#166534' },
  Info: { bg: '#ecfdf3', fg: '#166534' },
}

/** A labelled block inside the card: heading + ready HTML (already escaped by the caller). */
export const section = (title, html) => `
<tr><td style="padding:22px 32px 0 32px">
  <div style="font-size:11px;letter-spacing:.08em;font-weight:700;text-transform:uppercase;color:${BRAND.muted};padding-bottom:8px;border-bottom:1px solid ${BRAND.line}">${escape(title)}</div>
  <div style="padding-top:10px;font-size:14px;line-height:1.55;color:${BRAND.ink}">${html}</div>
</td></tr>`

/** Label / value rows. Empty values are skipped. */
export function facts(rows) {
  const list = rows.filter(([, v]) => v !== null && v !== undefined && v !== '')
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${list
    .map(([k, v]) => `<tr><td style="padding:7px 14px 7px 0;width:32%;font-size:13px;color:${BRAND.muted};font-weight:600;vertical-align:top">${escape(k)}</td><td style="padding:7px 0;font-size:14px;color:${BRAND.ink};vertical-align:top">${escape(v)}</td></tr>`)
    .join('')}</table>`
}

/** A quoted line (a ticket comment). */
export const quote = (meta, body) =>
  `<div style="border-left:3px solid ${BRAND.green};background:${BRAND.greenSoft};padding:8px 12px;margin:0 0 8px;border-radius:0 8px 8px 0"><div style="font-size:12px;color:${BRAND.muted}">${escape(meta)}</div><div style="white-space:pre-wrap">${escape(body)}</div></div>`

/** A dated line (an update log entry). */
export const logLine = (when, text) =>
  `<div style="font-size:13px;margin:0 0 5px"><span style="color:${BRAND.muted}">${escape(when)}</span>&nbsp;&nbsp;${escape(text)}</div>`

/**
 * @param {object}   p
 * @param {string}   p.title       the headline
 * @param {string}   [p.tag]       a key of TAGS ("Critical", "Ticket"…) shown as a pill
 * @param {string}   [p.tagLabel]  text in the pill (default: the tag key)
 * @param {string}   [p.intro]     one or two sentences under the headline (plain text)
 * @param {string}   [p.bodyHtml]  sections (use section(), facts(), quote(), logLine())
 * @param {{label:string,url:string}} [p.button]
 * @param {string}   [p.note]      small grey line above the footer (plain text)
 * @param {string}   [p.preheader] the grey preview line some mail apps show next to the subject
 * @param {string}   [p.logoUrl]   absolute URL of the logo (default: the web app's public/mail/fleetmaxx-logo.png)
 * @param {string}   [p.appUrl]
 */
export function renderEmail({ title, tag = 'Info', tagLabel, intro, bodyHtml = '', button, note, preheader = '', logoUrl, appUrl = 'https://fleetmaxx.ltfms.com' }) {
  const t = TAGS[tag] ?? TAGS.Info
  const logo = logoUrl ?? `${appUrl.replace(/\/$/, '')}/mail/fleetmaxx-logo.png`
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escape(title)}</title></head>
<body style="margin:0;padding:0;background:${BRAND.page};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${escape(preheader)}&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BRAND.page}"><tr><td align="center" style="padding:28px 12px">
  <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid ${BRAND.line};font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
    <tr><td style="height:6px;line-height:6px;font-size:0;background:${BRAND.green};background-image:linear-gradient(90deg,${BRAND.greenDark},${BRAND.green} 55%,#22c55e)">&nbsp;</td></tr>
    <tr><td style="padding:22px 32px 6px 32px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td align="left" style="vertical-align:middle"><img src="${escape(logo)}" width="150" alt="${BRAND.name}" style="display:block;border:0;height:auto;max-width:150px"></td>
        <td align="right" style="vertical-align:middle"><span style="display:inline-block;background:${t.bg};color:${t.fg};font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;padding:5px 11px;border-radius:999px">${escape(tagLabel ?? tag)}</span></td>
      </tr></table>
    </td></tr>
    <tr><td style="padding:14px 32px 0 32px">
      <div style="font-size:22px;line-height:1.3;font-weight:800;color:${BRAND.greenDark};letter-spacing:-.2px">${escape(title)}</div>
      ${intro ? `<div style="font-size:15px;line-height:1.55;color:#334155;margin-top:8px">${escape(intro)}</div>` : ''}
    </td></tr>
    ${bodyHtml}
    ${button ? `<tr><td style="padding:26px 32px 4px 32px"><a href="${escape(button.url)}" style="display:inline-block;background:${BRAND.green};color:#ffffff;text-decoration:none;font-size:15px;font-weight:700;padding:13px 26px;border-radius:12px">${escape(button.label)}</a></td></tr>` : ''}
    ${note ? `<tr><td style="padding:16px 32px 0 32px;font-size:12px;line-height:1.5;color:${BRAND.muted}">${escape(note)}</td></tr>` : ''}
    <tr><td style="padding:26px 32px 24px 32px">
      <div style="border-top:1px solid ${BRAND.line};padding-top:14px;font-size:12px;line-height:1.6;color:${BRAND.muted}">
        <strong style="color:${BRAND.greenDark}">${BRAND.name}</strong> &middot; ${BRAND.tagline}<br>
        Questions? Write to <a href="mailto:${BRAND.support}" style="color:${BRAND.green};text-decoration:none;font-weight:600">${BRAND.support}</a>
      </div>
    </td></tr>
  </table>
  <div style="font-size:11px;color:#94a3b8;padding:14px 8px 0;font-family:Arial,sans-serif">You receive this e-mail because of your settings in ${BRAND.name}.</div>
</td></tr></table>
</body></html>`
}
