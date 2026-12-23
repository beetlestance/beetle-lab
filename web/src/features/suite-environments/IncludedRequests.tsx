import { Badge } from '../../components/Badge.js';
import { Button } from '../../components/Button.js';
import { Checkbox } from '../../components/Fields.js';
import { Card } from '../suite-editor/fields.js';
import { objects, text } from '../suite-editor/model.js';
import type { Config } from '../suites/draft.js';
import { requestIds } from './part.js';
import type { Entry } from './part.js';

export function IncludedRequests({
  config,
  entry,
  change,
}: {
  config: Config;
  entry: Entry;
  change: (entry: Entry) => void;
}) {
  const requests = objects(config.requests);
  const excluded = requestIds(config).filter((id) => !entry.requests.includes(id));
  const toggle = (id: string, checked: boolean) =>
    change({
      ...entry,
      requests: requestIds(config).filter((other) => (other === id ? checked : entry.requests.includes(other))),
    });
  return (
    <Card
      title="Requests"
      action={
        excluded.length > 0 && (
          <>
            <Badge tone="accent">
              {requests.length - excluded.length} of {requests.length}
            </Badge>
            <Button variant="text" size="sm" onClick={() => change({ ...entry, requests: requestIds(config) })}>
              Include all
            </Button>
          </>
        )
      }
    >
      <ul className="editor-list suite-environment-requests">
        {requests.map((request, index) => (
          <li key={index}>
            <Checkbox
              label={
                <span>
                  {text(request.name)}{' '}
                  <span className="editor-note">
                    {text(request.method)} {text(request.path)}
                  </span>
                </span>
              }
              checked={entry.requests.includes(text(request.id))}
              onChange={(event) => toggle(text(request.id), event.target.checked)}
            />
          </li>
        ))}
      </ul>
    </Card>
  );
}
