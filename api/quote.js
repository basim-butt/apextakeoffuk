import nodemailer from 'nodemailer'
import Busboy from 'busboy'

export const config = {
  api: {
    bodyParser: false,
  },
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function parseMultipart(req) {
  return new Promise((resolve, reject) => {
    const fields = {}
    const attachments = []
    let fileTooLarge = false

    const busboy = Busboy({
      headers: req.headers,
      limits: {
        fileSize: 4.5 * 1024 * 1024,
        files: 1,
      },
    })

    busboy.on('field', (fieldname, val) => {
      fields[fieldname] = val
    })

    busboy.on('file', (fieldname, file, info) => {
      const { filename, mimeType } = info
      const chunks = []

      file.on('limit', () => {
        fileTooLarge = true
      })

      file.on('data', (chunk) => {
        if (!fileTooLarge) {
          chunks.push(chunk)
        }
      })

      file.on('end', () => {
        if (!fileTooLarge && filename && chunks.length > 0) {
          attachments.push({
            filename,
            content: Buffer.concat(chunks),
            contentType: mimeType || 'application/octet-stream',
          })
        }
      })
    })

    busboy.on('error', (err) => reject(err))
    busboy.on('finish', () => {
      if (fileTooLarge) {
        const err = new Error('Attached file exceeds the 4.5MB upload limit. Please paste a Google Drive or Dropbox link instead.')
        err.statusCode = 413
        reject(err)
        return
      }
      resolve({ fields, attachments })
    })

    req.pipe(busboy)
  })
}

async function parseJsonBody(req) {
  const chunks = []
  for await (const chunk of req) {
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw ? JSON.parse(raw) : {}
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept')

  if (req.method === 'OPTIONS') {
    return res.status(204).end()
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method not allowed' })
  }

  try {
    const contentType = req.headers['content-type'] || ''
    let fields = {}
    let attachments = []

    if (contentType.includes('multipart/form-data')) {
      const parsed = await parseMultipart(req)
      fields = parsed.fields
      attachments = parsed.attachments
    } else if (contentType.includes('application/json')) {
      fields = await parseJsonBody(req)
    } else {
      return res.status(400).json({ success: false, message: 'Unsupported content type' })
    }

    const name = (fields.name || fields.Name || '').trim()
    const company = (fields.company || fields.Company || 'Not Specified').trim()
    const email = (fields.email || fields['Work Email'] || '').trim()
    const phone = (fields.phone || fields.Phone || 'Not Specified').trim()
    const region = (fields.region || fields['Project UK Region'] || '').trim()
    const scope = (fields.scope || fields['Package Scope'] || 'Not Specified').trim()
    const notes = (fields.notes || fields['Notes or Plan Link'] || 'None').trim()

    if (!name || !email || !region) {
      return res.status(400).json({
        success: false,
        message: 'Please fill in your Full Name, Work Email, and Project UK Region.',
      })
    }

    const smtpHost = process.env.SMTP_HOST || 'smtp.gmail.com'
    const smtpPort = Number(process.env.SMTP_PORT || 465)
    const smtpUser = process.env.SMTP_USER || 'basimoutreach@gmail.com'
    const smtpPass = process.env.SMTP_PASS
    const toEmail = process.env.TO_EMAIL || 'basimoutreach@gmail.com'

    if (!smtpPass) {
      return res.status(500).json({
        success: false,
        message: 'Email server is not configured yet (SMTP_PASS missing in Vercel Environment Variables).',
      })
    }

    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpPort === 465,
      auth: {
        user: smtpUser,
        pass: smtpPass,
      },
    })

    const subject = `New UK Plan & BOQ Quote Request: ${company !== 'Not Specified' ? company : name}`

    const rows = [
      ['Full Name', name],
      ['Company', company],
      ['Work Email', email],
      ['Phone', phone],
      ['Project UK Region', region],
      ['Package Scope', scope],
      ['Notes / Plan Link', notes],
      ['Attachment', attachments.length > 0 ? attachments[0].filename : 'None'],
    ]

    const htmlRows = rows
      .map(
        ([label, val]) => `
          <tr>
            <td style="padding:10px 14px;border:1px solid #e2e8f0;background:#f8fafc;font-weight:700;color:#0b1a30;width:190px;">${escapeHtml(label)}</td>
            <td style="padding:10px 14px;border:1px solid #e2e8f0;color:#334155;">${escapeHtml(val)}</td>
          </tr>
        `
      )
      .join('')

    const html = `
      <div style="font-family:Arial,sans-serif;max-width:680px;margin:0 auto;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;">
        <div style="background:#0b1a30;color:#ffffff;padding:18px 24px;border-bottom:3px solid #dc2626;">
          <h2 style="margin:0;font-size:18px;">Apex Takeoff UK — New Quote Request</h2>
        </div>
        <div style="padding:20px 24px;background:#ffffff;">
          <table style="width:100%;border-collapse:collapse;font-size:14px;">
            ${htmlRows}
          </table>
        </div>
      </div>
    `

    const text = rows.map(([label, val]) => `${label}: ${val}`).join('\n')

    await transporter.sendMail({
      from: `"Apex Takeoff UK Website" <${smtpUser}>`,
      to: toEmail,
      replyTo: email,
      subject,
      text,
      html,
      attachments,
    })

    return res.status(200).json({
      success: true,
      message: 'Quote request sent successfully.',
    })
  } catch (err) {
    console.error('Quote API error:', err)
    const status = err.statusCode || 500
    return res.status(status).json({
      success: false,
      message: err.message || 'Unable to send quote request right now. Please email info@apextakeoff.uk directly.',
    })
  }
}
