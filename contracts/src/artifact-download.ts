import { validatePrimitive } from './validate.js';
import type { Artifact } from './generated/types.js';
/** Fixed safe media/extension policy. Engine filenames never become attachment paths. */
export function artifactDownload(artifact: Pick<Artifact, 'artifactId' | 'kind'>) {
  if (!validatePrimitive('uuid', artifact.artifactId).ok) throw new Error('Invalid artifact ID');
  const format = ownFormat(artifact.kind) ?? artifactFormat(artifact.kind);
  return { ...format, filename: `artifact-${artifact.artifactId.toLowerCase()}.${format.extension}` };
}
/** Compressed files, and each runtime's own extensions, so a downloaded profile opens in its own tools. */
function ownFormat(kind: string) {
  if (kind === 'endpoint-chart') return { contentType: 'application/gzip', extension: 'json.gz' };
  // A compressed file: developer tools open it once it is unzipped.
  if (kind === 'heap-snapshot') return { contentType: 'application/gzip', extension: 'heapsnapshot.gz' };
  // Go's pprof files are already gzipped; `go tool pprof` reads them as they are.
  if (kind === 'cpu-profile-pprof' || kind === 'memory-profile-pprof')
    return { contentType: 'application/gzip', extension: 'pb.gz' };
  if (kind !== 'cpu-profile' && kind !== 'memory-profile') return undefined;
  const extension = kind === 'cpu-profile' ? 'cpuprofile' : 'heapprofile';
  return { contentType: 'application/json; charset=utf-8', extension };
}
function artifactFormat(kind: string) {
  switch (kind) {
    case 'standalone-k6-script':
      return { contentType: 'text/javascript; charset=utf-8', extension: 'js' };
    case 'performance-report':
    case 'k6-native-log':
      return { contentType: 'text/plain; charset=utf-8', extension: 'txt' };
    case 'metrics-csv':
      return { contentType: 'text/csv; charset=utf-8', extension: 'csv' };
    case 'k6-diagnostics':
    case 'recordings':
    case 'k6-warnings':
    case 'numeric-final':
    case 'native-summary':
      return { contentType: 'application/json; charset=utf-8', extension: 'json' };
    default:
      return { contentType: 'application/octet-stream', extension: 'bin' };
  }
}
