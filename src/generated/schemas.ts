/* eslint-disable */
/**
 * Generated from /schemas. Do not edit by hand.
 * Run: npm run generate
 */

export const changeProposalSchema = {
  "$schema": "http://json-schema.org/draft-07/schema#",
  "$id": "https://repr0bated.github.io/change-receipts/schemas/change-proposal/v1.json",
  "title": "ChangeProposal",
  "description": "A typed proposal to record a change against a Jira issue. JSON Schema is the source of truth.",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "issueKey",
    "summary",
    "riskLevel",
    "confidence",
    "reasons"
  ],
  "properties": {
    "issueKey": {
      "type": "string",
      "pattern": "^[A-Z][A-Z0-9_]+-[0-9]+$",
      "description": "Jira issue key, for example PROJ-123."
    },
    "summary": {
      "type": "string",
      "minLength": 1,
      "maxLength": 500
    },
    "description": {
      "type": "string",
      "maxLength": 4000
    },
    "riskLevel": {
      "type": "string",
      "enum": [
        "low",
        "medium",
        "high",
        "critical"
      ]
    },
    "confidence": {
      "type": "number",
      "minimum": 0,
      "maximum": 1,
      "description": "Confidence in the risk assessment, from 0 to 1 inclusive."
    },
    "reasons": {
      "type": "array",
      "minItems": 1,
      "maxItems": 10,
      "items": {
        "type": "string",
        "minLength": 1,
        "maxLength": 500
      }
    }
  }
} as const;

export const guardianEventSchema = {
  "$schema": "http://json-schema.org/draft-07/schema#",
  "$id": "https://repr0bated.github.io/change-receipts/schemas/guardian-event/v1.json",
  "title": "GuardianEvent",
  "description": "A typed event record for an accepted change proposal.",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "eventId",
    "issueKey",
    "summary",
    "riskLevel",
    "confidence",
    "reasons",
    "timestamp"
  ],
  "properties": {
    "eventId": {
      "type": "string",
      "minLength": 1
    },
    "issueKey": {
      "type": "string",
      "pattern": "^[A-Z][A-Z0-9_]+-[0-9]+$"
    },
    "summary": {
      "type": "string",
      "minLength": 1,
      "maxLength": 500
    },
    "description": {
      "type": "string",
      "maxLength": 4000
    },
    "riskLevel": {
      "type": "string",
      "enum": [
        "low",
        "medium",
        "high",
        "critical"
      ]
    },
    "confidence": {
      "type": "number",
      "minimum": 0,
      "maximum": 1
    },
    "reasons": {
      "type": "array",
      "minItems": 1,
      "maxItems": 10,
      "items": {
        "type": "string",
        "minLength": 1,
        "maxLength": 500
      }
    },
    "timestamp": {
      "type": "string",
      "format": "date-time"
    }
  }
} as const;

export const receiptSchema = {
  "$schema": "http://json-schema.org/draft-07/schema#",
  "$id": "https://repr0bated.github.io/change-receipts/schemas/receipt/v1.json",
  "title": "Receipt",
  "description": "Audit receipt for a proposed change: the input, schema version, result, and timestamp.",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "receiptId",
    "schemaVersion",
    "timestamp",
    "result",
    "input"
  ],
  "properties": {
    "receiptId": {
      "type": "string",
      "minLength": 1
    },
    "schemaVersion": {
      "type": "string",
      "minLength": 1,
      "description": "Version identifier of the change-proposal schema used to validate the input."
    },
    "timestamp": {
      "type": "string",
      "format": "date-time"
    },
    "result": {
      "type": "string",
      "enum": [
        "accepted",
        "rejected"
      ]
    },
    "input": {
      "description": "The proposed change as submitted, before or after light coercion. May fail schema validation.",
      "type": "object"
    },
    "errors": {
      "type": "array",
      "items": {
        "type": "string",
        "minLength": 1
      }
    },
    "event": {
      "description": "Present only when the proposal was accepted.",
      "type": "object"
    },
    "review": {
      "description": "Human review for accepted high or critical risk receipts. Omitted on rejected receipts.",
      "type": "object",
      "additionalProperties": false,
      "required": [
        "status"
      ],
      "properties": {
        "status": {
          "type": "string",
          "enum": [
            "not_required",
            "pending",
            "approved",
            "declined"
          ]
        },
        "decidedAt": {
          "type": "string",
          "format": "date-time"
        },
        "decidedBy": {
          "type": "string",
          "minLength": 1,
          "maxLength": 128
        },
        "note": {
          "type": "string",
          "maxLength": 500
        }
      }
    },
    "integrity": {
      "description": "Tamper-evidence for this receipt. hash covers the immutable body; reviewHash covers the current review.",
      "type": "object",
      "additionalProperties": false,
      "required": [
        "prevHash",
        "hash"
      ],
      "properties": {
        "prevHash": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "hash": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        },
        "reviewHash": {
          "type": "string",
          "pattern": "^[0-9a-f]{64}$"
        }
      }
    }
  },
  "allOf": [
    {
      "if": {
        "properties": {
          "result": {
            "const": "accepted"
          }
        },
        "required": [
          "result"
        ]
      },
      "then": {
        "required": [
          "event"
        ],
        "not": {
          "required": [
            "errors"
          ]
        }
      }
    },
    {
      "if": {
        "properties": {
          "result": {
            "const": "rejected"
          }
        },
        "required": [
          "result"
        ]
      },
      "then": {
        "required": [
          "errors"
        ],
        "not": {
          "required": [
            "event"
          ]
        }
      }
    }
  ]
} as const;

export const riskPolicySchema = {
  "$schema": "http://json-schema.org/draft-07/schema#",
  "$id": "https://repr0bated.github.io/change-receipts/schemas/risk-policy/v1.json",
  "title": "RiskPolicy",
  "description": "Per-project or default policy for when a receipt needs human approval and who may decide.",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "approvalFromRisk"
  ],
  "properties": {
    "schemaVersion": {
      "type": "string",
      "const": "risk-policy/v1"
    },
    "approvalFromRisk": {
      "type": "string",
      "enum": [
        "medium",
        "high",
        "critical"
      ],
      "description": "Accepted receipts at this risk level or higher require a human decision. Default is high."
    },
    "allowedAccountIds": {
      "type": "array",
      "maxItems": 50,
      "items": {
        "type": "string",
        "minLength": 1,
        "maxLength": 128
      },
      "description": "If non-empty, only these Atlassian account ids may approve or decline."
    },
    "requirePermission": {
      "type": "string",
      "enum": [
        "none",
        "ADMINISTER_PROJECTS"
      ],
      "description": "If ADMINISTER_PROJECTS, the caller must have that Jira permission on the project."
    }
  }
} as const;

export const receiptFilterSchema = {
  "$schema": "http://json-schema.org/draft-07/schema#",
  "$id": "https://repr0bated.github.io/change-receipts/schemas/receipt-filter/v1.json",
  "title": "ReceiptFilter",
  "description": "Filter for a receipt trail (issue panel, project page, list/export actions, MCP tools). Also the shape of a user's persisted last-used filters. Dates are compared against the receipt timestamp in UTC; a date-only toDate includes that whole UTC day.",
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "riskLevel": {
      "type": "string",
      "enum": [
        "low",
        "medium",
        "high",
        "critical"
      ],
      "description": "Only receipts with this risk level."
    },
    "result": {
      "type": "string",
      "enum": [
        "accepted",
        "rejected"
      ],
      "description": "Only accepted or only rejected receipts."
    },
    "reviewStatus": {
      "type": "string",
      "enum": [
        "pending",
        "approved",
        "declined",
        "not_required"
      ],
      "description": "Only receipts with this review status."
    },
    "decidedBy": {
      "type": "string",
      "minLength": 1,
      "maxLength": 128,
      "description": "Reviewer filter: case-insensitive match on the reviewer's Atlassian account id."
    },
    "query": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200,
      "description": "Text search across summary, description, reasons, errors, ids, and review fields."
    },
    "fromDate": {
      "type": "string",
      "maxLength": 40,
      "pattern": "^\\d{4}-\\d{2}-\\d{2}(T\\d{2}:\\d{2}(:\\d{2}(\\.\\d{1,3})?)?(Z|[+-]\\d{2}:\\d{2}))?$",
      "description": "Earliest receipt timestamp, inclusive. YYYY-MM-DD (start of that UTC day) or an ISO 8601 date-time with Z or an offset."
    },
    "toDate": {
      "type": "string",
      "maxLength": 40,
      "pattern": "^\\d{4}-\\d{2}-\\d{2}(T\\d{2}:\\d{2}(:\\d{2}(\\.\\d{1,3})?)?(Z|[+-]\\d{2}:\\d{2}))?$",
      "description": "Latest receipt timestamp, inclusive. YYYY-MM-DD (end of that UTC day) or an ISO 8601 date-time with Z or an offset."
    }
  }
} as const;
