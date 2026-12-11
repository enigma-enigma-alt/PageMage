/**
 * Approximate Word-like pagination for the editor: measures the top-level
 * blocks and inserts page gaps (with header/footer text) where a page
 * would end. Blocks are not split, so a paragraph that straddles a page
 * boundary moves to the next page as a whole — close to Word's behaviour
 * for most documents, but not identical.
 */
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

export interface PageGeometry {
  /** All values in CSS pixels. */
  contentHeight: number;
  marginTop: number;
  marginBottom: number;
  gap: number;
  sidePadding: number;
  header: string;
  footer: string;
}

interface Break {
  pos: number;
  fill: number;
  page: number;
}

export const paginationKey = new PluginKey<{ breaks: Break[]; deco: DecorationSet; pages: number }>(
  'pmPagination',
);

function pageText(template: string, page: number, total: number): string {
  return template.replace(/\{PAGE\}/g, String(page)).replace(/\{NUMPAGES\}/g, String(total));
}

function spacer(b: Break, geo: PageGeometry, total: number): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'pm-pgap';
  wrap.contentEditable = 'false';
  wrap.setAttribute('aria-hidden', 'true');
  wrap.style.cssText = `margin:0 -${geo.sidePadding}px;user-select:none;pointer-events:none;`;
  const bottom = document.createElement('div');
  bottom.style.cssText = `height:${b.fill + geo.marginBottom}px;display:flex;align-items:flex-end;justify-content:center;padding-bottom:${Math.min(30, geo.marginBottom / 2)}px;box-sizing:border-box;color:#555;font-size:9pt;`;
  bottom.textContent = pageText(geo.footer, b.page - 1, total);
  const gap = document.createElement('div');
  gap.style.cssText = `height:${geo.gap}px;background:var(--canvas);`;
  const top = document.createElement('div');
  top.style.cssText = `height:${geo.marginTop}px;display:flex;align-items:flex-start;justify-content:center;padding-top:${Math.min(30, geo.marginTop / 2)}px;box-sizing:border-box;color:#555;font-size:9pt;`;
  top.textContent = pageText(geo.header, b.page, total);
  wrap.append(bottom, gap, top);
  return wrap;
}

export function computeBreaks(
  view: EditorView,
  geo: PageGeometry,
): { breaks: Break[]; pages: number } {
  const dom = view.dom as HTMLElement;
  const blocks: { pos: number; top: number; height: number; forced: boolean }[] = [];
  let spacerSum = 0;
  let pos = 0;
  const childNodes = Array.from(dom.children) as HTMLElement[];
  let docIndex = 0;
  for (const el of childNodes) {
    if (el.classList.contains('pm-pgap')) {
      spacerSum += el.offsetHeight;
      continue;
    }
    const node = view.state.doc.maybeChild(docIndex);
    if (!node) break;
    const style = getComputedStyle(el);
    const mt = parseFloat(style.marginTop) || 0;
    const mb = parseFloat(style.marginBottom) || 0;
    blocks.push({
      pos,
      top: el.offsetTop - spacerSum - mt,
      height: el.offsetHeight + mt + mb,
      forced: !!el.querySelector('[data-page-break]'),
    });
    pos += node.nodeSize;
    docIndex++;
  }
  const breaks: Break[] = [];
  if (!blocks.length || geo.contentHeight <= 50) return { breaks, pages: 1 };
  const origin = blocks[0]!.top;
  let pageTop = origin;
  let page = 1;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    const prev = blocks[i - 1];
    const forcedBefore = !!prev?.forced;
    const overflows = b.top + b.height - pageTop > geo.contentHeight && b.top > pageTop + 1;
    if (forcedBefore || overflows) {
      page += 1;
      const fill = Math.max(0, pageTop + geo.contentHeight - b.top);
      breaks.push({ pos: b.pos, fill, page });
      pageTop = b.top;
    }
  }
  return { breaks, pages: page };
}

export function paginationExtension(getGeometry: () => PageGeometry): Extension {
  return Extension.create({
    name: 'pagination',
    addProseMirrorPlugins() {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const build = (
        doc: Parameters<typeof DecorationSet.create>[0],
        breaks: Break[],
        pages: number,
      ) => {
        const geo = getGeometry();
        return DecorationSet.create(
          doc,
          breaks.map((b) =>
            Decoration.widget(b.pos, () => spacer(b, geo, pages), {
              side: -1,
              key: `pg-${b.page}-${Math.round(b.fill)}-${pages}-${geo.header}-${geo.footer}`,
              ignoreSelection: true,
            }),
          ),
        );
      };
      return [
        new Plugin({
          key: paginationKey,
          state: {
            init: (): { breaks: Break[]; deco: DecorationSet; pages: number } => ({
              breaks: [],
              deco: DecorationSet.empty,
              pages: 1,
            }),
            apply(tr, value) {
              const meta = tr.getMeta(paginationKey) as
                { breaks: Break[]; pages: number } | undefined;
              if (meta) return { ...meta, deco: build(tr.doc, meta.breaks, meta.pages) };
              return { ...value, deco: value.deco.map(tr.mapping, tr.doc) };
            },
          },
          props: {
            decorations(state) {
              return paginationKey.getState(state)?.deco ?? null;
            },
          },
          view(view) {
            const run = () => {
              timer = null;
              if (!view.dom.isConnected) return;
              const { breaks, pages } = computeBreaks(view, getGeometry());
              const cur = paginationKey.getState(view.state);
              const same =
                cur &&
                cur.pages === pages &&
                cur.breaks.length === breaks.length &&
                cur.breaks.every(
                  (b, i) => b.pos === breaks[i]!.pos && Math.abs(b.fill - breaks[i]!.fill) < 1,
                );
              if (!same)
                view.dispatch(
                  view.state.tr
                    .setMeta(paginationKey, { breaks, pages })
                    .setMeta('addToHistory', false),
                );
            };
            const schedule = () => {
              if (timer) clearTimeout(timer);
              timer = setTimeout(run, 250);
            };
            schedule();
            const ro = new ResizeObserver(schedule);
            ro.observe(view.dom);
            return {
              update(_v, prev) {
                if (prev.doc !== view.state.doc) schedule();
              },
              destroy() {
                ro.disconnect();
                if (timer) clearTimeout(timer);
              },
            };
          },
        }),
      ];
    },
  });
}

export function repaginate(view: EditorView): void {
  view.dispatch(
    view.state.tr.setMeta(paginationKey, { breaks: [], pages: 1 }).setMeta('addToHistory', false),
  );
}
