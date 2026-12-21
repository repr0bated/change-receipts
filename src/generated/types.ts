/* eslint-disable */
/**
 * Generated from /schemas. Do not edit by hand.
 * Run: npm run generate
 */

/**
 * A typed proposal to record a change against a Jira issue. JSON Schema is the source of truth.
 */
export interface ChangeProposal {
  /**
   * Jira issue key, for example PROJ-123.
   */
  issueKey: string;
  summary: string;
  description?: string;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  /**
   * Confidence in the risk assessment, from 0 to 1 inclusive.
   */
  confidence: number;
  /**
   * @minItems 1
   * @maxItems 10
   */
  reasons:
    | [string]
    | [string, string]
    | [string, string, string]
    | [string, string, string, string]
    | [string, string, string, string, string]
    | [string, string, string, string, string, string]
    | [string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string, string, string];
}

/**
 * A typed event record for an accepted change proposal.
 */
export interface GuardianEvent {
  eventId: string;
  issueKey: string;
  summary: string;
  description?: string;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  confidence: number;
  /**
   * @minItems 1
   * @maxItems 10
   */
  reasons:
    | [string]
    | [string, string]
    | [string, string, string]
    | [string, string, string, string]
    | [string, string, string, string, string]
    | [string, string, string, string, string, string]
    | [string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string, string]
    | [string, string, string, string, string, string, string, string, string, string];
  timestamp: string;
}

/**
 * Audit receipt for a proposed change: the input, schema version, result, and timestamp.
 */
export type Receipt = {
  [k: string]: unknown;
} & {
  receiptId: string;
  /**
   * Version identifier of the change-proposal schema used to validate the input.
   */
  schemaVersion: string;
  timestamp: string;
  result: 'accepted' | 'rejected';
  /**
   * The proposed change as submitted, before or after light coercion. May fail schema validation.
   */
  input: {
    [k: string]: unknown;
  };
  errors?: string[];
  /**
   * Present only when the proposal was accepted.
   */
  event?: {
    [k: string]: unknown;
  };
  /**
   * Human review for accepted high or critical risk receipts. Omitted on rejected receipts.
   */
  review?: {
    status: 'not_required' | 'pending' | 'approved' | 'declined';
    decidedAt?: string;
    decidedBy?: string;
    note?: string;
  };
  /**
   * Tamper-evidence for this receipt. hash covers the immutable body; reviewHash covers the current review.
   */
  integrity?: {
    prevHash: string;
    hash: string;
    reviewHash?: string;
  };
};

/**
 * Per-project or default policy for when a receipt needs human approval and who may decide.
 */
export interface RiskPolicy {
  schemaVersion?: 'risk-policy/v1';
  /**
   * Accepted receipts at this risk level or higher require a human decision. Default is high.
   */
  approvalFromRisk: 'medium' | 'high' | 'critical';
  /**
   * If non-empty, only these Atlassian account ids may approve or decline.
   *
   * @maxItems 50
   */
  allowedAccountIds?: string[];
  /**
   * If ADMINISTER_PROJECTS, the caller must have that Jira permission on the project.
   */
  requirePermission?: 'none' | 'ADMINISTER_PROJECTS';
}

/**
 * Filter for a receipt trail (issue panel, project page, list/export actions, MCP tools). Also the shape of a user's persisted last-used filters. Dates are compared against the receipt timestamp in UTC; a date-only toDate includes that whole UTC day.
 */
export interface ReceiptFilter {
  /**
   * Only receipts with this risk level.
   */
  riskLevel?: 'low' | 'medium' | 'high' | 'critical';
  /**
   * Only accepted or only rejected receipts.
   */
  result?: 'accepted' | 'rejected';
  /**
   * Only receipts with this review status.
   */
  reviewStatus?: 'pending' | 'approved' | 'declined' | 'not_required';
  /**
   * Reviewer filter: case-insensitive match on the reviewer's Atlassian account id.
   */
  decidedBy?: string;
  /**
   * Text search across summary, description, reasons, errors, ids, and review fields.
   */
  query?: string;
  /**
   * Earliest receipt timestamp, inclusive. YYYY-MM-DD (start of that UTC day) or an ISO 8601 date-time with Z or an offset.
   */
  fromDate?: string;
  /**
   * Latest receipt timestamp, inclusive. YYYY-MM-DD (end of that UTC day) or an ISO 8601 date-time with Z or an offset.
   */
  toDate?: string;
}
