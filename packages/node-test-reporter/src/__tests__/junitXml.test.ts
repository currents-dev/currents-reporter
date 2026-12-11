import { describe, expect, it } from 'vitest';
import { appendElement, createElement, toXml } from '../junitXml';

const DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n';

describe('toXml', () => {
  it('indents children and writes an element without content as <name/>', () => {
    const root = createElement('a', { n: 1, ok: false });
    const b = appendElement(root, 'b');
    appendElement(b, 'c');

    expect(toXml(root)).toBe(
      `${DECLARATION}<a n="1" ok="false">\n  <b>\n    <c/>\n  </b>\n</a>`
    );
  });

  it('leaves out null and undefined attributes', () => {
    expect(toXml(createElement('a', { x: undefined, y: 'y', z: null }))).toBe(
      `${DECLARATION}<a y="y"/>`
    );
  });

  it('writes empty text or CDATA as <name/>', () => {
    const text = createElement('a');
    text.content = { type: 'text', value: '' };
    const cdata = createElement('a');
    cdata.content = { type: 'cdata', value: '' };

    expect(toXml(text)).toBe(`${DECLARATION}<a/>`);
    expect(toXml(cdata)).toBe(`${DECLARATION}<a/>`);
  });

  it('keeps an & that starts an entity or a decimal reference', () => {
    const root = createElement('a', {
      v: '"q" &quot; &#38; &#x26; & <b>',
    });
    root.content = { type: 'text', value: '&amp; &#38; &#x26; & <b> "q"' };

    expect(toXml(root)).toBe(
      `${DECLARATION}<a v="&quot;q&quot; &quot; &#38; &amp;#x26; &amp; &lt;b&gt;">&amp; &#38; &amp;#x26; &amp; &lt;b&gt; "q"</a>`
    );
  });

  it('writes CDATA as is, and as text when it contains ]]>', () => {
    const plain = createElement('a');
    plain.content = { type: 'cdata', value: '<b> & "q"' };
    const end = createElement('a');
    end.content = { type: 'cdata', value: 'x ]]> <y>' };

    expect(toXml(plain)).toBe(`${DECLARATION}<a><![CDATA[<b> & "q"]]></a>`);
    expect(toXml(end)).toBe(`${DECLARATION}<a>x ]]&gt; &lt;y&gt;</a>`);
  });
});
