import { t } from './i18n'

/** Shows a diagram in the whole window. Wheel to zoom, drag to move. */
export function showZoom(svg: SVGElement) {
  const dialog = document.body.appendChild(document.createElement('dialog'))
  dialog.className = 'zoom'
  dialog.setAttribute('aria-label', t('zoom.label'))
  const stage = dialog.appendChild(document.createElement('div'))
  stage.className = 'zoom-stage'
  const image = stage.appendChild(svg.cloneNode(true) as SVGElement)
  const bar = dialog.appendChild(document.createElement('div'))
  bar.className = 'zoom-bar'

  const box = image.getAttribute('viewBox')?.split(/\s+/).map(Number)
  const ratio = box && box[3] ? box[2]! / box[3] : 1
  image.removeAttribute('height')
  image.style.maxWidth = 'none'
  image.style.width = `min(84vw, ${(76 * ratio).toFixed(2)}vh)`

  let scale = 1
  let x = 0
  let y = 0
  const size = document.createElement('output')
  const place = () => {
    image.style.transform = `translate(${x}px, ${y}px) scale(${scale})`
    size.textContent = `${Math.round(scale * 100)}%`
  }
  const zoomBy = (factor: number) => {
    scale = Math.min(8, Math.max(0.2, scale * factor))
    place()
  }
  const button = (label: string, run: () => void) => {
    const el = document.createElement('button')
    el.type = 'button'
    el.textContent = label
    el.addEventListener('click', run)
    return el
  }
  const close = button(t('zoom.close'), () => dialog.close())
  bar.append(
    button(t('zoom.out'), () => zoomBy(0.8)),
    size,
    button(t('zoom.in'), () => zoomBy(1.25)),
    button(t('zoom.fit'), () => {
      scale = 1
      x = y = 0
      place()
    }),
    close,
  )
  stage.addEventListener('wheel', (event) => {
    event.preventDefault()
    zoomBy(event.deltaY < 0 ? 1.12 : 1 / 1.12)
  }, { passive: false })
  stage.addEventListener('pointerdown', (event) => stage.setPointerCapture(event.pointerId))
  stage.addEventListener('pointermove', (event) => {
    if (!event.buttons) return
    x += event.movementX
    y += event.movementY
    place()
  })
  dialog.addEventListener('close', () => dialog.remove())
  place()
  dialog.showModal()
  close.focus()
}
