/**
 * A page cannot make `:hover` (it comes from the real pointer), so a hover is played from the
 * stylesheets themselves, as press-check.tsx plays a press: every rule that names `:hover` gets
 * a copy, right after it in the same block, that names `[data-played-hover]` there instead, and
 * the element the pointer would be over and every element around it (`:hover` holds for all of
 * them) carry the attribute. Each copy sits where its rule does, so it wins and loses against
 * the rest of the page as that rule would: a row's ground, the "…" its row shows on hover,
 * and nothing of what is inside the element and not under the pointer (a link in the row, say).
 *
 * The app's stylesheet is flat (no nested rules: the build writes them out), so a copy is one
 * selector and the declarations as they are.
 */

const PLAYED = "data-played-hover"
/** `:hover` as a pseudo-class, not inside a class name (`.hover\:bg-pill`, `.x\:hover\:y`). */
const EVERY_HOVER = /(?<!\\):hover(?![\w-])/g

/** `selector` with every `:hover` played by the attribute; undefined when it names none. */
export function playedSelector(selector: string): string | undefined {
  const played = selector.replace(EVERY_HOVER, `[${PLAYED}]`)
  return played === selector ? undefined : played
}

type Block = CSSStyleSheet | CSSGroupingRule

const indexIn = (block: Block, rule: CSSRule) => Array.prototype.indexOf.call(block.cssRules, rule)

/** Copies every hover rule of `block` (and of the blocks in it) to the attribute. */
function copyRules(block: Block, added: Array<{ block: Block; copy: CSSRule }>) {
  for (const rule of Array.from(block.cssRules)) {
    if (rule instanceof CSSStyleRule) {
      const selector = playedSelector(rule.selectorText)
      if (selector === undefined) continue
      const at = indexIn(block, rule) + 1
      try {
        block.insertRule(`${selector}{${rule.style.cssText}}`, at)
      } catch {
        // A selector the attribute cannot stand in (a scrollbar's thumb): no element of the page
        // is what is hovered there.
        continue
      }
      const copy = block.cssRules[at]
      if (copy !== undefined) added.push({ block, copy })
    } else if (rule instanceof CSSGroupingRule) {
      // @layer, @media, @supports: their rules count as the sheet's.
      copyRules(rule, added)
    }
  }
}

/**
 * Draws the page as with the pointer over `under` (and so over everything around it); returns
 * what puts it back.
 */
export function playHover(under: Element): () => void {
  const added: Array<{ block: Block; copy: CSSRule }> = []
  for (const sheet of document.styleSheets) {
    try {
      copyRules(sheet, added)
    } catch {
      // A sheet from elsewhere cannot be read; the app ships none.
    }
  }
  const marked: Array<Element> = []
  for (let element: Element | null = under; element !== null; element = element.parentElement) {
    element.setAttribute(PLAYED, "")
    marked.push(element)
  }
  return () => {
    for (const element of marked) element.removeAttribute(PLAYED)
    for (const { block, copy } of added) {
      const at = indexIn(block, copy)
      if (at !== -1) block.deleteRule(at)
    }
  }
}
