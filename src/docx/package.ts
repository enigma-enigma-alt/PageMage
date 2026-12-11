/**
 * A DOCX package (ZIP of XML parts). Parts PageMage does not edit are kept
 * byte-for-byte; only document.xml, and when needed numbering.xml,
 * relationships, content types, header/footer parts and media are written.
 */
import JSZip from 'jszip';
import { Numbering } from './numbering';
import { parseStyles, type StyleSheet } from './styles';
import { blankDocxFiles } from './template';
import {
  NS,
  REL,
  children,
  escapeXml,
  parseXml,
  rAttr,
  serializeXml,
  wAttr,
  wChild,
  wChildren,
  xmlDeclaration,
} from './xml';

export interface Relationship {
  id: string;
  type: string;
  target: string;
  external: boolean;
}

export class Rels {
  list: Relationship[] = [];
  modified = false;

  constructor(xml: string | null) {
    if (!xml) return;
    const doc = parseXml(xml);
    for (const el of children(doc.documentElement)) {
      if (el.localName !== 'Relationship') continue;
      this.list.push({
        id: el.getAttribute('Id') ?? '',
        type: el.getAttribute('Type') ?? '',
        target: el.getAttribute('Target') ?? '',
        external: el.getAttribute('TargetMode') === 'External',
      });
    }
  }

  get(id: string | null): Relationship | undefined {
    return id ? this.list.find((r) => r.id === id) : undefined;
  }

  byType(type: string): Relationship | undefined {
    return this.list.find((r) => r.type === type);
  }

  add(type: string, target: string, external = false): string {
    const existing = this.list.find(
      (r) => r.type === type && r.target === target && r.external === external,
    );
    if (existing) return existing.id;
    let n = this.list.length + 1;
    const ids = new Set(this.list.map((r) => r.id));
    while (ids.has(`rId${n}`) || ids.has(`rIdPm${n}`)) n++;
    const id = `rIdPm${n}`;
    this.list.push({ id, type, target, external });
    this.modified = true;
    return id;
  }

  serialize(): string {
    const items = this.list
      .map(
        (r) =>
          `<Relationship Id="${escapeXml(r.id)}" Type="${escapeXml(r.type)}" Target="${escapeXml(r.target)}"${
            r.external ? ' TargetMode="External"' : ''
          }/>`,
      )
      .join('');
    return xmlDeclaration(`<Relationships xmlns="${NS.rel}">${items}</Relationships>`);
  }
}

function relsPathFor(partPath: string): string {
  const i = partPath.lastIndexOf('/');
  return `${partPath.slice(0, i + 1)}_rels/${partPath.slice(i + 1)}.rels`;
}

function resolveTarget(fromPart: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const base = fromPart
    .slice(0, fromPart.lastIndexOf('/') + 1)
    .split('/')
    .filter(Boolean);
  for (const seg of target.split('/')) {
    if (seg === '..') base.pop();
    else if (seg !== '.') base.push(seg);
  }
  return base.join('/');
}

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  svg: 'image/svg+xml',
  emf: 'image/x-emf',
  wmf: 'image/x-wmf',
};

export function mimeForExt(ext: string): string {
  return MIME[ext.toLowerCase()] ?? 'application/octet-stream';
}

export interface HeaderFooterInfo {
  kind: 'header' | 'footer';
  /** Text with {PAGE} / {NUMPAGES} tokens, or null when none exists. */
  text: string | null;
  /** False when the part contains content PageMage cannot edit as text. */
  editable: boolean;
}

export class DocxPackage {
  readonly zip: JSZip;
  readonly docPath: string;
  readonly documentXml: Document;
  readonly rels: Rels;
  readonly numbering: Numbering;
  readonly styles: StyleSheet;
  /** Final body section properties (page size, margins, headers). */
  sectPrXml: string | null;
  private readonly ctDoc: Document;
  private ctModified = false;
  private readonly mediaUrls = new Map<string, string>();
  private readonly extraFiles = new Map<string, Uint8Array | string>();

  private constructor(args: {
    zip: JSZip;
    docPath: string;
    documentXml: Document;
    rels: Rels;
    numbering: Numbering;
    styles: StyleSheet;
    ctDoc: Document;
  }) {
    this.zip = args.zip;
    this.docPath = args.docPath;
    this.documentXml = args.documentXml;
    this.rels = args.rels;
    this.numbering = args.numbering;
    this.styles = args.styles;
    this.ctDoc = args.ctDoc;
    const body = wChild(this.documentXml.documentElement, 'body');
    const sect = wChildren(body, 'sectPr').pop();
    this.sectPrXml = sect ? serializeXml(sect) : null;
  }

  static async load(bytes: Uint8Array): Promise<DocxPackage> {
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(bytes);
    } catch {
      throw new Error('This file is not a valid DOCX document (it is not a ZIP package).');
    }
    const ctText = await zip.file('[Content_Types].xml')?.async('string');
    if (!ctText)
      throw new Error('This file is not a valid DOCX document ([Content_Types].xml is missing).');
    const rootRels = new Rels((await zip.file('_rels/.rels')?.async('string')) ?? null);
    const main = rootRels.byType(REL.officeDocument);
    const docPath = main ? resolveTarget('', main.target) : 'word/document.xml';
    const docText = await zip.file(docPath)?.async('string');
    if (!docText) throw new Error('This DOCX has no main document part.');
    if (docText.includes('w:document') === false && !docText.includes(NS.w)) {
      throw new Error('This file is not a WordprocessingML document.');
    }
    const rels = new Rels((await zip.file(relsPathFor(docPath))?.async('string')) ?? null);
    const partText = async (type: string) => {
      const r = rels.byType(type);
      return r
        ? ((await zip.file(resolveTarget(docPath, r.target))?.async('string')) ?? null)
        : null;
    };
    const themeRel = rels.list.find((r) => r.type.endsWith('/theme'));
    const themeXml = themeRel
      ? ((await zip.file(resolveTarget(docPath, themeRel.target))?.async('string')) ?? null)
      : null;
    return new DocxPackage({
      zip,
      docPath,
      documentXml: parseXml(docText),
      rels,
      numbering: new Numbering(await partText(REL.numbering)),
      styles: parseStyles(await partText(REL.styles), themeXml),
      ctDoc: parseXml(ctText),
    });
  }

  static async blank(author: string): Promise<DocxPackage> {
    const zip = new JSZip();
    for (const [path, content] of Object.entries(blankDocxFiles(author))) zip.file(path, content);
    return DocxPackage.load(await zip.generateAsync({ type: 'uint8array' }));
  }

  /** Resolves a relationship id to the bytes of the target part. */
  async partBytes(rid: string): Promise<{ bytes: Uint8Array; ext: string } | null> {
    const r = this.rels.get(rid);
    if (!r || r.external) return null;
    const path = resolveTarget(this.docPath, r.target);
    const extra = this.extraFiles.get(path);
    if (extra instanceof Uint8Array) return { bytes: extra, ext: path.split('.').pop() ?? '' };
    const f = this.zip.file(path);
    if (!f) return null;
    return { bytes: await f.async('uint8array'), ext: path.split('.').pop() ?? '' };
  }

  /** Object URL for an image relationship (cached). */
  async imageUrl(rid: string): Promise<string | null> {
    const cached = this.mediaUrls.get(rid);
    if (cached) return cached;
    const p = await this.partBytes(rid);
    if (!p) return null;
    const url = await bytesToDataUrl(p.bytes, mimeForExt(p.ext));
    this.mediaUrls.set(rid, url);
    return url;
  }

  hyperlinkTarget(rid: string | null): string | null {
    const r = this.rels.get(rid);
    return r && r.type === REL.hyperlink ? r.target : null;
  }

  addHyperlink(href: string): string {
    return this.rels.add(REL.hyperlink, href, true);
  }

  /** Adds a media part and returns its relationship id. */
  addImage(bytes: Uint8Array, ext: string): string {
    const e = ext.toLowerCase() === 'jpeg' ? 'jpg' : ext.toLowerCase();
    let i = 1;
    const exists = (p: string) => !!this.zip.file(p) || this.extraFiles.has(p);
    while (exists(`word/media/pm_image${i}.${e}`)) i++;
    const path = `word/media/pm_image${i}.${e}`;
    this.extraFiles.set(path, bytes);
    this.ensureDefaultContentType(e, mimeForExt(e));
    const docDir = this.docPath.slice(0, this.docPath.lastIndexOf('/') + 1);
    const target = path.startsWith(docDir) ? path.slice(docDir.length) : `/${path}`;
    return this.rels.add(REL.image, target);
  }

  private ensureDefaultContentType(ext: string, mime: string): void {
    const root = this.ctDoc.documentElement;
    const has = children(root).some(
      (c) => c.localName === 'Default' && c.getAttribute('Extension')?.toLowerCase() === ext,
    );
    if (has) return;
    const el = this.ctDoc.createElementNS(NS.ct, 'Default');
    el.setAttribute('Extension', ext);
    el.setAttribute('ContentType', mime);
    root.insertBefore(el, root.firstChild);
    this.ctModified = true;
  }

  private ensureOverride(partName: string, contentType: string): void {
    const root = this.ctDoc.documentElement;
    const has = children(root).some(
      (c) => c.localName === 'Override' && c.getAttribute('PartName') === partName,
    );
    if (has) return;
    const el = this.ctDoc.createElementNS(NS.ct, 'Override');
    el.setAttribute('PartName', partName);
    el.setAttribute('ContentType', contentType);
    root.appendChild(el);
    this.ctModified = true;
  }

  // ---------------------------------------------------------------------
  // Headers and footers (default section header/footer of the last section)
  // ---------------------------------------------------------------------

  private hfRef(kind: 'header' | 'footer'): string | null {
    if (!this.sectPrXml) return null;
    const sect = parseXml(this.sectPrXml).documentElement;
    const refs = wChildren(sect, `${kind}Reference`);
    const ref = refs.find((r) => (wAttr(r, 'type') ?? 'default') === 'default') ?? refs[0];
    return ref ? rAttr(ref, 'id') : null;
  }

  async headerFooter(kind: 'header' | 'footer'): Promise<HeaderFooterInfo> {
    const rid = this.hfRef(kind);
    if (!rid) return { kind, text: null, editable: true };
    const r = this.rels.get(rid);
    if (!r) return { kind, text: null, editable: true };
    const path = resolveTarget(this.docPath, r.target);
    const extra = this.extraFiles.get(path);
    const xml = typeof extra === 'string' ? extra : await this.zip.file(path)?.async('string');
    if (!xml) return { kind, text: null, editable: true };
    return readHeaderFooter(kind, xml);
  }

  /** Replaces the default header/footer of the last section with plain text. */
  setHeaderFooter(kind: 'header' | 'footer', text: string): void {
    const xml = buildHeaderFooterXml(kind, text);
    let rid = this.hfRef(kind);
    let path: string;
    const existing = this.rels.get(rid);
    if (existing) {
      path = resolveTarget(this.docPath, existing.target);
    } else {
      let i = 1;
      while (this.zip.file(`word/${kind}${i}.xml`) || this.extraFiles.has(`word/${kind}${i}.xml`))
        i++;
      path = `word/${kind}${i}.xml`;
      rid = this.rels.add(kind === 'header' ? REL.header : REL.footer, `${kind}${i}.xml`);
      this.ensureOverride(
        `/${path}`,
        `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml`,
      );
      // Reference it from the section properties.
      const sect = this.sectPrXml
        ? parseXml(this.sectPrXml).documentElement
        : parseXml(`<w:sectPr xmlns:w="${NS.w}" xmlns:r="${NS.r}"/>`).documentElement;
      const ref = sect.ownerDocument.createElementNS(NS.w, `w:${kind}Reference`);
      ref.setAttributeNS(NS.w, 'w:type', 'default');
      ref.setAttributeNS(NS.r, 'r:id', rid);
      // header/footer references come first in sectPr.
      const firstOther = children(sect).find(
        (c) =>
          !(
            c.localName === 'headerReference' ||
            (kind === 'footer' && c.localName === 'footerReference')
          ),
      );
      sect.insertBefore(ref, firstOther ?? null);
      this.sectPrXml = serializeXml(sect);
    }
    this.extraFiles.set(path, xml);
  }

  /** Serializes the package with a new document body. */
  async save(bodyXml: string): Promise<Uint8Array> {
    const root = this.documentXml.documentElement;
    const attrs: string[] = [];
    const declared = new Set<string>();
    for (const a of Array.from(root.attributes)) {
      attrs.push(`${a.name}="${escapeXml(a.value)}"`);
      if (a.name.startsWith('xmlns:')) declared.add(a.name.slice(6));
    }
    const need: Record<string, string> = { w: NS.w, r: NS.r, wp: NS.wp, a: NS.a, pic: NS.pic };
    for (const [p, uri] of Object.entries(need))
      if (!declared.has(p)) attrs.push(`xmlns:${p}="${uri}"`);
    const docXml = xmlDeclaration(
      `<${root.tagName} ${attrs.join(' ')}><w:body>${bodyXml}${this.sectPrXml ?? ''}</w:body></${root.tagName}>`,
    );
    // Validate before writing anything.
    parseXml(docXml);

    const out = new JSZip();
    const skip = new Set([this.docPath]);
    for (const [path, file] of Object.entries(this.zip.files)) {
      if (file.dir || skip.has(path)) continue;
      out.file(path, await file.async('uint8array'), { compression: 'DEFLATE' });
    }
    out.file(this.docPath, docXml, { compression: 'DEFLATE' });
    for (const [path, data] of this.extraFiles) out.file(path, data, { compression: 'DEFLATE' });
    if (this.numbering.modified) {
      let rel = this.rels.byType(REL.numbering);
      if (!rel) {
        this.rels.add(REL.numbering, 'numbering.xml');
        rel = this.rels.byType(REL.numbering)!;
        this.ensureOverride(
          '/word/numbering.xml',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml',
        );
      }
      out.file(
        resolveTarget(this.docPath, rel.target),
        xmlDeclaration(serializeXml(this.numbering.doc.documentElement)),
        {
          compression: 'DEFLATE',
        },
      );
    }
    if (this.rels.modified || !this.zip.file(relsPathFor(this.docPath))) {
      out.file(relsPathFor(this.docPath), this.rels.serialize(), { compression: 'DEFLATE' });
    }
    if (this.ctModified) {
      out.file('[Content_Types].xml', xmlDeclaration(serializeXml(this.ctDoc.documentElement)), {
        compression: 'DEFLATE',
      });
    }
    return out.generateAsync({
      type: 'uint8array',
      compression: 'DEFLATE',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
  }
}

export async function bytesToDataUrl(bytes: Uint8Array, mime: string): Promise<string> {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${btoa(bin)}`;
}

export function dataUrlToBytes(url: string): { bytes: Uint8Array; mime: string } {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(url);
  if (!m) throw new Error('Unsupported image source.');
  const mime = m[1] ?? 'application/octet-stream';
  if (m[2]) {
    const bin = atob(m[3] ?? '');
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return { bytes: out, mime };
  }
  return { bytes: new TextEncoder().encode(decodeURIComponent(m[3] ?? '')), mime };
}

function readHeaderFooter(kind: 'header' | 'footer', xml: string): HeaderFooterInfo {
  const doc = parseXml(xml);
  const root = doc.documentElement;
  let editable = true;
  const lines: string[] = [];
  for (const block of children(root)) {
    if (block.localName !== 'p' || block.namespaceURI !== NS.w) {
      if (block.localName !== 'sdt') editable = false;
      lines.push(block.textContent ?? '');
      continue;
    }
    let line = '';
    let inField = false;
    let instr = '';
    const walk = (el: Element) => {
      for (const c of children(el)) {
        if (c.namespaceURI !== NS.w) {
          editable = false;
          continue;
        }
        switch (c.localName) {
          case 'pPr':
          case 'rPr':
          case 'proofErr':
          case 'bookmarkStart':
          case 'bookmarkEnd':
          case 'lastRenderedPageBreak':
            break;
          case 'r':
          case 'hyperlink':
          case 'smartTag':
            walk(c);
            break;
          case 't':
            if (!inField) line += c.textContent ?? '';
            break;
          case 'tab':
            line += '\t';
            break;
          case 'fldSimple': {
            const ins = (wAttr(c, 'instr') ?? '').trim().split(/\s+/)[0]?.toUpperCase();
            line += ins === 'PAGE' || ins === 'NUMPAGES' ? `{${ins}}` : (c.textContent ?? '');
            if (ins !== 'PAGE' && ins !== 'NUMPAGES') editable = false;
            break;
          }
          case 'fldChar': {
            const t = wAttr(c, 'fldCharType');
            if (t === 'begin') {
              inField = true;
              instr = '';
            } else if (t === 'separate') {
              const ins = instr.trim().split(/\s+/)[0]?.toUpperCase();
              if (ins === 'PAGE' || ins === 'NUMPAGES') line += `{${ins}}`;
              else editable = false;
            } else if (t === 'end') inField = false;
            break;
          }
          case 'instrText':
            instr += c.textContent ?? '';
            break;
          default:
            editable = false;
        }
      }
    };
    walk(block);
    lines.push(line);
  }
  return { kind, text: lines.join('\n'), editable };
}

function buildHeaderFooterXml(kind: 'header' | 'footer', text: string): string {
  const tag = kind === 'header' ? 'w:hdr' : 'w:ftr';
  const style = kind === 'header' ? 'Header' : 'Footer';
  const paras = text.split('\n').map((line) => {
    const parts = line.split(/(\{PAGE\}|\{NUMPAGES\})/);
    const runs = parts
      .map((p) => {
        if (p === '{PAGE}' || p === '{NUMPAGES}') {
          const f = p.slice(1, -1);
          return `<w:fldSimple w:instr=" ${f} "><w:r><w:t>1</w:t></w:r></w:fldSimple>`;
        }
        if (!p) return '';
        return p
          .split('\t')
          .map(
            (seg, i) =>
              `${i > 0 ? '<w:r><w:tab/></w:r>' : ''}${seg ? `<w:r><w:t xml:space="preserve">${escapeXml(seg)}</w:t></w:r>` : ''}`,
          )
          .join('');
      })
      .join('');
    return `<w:p><w:pPr><w:pStyle w:val="${style}"/><w:jc w:val="center"/></w:pPr>${runs}</w:p>`;
  });
  return xmlDeclaration(
    `<${tag} xmlns:w="${NS.w}" xmlns:r="${NS.r}">${paras.join('') || '<w:p/>'}</${tag}>`,
  );
}

/** Page geometry from the final section properties (twips). */
export interface PageSetup {
  width: number;
  height: number;
  orientation: 'portrait' | 'landscape';
  marginTop: number;
  marginBottom: number;
  marginLeft: number;
  marginRight: number;
  header: number;
  footer: number;
}

export function readPageSetup(sectPrXml: string | null): PageSetup {
  const def: PageSetup = {
    width: 11906,
    height: 16838,
    orientation: 'portrait',
    marginTop: 1440,
    marginBottom: 1440,
    marginLeft: 1440,
    marginRight: 1440,
    header: 708,
    footer: 708,
  };
  if (!sectPrXml) return def;
  const sect = parseXml(sectPrXml).documentElement;
  const sz = wChild(sect, 'pgSz');
  const mar = wChild(sect, 'pgMar');
  const n = (el: Element | null, k: string, d: number) => {
    const v = Number(wAttr(el, k));
    return Number.isFinite(v) && wAttr(el, k) !== null ? v : d;
  };
  return {
    width: n(sz, 'w', def.width),
    height: n(sz, 'h', def.height),
    orientation: wAttr(sz, 'orient') === 'landscape' ? 'landscape' : 'portrait',
    marginTop: Math.abs(n(mar, 'top', def.marginTop)),
    marginBottom: Math.abs(n(mar, 'bottom', def.marginBottom)),
    marginLeft: n(mar, 'left', def.marginLeft),
    marginRight: n(mar, 'right', def.marginRight),
    header: n(mar, 'header', def.header),
    footer: n(mar, 'footer', def.footer),
  };
}

export function writePageSetup(sectPrXml: string | null, s: PageSetup): string {
  const sect = sectPrXml
    ? parseXml(sectPrXml).documentElement
    : parseXml(`<w:sectPr xmlns:w="${NS.w}" xmlns:r="${NS.r}"/>`).documentElement;
  const doc = sect.ownerDocument;
  const setAttrs = (el: Element, a: Record<string, string | number | null>) => {
    for (const [k, v] of Object.entries(a)) {
      el.removeAttributeNS(NS.w, k);
      el.removeAttribute(`w:${k}`);
      if (v !== null) el.setAttributeNS(NS.w, `w:${k}`, String(v));
    }
  };
  let sz = wChild(sect, 'pgSz');
  if (!sz) {
    sz = doc.createElementNS(NS.w, 'w:pgSz');
    const after = children(sect).find(
      (c) =>
        !['headerReference', 'footerReference', 'footnotePr', 'endnotePr', 'type'].includes(
          c.localName,
        ),
    );
    sect.insertBefore(sz, after ?? null);
  }
  setAttrs(sz, {
    w: s.width,
    h: s.height,
    orient: s.orientation === 'landscape' ? 'landscape' : null,
  });
  let mar = wChild(sect, 'pgMar');
  if (!mar) {
    mar = doc.createElementNS(NS.w, 'w:pgMar');
    sect.insertBefore(mar, sz.nextSibling);
  }
  setAttrs(mar, {
    top: s.marginTop,
    bottom: s.marginBottom,
    left: s.marginLeft,
    right: s.marginRight,
    header: s.header,
    footer: s.footer,
    gutter: wAttr(mar, 'gutter') ?? 0,
  });
  return serializeXml(sect);
}
