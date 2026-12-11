export type XmlAttributes = Record<
  string,
  string | number | boolean | null | undefined
>;

export interface XmlElement {
  name: string;
  attributes: XmlAttributes;
  children: XmlElement[];
  content?: { type: 'text' | 'cdata'; value: string };
}

export function createElement(
  name: string,
  attributes: XmlAttributes = {}
): XmlElement {
  return { name, attributes, children: [] };
}

export function appendElement(
  parent: XmlElement,
  name: string,
  attributes?: XmlAttributes
): XmlElement {
  const element = createElement(name, attributes);
  parent.children.push(element);
  return element;
}

/**
 * Writes the report in the format earlier versions of the reporter wrote, so
 * existing readers of these files see no change: two-space indentation, an
 * element with text or CDATA on one line, `<name/>` for an element with no
 * children and no content or an empty one, and no newline at the end.
 */
export function toXml(root: XmlElement): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n${writeElement(root, 0)}`.slice(
    0,
    -1
  );
}

function writeElement(element: XmlElement, depth: number): string {
  const indent = '  '.repeat(depth);
  const open = `${indent}<${element.name}${writeAttributes(element.attributes)}`;
  if (element.children.length) {
    const children = element.children
      .map((child) => writeElement(child, depth + 1))
      .join('');
    return `${open}>\n${children}${indent}</${element.name}>\n`;
  }
  if (element.content?.value) {
    return `${open}>${writeContent(element.content)}</${element.name}>\n`;
  }
  return `${open}/>\n`;
}

function writeAttributes(attributes: XmlAttributes): string {
  return Object.entries(attributes)
    .filter(([, value]) => value != null)
    .map(([name, value]) => ` ${name}="${escapeAttribute(String(value))}"`)
    .join('');
}

function writeContent({ type, value }: NonNullable<XmlElement['content']>) {
  // A CDATA section ends at the first `]]>`, so a value that contains one is
  // written as text.
  if (type === 'cdata' && !value.includes(']]>')) {
    return `<![CDATA[${value}]]>`;
  }
  return escapeText(value);
}

// An `&` that starts an entity or a decimal character reference is kept, as
// earlier versions of the reporter did; `getSuiteName` writes `"` as `&quot;`
// and relies on it. A name with `&foo;` therefore gives XML that names an
// undefined entity, as `chars.xml` records.
const UNESCAPED_AMPERSAND = /&(?![A-Za-z]+;|#\d+;)/g;

function escapeText(value: string): string {
  return value
    .replace(UNESCAPED_AMPERSAND, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttribute(value: string): string {
  return escapeText(value).replace(/"/g, '&quot;');
}
