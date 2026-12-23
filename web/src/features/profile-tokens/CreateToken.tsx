import { useState } from 'react';
import { TOKEN_PERMISSIONS } from '@beetle/contracts/api';
import type { TokenPermission } from '@beetle/contracts/api';
import { useQueryClient } from '@tanstack/react-query';
import { ApiFailure, readResult, useApi } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { TextInput } from '../../components/Fields.js';
import { defaultExpiryDays, defaultPermissions, maxExpiryDays, parseDays } from './model.js';
import { PermissionFields, useUsablePermissions } from './PermissionFields.js';

/** Name and expiry in days; the created token goes to `onCreated` once and is never stored here. */
export function CreateToken({ onCreated }: { onCreated: (token: string) => void }) {
  const api = useApi();
  const client = useQueryClient();
  const [name, setName] = useState('');
  const [days, setDays] = useState(String(defaultExpiryDays));
  const [ticked, setTicked] = useState<TokenPermission[]>([...defaultPermissions]);
  const usable = useUsablePermissions();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const expiresInDays = parseDays(days);
  const submit = async () => {
    if (!name.trim() || expiresInDays === null) return;
    setBusy(true);
    setFailure(null);
    try {
      const permissions = TOKEN_PERMISSIONS.filter(
        (permission) => usable.includes(permission) && (permission === 'read' || ticked.includes(permission)),
      );
      const body = { name: name.trim(), expiresInDays, permissions };
      const grant = await readResult(api.createAccessToken({ body }));
      onCreated(grant.token);
      setName('');
      setTicked([...defaultPermissions]);
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.myTokens }),
        client.invalidateQueries({ queryKey: queryKeys.allTokens }),
      ]);
    } catch (error) {
      setFailure(error instanceof ApiFailure ? error.message : 'The token was not created. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="profile-token-form"
      aria-label="Create a token"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <TextInput
        label="Name"
        hint="What will use it, for example CI nightly."
        value={name}
        maxLength={128}
        autoComplete="off"
        onChange={(event) => setName(event.target.value)}
      />
      <TextInput
        label="Expires in (days)"
        type="number"
        min={1}
        max={maxExpiryDays}
        inputMode="numeric"
        value={days}
        error={expiresInDays === null ? `Enter a whole number from 1 to ${maxExpiryDays}.` : undefined}
        onChange={(event) => setDays(event.target.value)}
      />
      <PermissionFields value={ticked} onChange={setTicked} />
      <Button
        variant="primary"
        type="submit"
        disabled={!name.trim() || expiresInDays === null}
        loading={busy}
        loadingLabel="Creating…"
      >
        Create token
      </Button>
      {failure && <Banner tone="danger">{failure}</Banner>}
    </form>
  );
}
