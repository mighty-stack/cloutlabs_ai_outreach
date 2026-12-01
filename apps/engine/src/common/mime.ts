import { randomBytes } from 'node:crypto';

export interface MimeMessage {
  from: { name: string; address: string };
  to: string;
  replyTo?: string;
  subject: string;
  text: string;
  attachments?: { filename: string; contentType: string; content: Buffer }[];
  messageId?: string;
  headers?: Record<string, string>;
}

function encodeWord(value: string): string {
  return /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

const wrap76 = (value: string) => value.replace(/.{1,76}/g, '$&\r\n').trimEnd();
const safeHeader = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();
const quotedName = (value: string) => (/^[\x20-\x7e]*$/.test(value) ? `"${value.replace(/["\\]/g, '')}"` : encodeWord(value));

/** Build a plain-text MIME message with optional attachments and CRLF line endings. */
export function buildMime(message: MimeMessage): string {
  const boundary = `cl_${randomBytes(12).toString('hex')}`;
  const headers = [
    `From: ${quotedName(safeHeader(message.from.name))} <${message.from.address}>`,
    `To: ${safeHeader(message.to)}`,
    ...(message.replyTo ? [`Reply-To: ${safeHeader(message.replyTo)}`] : []),
    `Subject: ${encodeWord(safeHeader(message.subject))}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    ...(message.messageId ? [`Message-ID: ${message.messageId}`] : []),
    'MIME-Version: 1.0',
    ...Object.entries(message.headers ?? {}).map(([key, value]) => `${key}: ${safeHeader(value)}`),
  ];
  const textPart = [
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap76(Buffer.from(message.text, 'utf8').toString('base64')),
  ];

  if (!message.attachments?.length) return [...headers, ...textPart].join('\r\n') + '\r\n';

  const parts = [...headers, `Content-Type: multipart/mixed; boundary="${boundary}"`, '', `--${boundary}`, ...textPart];
  for (const attachment of message.attachments) {
    const name = encodeWord(safeHeader(attachment.filename).replace(/"/g, ''));
    parts.push(
      `--${boundary}`,
      `Content-Type: ${attachment.contentType}; name="${name}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${name}"`,
      '',
      wrap76(attachment.content.toString('base64')),
    );
  }
  parts.push(`--${boundary}--`, '');
  return parts.join('\r\n');
}
