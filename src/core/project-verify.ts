import { MAX_VERIFY_BROKEN_LISTED } from './constants';
import { verifyChain, type ChainIssue } from './integrity';
import { scanProjectReceipts, type ProjectScanLimits, type TruncationReason } from './project-scan';
import type { KeyValueStore } from './storage';

export type ProjectVerifyIssue = {
  issueKey: string;
  checked: number;
  problems: number;
  kinds: ChainIssue['kind'][];
  firstReceiptId?: string;
};

export type ProjectVerifyReport = {
  ok: boolean;
  projectKey: string;
  issuesChecked: number;
  issuesOk: number;
  issuesBroken: number;
  receiptsChecked: number;
  sealed: number;
  unsealed: number;
  /** Issues whose oldest stored receipt does not start at the genesis hash (older receipts rotated out). */
  issuesWithRotatedHistory: number;
  /** Failing issues, at most MAX_VERIFY_BROKEN_LISTED, in scan order. */
  broken: ProjectVerifyIssue[];
  brokenListTruncated: boolean;
  /** Issues with legacy unsealed receipts but no broken links (first MAX_VERIFY_BROKEN_LISTED). */
  unsealedIssueKeys: string[];
  truncated: boolean;
  truncatedReasons: TruncationReason[];
  nextCursor: string | null;
  pages: number;
  message: string;
};

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/**
 * Verify the hash chain of every issue in one project batch. Reuses the capped, cursor-paged project
 * scan (no filter: every stored receipt of every scanned issue is checked). Read-only: never writes KVS.
 */
export async function verifyProjectChains(
  store: KeyValueStore,
  projectKey: string,
  options: { cursor?: string; limits?: Partial<ProjectScanLimits>; maxListed?: number } = {},
): Promise<ProjectVerifyReport> {
  const maxListed =
    Number.isFinite(options.maxListed) && (options.maxListed as number) >= 1
      ? Math.floor(options.maxListed as number)
      : MAX_VERIFY_BROKEN_LISTED;
  const broken: ProjectVerifyIssue[] = [];
  const unsealedIssueKeys: string[] = [];
  let issuesBroken = 0;
  let receiptsChecked = 0;
  let sealed = 0;
  let unsealed = 0;
  let rotated = 0;

  const scan = await scanProjectReceipts(store, projectKey, {
    cursor: options.cursor,
    limits: options.limits,
    onIssue: (issueKey, stored) => {
      const report = verifyChain(stored);
      receiptsChecked += report.checked;
      sealed += report.sealed;
      unsealed += report.unsealed;
      if (report.truncated) {
        rotated += 1;
      }
      const problems = report.issues.filter((issue) => issue.kind !== 'unsealed');
      if (!report.ok) {
        issuesBroken += 1;
        if (broken.length < maxListed) {
          broken.push({
            issueKey,
            checked: report.checked,
            problems: problems.length,
            kinds: [...new Set(problems.map((issue) => issue.kind))],
            firstReceiptId: problems[0]?.receiptId,
          });
        }
      } else if (report.unsealed > 0 && unsealedIssueKeys.length < maxListed) {
        unsealedIssueKeys.push(issueKey);
      }
    },
  });

  // Every scanned receipt was verified, so the display cap on returned receipts does not apply here.
  const truncatedReasons = scan.truncatedReasons.filter((reason) => reason !== 'receipts');
  const truncated = truncatedReasons.length > 0;
  const issuesChecked = scan.issueKeys.length;
  const ok = issuesBroken === 0;

  const parts: string[] = [];
  if (issuesChecked === 0) {
    parts.push(`No stored receipts found for ${projectKey}${options.cursor ? ' after this cursor' : ''}.`);
  } else {
    parts.push(
      `Checked ${plural(receiptsChecked, 'receipt')} across ${plural(issuesChecked, 'issue')} in ${projectKey}.`,
    );
    if (ok) {
      parts.push('All hash chains are consistent. No tampering detected.');
    } else {
      const listed = broken.map((item) => item.issueKey).join(', ');
      parts.push(
        `Hash chain verification failed on ${plural(issuesBroken, 'issue')}: ${listed}${issuesBroken > broken.length ? ` and ${issuesBroken - broken.length} more` : ''}. Run verify-receipts on each issue for details.`,
      );
    }
    if (unsealed > 0) {
      parts.push(`${plural(unsealed, 'legacy receipt')} ${unsealed === 1 ? 'is' : 'are'} unsealed.`);
    }
    if (rotated > 0) {
      parts.push(`${plural(rotated, 'issue')} had older receipts rotated out; their chains were checked from the oldest stored receipt.`);
    }
  }
  if (truncated) {
    parts.push(
      `Partial: more issues exist beyond this batch.${scan.nextCursor ? ' Call again with the returned cursor to continue.' : ''}`,
    );
  }

  return {
    ok,
    projectKey,
    issuesChecked,
    issuesOk: issuesChecked - issuesBroken,
    issuesBroken,
    receiptsChecked,
    sealed,
    unsealed,
    issuesWithRotatedHistory: rotated,
    broken,
    brokenListTruncated: issuesBroken > broken.length,
    unsealedIssueKeys,
    truncated,
    truncatedReasons,
    nextCursor: scan.nextCursor ?? null,
    pages: scan.pages,
    message: parts.join(' '),
  };
}
