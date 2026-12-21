export type LogLevel = 'info' | 'warn' | 'error';

export type AppEvent = {
  event: string;
  issueKey?: string;
  projectKey?: string;
  receiptId?: string;
  error?: string;
  extra?: Record<string, string | number | boolean | null>;
};

const SENSITIVE = /token|secret|password|authorization|cookie|api[_-]?key/i;

function safe(value: unknown): string {
  const text = value instanceof Error ? value.message : String(value ?? '');
  if (SENSITIVE.test(text)) {
    return '[redacted]';
  }
  return text.slice(0, 500);
}

/**
 * Structured console logging for Forge function logs. Never logs tokens or raw payloads.
 */
export function logAppEvent(level: LogLevel, event: AppEvent): void {
  const line = {
    app: 'change-receipts',
    level,
    event: event.event,
    issueKey: event.issueKey ?? null,
    projectKey: event.projectKey ?? null,
    receiptId: event.receiptId ?? null,
    error: event.error ? safe(event.error) : null,
    extra: event.extra ?? null,
  };
  const message = JSON.stringify(line);
  if (level === 'error') {
    console.error(message);
  } else if (level === 'warn') {
    console.warn(message);
  } else {
    console.info(message);
  }
}
