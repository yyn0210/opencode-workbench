export function redactSecrets(text: string, secrets: Array<string | null | undefined>): string {
  let out = text
  for (const secret of secrets) {
    if (typeof secret !== 'string' || secret.length === 0) continue
    out = out.split(secret).join('***')
  }
  return out
}

export function extractWebhookSecrets(webhookUrl: string): string[] {
  const secrets: string[] = [webhookUrl]
  try {
    const url = new URL(webhookUrl)
    const key = url.searchParams.get('key')
    if (key) {
      secrets.push(key)
      try {
        const encoded = encodeURIComponent(key)
        if (encoded !== key) secrets.push(encoded)
      } catch {
        // ignore malformed encoding
      }
    }
  } catch {
    // ignore malformed URL
  }
  return secrets
}
