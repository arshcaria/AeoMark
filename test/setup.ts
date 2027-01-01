// jsdom has no layout. CodeMirror only needs these to exist.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList
Range.prototype.getBoundingClientRect = () => new DOMRect()
Object.defineProperty(navigator, 'language', { value: 'zh-CN', configurable: true })
// Neither do its MathML elements have styles.
const styles = new WeakMap<Element, object>()
Object.defineProperty(Element.prototype, 'style', {
  configurable: true,
  get(this: Element) {
    if (!styles.has(this)) styles.set(this, {})
    return styles.get(this)
  },
})
