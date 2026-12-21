import { randomUUID } from 'node:crypto';
import type { ChangeProposal, GuardianEvent, Receipt, RiskPolicy } from '../generated/types';
import { GENESIS_HASH, SCHEMA_VERSION } from './constants';
import { integrityOf, sealReceipt } from './integrity';
import { initialReview } from './review';
import { validateChangeProposal, validateReceipt } from './validate';

export type Clock = () => string;
export type IdFactory = () => string;

export interface ReceiptOptions {
  now?: Clock;
  id?: IdFactory;
  policy?: RiskPolicy;
}

function defaultNow(): string {
  return new Date().toISOString();
}

function defaultId(): string {
  return randomUUID();
}

export function createReceipt(input: unknown, options: ReceiptOptions = {}): Receipt {
  const now = options.now ?? defaultNow;
  const id = options.id ?? defaultId;
  const timestamp = now();
  const receiptId = id();
  const eventId = id();

  const checked = validateChangeProposal(input);
  let receipt: Receipt;

  if (checked.ok) {
    const proposal: ChangeProposal = checked.value;
    const event: GuardianEvent = {
      eventId,
      issueKey: proposal.issueKey,
      summary: proposal.summary,
      riskLevel: proposal.riskLevel,
      confidence: proposal.confidence,
      reasons: proposal.reasons,
      timestamp,
    };
    if (proposal.description !== undefined) {
      event.description = proposal.description;
    }
    receipt = {
      receiptId,
      schemaVersion: SCHEMA_VERSION,
      timestamp,
      result: 'accepted',
      input: proposal as unknown as Record<string, unknown>,
      event: event as unknown as Record<string, unknown>,
      review: initialReview(proposal.riskLevel, options.policy),
    };
  } else {
    receipt = {
      receiptId,
      schemaVersion: SCHEMA_VERSION,
      timestamp,
      result: 'rejected',
      input: (input && typeof input === 'object' ? input : { value: input }) as Record<
        string,
        unknown
      >,
      errors: checked.errors,
    };
  }

  const verified = validateReceipt(receipt);
  if (!verified.ok) {
    throw new Error(`Internal receipt failed its own schema: ${verified.errors.join('; ')}`);
  }
  return verified.value;
}

export function storageKeyForIssue(issueKey: string): string {
  return `receipts:${issueKey}`;
}

export function storagePrefixForProject(projectKey: string): string {
  return `receipts:${projectKey}-`;
}

export function appendReceipt(existing: Receipt[], receipt: Receipt, limit: number): Receipt[] {
  const last = existing[existing.length - 1];
  const prevHash = integrityOf(last)?.hash ?? GENESIS_HASH;
  const sealed = integrityOf(receipt) ? receipt : sealReceipt(receipt, prevHash);
  return [...existing, sealed].slice(-limit);
}
