import { useState } from 'react';
import type { AccessToken } from '@beetle/contracts/api';
import { useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Status } from '../../components/Badge.js';
import { Button } from '../../components/Button.js';
import { Table, Td } from '../../components/Table.js';
import { useToast } from '../../components/Toast.js';
import { ConfirmAction } from '../access/ConfirmAction.js';
import { when } from '../access/format.js';
import { useAccessAction } from '../access/useAccessAction.js';
import { permissionSummary, tokenStatus } from './model.js';

const tone = { Active: 'pass', Expired: 'warn', Revoked: 'skipped' } as const;

/** Tokens with prefix, dates and status; `owners` adds the owner column for the administrators' list. */
export function TokenTable({
  caption,
  tokens,
  owners,
}: {
  caption: string;
  tokens: readonly AccessToken[];
  owners: boolean;
}) {
  const columns = [
    { key: 'name', label: 'Name' },
    ...(owners ? [{ key: 'owner', label: 'Owner' }] : []),
    { key: 'prefix', label: 'Token' },
    { key: 'permissions', label: 'Permissions' },
    { key: 'created', label: 'Created' },
    { key: 'expires', label: 'Expires' },
    { key: 'used', label: 'Last used' },
    { key: 'status', label: 'Status' },
    { key: 'actions', label: <span className="sr-only">Actions</span> },
  ];
  return (
    <Table caption={caption} columns={columns} className="access-table" scrollLabel={caption}>
      {tokens.map((token) => (
        <TokenRow key={token.id} token={token} owners={owners} />
      ))}
    </Table>
  );
}

function TokenRow({ token, owners }: { token: AccessToken; owners: boolean }) {
  const status = tokenStatus(token);
  const [revoking, setRevoking] = useState(false);
  return (
    <tr>
      <th scope="row">
        {token.name}
        {token.kind === 'connection' && (
          <small className="field-hint profile-token-claim">Name given by the program</small>
        )}
      </th>
      {owners && <Td data-label="Owner">{token.ownerName ?? 'Unnamed'}</Td>}
      <Td data-label="Token" className="access-identity profile-token-prefix">
        {token.kind === 'connection' ? 'Browser sign-in' : `${token.prefix}…`}
      </Td>
      <Td data-label="Permissions">{permissionSummary(token.permissions)}</Td>
      <Td data-label="Created" muted>
        {when(token.createdAt)}
      </Td>
      <Td data-label="Expires" muted>
        {when(token.expiresAt, 'Does not expire')}
      </Td>
      <Td data-label="Last used" muted>
        {when(token.lastUsedAt)}
      </Td>
      <Td data-label="Status">
        <Status tone={tone[status]}>{token.revokedAt ? `Revoked ${when(token.revokedAt)}` : status}</Status>
      </Td>
      <Td className="access-row-actions">
        {status === 'Active' && (
          <Button size="sm" variant="text" aria-label={`Revoke ${token.name}`} onClick={() => setRevoking(true)}>
            Revoke
          </Button>
        )}
        {revoking && <Revoke token={token} owner={owners} onClose={() => setRevoking(false)} />}
      </Td>
    </tr>
  );
}

function Revoke({ token, owner, onClose }: { token: AccessToken; owner: boolean; onClose: () => void }) {
  const api = useApi();
  const toast = useToast();
  const action = useAccessAction([queryKeys.myTokens, queryKeys.allTokens]);
  const revoke = () =>
    void action
      .run(() => api.revokeAccessToken({ params: { tokenId: token.id }, body: {} }))
      .then((done) => {
        if (!done) return;
        toast.show(`${token.name} is revoked.`);
        onClose();
      });
  return (
    <ConfirmAction
      title={`Revoke ${token.name}?`}
      action="Revoke"
      busy={action.busy}
      failure={action.failure}
      onConfirm={revoke}
      onClose={onClose}
    >
      Whatever uses this {token.kind === 'connection' ? 'connection' : 'token'}
      {owner && token.ownerName ? ` (${token.ownerName}’s)` : ''} stops working at once. This cannot be undone;{' '}
      {token.kind === 'connection' ? 'sign in again from the program' : 'create a new token'} if it is needed again.
    </ConfirmAction>
  );
}
