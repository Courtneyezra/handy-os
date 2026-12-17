/* global document, getComputedStyle, NodeFilter, SVGElement */

/**
 * Runs in the page: every visible piece of text with the colour it is drawn in and the colours behind
 * it, lowest first. Text over a picture or a gradient has no one colour behind it: it is listed apart.
 */
export function collectText() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const paint = canvas.getContext('2d', { willReadFrequently: true });
  // The canvas reads every colour syntax a computed style can hand back.
  const rgba = (colour) => {
    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = colour;
    paint.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };

  const found = [];
  const add = (element, text, pseudo) => {
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return;
    const box = element.getBoundingClientRect();
    // A box of a pixel is text for a screen reader only; WCAG exempts a disabled control.
    if (box.width <= 1 || box.height <= 1) return;
    if (element.closest('[disabled], [aria-disabled="true"]')) return;
    const style = getComputedStyle(element, pseudo);
    const colour = rgba(element instanceof SVGElement ? style.fill : style.color);
    const backgrounds = [];
    let picture = false;
    let solid = false;
    let opacity = 1;
    for (let node = element; node; node = node.parentElement) {
      const own = getComputedStyle(node);
      opacity *= Number(own.opacity);
      if (solid) continue;
      if (own.backgroundImage !== 'none') picture = solid = true;
      else {
        const behind = rgba(own.backgroundColor);
        if (behind[3] > 0) backgrounds.unshift(behind);
        solid = behind[3] === 1;
      }
    }
    colour[3] *= opacity;
    if (colour[3] > 0) found.push({ text: text.slice(0, 60), colour, backgrounds, picture });
  };

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent.trim();
    const parent = node.parentElement;
    if (text && !parent.closest('script, style, noscript, option, textarea')) add(parent, text);
  }
  for (const field of document.querySelectorAll('input, textarea, select')) {
    if (['hidden', 'checkbox', 'radio', 'range', 'file', 'color'].includes(field.type)) continue;
    const value = field.tagName === 'SELECT' ? field.selectedOptions[0]?.textContent : field.value;
    if (value) add(field, value);
    else if (field.placeholder) add(field, field.placeholder, '::placeholder');
  }
  return found;
}
