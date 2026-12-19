const waitForImages = (doc, ms = 4000) => new Promise((resolve) => {
  const pending = [...doc.images].filter((i) => !i.complete)
  if (pending.length === 0) return resolve()
  let left = pending.length
  const done = () => { left -= 1; if (left <= 0) resolve() }
  pending.forEach((i) => { i.onload = done; i.onerror = done })
  setTimeout(resolve, ms)
})

// Prints a piece of HTML from a hidden iframe at an exact paper size, independent of the
// app's own CSS. pageSize is "<width> <height>" in mm, e.g. '100mm 150mm' or '148mm 210mm'.
export const printHtml = async (markup, pageSize) => {
  if (!/^\d+(\.\d+)?mm \d+(\.\d+)?mm$/.test(pageSize)) throw new Error('Invalid page size')
  const iframe = document.createElement('iframe')
  iframe.setAttribute('aria-hidden', 'true')
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;'
  document.body.appendChild(iframe)
  const doc = iframe.contentDocument
  doc.open()
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>Print</title><style>@page{size:${pageSize};margin:0}html,body{margin:0;padding:0;background:#fff}</style></head><body>${markup}</body></html>`)
  doc.close()
  await waitForImages(doc)
  const win = iframe.contentWindow
  win.onafterprint = () => iframe.remove()
  setTimeout(() => iframe.remove(), 120000)
  win.focus()
  win.print()
}
