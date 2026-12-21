import React from 'react';
import { Inline, Stack, Text, User, UserGroup } from '@forge/react';
import { formatTimestamp } from './shared';
import { useT } from './i18n';

/**
 * Allow-listed reviewers as avatars and names (UI Kit `UserGroup`), instead of raw account ids.
 * `people` is `{ ids, more }` from `peopleFromResponse`. Renders nothing for an empty list.
 */
export const ReviewerPeople = ({ people, label }) => {
  const t = useT();
  if (!people || !Array.isArray(people.ids) || people.ids.length === 0) {
    return null;
  }
  return (
    <Stack space="space.050">
      {label ? <Text>{label}</Text> : null}
      <UserGroup>
        {people.ids.map((accountId) => (
          <User key={accountId} accountId={accountId} />
        ))}
      </UserGroup>
      {people.more > 0 ? <Text>{t.plural('ui.people.more', people.more)}</Text> : null}
    </Stack>
  );
};

/**
 * Who decided a receipt, when, and their note. `review` comes from `reviewOf(receipt)`.
 * The reviewer is shown as a person (UI Kit `User`); an id `User` cannot render falls back to text.
 */
export const ReviewLine = ({ review }) => {
  const t = useT();
  if (!review) {
    return null;
  }
  const statusKey = review.status === 'approved' ? 'ui.people.approvedBy' : 'ui.people.declinedBy';
  return (
    <Stack space="space.050">
      <Inline space="space.050" alignBlock="center" shouldWrap>
        <Text>{t(statusKey)}</Text>
        {review.accountId ? (
          <User accountId={review.accountId} />
        ) : (
          <Text>{review.rawReviewer || t('ui.people.unknownReviewer')}</Text>
        )}
        {review.decidedAt ? <Text>{t('ui.people.decidedAt', { time: formatTimestamp(review.decidedAt) })}</Text> : null}
      </Inline>
      {review.note ? <Text>{t('ui.people.note', { note: review.note })}</Text> : null}
    </Stack>
  );
};
