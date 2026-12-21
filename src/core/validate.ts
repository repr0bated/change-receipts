import Ajv, { type ErrorObject } from 'ajv';
import addFormats from 'ajv-formats';
import {
  changeProposalSchema,
  guardianEventSchema,
  receiptFilterSchema,
  receiptSchema,
  riskPolicySchema,
} from '../generated/schemas';
import type { ChangeProposal, GuardianEvent, Receipt, ReceiptFilter, RiskPolicy } from '../generated/types';

const ajv = new Ajv({
  allErrors: true,
  strict: false,
  validateFormats: true,
});
addFormats(ajv);

const validateProposal = ajv.compile<ChangeProposal>(changeProposalSchema);
const validateEvent = ajv.compile<GuardianEvent>(guardianEventSchema);
const validateReceiptDoc = ajv.compile<Receipt>(receiptSchema);
const validatePolicyDoc = ajv.compile<RiskPolicy>(riskPolicySchema);
const validateFilterDoc = ajv.compile<ReceiptFilter>(receiptFilterSchema);

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };

function formatErrors(errors: ErrorObject[] | null | undefined): string[] {
  if (!errors || errors.length === 0) {
    return ['Document failed schema validation.'];
  }
  return errors.map((error) => {
    const path = error.instancePath && error.instancePath.length > 0 ? error.instancePath : '/';
    const allowed = Array.isArray(error.params?.allowedValues)
      ? ` (allowed: ${error.params.allowedValues.join(', ')})`
      : '';
    return `${path} ${error.message ?? 'is invalid'}${allowed}`.trim();
  });
}

/**
 * Light, documented coercion so a Rovo action (which only accepts string,
 * integer, number, or boolean inputs) can be turned into a proposal object
 * and then schema-checked. Coercion never marks an invalid proposal valid.
 */

const RISK_ALIASES: Record<string, string> = {
  low: 'low',
  lo: 'low',
  medium: 'medium',
  med: 'medium',
  moderate: 'medium',
  high: 'high',
  critical: 'critical',
  crit: 'critical',
  severe: 'critical',
  p1: 'critical',
  p2: 'high',
  p3: 'medium',
  p4: 'low',
};

function normalizeRiskLevel(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) {
    return value;
  }
  const first = trimmed.split(/[\s,/|_-]+/).find((part) => part.length > 0) ?? trimmed;
  return RISK_ALIASES[first] ?? trimmed;
}

/**
 * A bare whole number from 2 to 100 (80, "80") or an explicit percent ("80%", "85.5%") is read
 * as a percent. A bare fraction above 1 (1.4, "1.4") is ambiguous (an over-range 0..1 value, not
 * clearly a percent), so it is left as sent and the schema rejects it. Before 2.14.0 it was
 * divided by 100, which turned an invalid 1.4 into a valid 0.014.
 */
export function normalizeConfidence(value: unknown): unknown {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value > 1 && value <= 100 && Number.isInteger(value)) {
      return value / 100;
    }
    return value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const trimmed = value.trim();
    const percent = trimmed.endsWith('%');
    const parsed = Number(percent ? trimmed.slice(0, -1).trim() : trimmed);
    if (!Number.isFinite(parsed)) {
      return value;
    }
    if (percent || (parsed > 1 && parsed <= 100 && Number.isInteger(parsed))) {
      return parsed / 100;
    }
    return parsed;
  }
  return value;
}

function normalizeReasons(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value;
  }
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return [];
  }
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // Fall through to delimiter split.
    }
  }
  return trimmed
    .split(/[;\n]/)
    .map((reason) => reason.trim())
    .filter((reason) => reason.length > 0);
}

export function proposalFromActionInputs(input: {
  issueKey?: unknown;
  summary?: unknown;
  description?: unknown;
  riskLevel?: unknown;
  confidence?: unknown;
  reasons?: unknown;
}): Record<string, unknown> {
  const proposal: Record<string, unknown> = {};

  if (typeof input.issueKey === 'string') {
    proposal.issueKey = input.issueKey.trim();
  }

  if (typeof input.summary === 'string') {
    proposal.summary = input.summary.trim();
  }

  if (typeof input.description === 'string' && input.description.trim().length > 0) {
    proposal.description = input.description.trim();
  }

  const riskLevel = normalizeRiskLevel(input.riskLevel);
  if (riskLevel !== undefined) {
    proposal.riskLevel = riskLevel;
  }

  const confidence = normalizeConfidence(input.confidence);
  if (confidence !== undefined) {
    proposal.confidence = confidence;
  }

  const reasons = normalizeReasons(input.reasons);
  if (reasons !== undefined) {
    proposal.reasons = reasons;
  }

  return proposal;
}

export function validateChangeProposal(input: unknown): ValidationResult<ChangeProposal> {
  if (validateProposal(input)) {
    return { ok: true, value: input as ChangeProposal };
  }
  return { ok: false, errors: formatErrors(validateProposal.errors) };
}

export function validateGuardianEvent(input: unknown): ValidationResult<GuardianEvent> {
  if (validateEvent(input)) {
    return { ok: true, value: input as GuardianEvent };
  }
  return { ok: false, errors: formatErrors(validateEvent.errors) };
}

export function validateReceipt(input: unknown): ValidationResult<Receipt> {
  if (validateReceiptDoc(input)) {
    return { ok: true, value: input as Receipt };
  }
  return { ok: false, errors: formatErrors(validateReceiptDoc.errors) };
}

export function validateRiskPolicy(input: unknown): ValidationResult<RiskPolicy> {
  if (validatePolicyDoc(input)) {
    return { ok: true, value: input as RiskPolicy };
  }
  return { ok: false, errors: formatErrors(validatePolicyDoc.errors) };
}

/** Schema check for a receipt filter (action inputs, panel filters, persisted last-used filters). */
export function validateReceiptFilterDoc(input: unknown): ValidationResult<ReceiptFilter> {
  if (validateFilterDoc(input)) {
    return { ok: true, value: input as ReceiptFilter };
  }
  return { ok: false, errors: formatErrors(validateFilterDoc.errors) };
}

export function parseDecision(value: unknown): 'approved' | 'declined' | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (['approve', 'approved', 'yes', 'accept', 'accepted'].includes(normalized)) {
    return 'approved';
  }
  if (['decline', 'declined', 'reject', 'rejected', 'no', 'deny', 'denied'].includes(normalized)) {
    return 'declined';
  }
  return undefined;
}

export function policyFromInputs(input: {
  approvalFromRisk?: unknown;
  allowedAccountIds?: unknown;
  requirePermission?: unknown;
}): Record<string, unknown> {
  const policy: Record<string, unknown> = { schemaVersion: 'risk-policy/v1' };
  if (typeof input.approvalFromRisk === 'string' && input.approvalFromRisk.trim()) {
    policy.approvalFromRisk = input.approvalFromRisk.trim().toLowerCase();
  }
  if (Array.isArray(input.allowedAccountIds)) {
    policy.allowedAccountIds = input.allowedAccountIds
      .filter((id): id is string => typeof id === 'string')
      .map((id) => id.trim())
      .filter((id) => id.length > 0);
  } else if (typeof input.allowedAccountIds === 'string') {
    policy.allowedAccountIds = input.allowedAccountIds
      .split(/[,;\n]+/)
      .map((id) => id.trim())
      .filter((id) => id.length > 0);
  }
  if (typeof input.requirePermission === 'string' && input.requirePermission.trim()) {
    const permission = input.requirePermission.trim();
    if (permission.toUpperCase() === 'ADMINISTER_PROJECTS') {
      policy.requirePermission = 'ADMINISTER_PROJECTS';
    } else if (permission.toLowerCase() === 'none') {
      policy.requirePermission = 'none';
    } else {
      // Unknown value (for example a typo of ADMINISTER_PROJECTS): keep it so the JSON Schema
      // rejects the policy. Before 2.19.0 it silently became 'none', which loosened the gate.
      policy.requirePermission = permission.slice(0, 64);
    }
  } else if (input.requirePermission !== undefined && input.requirePermission !== null && typeof input.requirePermission !== 'string') {
    // A non-string value is refused by the schema too, never read as 'none'.
    policy.requirePermission = input.requirePermission;
  }
  return policy;
}
