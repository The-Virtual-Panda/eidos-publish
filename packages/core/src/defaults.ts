// What a message leaves out (Publish, What a Published Message Holds): a section
// that still holds only what its template put there, or nothing a reader would see.
// A meeting's untouched `## Agenda` with one empty bullet says nothing, so it is not
// sent. Sections are compared by heading, each on its own: a parent goes only when
// its own text is default or empty and every section under it went too. Anything a
// person wrote keeps its section, and a table, an image, or code never counts as
// empty.
//
// A blueprint's template is found as the host finds it (`resolveVariant`,
// `effectiveDefault`, `findVariant`, `templatePath`), from the framework and the
// blueprint alone, since a plugin reaches only `eidosmd/plugin`, which does not
// export them.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Token, Tokens } from 'marked';
import { COMMENT, inlineText, withoutBox } from './render.ts';

// The parts of the host's model read here, as every host since 0.18.0 holds them.
interface Variant {
  name: string;
  title?: string;
  template: string;
  isDefault: boolean;
}
interface Group {
  name: string;
  title?: string;
  defaultVariant: string | null;
  folders?: Group[];
}
export interface TemplateCollection {
  variants: Variant[];
  grouping?: { groups: Group[] } | null;
}
export interface TemplateBlueprint {
  collection: TemplateCollection;
  group: string | null;
  properties: Record<string, unknown> | null;
}

// `none`, in a blueprint's variant or a folder's default, is no template (Eidos 5.14.0).
const NO_TEMPLATE = 'none';
const kebab = (name: string): string =>
  name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase() || (kebab(a) !== '' && kebab(a) === kebab(b));
const named = (value: unknown): string | null => {
  if (typeof value === 'string') return value.trim() === '' ? null : value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return null;
};

// The variant a page names: `eidos.variant`, else the top-level `variant`, else `flavor`.
function declaredVariant(properties: Record<string, unknown> | null): string | null {
  const block = properties?.['eidos'];
  const own = typeof block === 'object' && block !== null && !Array.isArray(block) ? named((block as Record<string, unknown>)['variant']) : null;
  return own ?? named(properties?.['variant']) ?? named(properties?.['flavor']);
}

const findVariant = (collection: TemplateCollection, name: string): Variant | null =>
  collection.variants.find((variant) => variant.name.toLowerCase() === name.trim().toLowerCase()) ??
  collection.variants.find((variant) => sameName(variant.name, name)) ??
  collection.variants.find((variant) => variant.title?.toLowerCase() === name.trim().toLowerCase()) ??
  null;

function findGroup(collection: TemplateCollection, at: string): Group | null {
  let level = collection.grouping?.groups ?? [];
  let found: Group | null = null;
  for (const segment of at.split('/').filter((part) => part.trim() !== '')) {
    found = level.find((group) => sameName(group.name, segment) || group.title?.toLowerCase() === segment.trim().toLowerCase()) ?? null;
    if (!found) return null;
    level = found.folders ?? [];
  }
  return found;
}

// The nearest folder default on the path, deepest first, else the collection's.
function effectiveDefault(collection: TemplateCollection, group: string | null): Variant | null {
  const segments = (group ?? '').split('/').filter((part) => part !== '');
  for (let depth = segments.length; depth > 0; depth -= 1) {
    const held = findGroup(collection, segments.slice(0, depth).join('/'))?.defaultVariant ?? null;
    if (held !== null && held.trim().toLowerCase() === NO_TEMPLATE) return null;
    const variant = held === null ? null : findVariant(collection, held);
    if (variant) return variant;
  }
  return collection.variants.find((variant) => variant.isDefault) ?? null;
}

// The text of the template a blueprint follows, or null when it follows none or its file is gone.
export function templateText(root: string, blueprint: TemplateBlueprint): string | null {
  const declared = declaredVariant(blueprint.properties);
  if (declared !== null && declared.toLowerCase() === NO_TEMPLATE) return null;
  const variant = declared === null ? effectiveDefault(blueprint.collection, blueprint.group) : findVariant(blueprint.collection, declared);
  if (!variant?.template) return null;
  const file = path.join(root, '.eidos', variant.template);
  if (!existsSync(file)) return null;
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// ---- a template's defaults, by heading ---------------------------------------------------

const FRONTMATTER = /^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/;
// A comment at the head of a template documents the template; a tool's region opener there is not one.
const LEADING_COMMENT = /^\s*<!--(?!\s*\/?[\w-]+:[\w-]+)[\s\S]*?-->[ \t]*\n?/;
const HEADING_LINE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;
const MARK_LINE = /^\s*<!--[\s\S]*?-->\s*$/;

// Text as compared: no comments or region markers, each line trimmed and its spaces
// collapsed, one bullet mark, no blank lines.
export function normalized(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(COMMENT, '')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim().replace(/^[*+](?= |$)/, '-'))
    .filter((line) => line !== '')
    .join('\n');
}

const headingKey = (level: number, text: string): string => `${level}:${text.replace(/\s+/g, ' ').trim().toLowerCase()}`;
// the section above the first heading past the title
const PREAMBLE = 'preamble';

export interface Defaults {
  // each heading's default bodies, normalized; one heading may sit in a template more than once
  bodies: Map<string, string[]>;
  // each heading's intent, the italic paragraph that is the template's alone
  intents: Map<string, string[]>;
}

export function templateDefaults(template: string, title: string): Defaults {
  const text = template.replace(/\r\n?/g, '\n').replace(FRONTMATTER, '').replace(LEADING_COMMENT, '').replace(/\{\{title\}\}/g, title);
  const lines = text.split('\n');
  const bodies = new Map<string, string[]>();
  const intents = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, value: string): void => {
    map.set(key, [...(map.get(key) ?? []), value]);
  };
  let key = PREAMBLE;
  let own: string[] = [];
  // the intent is the first paragraph after the heading, past blank lines and marks, wholly in italics
  let seekingIntent = false;
  let paragraph: string[] | null = null;
  const closeParagraph = (): void => {
    if (paragraph === null) return;
    const said = paragraph.join('\n').trim();
    if (said.length >= 2 && said.startsWith('_') && said.endsWith('_') && !/^_+$/.test(said)) add(intents, key, normalized(said));
    else own.push(...paragraph);
    paragraph = null;
  };
  const closeSection = (): void => {
    closeParagraph();
    add(bodies, key, normalized(own.join('\n')));
    own = [];
  };
  let fence = false;
  for (const line of lines) {
    if (FENCE.test(line)) fence = !fence;
    const heading = fence ? null : HEADING_LINE.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      // the title's heading belongs to the message's own title, not to a section
      if (level === 1 && key === PREAMBLE) continue;
      closeSection();
      key = headingKey(level, heading[2] ?? '');
      seekingIntent = true;
      continue;
    }
    if (paragraph !== null) {
      if (line.trim() === '') closeParagraph();
      else paragraph.push(line);
      continue;
    }
    if (seekingIntent) {
      if (line.trim() === '' || MARK_LINE.test(line)) continue;
      seekingIntent = false;
      if (!fence && line.trim().startsWith('_')) {
        paragraph = [line];
        continue;
      }
    }
    own.push(line);
  }
  closeSection();
  return { bodies, intents };
}

// ---- a file's sections, kept or left out --------------------------------------------------

const EMPTY_BOX = /^\[[ xX]?\]$/;
const hasImage = (tokens: Token[] | undefined): boolean => (tokens ?? []).some((token) => token.type === 'image' || hasImage((token as { tokens?: Token[] }).tokens));

// Whether a reader would see anything: blank lines, comments and markers, a divider, and
// empty list items or task boxes are nothing; a table, an image, or code is always something.
export function nothingVisible(tokens: Token[]): boolean {
  return tokens.every((token) => {
    switch (token.type) {
      case 'space':
      case 'hr':
        return true;
      case 'html':
        return token.raw.replace(COMMENT, '').trim() === '';
      case 'paragraph':
      case 'text': {
        const inline = (token as Tokens.Paragraph).tokens;
        if (hasImage(inline)) return false;
        return (inline ? inlineText(inline) : String((token as Tokens.Text).text ?? '')).trim() === '';
      }
      case 'list':
        // a box with no words after it is no task to the parser, just its brackets
        return (token as Tokens.List).items.every((item) => EMPTY_BOX.test(item.text.trim()) || nothingVisible(withoutBox(item.tokens)));
      case 'blockquote':
        return nothingVisible((token as Tokens.Blockquote).tokens);
      default:
        return false;
    }
  });
}

// A section left out: its heading as written, and whether it held its template's text or nothing at all.
export interface Skipped {
  heading: string;
  reason: 'template' | 'empty';
}

export interface Kept {
  tokens: Token[];
  skipped: Skipped[];
  // whether anything a reader would have seen was left out
  removed: boolean;
}

interface Segment {
  key: string;
  heading: Tokens.Heading | null;
  depth: number;
  // the heading's index, or where the preamble starts
  start: number;
  // where its own text ends: the next heading
  ownEnd: number;
  dropped: boolean;
  empty: boolean;
}

// The tokens of a message with every section that holds only its template's text, or nothing, left out.
export function withoutDefaults(tokens: Token[], defaults: Defaults | null): Kept {
  const segments: Segment[] = [];
  const first = tokens.findIndex((token) => token.type === 'heading');
  segments.push({ key: PREAMBLE, heading: null, depth: 0, start: 0, ownEnd: first === -1 ? tokens.length : first, dropped: false, empty: false });
  tokens.forEach((token, index) => {
    if (token.type !== 'heading') return;
    const heading = token as Tokens.Heading;
    const next = tokens.findIndex((other, at) => at > index && other.type === 'heading');
    segments.push({ key: headingKey(heading.depth, heading.text), heading, depth: heading.depth, start: index, ownEnd: next === -1 ? tokens.length : next, dropped: false, empty: false });
  });
  const ownTokens = (segment: Segment): Token[] => tokens.slice(segment.heading ? segment.start + 1 : segment.start, segment.ownEnd);
  const isDefault = (segment: Segment, own: Token[]): boolean => {
    const bodies = defaults?.bodies.get(segment.key);
    if (!bodies) return false;
    const intents = defaults?.intents.get(segment.key) ?? [];
    const text = normalized(
      own
        .filter((token) => !(token.type === 'paragraph' && intents.includes(normalized(token.raw))))
        .map((token) => token.raw)
        .join(''),
    );
    return bodies.includes(text);
  };
  let removed = false;
  // from the last, so a parent knows whether every section under it went
  for (let at = segments.length - 1; at >= 0; at -= 1) {
    const segment = segments[at]!;
    // the title's own heading, where the file keeps one, is never left out
    if (segment.depth === 1) continue;
    const own = ownTokens(segment);
    const empty = nothingVisible(own);
    const fromTemplate = isDefault(segment, own);
    if (!empty && !fromTemplate) continue;
    if (segment.heading) {
      const under: Segment[] = [];
      for (let below = at + 1; below < segments.length && segments[below]!.depth > segment.depth; below += 1) under.push(segments[below]!);
      if (under.some((child) => !child.dropped)) continue;
    } else if (own.length === 0) continue;
    segment.dropped = true;
    // a section as its template left it says so, even when that was an empty bullet
    segment.empty = !fromTemplate;
    if (segment.heading || !empty) removed = true;
  }
  const out: Token[] = [];
  const skipped: Skipped[] = [];
  for (const segment of segments) {
    if (segment.dropped) {
      if (segment.heading) skipped.push({ heading: inlineText(segment.heading.tokens).trim(), reason: segment.empty ? 'empty' : 'template' });
      continue;
    }
    out.push(...(segment.heading ? tokens.slice(segment.start, segment.ownEnd) : ownTokens(segment)));
  }
  return { tokens: out, skipped, removed };
}
