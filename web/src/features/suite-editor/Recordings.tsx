import type { Config } from '../suites/draft.js';
import { Card, TextField } from './fields.js';
import { isObj } from './model.js';
import type { Obj, SetConfig } from './model.js';
import { OptionalTitle } from './OptionalTitle.js';

const DEFAULT_PATHS = { cpuProfilePath: '/debug/cpu-profile', memoryProfilePath: '/debug/heap-profile' };
const fields = [
  ['cpuProfilePath', 'CPU profile path'],
  ['memoryProfilePath', 'Memory profile path'],
] as const;

/** Where the service starts and stops its own profilers. Each run chooses what to record. */
export function Recordings({ config, set }: { config: Config; set: SetConfig }) {
  const recordings = isObj(config.recordings) ? config.recordings : null;
  const change = (key: string, value: string) => {
    const next: Obj = { ...recordings, [key]: value };
    if (!value) delete next[key];
    set({ ...config, recordings: next });
  };
  const toggle = (enabled: boolean) => {
    const next = { ...config };
    if (enabled) next.recordings = DEFAULT_PATHS;
    else delete next.recordings;
    set(next);
  };
  return (
    <Card
      className="setup-recordings"
      title={
        <OptionalTitle
          title="Record profiles"
          label="Let runs record profiles of the service"
          enabled={!!recordings}
          toggle={toggle}
        />
      }
    >
      <p className="editor-note">
        Paths where your service starts and stops its own profiler. Beetle calls the path with /start before the load
        and /stop after it. Each run chooses what to record; nothing is recorded unless chosen. Leave a path empty if
        the service does not have it.
      </p>
      {recordings && (
        <div className="field-row">
          {fields.map(([key, label]) => (
            <TextField
              key={key}
              label={label}
              path={`/recordings/${key}`}
              value={recordings[key]}
              change={(value) => change(key, value)}
            />
          ))}
        </div>
      )}
    </Card>
  );
}
