import { createVerify } from 'node:crypto';

export interface SnsMessage {
  Type: 'Notification' | 'SubscriptionConfirmation' | 'UnsubscribeConfirmation';
  MessageId: string;
  TopicArn: string;
  Subject?: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: '1' | '2';
  Signature: string;
  SigningCertURL: string;
  SubscribeURL?: string;
  Token?: string;
}

const CERT_URL = /^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?\/[^?#]+\.pem$/;
const SUBSCRIBE_URL = /^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?\//;

function stringToSign(message: SnsMessage): string {
  const keys =
    message.Type === 'Notification'
      ? ['Message', 'MessageId', ...(message.Subject !== undefined ? ['Subject'] : []), 'Timestamp', 'TopicArn', 'Type']
      : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  return keys.map((key) => `${key}\n${(message as unknown as Record<string, string>)[key]}\n`).join('');
}

export class SnsVerifier {
  private readonly certs = new Map<string, string>();

  constructor(private readonly fetchCert: (url: string) => Promise<string> = async (url) => (await fetch(url)).text()) {}

  async verify(message: SnsMessage): Promise<boolean> {
    if (!message || !message.Signature || !CERT_URL.test(message.SigningCertURL ?? '')) return false;
    if (message.SubscribeURL && !SUBSCRIBE_URL.test(message.SubscribeURL)) return false;
    if (Math.abs(Date.now() - Date.parse(message.Timestamp)) > 3600_000) return false;
    let cert = this.certs.get(message.SigningCertURL);
    if (!cert) {
      cert = await this.fetchCert(message.SigningCertURL);
      if (!cert.includes('BEGIN CERTIFICATE')) return false;
      this.certs.set(message.SigningCertURL, cert);
    }
    try {
      return createVerify(message.SignatureVersion === '2' ? 'RSA-SHA256' : 'RSA-SHA1')
        .update(stringToSign(message), 'utf8').verify(cert, message.Signature, 'base64');
    } catch {
      return false;
    }
  }
}

export function isSubscribeUrl(url: string | undefined): url is string {
  return !!url && SUBSCRIBE_URL.test(url);
}
