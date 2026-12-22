import { useState } from 'react';
import { Banner } from '../../components/Banner.js';
import { Button } from '../../components/Button.js';
import { curlExample, headerLine } from './model.js';

/** The plaintext token, shown this once; Hide or leaving the screen forgets it. */
export function NewToken({ token, onHide }: { token: string; onHide: () => void }) {
  const [copied, setCopied] = useState('');
  const line = headerLine(token);
  const unavailable = 'Copying is not available here. Select the line and copy it.';
  const copy = () =>
    navigator.clipboard?.writeText(line).then(
      () => setCopied('Header line copied.'),
      () => setCopied(unavailable),
    ) ?? setCopied(unavailable);
  return (
    <Banner tone="info" title="Copy the token now. It is shown only this once.">
      <p>Save this line in a file only you can read, such as ~/.beetle-lab-token (chmod 600):</p>
      <input
        className="profile-token-value"
        readOnly
        value={line}
        aria-label="Authorization header line"
        onFocus={(event) => event.currentTarget.select()}
      />
      <div className="profile-token-actions">
        <Button size="sm" onClick={copy}>
          Copy header line
        </Button>
        <Button size="sm" variant="text" onClick={onHide}>
          Hide
        </Button>
      </div>
      <p>Then call the API with it:</p>
      <code className="profile-token-example">{curlExample(window.location.origin)}</code>
      {copied && <p role="status">{copied}</p>}
    </Banner>
  );
}
