import { isAlias, isMap, isNode, isPair, isScalar, isSeq, LineCounter, parseAllDocuments, visit } from 'yaml';
import type { Document, Node, Scalar } from 'yaml';

/** One thing wrong with the text, on the line it is on. */
export type LineError = { line: number; message: string };
export type Source = { document: Document | null; lines: LineCounter; errors: LineError[]; comments: boolean };

const CORE = new Set(['str', 'int', 'float', 'bool', 'null', 'seq', 'map'].map((name) => `tag:yaml.org,2002:${name}`));

/** A number written so that reading it would change its text: 1.10, 0123, 1e3 or too many digits. */
function changed(node: Scalar): string | null {
  const { value, source, type } = node;
  if (typeof value !== 'number' || type !== 'PLAIN' || source === undefined) return null;
  if (Number.isFinite(value) && String(value) === source) return null;
  return `${source} would be read as the number ${value}. Quote it to keep the text, or write the number plainly.`;
}
/** What JSON cannot hold, or what would let a small text grow without bound. */
function refusal(node: Node): string | null {
  if (isAlias(node) || (node as Scalar).anchor) return 'Anchors and aliases (& and *) are not supported.';
  if (node.tag && !CORE.has(node.tag)) return `The tag ${node.tag} is not supported.`;
  if (isMap(node) && node.items.some((pair) => !isScalar(pair.key) || typeof pair.key.value !== 'string'))
    return 'A key must be text. Quote it, and quote a value that starts with { such as "{{secret.name}}".';
  return isScalar(node) ? changed(node) : null;
}
function inspect(document: Document, lines: LineCounter): Pick<Source, 'errors' | 'comments'> {
  const errors: LineError[] = [];
  let comments = !!(document.comment || document.commentBefore);
  visit(document, (_, node) => {
    if (isPair(node) || !isNode(node)) return undefined;
    comments ||= !!(node.comment || node.commentBefore);
    const message = errors.length < 20 ? refusal(node) : null;
    if (message) errors.push({ line: lines.linePos(node.range?.[0] ?? 0).line, message });
    return undefined;
  });
  return { errors, comments };
}
function parsed(text: string, lines: LineCounter): Source {
  const documents = parseAllDocuments(text, {
    version: '1.2',
    schema: 'core',
    merge: false,
    resolveKnownTags: false,
    uniqueKeys: true,
    prettyErrors: false,
    lineCounter: lines,
  });
  const all = Array.isArray(documents) ? documents : [];
  const [document] = all;
  if (!document)
    return { document: null, lines, errors: [{ line: 1, message: 'Write the suite here.' }], comments: false };
  const at = (offset: number) => lines.linePos(offset).line;
  // The parser reports its own stack running out as a syntax error, many times over.
  if (document.errors.some((error) => error.message.includes('call stack'))) throw new RangeError('nesting');
  const syntax = document.errors.map((error) => ({ line: at(error.pos[0]), message: `${error.message}.` }));
  if (all.length > 1)
    syntax.push({ line: at(all[1]!.range[0]), message: 'Write one document: remove the second "---".' });
  if (document.directives?.yaml.explicit)
    syntax.push({ line: 1, message: 'Remove the %YAML line: this is read as YAML 1.2.' });
  const found = inspect(document, lines);
  return { document, lines, errors: [...syntax, ...found.errors].slice(0, 20), comments: found.comments };
}
/** The text as one YAML 1.2 document, with everything that stops it being read named by line. */
export function readSource(text: string): Source {
  const lines = new LineCounter();
  try {
    return parsed(text, lines);
  } catch {
    const errors = [{ line: 1, message: 'This YAML is nested too deeply to read.' }];
    return { document: null, lines, errors, comments: false };
  }
}

const decode = (part: string) => part.replace(/~1/g, '/').replace(/~0/g, '~');
type Step = { node: unknown; offset: number; block: boolean };
const offsetOf = (node: unknown) => (isNode(node) ? (node.range?.[0] ?? 0) : 0);
function item(node: unknown, part: string): Step | null {
  if (!isSeq(node)) return null;
  const found = node.items[Number(part)];
  return isNode(found) ? { node: found, offset: offsetOf(found), block: false } : null;
}
function entry(node: unknown, part: string): Step | null {
  if (!isMap(node)) return null;
  // `#2` is the third key: a server names an environment by its position.
  const pair = part.startsWith('#')
    ? node.items[Number(part.slice(1))]
    : node.items.find((each) => isScalar(each.key) && each.key.value === part);
  if (!pair) return null;
  const block = isScalar(pair.value) && pair.value.type === 'BLOCK_LITERAL';
  return { node: pair.value, offset: offsetOf(pair.key), block };
}
/** The line of a pointer such as /requests/0/path, or of the nearest part of it that is written. */
export function lineOf({ document, lines }: Source, path: string): number | undefined {
  let found: Step = { node: document?.contents, offset: -1, block: false };
  const parts = path.split('/').slice(1).map(decode);
  for (const [index, part] of parts.entries()) {
    // A line of `.env` text: the values' own lines start below the key.
    if (found.block && index === parts.length - 1 && /^\d+$/.test(part))
      return lines.linePos(found.offset).line + Number(part);
    const next = entry(found.node, part) ?? item(found.node, part);
    if (!next) break;
    found = next;
  }
  return found.offset < 0 ? undefined : lines.linePos(found.offset).line;
}
