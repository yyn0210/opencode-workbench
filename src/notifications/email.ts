import nodemailer from 'nodemailer'
import type { EmailChannelConfig } from '../core/types'
import { redactSecrets } from './redact'

export interface EmailMessage {
  subject: string
  text: string
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

export async function sendEmail(config: EmailChannelConfig, message: EmailMessage): Promise<string> {
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    ...(config.username ? { auth: { user: config.username, pass: config.password } } : {}),
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  })
  try {
    const info = await transporter.sendMail({
      from: config.from,
      to: config.to.join(', '),
      subject: message.subject,
      text: message.text,
    })
    return typeof info.messageId === 'string' ? info.messageId : 'sent'
  } catch (error) {
    const code = (error as { code?: unknown })?.code
    const raw = errorMessage(error)
    const detail = typeof code === 'string' && code && !raw.includes(code) ? `${code} ${raw}` : raw
    throw new Error(`邮件发送失败：${redactSecrets(detail, [config.password])}`)
  } finally {
    transporter.close()
  }
}
